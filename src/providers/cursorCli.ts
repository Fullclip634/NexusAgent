import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard } from './streamErrors';
import { classifyToolActivity } from './toolActivity';
import type { ActivityKind } from '../types';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

/**
 * State for one `cursor-agent --print --output-format stream-json` run.
 *
 * `partial` is true when the invocation includes `--stream-partial-output`
 * (character-level deltas). With it, the CLI emits three kinds of assistant
 * events and only one of them carries new text (see the Cursor CLI
 * output-format reference):
 *   - timestamp_ms present, no model_call_id  → streaming delta (use it)
 *   - timestamp_ms present + model_call_id    → buffered flush before a tool call (duplicate)
 *   - no timestamp_ms                         → final flush at end of turn (duplicate)
 * Without the flag, every assistant event is one complete message segment and
 * the terminal `result.result` repeats all of it, so the result text is only
 * used when nothing was streamed.
 */
export interface CursorStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  lastError?: string;
  partial: boolean;
  /** True once any assistant text was delivered to the UI. */
  emittedText: boolean;
  /** Last character streamed as assistant text (to separate segments). */
  lastTextChar?: string;
}

export function createCursorStreamState(partial = true): CursorStreamState {
  return { sawText: false, sawError: false, partial, emittedText: false };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Maps a Cursor tool-call payload key (`readToolCall`, `shellToolCall`, …) to
 * the built-in tool name used for activity classification, plus a readable
 * fallback label.
 */
function cursorToolName(payloadKey: string, payload: Record<string, any>): {
  name: string;
  label: string;
} {
  // "Other tools" use `tool_call.function = { name, arguments }`: the function
  // object is the payload itself, so its own name wins over the key.
  const fnName =
    payloadKey === 'function' && typeof payload.name === 'string' ? payload.name.trim() : '';
  if (fnName) return { name: fnName, label: fnName };
  const fn = asRecord(payload.function);
  if (typeof fn?.name === 'string' && fn.name.trim()) {
    return { name: fn.name.trim(), label: fn.name.trim() };
  }
  switch (payloadKey) {
    case 'readToolCall':
      return { name: 'read_file', label: 'Read file' };
    case 'writeToolCall':
      return { name: 'write_file', label: 'Write file' };
    case 'editToolCall':
      return { name: 'apply_patch', label: 'Edit file' };
    case 'deleteToolCall':
      return { name: 'delete_file', label: 'Delete file' };
    case 'shellToolCall':
    case 'terminalToolCall':
      return { name: 'run_command', label: 'Run command' };
    case 'grepToolCall':
      return { name: 'search_files', label: 'Search files' };
    case 'lsToolCall':
    case 'listToolCall':
      return { name: 'list_files', label: 'List files' };
    case 'webSearchToolCall':
      return { name: 'web_search', label: 'Search the web' };
    case 'webFetchToolCall':
      return { name: 'web_fetch', label: 'Read a web page' };
    case 'taskToolCall':
    case 'subagentToolCall':
      return { name: 'Agent', label: 'Subagent' };
    case 'updateTodosToolCall':
      return { name: 'update_tasks', label: 'Update tasks' };
    default: {
      const cleaned = payloadKey.replace(/ToolCall$/, '').replace(/Tool$/, '');
      const label = cleaned
        ? `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)} tool`
        : 'Tool';
      return { name: payloadKey || 'tool', label };
    }
  }
}

/** Activity kind for a Cursor tool, mirroring the other CLI activity heuristics. */
function cursorActivityKind(toolName: string): ActivityKind {
  const n = toolName.toLowerCase();
  if (n === 'run_command' || n.includes('shell') || n.includes('terminal') || n.includes('command')) {
    return 'command';
  }
  if (n === 'search_files' || n.includes('grep') || n.includes('search')) return 'search';
  if (
    n === 'read_file' ||
    n === 'write_file' ||
    n === 'apply_patch' ||
    n === 'delete_file' ||
    n === 'list_files' ||
    n.includes('file')
  ) {
    return 'file';
  }
  return 'tool';
}

function toolDetail(args: Record<string, any> | undefined): string | undefined {
  if (!args) return undefined;
  for (const key of ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'description']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.slice(0, 180);
  }
  try {
    const text = JSON.stringify(args);
    return text && text !== '{}' ? text.slice(0, 180) : undefined;
  } catch {
    return undefined;
  }
}

