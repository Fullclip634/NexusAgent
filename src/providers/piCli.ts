import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard, extractErrorText } from './streamErrors';
import { classifyToolActivity } from './toolActivity';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface PiStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  /** True once a text delta was streamed (prevents duplicating message_end text). */
  streamedText: boolean;
  lastError?: string;
  aborted: boolean;
}

export function createPiStreamState(): PiStreamState {
  return { sawText: false, sawError: false, streamedText: false, aborted: false };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
}

function toolResultText(result: unknown): string {
  const rec = asRecord(result);
  const content = rec?.content;
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => {
        const block = asRecord(item);
        return block && typeof block.text === 'string' ? block.text : '';
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join('\n');
  }
  if (typeof result === 'string') return result;
  if (result === undefined || result === null) return '';
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

/**
 * Parses JSONL events from `pi --mode json` (see Pi's docs/json.md):
 * session header, message_update deltas, tool_execution_start/end, message_end
 * with usage/stopReason, auto-retry and compaction events. Non-JSON output
 * (plain `pi -p` fallback) is forwarded as text.
 */
export function handlePiStreamLine(
  line: string,
  state: PiStreamState,
  onChunk: (chunk: StreamChunk) => void,
) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (!trimmed.startsWith('{')) {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  let obj: Record<string, any>;
  try {
    obj = JSON.parse(trimmed) as Record<string, any>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      state.sawText = true;
      onChunk({ type: 'text', delta: `${line}\n` });
      return;
    }
  } catch {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  const type = typeof obj.type === 'string' ? obj.type : '';

  if (type === 'session') {
    const id = typeof obj.id === 'string' ? obj.id : '';
    if (id && !state.sessionId) {
      state.sessionId = id;
      onChunk({ type: 'session_id', sessionId: id });
    }
    return;
  }

  if (type === 'message_update') {
    const event = asRecord(obj.assistantMessageEvent);
    const eventType = typeof event?.type === 'string' ? event.type : '';
    if (eventType === 'text_delta') {
      const delta = typeof event?.delta === 'string' ? event.delta : '';
      if (delta) {
        state.streamedText = true;
        state.sawText = true;
        onChunk({ type: 'text', delta });
      }
      return;
    }
    if (eventType === 'thinking_delta') {
      const delta = typeof event?.delta === 'string' ? event.delta : '';
      if (delta) onChunk({ type: 'thinking', delta });
      return;
    }
    if (eventType === 'error') {
      const message = extractErrorText(event?.error) || extractErrorText(event?.reason);
      if (message) state.lastError = message;
      return;
    }
    return;
  }

  if (type === 'message_end') {
    const message = asRecord(obj.message);
    if (!message || message.role !== 'assistant') return;
    const stopReason = typeof message.stopReason === 'string' ? message.stopReason : '';
    const usage = asRecord(message.usage);
    if (usage) {
      const input = typeof usage.input === 'number' ? usage.input : undefined;
      const output = typeof usage.output === 'number' ? usage.output : undefined;
      const cached = typeof usage.cacheRead === 'number' ? usage.cacheRead : undefined;
      const total = typeof usage.totalTokens === 'number' ? usage.totalTokens : undefined;
      if (input !== undefined || output !== undefined || total !== undefined) {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: input,
            outputTokens: output,
            cachedTokens: cached,
            totalTokens: total,
          },
        });
      }
    }
    if (stopReason === 'error') {
      const messageText =
        extractErrorText(message.errorMessage) ||
        state.lastError ||
        'Pi reported an error.';
      state.sawError = true;
      state.lastError = messageText;
      onChunk({ type: 'error', error: messageText });
      return;
    }
    if (stopReason === 'aborted') {
      state.aborted = true;
      return;
    }
    // Providers that never stream deltas still report the final content here.
    if (!state.streamedText && Array.isArray(message.content)) {
      const text = message.content
        .map((block: unknown) => {
          const rec = asRecord(block);
          return rec && rec.type === 'text' && typeof rec.text === 'string' ? rec.text : '';
        })
        .filter(Boolean)
        .join('');
      if (text) {
        state.sawText = true;
        onChunk({ type: 'text', delta: text });
      }
    }
    return;
  }

  if (type === 'tool_execution_start') {
    const toolName = typeof obj.toolName === 'string' ? obj.toolName : 'tool';
    const toolId = typeof obj.toolCallId === 'string' ? obj.toolCallId : undefined;
    const args = asRecord(obj.args);
    const classified = classifyToolActivity(toolName, args);
    const isWebTool =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    onChunk({
      type: 'activity',
      activity: {
        id: toolId,
        kind: isWebTool ? classified.kind : 'tool',
        label: isWebTool ? classified.label : toolName,
        detail: isWebTool
          ? classified.detail
          : args
            ? JSON.stringify(args).slice(0, 140)
            : undefined,
        status: 'running',
      },
    });
    onChunk({ type: 'thinking', delta: `[Tool] ${toolName}\n` });
    return;
  }

  if (type === 'tool_execution_end') {
    const toolName = typeof obj.toolName === 'string' ? obj.toolName : 'tool';
    const toolId = typeof obj.toolCallId === 'string' ? obj.toolCallId : undefined;
    const isError = Boolean(obj.isError);
    const output = toolResultText(obj.result);
    const classified = classifyToolActivity(toolName, obj.args);
    const isWebTool =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    onChunk({
      type: 'activity',
      activity: {
        id: toolId,
        kind: isWebTool ? classified.kind : 'tool',
        label: isWebTool ? classified.label : toolName,
        detail: isWebTool
          ? classified.detail
          : output
            ? output.slice(0, 140)
            : undefined,
        status: isError ? 'error' : 'done',
      },
    });
    const lines = [`[Tool] ${toolName} (${isError ? 'error' : 'done'})`];
    if (isError && output) lines.push(`error: ${output.slice(0, 800)}`);
    onChunk({ type: 'thinking', delta: `${lines.join('\n')}\n` });
    return;
  }

  if (type === 'auto_retry_start') {
    const attempt = obj.attempt;
    const maxAttempts = obj.maxAttempts;
    const message = extractErrorText(obj.errorMessage);
    onChunk({
      type: 'thinking',
      delta: `[Pi] Retrying${attempt && maxAttempts ? ` (${attempt}/${maxAttempts})` : ''}${message ? `: ${message}` : ''}\n`,
    });
    return;
  }

  if (type === 'auto_retry_end' && obj.success === false) {
    const finalError = extractErrorText(obj.finalError) || 'Pi stopped retrying.';
    state.sawError = true;
    state.lastError = finalError;
    onChunk({ type: 'error', error: finalError });
    return;
  }

  if (type === 'compaction_start') {
    onChunk({ type: 'thinking', delta: `[Pi] Compacting context (${obj.reason ?? 'auto'})…\n` });
    return;
  }

  if (type === 'compaction_end') {
    if (obj.aborted) {
      onChunk({ type: 'thinking', delta: '[Pi] Compaction aborted\n' });
    } else if (obj.errorMessage) {
      onChunk({
        type: 'thinking',
        delta: `[Pi] Compaction failed: ${extractErrorText(obj.errorMessage)}\n`,
      });
    } else {
      onChunk({ type: 'thinking', delta: '[Pi] Context compacted\n' });
    }
    return;
  }

  // Other valid JSON envelopes (turn_start, agent_start, queue_update, …) are ignored
  // so raw JSON never leaks into the chat transcript.
}

