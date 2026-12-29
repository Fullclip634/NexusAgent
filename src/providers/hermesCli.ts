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

export interface HermesStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  streamedText: boolean;
  streamedTextLength: number;
  lastError?: string;
  /** Undefined until the first non-empty line tells JSONL from plain `-Q` output. */
  jsonMode?: boolean;
}

export function createHermesStreamState(): HermesStreamState {
  return {
    sawText: false,
    sawError: false,
    streamedText: false,
    streamedTextLength: 0,
  };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
}

function applyHermesSessionId(
  state: HermesStreamState,
  raw: unknown,
  onChunk: (chunk: StreamChunk) => void,
) {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (id && id !== state.sessionId) {
    state.sessionId = id;
    onChunk({ type: 'session_id', sessionId: id });
  }
}

/**
 * Parses `hermes chat -q … --format stream-json` (system/init → text deltas /
 * tool_use / tool_result → terminal result) and falls back to plain `-Q`
 * output on builds without `--format` (Hermes 0.19 prints the final answer or
 * `HTTP 401: …` to stdout and `session_id: …` to stderr).
 */
export function handleHermesStreamLine(
  line: string,
  state: HermesStreamState,
  onChunk: (chunk: StreamChunk) => void,
) {
  const trimmed = line.trim();
  if (state.jsonMode === undefined) {
    if (!trimmed) return;
    state.jsonMode = trimmed.startsWith('{');
  }

  if (!state.jsonMode) {
    if (!trimmed) {
      onChunk({ type: 'text', delta: '\n' });
      return;
    }
    if (trimmed.startsWith('session_id:')) {
      applyHermesSessionId(state, trimmed.slice('session_id:'.length), onChunk);
      return;
    }
    if (trimmed.startsWith('⚠')) {
      onChunk({ type: 'thinking', delta: `${trimmed}\n` });
      return;
    }
    if (/^(HTTP \d{3}\b|Error:|Traceback \(most recent call last\))/i.test(trimmed)) {
      state.sawError = true;
      state.lastError = trimmed;
      onChunk({ type: 'error', error: trimmed });
      return;
    }
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  if (!trimmed) return;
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

  if (type === 'system') {
    if (typeof obj.session_id === 'string') {
      applyHermesSessionId(state, obj.session_id, onChunk);
    }
    return;
  }

  if (type === 'text') {
    const text = typeof obj.text === 'string' ? obj.text : '';
    if (text) {
      state.sawText = true;
      state.streamedText = true;
      state.streamedTextLength += text.length;
      onChunk({ type: 'text', delta: text });
    }
    return;
  }

  if (type === 'tool_use') {
    const name = typeof obj.name === 'string' && obj.name ? obj.name : 'tool';
    const input = asRecord(obj.input);
    const classified = classifyToolActivity(name, input);
    const isWebTool =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    onChunk({
      type: 'activity',
      activity: {
        id: typeof obj.tool_call_id === 'string' ? obj.tool_call_id : undefined,
        kind: isWebTool ? classified.kind : 'tool',
        label: isWebTool ? classified.label : name,
        detail: isWebTool
          ? classified.detail
          : input
            ? JSON.stringify(input).slice(0, 140)
            : undefined,
        status: 'running',
      },
    });
    onChunk({ type: 'thinking', delta: `[Tool] ${name}\n` });
    return;
  }

  if (type === 'tool_result') {
    const name = typeof obj.name === 'string' && obj.name ? obj.name : 'tool';
    const isError = Boolean(obj.is_error);
    const output = typeof obj.output === 'string' ? obj.output : '';
    const classified = classifyToolActivity(name, obj.input);
    const isWebTool =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    onChunk({
      type: 'activity',
      activity: {
        id: typeof obj.tool_call_id === 'string' ? obj.tool_call_id : undefined,
        kind: isWebTool ? classified.kind : 'tool',
        label: isWebTool ? classified.label : name,
        detail: isWebTool
          ? classified.detail
          : output
            ? output.slice(0, 140)
            : undefined,
        status: isError ? 'error' : 'done',
      },
    });
    const lines = [`[Tool] ${name} (${isError ? 'error' : 'done'})`];
    if (isError && output) lines.push(`error: ${output.slice(0, 800)}`);
    onChunk({ type: 'thinking', delta: `${lines.join('\n')}\n` });
    return;
  }

  if (type === 'result') {
    if (typeof obj.session_id === 'string') {
      applyHermesSessionId(state, obj.session_id, onChunk);
    }
    const tokens = asRecord(obj.tokens);
    if (tokens) {
      const input = typeof tokens.input === 'number' ? tokens.input : undefined;
      const output = typeof tokens.output === 'number' ? tokens.output : undefined;
      const cached = typeof tokens.cache_read === 'number' ? tokens.cache_read : undefined;
      const total = typeof tokens.total === 'number' ? tokens.total : undefined;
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
    const text = typeof obj.text === 'string' ? obj.text : '';
    const error = extractErrorText(obj.error);
    if (error) {
      state.sawError = true;
      state.lastError = error;
      onChunk({ type: 'error', error });
      return;
    }
    const exitCode = typeof obj.exit_code === 'number' ? obj.exit_code : 0;
    if (exitCode !== 0) {
      const message =
        (text.trim() && !state.streamedText ? text.trim() : '') ||
        `Hermes stopped with exit code ${exitCode}.`;
      state.sawError = true;
      state.lastError = message;
      onChunk({ type: 'error', error: message });
      return;
    }
    if (text) {
      if (obj.replay_gap === true) {
        // Text deltas stopped early; emit only the tail we have not shown yet.
        const missing = text.slice(Math.min(state.streamedTextLength, text.length));
        if (missing) {
          state.sawText = true;
          state.streamedText = true;
          state.streamedTextLength = text.length;
          onChunk({ type: 'text', delta: missing });
        }
      } else if (!state.streamedText) {
        state.sawText = true;
        onChunk({ type: 'text', delta: text });
      }
    }
    return;
  }

  // Unknown valid JSON envelopes are ignored so raw JSON never leaks into chat.
}

export const hermesCliProvider: AgentProvider = {
  id: 'hermes-cli',
  displayName: 'Hermes Agent',
  shortName: 'Hermes Agent CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'hermes',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-hermes');
    const state = createHermesStreamState();
    let lineBuffer = '';
    let errBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processLine = (line: string) => {
      handleHermesStreamLine(line, state, guard.emit);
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

    const processStderrLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('session_id:')) {
        applyHermesSessionId(state, trimmed.slice('session_id:'.length), guard.emit);
        return;
      }
      guard.emit({ type: 'thinking', delta: `${trimmed}\n` });
    };

    const result = await executeCliStream({
      cliKey: 'hermes',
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
        errBuffer += chunk;
        const lines = errBuffer.split(/\r?\n/);
        errBuffer = lines.pop() ?? '';
        for (const l of lines) processStderrLine(l);
      },
      onInfo: (chunk) => {
        guard.emit({ type: 'thinking', delta: chunk });
      },
      onChunk: guard.emit,
    });

    flushLineBuffer();
    if (errBuffer.trim()) {
      processStderrLine(errBuffer);
      errBuffer = '';
    }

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