/** True when the completed tool payload reports failure instead of `success`. */
function toolCompletedWithError(payload: Record<string, any>): boolean {
  const result = asRecord(payload.result);
  if (!result) return false;
  if (result.success !== undefined) return false;
  return Boolean(result.error ?? result.rejected ?? result.failure ?? result.failed);
}

function emitCursorUsage(payload: Record<string, any>, onChunk: (chunk: StreamChunk) => void) {
  const usage = asRecord(payload.usage);
  if (!usage) return;
  const input = asNumber(usage.input_tokens ?? usage.inputTokens);
  const output = asNumber(usage.output_tokens ?? usage.outputTokens);
  const cached = asNumber(usage.cache_read_input_tokens ?? usage.cachedTokens);
  if (input === undefined && output === undefined && cached === undefined) return;
  onChunk({
    type: 'usage',
    usage: {
      inputTokens: input,
      outputTokens: output,
      cachedTokens: cached,
      contextTokens: input !== undefined ? input + (cached ?? 0) : undefined,
      totalTokens: (input ?? 0) + (output ?? 0) || undefined,
    },
  });
}

/**
 * Parses one line of `cursor-agent -p --output-format stream-json` output.
 * Handles the documented events: `system` (init), `user`, `assistant` (text
 * deltas or complete messages), `tool_call` (started/completed) and `result`.
 * Non-JSON stdout (plain-text fallback) passes through as assistant text.
 */
export function handleCursorStreamLine(
  line: string,
  state: CursorStreamState,
  onChunk: (chunk: StreamChunk) => void,
  source: 'stdout' | 'stderr' = 'stdout',
) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (!trimmed.startsWith('{')) {
    if (source === 'stderr') {
      onChunk({ type: 'thinking', delta: `${line}\n` });
    } else {
      state.sawText = true;
      state.emittedText = true;
      state.lastTextChar = '\n';
      onChunk({ type: 'text', delta: `${line}\n` });
    }
    return;
  }

  let obj: Record<string, any>;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const record = asRecord(parsed);
    if (!record) throw new Error('not an object');
    obj = record;
  } catch {
    if (source === 'stderr') {
      onChunk({ type: 'thinking', delta: `${line}\n` });
      return;
    }
    state.sawText = true;
    state.emittedText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  const type = typeof obj.type === 'string' ? obj.type : '';

  const setSession = (raw: unknown) => {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id && id !== state.sessionId) {
      state.sessionId = id;
      onChunk({ type: 'session_id', sessionId: id });
    }
  };

  if (type === 'system') {
    setSession(obj.session_id);
    return;
  }

  if (type === 'user') {
    return;
  }

  if (type === 'assistant') {
    setSession(obj.session_id);
    const message = asRecord(obj.message);
    const blocks = Array.isArray(message?.content) ? message.content : [];
    let text = '';
    for (const block of blocks) {
      const b = asRecord(block);
      if (b && b.type === 'text' && typeof b.text === 'string') text += b.text;
    }
    if (!text) return;
    const hasTimestamp = typeof obj.timestamp_ms === 'number';
    const hasModelCallId = typeof obj.model_call_id === 'string' && obj.model_call_id.length > 0;
    if (state.partial) {
      // Documented partial-output rules: only the timestamped, model-call-less
      // event contains new text; the other two are duplicate flushes.
      if (!hasTimestamp || hasModelCallId) return;
      state.sawText = true;
      state.emittedText = true;
      state.lastTextChar = text.slice(-1);
      onChunk({ type: 'text', delta: text });
      return;
    }
    // Non-partial stream: one assistant event per complete message segment.
    let delta = text;
    if (state.emittedText && state.lastTextChar && !/^\s/.test(text) && state.lastTextChar !== '\n') {
      delta = `\n\n${text}`;
    }
    state.sawText = true;
    state.emittedText = true;
    state.lastTextChar = delta.slice(-1);
    onChunk({ type: 'text', delta });
    return;
  }

  if (type === 'tool_call') {
    setSession(obj.session_id);
    const callId = typeof obj.call_id === 'string' ? obj.call_id : undefined;
    const toolCall = asRecord(obj.tool_call);
    const payloadKey = toolCall ? Object.keys(toolCall)[0] ?? '' : '';
    const payload = asRecord(payloadKey ? toolCall?.[payloadKey] : undefined);
    const { name, label } = cursorToolName(payloadKey, payload ?? {});
    let args = asRecord(payload?.args);
    if (!args && typeof payload?.arguments === 'string') {
      // `function.arguments` is a JSON-encoded string.
      try {
        args = asRecord(JSON.parse(payload.arguments));
      } catch {
        args = undefined;
      }
    }
    const detail = toolDetail(args);
    const classified = classifyToolActivity(name, args);
    const isWeb =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    // Web/subagent tools keep the shared classification; everything else uses
    // the Cursor-specific command/file/search heuristics.
    const kind: ActivityKind =
      classified.kind === 'tool' ? cursorActivityKind(name) : classified.kind;
    const started = obj.subtype === 'started';
    const failed = !started && toolCompletedWithError(payload ?? {});
    onChunk({
      type: 'activity',
      activity: {
        id: callId,
        kind,
        label: isWeb ? classified.label : label,
        detail: isWeb ? classified.detail : detail,
        status: started ? 'running' : failed ? 'error' : 'done',
      },
    });
    return;
  }

  if (type === 'result') {
    setSession(obj.session_id);
    emitCursorUsage(obj, onChunk);
    const isError = obj.is_error === true || (typeof obj.subtype === 'string' && obj.subtype !== 'success');
    if (isError) {
      const resultText = typeof obj.result === 'string' ? obj.result.trim() : '';
      const message = resultText
        ? resultText.slice(0, 600)
        : state.lastError || 'Cursor CLI reported an error.';
      state.sawError = true;
      state.lastError = message;
      onChunk({ type: 'error', error: message });
      return;
    }
    const resultText = typeof obj.result === 'string' ? obj.result : '';
    if (resultText.trim() && !state.emittedText) {
      // Nothing was streamed (for example after a fallback to plain output or
      // a build that ignores --stream-partial-output): use the final text.
      state.sawText = true;
      state.emittedText = true;
      onChunk({ type: 'text', delta: resultText });
    }
    return;
  }

  if (type === 'error') {
    const message =
      typeof obj.message === 'string' && obj.message.trim()
        ? obj.message.trim()
        : 'Cursor CLI reported an error.';
    state.lastError = message;
    onChunk({ type: 'thinking', delta: `[Cursor] ${message}\n` });
  }
}

