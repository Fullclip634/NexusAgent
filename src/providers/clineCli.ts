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

export interface ClineStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  /** Accumulated text per content stream key to avoid duplicating cumulative updates. */
  streams: Record<string, string>;
  /** Last fatal error message, used by the CLI bridge for exit-code reporting. */
  lastError?: string;
}

export function createClineStreamState(): ClineStreamState {
  return { sawText: false, sawError: false, streams: {} };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
}

function emitFatalOnce(
  state: ClineStreamState,
  message: string,
  onChunk: (chunk: StreamChunk) => void,
) {
  if (state.sawError) return;
  state.sawError = true;
  state.lastError = message;
  onChunk({ type: 'error', error: message });
}

/** Formats tool output values (string, object with result/error/output, or array blocks). */
function formatToolOutput(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(formatToolOutput).filter(Boolean).join('\n');
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of ['result', 'output', 'error']) {
      if (rec[key] !== undefined) {
        const text = formatToolOutput(rec[key]);
        if (text) parts.push(key === 'error' ? `error: ${text}` : text);
      }
    }
    if (parts.length > 0) return parts.join('\n');
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function emitUsageFrom(
  usage: Record<string, any> | undefined,
  onChunk: (chunk: StreamChunk) => void,
) {
  if (!usage) return;
  const input =
    typeof usage.inputTokens === 'number'
      ? usage.inputTokens
      : typeof usage.input_tokens === 'number'
        ? usage.input_tokens
        : typeof usage.promptTokens === 'number'
          ? usage.promptTokens
          : undefined;
  const output =
    typeof usage.outputTokens === 'number'
      ? usage.outputTokens
      : typeof usage.output_tokens === 'number'
        ? usage.output_tokens
        : typeof usage.completionTokens === 'number'
          ? usage.completionTokens
          : undefined;
  const cached =
    typeof usage.cacheReadTokens === 'number'
      ? usage.cacheReadTokens
      : typeof usage.cachedTokens === 'number'
        ? usage.cachedTokens
        : typeof usage.cache_read_input_tokens === 'number'
          ? usage.cache_read_input_tokens
          : undefined;
  if (input !== undefined || output !== undefined || cached !== undefined) {
    onChunk({
      type: 'usage',
      usage: {
        inputTokens: input,
        outputTokens: output,
        cachedTokens: cached,
        totalTokens:
          (input ?? 0) + (output ?? 0) > 0 ? (input ?? 0) + (output ?? 0) : undefined,
      },
    });
  }
}

/**
 * Emits the not-yet-seen suffix of a possibly-cumulative content update so
 * both delta-based and snapshot-based Cline event payloads stream cleanly.
 */
function emitIncremental(
  state: ClineStreamState,
  key: string,
  text: string,
): string {
  if (!text) return '';
  const prev = state.streams[key] ?? '';
  if (text === prev) return '';
  if (text.startsWith(prev)) {
    state.streams[key] = text;
    return text.slice(prev.length);
  }
  if (prev.startsWith(text)) {
    // Ignore a shorter snapshot; keep the longer accumulated content.
    return '';
  }
  state.streams[key] = prev + text;
  return text;
}

/**
 * Parses NDJSON emitted by the Cline CLI (`cline --json`). Events are wrapped
 * as `{ ts, type: "agent_event", event: {...} }` plus top-level `run_start`,
 * `run_result`, `hook_event` and `error` records. JSON envelopes are never
 * echoed into the chat transcript; only non-JSON plain stdout lines (from
 * non-JSON fallback invocations) are surfaced as text.
 */