export const piCliProvider: AgentProvider = {
  id: 'pi-cli',
  displayName: 'Pi',
  shortName: 'Pi CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'pi',
  },

  async sendMessage(
    messages: ProviderMessage[],
    modelConfig: ModelConfig,
    workspaceContext: WorkspaceContext,
    onChunk: (chunk: StreamChunk) => void,
  ) {
    const isResume = Boolean(modelConfig.cliSessionId?.trim());
    const prompt = buildCliPrompt(
      messages,
      workspaceContext,
      modelConfig.systemPrompt,
      { isResume },
    );
    const sessionId = modelConfig.sessionId ?? createId('cli-pi');
    const state = createPiStreamState();
    let lineBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processLine = (line: string) => {
      handlePiStreamLine(line, state, guard.emit);
    };

    const flushLineBuffer = () => {
      if (!lineBuffer.trim()) {
        lineBuffer = '';
        return;
      }
      const trailing = lineBuffer;
      lineBuffer = '';
      processLine(trailing);
    };

    const result = await executeCliStream({
      cliKey: 'pi',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      permissionMode: modelConfig.permissionMode,
      mcpServers: modelConfig.mcpServers,
      cliResumeId: modelConfig.cliSessionId,
      ...cliModelRunOptions(modelConfig),
      signal: workspaceContext.signal,
      getParsedError: () => state.lastError,
      hasEmittedError: guard.hasError,
      flushStdout: flushLineBuffer,
      onStdout: (chunk) => {
        lineBuffer += chunk;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const l of lines) processLine(l);
      },
      onStderr: (chunk) => {
        guard.emit({ type: 'thinking', delta: chunk });
      },
      onInfo: (chunk) => {
        guard.emit({ type: 'thinking', delta: chunk });
      },
      onChunk: guard.emit,
    });

    flushLineBuffer();

    if (
      !state.sawText &&
      !state.sawError &&
      !state.aborted &&
      !guard.hasError() &&
      !result.cancelled &&
      result.exitCode === 0 &&
      !result.timedOut
    ) {
      guard.emit({
        type: 'text',
        delta: 'No reply received. Check the tool activity for details.',
      });
    }
    if (result.shouldEmitDone) {
      guard.emit({ type: 'done' });
    }
    return result;
  },
};
