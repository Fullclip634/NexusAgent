import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard } from './streamErrors';
import type { ActivityKind } from '../types';
import { classifyToolActivity } from './toolActivity';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface GeminiStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  lastError?: string;
}

export function createGeminiStreamState(): GeminiStreamState {
  return { sawText: false, sawError: false };
}

function emitFatalOnce(
  state: GeminiStreamState,
  message: string,
  onChunk: (chunk: StreamChunk) => void,
) {
  if (state.sawError) return;
  state.sawError = true;
  state.lastError = message;
  onChunk({ type: 'error', error: message });
}

function activityKindForTool(toolName: string): ActivityKind {
  const name = toolName.toLowerCase();
  if (name.includes('shell') || name.includes('command') || name.includes('terminal')) {
    return 'command';
  }
  if (
    name.includes('write') ||
    name.includes('edit') ||
    name.includes('replace') ||
    name.includes('patch')
  ) {
    return 'file';
  }
  if (name.includes('search') || name.includes('grep') || name.includes('glob')) {
    return 'search';
  }
  if (name.includes('read') || name.includes('list') || name.includes('file')) {
    return 'file';
  }
  return 'tool';
}

/** Web search/page tools get the shared "search" activity; other tools keep Gemini's kind heuristics. */
function geminiToolActivity(
  toolName: string,
  parameters?: unknown,
): { kind: ActivityKind; label: string; detail?: string } {
  const classified = classifyToolActivity(toolName, parameters);
  if (
    classified.label === 'Searching the web' ||
    classified.label === 'Reading page' ||
    classified.kind === 'subagent'
  ) {
    return classified;
  }
  return { kind: activityKindForTool(toolName), label: toolName };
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
 * Parses the JSONL stream produced by `gemini -p … --output-format stream-json`.
 * Events: init, message (delta assistant chunks), tool_use, tool_result, error
 * and result. Non-JSON lines (plain-text fallback runs) pass through as text.
 */
export function handleGeminiStreamLine(
  line: string,
  state: GeminiStreamState,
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
    if (!obj || typeof obj !== 'object') throw new Error('not an object');
  } catch {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  const type = String(obj.type ?? '');

  if (type === 'init') {
    if (typeof obj.session_id === 'string' && obj.session_id && obj.session_id !== state.sessionId) {
      state.sessionId = obj.session_id;
      onChunk({ type: 'session_id', sessionId: obj.session_id });
    }
    return;
  }

  if (type === 'message') {
    if (obj.role !== 'assistant') return;
    const content = typeof obj.content === 'string' ? obj.content : '';
    if (!content) return;
    state.sawText = true;
    // Gemini streams assistant text as `delta: true` chunks. A non-delta
    // snapshot (older builds) is emitted once as a whole message.
    if (obj.delta === false) {
      onChunk({ type: 'text', delta: `${content}\n` });
    } else {
      onChunk({ type: 'text', delta: content });
    }
    return;
  }

  if (type === 'tool_use') {
    const toolName = typeof obj.tool_name === 'string' ? obj.tool_name : 'tool';
    const detail = obj.parameters ? JSON.stringify(obj.parameters).slice(0, 180) : undefined;
    const activity = geminiToolActivity(toolName, obj.parameters);
    onChunk({
      type: 'activity',
      activity: {
        id: typeof obj.tool_id === 'string' ? obj.tool_id : undefined,
        kind: activity.kind,
        label: activity.label,
        detail: activity.detail ?? detail,
        status: 'running',
      },
    });
    return;
  }

  if (type === 'tool_result') {
    const toolName = typeof obj.tool_name === 'string' ? obj.tool_name : 'tool';
    const failed = obj.status === 'error';
    const errorMessage =
      obj.error && typeof obj.error === 'object' && typeof obj.error.message === 'string'
        ? obj.error.message
        : typeof obj.error === 'string'
          ? obj.error
          : undefined;
    const output = typeof obj.output === 'string' ? obj.output : errorMessage ?? '';
    const activity = geminiToolActivity(toolName);
    const isWeb = activity.label === 'Searching the web' || activity.label === 'Reading page';
    onChunk({
      type: 'activity',
      activity: {
        id: typeof obj.tool_id === 'string' ? obj.tool_id : undefined,
        kind: activity.kind,
        label: activity.label,
        // Keep the query/URL shown while running; only fall back to raw output.
        detail: isWeb ? undefined : output.slice(0, 180) || undefined,
        status: failed ? 'error' : 'done',
      },
    });
    return;
  }

  if (type === 'error') {
    const message =
      typeof obj.message === 'string' && obj.message.trim()
        ? obj.message.trim()
        : 'Gemini reported an error.';
    state.lastError = message;
    // `error` events can be non-fatal warnings; the terminal `result` event
    // decides whether the turn failed.
    onChunk({
      type: 'thinking',
      delta: `[Gemini] ${message}\n`,
    });
    return;
  }

  if (type === 'result') {
    const stats = obj.stats;
    if (stats && typeof stats === 'object') {
      const input = asNumber(stats.input_tokens);
      const output = asNumber(stats.output_tokens);
      const cached = asNumber(stats.cached);
      const total = asNumber(stats.total_tokens);
      if (input !== undefined || output !== undefined) {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: input,
            outputTokens: output,
            cachedTokens: cached,
            totalTokens: total,
            contextTokens: input,
          },
        });
      }
    }
    if (obj.status === 'error') {
      const message =
        obj.error && typeof obj.error === 'object' && typeof obj.error.message === 'string'
          ? obj.error.message
          : state.lastError || 'Gemini run failed.';
      emitFatalOnce(state, message, onChunk);
    }
    return;
  }
}

export const geminiCliProvider: AgentProvider = {
  id: 'gemini-cli',
  displayName: 'Gemini',
  shortName: 'Gemini CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'gemini',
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
      { isResume: Boolean(modelConfig.cliSessionId) },
    );
    const sessionId = modelConfig.sessionId ?? createId('cli-gemini');
    const state = createGeminiStreamState();
    let lineBuffer = '';
    let stderrBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processStdout = (line: string) =>
      handleGeminiStreamLine(line, state, guard.emit, 'stdout');
    const processStderr = (line: string) =>
      handleGeminiStreamLine(line, state, guard.emit, 'stderr');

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
      cliKey: 'gemini',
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
