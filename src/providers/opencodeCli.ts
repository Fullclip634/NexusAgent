import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard, extractErrorText } from './streamErrors';
import { classifyToolActivity } from './toolActivity';
import { countCompletedTasks, tasksFromOpenCodeTodos } from '../lib/tasks';
import type { CliToolKey } from '../types';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface OpenCodeStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  lastStepCost?: number;
  /** Last fatal error message, used by the CLI bridge for exit-code reporting. */
  lastError?: string;
}

export function createOpenCodeStreamState(): OpenCodeStreamState {
  return { sawText: false, sawError: false };
}

interface OpenCodeTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
}

/**
 * Parses JSONL events emitted by `opencode run --format json`.
 * Event shapes vary between OpenCode releases; the parser accepts both the
 * flat (`{ type, sessionID, part }`) and `properties`-wrapped envelopes.
 * Valid JSON envelopes are never echoed into the chat transcript.
 */
export function handleOpenCodeStreamLine(
  line: string,
  state: OpenCodeStreamState,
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

  const props = asRecord(obj.properties) ?? obj;
  const type = String(obj.type ?? props.type ?? '');
  const part = asRecord(obj.part) ?? asRecord(props.part);

  const sessionId =
    (typeof obj.sessionID === 'string' && obj.sessionID) ||
    (typeof obj.session_id === 'string' && obj.session_id) ||
    (typeof props.sessionID === 'string' && props.sessionID) ||
    (typeof part?.sessionID === 'string' && part.sessionID) ||
    '';
  if (sessionId && !state.sessionId) {
    state.sessionId = sessionId;
    onChunk({ type: 'session_id', sessionId });
  }

  if (type === 'error' || obj.error || props.error) {
    const err = obj.error ?? props.error ?? part?.error;
    const msg =
      extractErrorText(err) ||
      extractErrorText(asRecord(err)?.data) ||
      extractErrorText(obj.message) ||
      'OpenCode reported an error.';
    state.sawError = true;
    state.lastError = msg;
    onChunk({ type: 'error', error: msg });
    return;
  }

  if (type === 'text') {
    const text =
      (typeof part?.text === 'string' && part.text) ||
      (typeof props.text === 'string' && props.text) ||
      (typeof obj.text === 'string' && obj.text) ||
      '';
    if (text) {
      state.sawText = true;
      onChunk({ type: 'text', delta: text });
    }
    return;
  }

  if (type === 'reasoning' || type === 'thinking') {
    const text =
      (typeof part?.text === 'string' && part.text) ||
      (typeof props.text === 'string' && props.text) ||
      '';
    if (text) onChunk({ type: 'thinking', delta: text });
    return;
  }

  if (type === 'tool_use' || type === 'tool_call' || type === 'tool') {
    const name =
      (typeof part?.tool === 'string' && part.tool) ||
      (typeof part?.name === 'string' && part.name) ||
      (typeof props.tool === 'string' && props.tool) ||
      (typeof obj.tool === 'string' && obj.tool) ||
      'tool';
    const toolState = asRecord(part?.state);
    const status = typeof toolState?.status === 'string' ? toolState.status : '';
    const input = asRecord(toolState?.input);
    if (name === 'todowrite') {
      const tasks = tasksFromOpenCodeTodos(input);
      if (tasks) {
        onChunk({ type: 'tasks', tasks });
        onChunk({
          type: 'activity',
          activity: {
            id: (typeof part?.callID === 'string' && part.callID) || undefined,
            kind: 'task',
            label: 'Updated task list',
            status: 'done',
          },
        });
        onChunk({
          type: 'thinking',
          delta: `[Tasks] ${countCompletedTasks(tasks)}/${tasks.length} done\n`,
        });
        return;
      }
    }
    const errText =
      extractErrorText(toolState?.error) ||
      extractErrorText(input?.error) ||
      extractErrorText(part?.error);
    const toolId =
      (typeof part?.callID === 'string' && part.callID) ||
      (typeof part?.id === 'string' && part.id) ||
      (typeof part?.tool === 'string' && part.tool) ||
      undefined;
    const classified = classifyToolActivity(name, input);
    const isWebTool =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    onChunk({
      type: 'activity',
      activity: {
        id: toolId,
        kind: isWebTool ? classified.kind : 'tool',
        label: isWebTool ? classified.label : name,
        detail: errText
          ? errText.slice(0, 140)
          : isWebTool
            ? classified.detail
            : input
              ? JSON.stringify(input).slice(0, 140)
              : undefined,
        status: errText || status === 'error'
          ? 'error'
          : status === 'completed' || status === 'done' || status === 'success'
            ? 'done'
            : 'running',
      },
    });
    const statusSuffix = status ? ` (${status})` : '';
    const lines = [`[Tool] ${name}${statusSuffix}`];
    if (errText) {
      lines.push(`error: ${errText.slice(0, 800)}`);
    } else if (status === 'error' && toolState?.error) {
      lines.push(`error: ${String(toolState.error).slice(0, 800)}`);
    }
    onChunk({ type: 'thinking', delta: `${lines.join('\n')}\n` });
    return;
  }

  if (type === 'step_finish') {
    const tokens = (part?.tokens ?? props.tokens ?? obj.tokens) as
      | OpenCodeTokens
      | undefined;
    const cost = part?.cost ?? props.cost ?? obj.cost;
    if (typeof cost === 'number') state.lastStepCost = cost;
    if (tokens && typeof tokens === 'object') {
      const input = tokens.input;
      const output = tokens.output;
      if (input !== undefined || output !== undefined) {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: input,
            outputTokens: output,
            cachedTokens: tokens.cache?.read,
            totalTokens:
              (input ?? 0) + (output ?? 0) > 0
                ? (input ?? 0) + (output ?? 0)
                : undefined,
          },
        });
      }
    }
    const reason = part?.reason ?? props.reason;
    if (typeof reason === 'string' && reason && reason !== 'stop') {
      onChunk({
        type: 'thinking',
        delta: `[OpenCode] Step finished: ${reason}\n`,
      });
    }
    return;
  }

  if (type === 'step_start') {
    return;
  }

  // Unknown valid JSON envelopes are ignored so raw JSON never leaks into chat.
  return;
}

export interface OpenCodeFamilyProviderOptions {
  id: AgentProvider['id'];
  displayName: string;
  shortName: string;
  cliKey: CliToolKey;
  sessionPrefix: string;
}

/**
 * Builds an adapter for OpenCode and its forks (Kilo Code CLI). They share the
 * `run --format json` event stream, session flags and model catalog format.
 */
export function createOpenCodeFamilyProvider(
  options: OpenCodeFamilyProviderOptions,
): AgentProvider {
  return {
    id: options.id,
    displayName: options.displayName,
    shortName: options.shortName,
    capabilities: {
      streaming: true,
      nativeThinking: true,
      supportsCustomBaseUrl: false,
      transport: 'cli',
      cliToolKey: options.cliKey,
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
      const sessionId = modelConfig.sessionId ?? createId(options.sessionPrefix);
      const state = createOpenCodeStreamState();
      let lineBuffer = '';
      const guard = createChunkErrorGuard(onChunk);

      const processLine = (line: string) => {
        handleOpenCodeStreamLine(line, state, guard.emit);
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
        cliKey: options.cliKey,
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
}

export const opencodeCliProvider: AgentProvider = createOpenCodeFamilyProvider({
  id: 'opencode-cli',
  displayName: 'OpenCode',
  shortName: 'OpenCode CLI',
  cliKey: 'opencode',
  sessionPrefix: 'cli-opencode',
});
