import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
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
}

export function createClineStreamState(): ClineStreamState {
  return { sawText: false, sawError: false, streams: {} };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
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
 * as `{ ts, type: "agent_event", event: {...} }` plus top-level `run_result`
 * and `run_start` records. Plain stdout lines and stderr JSON error objects
 * are supported as fallbacks.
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

  const sid =
    (typeof obj.sessionId === 'string' && obj.sessionId) ||
    (typeof obj.session_id === 'string' && obj.session_id) ||
    (typeof event.sessionId === 'string' && event.sessionId) ||
    '';
  if (sid && !state.sessionId) {
    state.sessionId = sid;
    onChunk({ type: 'session_id', sessionId: sid });
  }

  if (topType === 'error' || event.type === 'error') {
    const msg =
      (typeof obj.message === 'string' && obj.message) ||
      (typeof event.message === 'string' && event.message) ||
      (typeof event.error === 'string' && event.error) ||
      (typeof obj.error === 'string' && obj.error) ||
      (obj.error && typeof obj.error === 'object' && typeof obj.error.message === 'string'
        ? obj.error.message
        : '') ||
      'Cline CLI reported an error.';
    state.sawError = true;
    onChunk({ type: 'error', error: msg });
    return;
  }

  if (topType === 'run_result') {
    const usage = asRecord(event.usage) ?? asRecord(obj.usage);
    if (usage) {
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
    const text =
      (typeof event.text === 'string' && event.text) ||
      (typeof obj.text === 'string' && obj.text) ||
      '';
    if (text && !state.sawText) {
      state.sawText = true;
      onChunk({ type: 'text', delta: text });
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
          onChunk({ type: 'thinking', delta: `[Tool] ${name}\n` });
        }
      }
      return;
    }

    if (eventType === 'content_update') {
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
        if (typeof event.output === 'string' && event.output) {
          const delta = emitIncremental(state, `tool:${idx}`, event.output);
          if (delta) onChunk({ type: 'thinking', delta: delta.slice(0, 1200) });
        } else if (typeof event.input === 'string' && event.input) {
          onChunk({
            type: 'thinking',
            delta: `[Tool] ${typeof name === 'string' ? name : 'tool'} ${event.input.slice(0, 300)}\n`,
          });
        }
      }
      return;
    }

    if (eventType === 'content_end') {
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
        const output = event.output;
        const err = event.error;
        if (typeof err === 'string' && err) {
          onChunk({
            type: 'thinking',
            delta: `[Tool] ${typeof name === 'string' ? name : 'tool'} error: ${err.slice(0, 500)}\n`,
          });
        } else if (typeof output === 'string' && output) {
          const delta = emitIncremental(state, `tool:${idx}`, output);
          if (delta) onChunk({ type: 'thinking', delta: delta.slice(0, 1200) });
        }
      }
      return;
    }

    if (eventType === 'usage') {
      const input = event.inputTokens ?? event.input_tokens;
      const output = event.outputTokens ?? event.output_tokens;
      if (typeof input === 'number' || typeof output === 'number') {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: typeof input === 'number' ? input : undefined,
            outputTokens: typeof output === 'number' ? output : undefined,
          },
        });
      }
      return;
    }

    if (eventType === 'notice') {
      const msg =
        (typeof event.message === 'string' && event.message) ||
        (typeof event.text === 'string' && event.text) ||
        '';
      if (msg) onChunk({ type: 'thinking', delta: `[Cline] ${msg}\n` });
      return;
    }

    if (eventType === 'done') {
      return;
    }
  }

  // Unknown JSON envelope from stdout: surface as text rather than dropping.
  if (source === 'stdout') {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${trimmed}\n` });
  }
}

export const clineCliProvider: AgentProvider = {
  id: 'cline-cli',
  displayName: 'Cline (Subscription CLI)',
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
  ): Promise<void> {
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

    const processStdout = (line: string) =>
      handleClineStreamLine(line, state, onChunk, 'stdout');
    const processStderr = (line: string) =>
      handleClineStreamLine(line, state, onChunk, 'stderr');

    const result = await executeCliStream({
      cliKey: 'cline',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      permissionMode: modelConfig.permissionMode,
      signal: workspaceContext.signal,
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
        onChunk({ type: 'thinking', delta: chunk });
      },
      onChunk,
    });

    if (lineBuffer.trim()) processStdout(lineBuffer);
    if (stderrBuffer.trim()) processStderr(stderrBuffer);

    if (
      !state.sawText &&
      !state.sawError &&
      !result.cancelled &&
      result.exitCode === 0 &&
      !result.timedOut
    ) {
      onChunk({
        type: 'text',
        delta: 'Completed with no text output. Check the tool activity / logs or workspace diffs.',
      });
    }
  },
};