export function handleClineStreamLine(
  line: string,
  state: ClineStreamState,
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
      onChunk({ type: 'text', delta: `${line}\n` });
    }
    return;
  }

  let obj: Record<string, any>;
  try {
    obj = JSON.parse(trimmed) as Record<string, any>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('bad');
  } catch {
    if (source === 'stderr') {
      onChunk({ type: 'thinking', delta: `${line}\n` });
    } else {
      state.sawText = true;
      onChunk({ type: 'text', delta: `${line}\n` });
    }
    return;
  }

  const topType = String(obj.type ?? '');
  const event = asRecord(obj.event) ?? obj;

  // Cline headless `--id` resume forces the interactive TUI, so session ids
  // are never surfaced as resumable ids here.
  if (topType === 'hook_event') {
    return;
  }

  if (topType === 'error') {
    const msg =
      extractErrorText(obj.error) ||
      extractErrorText(obj.message) ||
      extractErrorText(event.error) ||
      extractErrorText(event.message) ||
      'Cline CLI reported an error.';
    emitFatalOnce(state, msg, onChunk);
    return;
  }

  if (topType === 'run_result') {
    emitUsageFrom(asRecord(event.usage) ?? asRecord(obj.usage), onChunk);
    const text =
      (typeof event.text === 'string' && event.text) ||
      (typeof obj.text === 'string' && obj.text) ||
      '';
    if (text && !state.sawText) {
      state.sawText = true;
      onChunk({ type: 'text', delta: text });
    }
    const finishReason = String(
      event.finishReason ?? event.finish_reason ?? obj.finishReason ?? '',
    );
    if (finishReason && finishReason !== 'completed') {
      const detail = extractErrorText(event.error) || extractErrorText(obj.error);
      emitFatalOnce(
        state,
        detail || `Cline run finished with reason "${finishReason}".`,
        onChunk,
      );
    }
    return;
  }

  if (topType === 'run_start' || topType === 'run_aborted') {
    return;
  }

  if (topType === 'agent_event' || event !== obj) {
    const eventType = String(event.type ?? '');
    const contentType = String(event.contentType ?? event.content_type ?? '');

    if (eventType === 'content_start') {
      const idx = String(event.contentIndex ?? event.index ?? contentType);
      state.streams[`${contentType}:${idx}`] = '';
      if (contentType === 'tool') {
        const name = event.toolName ?? event.name;
        if (typeof name === 'string' && name) {
          const classified = classifyToolActivity(name);
          onChunk({
            type: 'activity',
            activity: {
              id: `tool:${idx}`,
              kind: classified.kind,
              label: classified.label,
              detail: classified.detail,
              status: 'running',
            },
          });
          onChunk({ type: 'thinking', delta: `[Tool] ${name}\n` });
        }
      }
      return;
    }

    if (eventType === 'content_update' || eventType === 'content_end') {
      const idx = String(event.contentIndex ?? event.index ?? contentType);
      if (contentType === 'text') {
        const raw = typeof event.text === 'string' ? event.text : '';
        const delta = emitIncremental(state, `text:${idx}`, raw);
        if (delta) {
          state.sawText = true;
          onChunk({ type: 'text', delta });
        }
      } else if (contentType === 'reasoning') {
        const raw =
          (typeof event.reasoning === 'string' && event.reasoning) ||
          (typeof event.text === 'string' && event.text) ||
          '';
        const delta = emitIncremental(state, `reasoning:${idx}`, raw);
        if (delta) onChunk({ type: 'thinking', delta });
      } else if (contentType === 'tool') {
        const name = event.toolName ?? event.name;
        const toolLabel = typeof name === 'string' && name ? name : 'tool';
        const err = event.error;
        const errText = extractErrorText(err);
        const outputText = formatToolOutput(
          event.output !== undefined ? event.output : event.result,
        );
        let toolInput: unknown = event.input ?? event.arguments ?? event.args ?? event.parameters;
        if (typeof toolInput === 'string') {
          try {
            toolInput = JSON.parse(toolInput);
          } catch {
            toolInput = undefined;
          }
        }
        const classified = classifyToolActivity(toolLabel, toolInput);
        const isWebTool =
          classified.label === 'Searching the web' || classified.label === 'Reading page';
        onChunk({
          type: 'activity',
          activity: {
            id: `tool:${idx}`,
            kind: isWebTool ? classified.kind : 'tool',
            label: isWebTool ? classified.label : toolLabel,
            detail: errText
              ? errText.slice(0, 140)
              : isWebTool
                ? classified.detail
                : outputText
                  ? outputText.slice(0, 140)
                  : undefined,
            status: errText
              ? 'error'
              : eventType === 'content_end'
                ? 'done'
                : 'running',
          },
        });
        if (errText) {
          onChunk({
            type: 'thinking',
            delta: `[Tool] ${toolLabel} error: ${errText.slice(0, 800)}\n`,
          });
        }
        if (outputText) {
          const delta = emitIncremental(state, `tool:${idx}`, outputText);
          if (delta) onChunk({ type: 'thinking', delta: delta.slice(0, 1200) });
        } else if (
          eventType === 'content_update' &&
          typeof event.input === 'string' &&
          event.input
        ) {
          onChunk({
            type: 'thinking',
            delta: `[Tool] ${toolLabel} ${event.input.slice(0, 300)}\n`,
          });
        }
      }
      return;
    }

    if (eventType === 'usage') {
      emitUsageFrom(event, onChunk);
      return;
    }

    if (eventType === 'error') {
      const msg =
        extractErrorText(event.error) ||
        extractErrorText(event.message) ||
        extractErrorText(obj.error) ||
        'Cline reported an error.';
      if (event.recoverable === false) {
        emitFatalOnce(state, msg, onChunk);
      } else {
        onChunk({ type: 'thinking', delta: `[Cline error] ${msg}\n` });
      }
      return;
    }

    if (eventType === 'done') {
      const reason = String(event.reason ?? '');
      if (reason && reason !== 'completed') {
        const detail = extractErrorText(event.error) || extractErrorText(obj.error);
        emitFatalOnce(
          state,
          detail || `Cline run finished with reason "${reason}".`,
          onChunk,
        );
      }
      return;
    }

    if (
      eventType === 'iteration_start' ||
      eventType === 'iteration_end' ||
      eventType === 'notice'
    ) {
      return;
    }

    return;
  }
}