export const cursorCliProvider: AgentProvider = {
  id: 'cursor-cli',
  displayName: 'Cursor',
  shortName: 'Cursor CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'cursor',
  },

  async sendMessage(
    messages: ProviderMessage[],
    modelConfig: ModelConfig,
    workspaceContext: WorkspaceContext,
    onChunk: (chunk: StreamChunk) => void,
  ) {
    const prompt = buildCliPrompt(
      messages,
      workspaceContext,
      modelConfig.systemPrompt,
      { isResume: Boolean(modelConfig.cliSessionId?.trim()) },
    );
    const sessionId = modelConfig.sessionId ?? createId('cli-cursor');
    const state = createCursorStreamState(true);
    let lineBuffer = '';
    let errBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processLine = (line: string, source: 'stdout' | 'stderr') =>
      handleCursorStreamLine(line, state, guard.emit, source);

    const flushLineBuffer = () => {
      if (lineBuffer.trim()) {
        const trailing = lineBuffer;
        lineBuffer = '';
        processLine(trailing, 'stdout');
      } else {
        lineBuffer = '';
      }
      if (errBuffer.trim()) {
        const trailingErr = errBuffer;
        errBuffer = '';
        processLine(trailingErr, 'stderr');
      } else {
        errBuffer = '';
      }
    };

    const result = await executeCliStream({
      cliKey: 'cursor',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      permissionMode: modelConfig.permissionMode,
      approvalBridge: modelConfig.approvalBridge,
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
        for (const l of lines) processLine(l, 'stdout');
      },
      onStderr: (chunk) => {
        errBuffer += chunk;
        const lines = errBuffer.split(/\r?\n/);
        errBuffer = lines.pop() ?? '';
        for (const l of lines) processLine(l, 'stderr');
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
