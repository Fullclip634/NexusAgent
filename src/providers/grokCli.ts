import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard, extractErrorText } from './streamErrors';
import { classifyToolActivity } from './toolActivity';
import type { ActivityKind, TokenUsageInfo } from '../types';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

/**
 * State for one Grok Build CLI (`grok`) headless run.
 *
 * `grok -p … --output-format streaming-json` writes newline-delimited events:
 * `available_commands`, `thought`, `text`, `tool_call`, `tool_call_update`,
 * `usage` (one per model response), `end` (session id, stop reason) and
 * `error`. With `--output-format json` it writes a single object at the end
 * (`text`, `stopReason`, `sessionId`, `requestId`, `usage`, …), which the same
 * parser accepts when no event `type` is present.
 */
export interface GrokStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  lastError?: string;
  /** True once any assistant text was delivered. */
  emittedText: boolean;
  lastTextChar?: string;
  /** Sum of per-response usage lines so multi-turn runs are not undercounted. */
  usage?: TokenUsageInfo;
  /** Activity kind per open tool call, reused by `tool_call_update` events. */
  toolKinds?: Record<string, ActivityKind>;
}

export function createGrokStreamState(): GrokStreamState {
  return { sawText: false, sawError: false, emittedText: false };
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

function grokActivityKind(toolName: string): ActivityKind {
  const n = toolName.toLowerCase();
  if (n === 'run_terminal_cmd' || n === 'bash' || n.includes('shell') || n.includes('terminal')) {
    return 'command';
  }
  if (n === 'grep' || n === 'glob' || n.includes('search_files')) return 'search';
  if (
    n === 'read_file' ||
    n === 'write' ||
    n === 'search_replace' ||
    n === 'list_dir' ||
    n === 'list_files' ||
    n.includes('file') ||
    n.includes('edit')
  ) {
    return 'file';
  }
  return 'tool';
}

function grokToolDetail(rawInput: unknown): string | undefined {
  const input = asRecord(rawInput);
  if (!input) return undefined;
  for (const key of [
    'command',
    'cmd',
    'target_file',
    'path',
    'file_path',
    'pattern',
    'query',
    'url',
    'description',
  ]) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.slice(0, 180);
  }
  try {
    const text = JSON.stringify(input);
    return text && text !== '{}' ? text.slice(0, 180) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Folds one `usage` line (`input_tokens`, `output_tokens`, cache buckets,
 * `reasoning_tokens`) into the run total. Grok reports usage per model
 * response; `contextTokens` keeps the latest response's total input context.
 */
function accumulateGrokUsage(
  state: GrokStreamState,
  raw: unknown,
  onChunk: (chunk: StreamChunk) => void,
) {
  const usage = asRecord(raw);
  if (!usage) return;
  const input = asNumber(usage.input_tokens ?? usage.inputTokens);
  const output = asNumber(usage.output_tokens ?? usage.outputTokens);
  const cacheRead = asNumber(usage.cache_read_input_tokens) ?? 0;
  const cacheCreate = asNumber(usage.cache_creation_input_tokens) ?? 0;
  const reasoning = asNumber(usage.reasoning_tokens) ?? 0;
  if (input === undefined && output === undefined && cacheRead === 0 && cacheCreate === 0) return;
  const cached = cacheRead + cacheCreate;
  const prev = state.usage;
  const next: TokenUsageInfo = {
    inputTokens: (prev?.inputTokens ?? 0) + (input ?? 0),
    outputTokens: (prev?.outputTokens ?? 0) + (output ?? 0) + reasoning,
    cachedTokens: (prev?.cachedTokens ?? 0) + cached || undefined,
    // The latest response's input + cache is the live context size.
    contextTokens:
      input !== undefined ? input + cached : prev?.contextTokens,
  };
  next.totalTokens =
    (next.inputTokens ?? 0) + (next.outputTokens ?? 0) > 0
      ? (next.inputTokens ?? 0) + (next.outputTokens ?? 0)
      : undefined;
  state.usage = next;
  onChunk({ type: 'usage', usage: next });
}

/** Normalises Grok's stop reasons (`EndTurn`, `end_turn`, …) for comparison. */
function isGrokStopError(stopReason: unknown): boolean {
  const reason = typeof stopReason === 'string' ? stopReason.toLowerCase() : '';
  if (!reason) return false;
  return (
    reason.includes('error') ||
    reason.includes('cancel') ||
    reason.includes('interrupt') ||
    reason.includes('abort')
  );
}

/**
 * Parses one line of `grok` headless output (`streaming-json`, `json` or
 * plain text). Unknown JSON envelopes are ignored so raw JSON never leaks into
 * the chat; non-JSON stdout is treated as plain-text assistant output.
 */
export function handleGrokStreamLine(
  line: string,
  state: GrokStreamState,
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

  const setSession = (raw: unknown) => {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id && id !== state.sessionId) {
      state.sessionId = id;
      onChunk({ type: 'session_id', sessionId: id });
    }
  };

  const type = typeof obj.type === 'string' ? obj.type : '';

  // `--output-format json`: one plain result object without an event type.
  if (!type) {
    setSession(obj.sessionId ?? obj.session_id);
    if (obj.usage) accumulateGrokUsage(state, obj.usage, onChunk);
    const errorText = extractErrorText(obj.error);
    if (errorText) {
      state.sawError = true;
      state.lastError = errorText;
      onChunk({ type: 'error', error: errorText });
      return;
    }
    const text = typeof obj.text === 'string' ? obj.text : '';
    if (text) {
      state.sawText = true;
      state.emittedText = true;
      onChunk({ type: 'text', delta: text });
    }
    if (isGrokStopError(obj.stopReason)) {
      state.lastError = `Grok stopped: ${String(obj.stopReason)}`;
    }
    return;
  }

  if (type === 'available_commands') {
    return;
  }

  if (type === 'thought') {
    const thought = typeof obj.data === 'string' ? obj.data : typeof obj.text === 'string' ? obj.text : '';
    if (thought) onChunk({ type: 'thinking', delta: thought });
    return;
  }

  if (type === 'text') {
    const text = typeof obj.data === 'string' ? obj.data : typeof obj.text === 'string' ? obj.text : '';
    if (!text) return;
    state.sawText = true;
    state.emittedText = true;
    state.lastTextChar = text.slice(-1);
    onChunk({ type: 'text', delta: text });
    return;
  }

  if (type === 'tool_call') {
    const toolName =
      (typeof obj.toolName === 'string' && obj.toolName.trim()) ||
      (typeof obj.title === 'string' && obj.title.trim()) ||
      'tool';
    const args = asRecord(obj.rawInput) ?? asRecord(obj.input) ?? asRecord(obj.arguments);
    const classified = classifyToolActivity(toolName, args);
    const isWeb =
      classified.label === 'Searching the web' || classified.label === 'Reading page';
    const kind: ActivityKind =
      classified.kind === 'tool' ? grokActivityKind(toolName) : classified.kind;
    const callId = typeof obj.toolCallId === 'string' ? obj.toolCallId : undefined;
    if (callId) {
      state.toolKinds = { ...(state.toolKinds ?? {}), [callId]: kind };
    }
    onChunk({
      type: 'activity',
      activity: {
        id: callId,
        kind,
        label: isWeb
          ? classified.label
          : typeof obj.title === 'string' && obj.title.trim()
            ? obj.title.trim().slice(0, 80)
            : toolName,
        detail: isWeb ? classified.detail : grokToolDetail(args) ?? (typeof obj.kind === 'string' ? obj.kind : undefined),
        status: 'running',
      },
    });
    return;
  }

  if (type === 'tool_call_update') {
    const status = typeof obj.status === 'string' ? obj.status.toLowerCase() : '';
    const failed = status === 'failed' || status === 'error';
    const done = status === 'completed' || status === 'complete' || failed;
    // Only replace the row's detail when the update carries readable text;
    // structured outputs (for example `{ lines: 42 }`) would hide the path or
    // command shown while the call was running.
    const output = asRecord(obj.rawOutput ?? obj.output) ?? asRecord(obj);
    let detail: string | undefined;
    for (const key of ['text', 'content', 'output', 'error', 'message']) {
      const value = output?.[key];
      if (typeof value === 'string' && value.trim()) {
        detail = value.trim().slice(0, 180);
        break;
      }
    }
    const callId = typeof obj.toolCallId === 'string' ? obj.toolCallId : undefined;
    onChunk({
      type: 'activity',
      activity: {
        id: callId,
        kind: (callId && state.toolKinds?.[callId]) || 'tool',
        detail,
        status: done ? (failed ? 'error' : 'done') : 'running',
      },
    });
    return;
  }

  if (type === 'usage') {
    accumulateGrokUsage(state, obj.usage, onChunk);
    return;
  }

  if (type === 'end') {
    setSession(obj.sessionId ?? obj.session_id);
    const endUsage = asRecord(obj.usage);
    // The terminal usage block repeats the turn total; only use it when no
    // per-response usage line was seen (older builds).
    if (!state.usage && endUsage) accumulateGrokUsage(state, endUsage, onChunk);
    if (isGrokStopError(obj.stopReason)) {
      state.lastError = `Grok stopped: ${String(obj.stopReason)}`;
    }
    return;
  }

  if (type === 'error') {
    const message =
      extractErrorText(obj.error) ||
      (typeof obj.message === 'string' && obj.message.trim()) ||
      'Grok reported an error.';
    state.sawError = true;
    state.lastError = message;
    onChunk({ type: 'error', error: message });
  }
}

export const grokCliProvider: AgentProvider = {
  id: 'grok-cli',
  displayName: 'Grok',
  shortName: 'Grok Build CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'grok',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-grok');
    const state = createGrokStreamState();
    let lineBuffer = '';
    let errBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processLine = (line: string, source: 'stdout' | 'stderr') =>
      handleGrokStreamLine(line, state, guard.emit, source);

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
      cliKey: 'grok',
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