export const clineCliProvider: AgentProvider = {
  id: 'cline-cli',
  displayName: 'Cline',
  shortName: 'Cline CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'cline',
  },

  async sendMessage(
    messages: ProviderMessage[],
    modelConfig: ModelConfig,
    workspaceContext: WorkspaceContext,
    onChunk: (chunk: StreamChunk) => void,
  ) {
    // Cline's headless `--id` resume forces the interactive TUI, so every turn
    // is sent with the full conversation context and no resume id.
    const prompt = buildCliPrompt(
      messages,
      workspaceContext,
      modelConfig.systemPrompt,
      { isResume: false },
    );
    const sessionId = modelConfig.sessionId ?? createId('cli-cline');
    const state = createClineStreamState();
    let lineBuffer = '';
    let stderrBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processStdout = (line: string) =>
      handleClineStreamLine(line, state, guard.emit, 'stdout');
    const processStderr = (line: string) =>
      handleClineStreamLine(line, state, guard.emit, 'stderr');

    const flushLineBuffers = () => {
      if (lineBuffer.trim()) {
        const trailing = lineBuffer;
        lineBuffer = '';
        processStdout(trailing);
      } else {
        lineBuffer = '';
      }
      if (stderrBuffer.trim()) {
        const trailingErr = stderrBuffer;
        stderrBuffer = '';
        processStderr(trailingErr);
      } else {
        stderrBuffer = '';
      }
    };

    const result = await executeCliStream({
      cliKey: 'cline',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      permissionMode: modelConfig.permissionMode,
      mcpServers: modelConfig.mcpServers,
      ...cliModelRunOptions(modelConfig),
      signal: workspaceContext.signal,
      getParsedError: () => state.lastError,
      hasEmittedError: guard.hasError,
      flushStdout: flushLineBuffers,
      onStdout: (chunk) => {
        lineBuffer += chunk;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const l of lines) processStdout(l);
      },
      onStderr: (chunk) => {
        stderrBuffer += chunk;
        const lines = stderrBuffer.split(/\r?\n/);
        stderrBuffer = lines.pop() ?? '';
        for (const l of lines) processStderr(l);
      },
      onInfo: (chunk) => {
        guard.emit({ type: 'thinking', delta: chunk });
      },
      onChunk: guard.emit,
    });

    flushLineBuffers();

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
