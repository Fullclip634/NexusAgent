import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard } from './streamErrors';
import { classifyToolActivity } from './toolActivity';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface AntigravityStreamState {
  conversationId?: string;
  sawTextDelta: boolean;
  lastError?: string;
  lastContextWindow?: string;
}

export function createAntigravityStreamState(): AntigravityStreamState {
  return { sawTextDelta: false };
}

interface AgyUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  total_tokens?: number;
}

const CONTEXT_WINDOW_KEYS = [
  'context_window',
  'contextWindow',
  'context_window_size',
  'contextWindowSize',
  'max_context_tokens',
  'maxContextTokens',
];

/** Finds a numeric context window anywhere in an Antigravity event payload. */
export function findAgyContextWindow(
  value: unknown,
  depth = 0,
): { size: number; model?: string } | null {
  if (!value || typeof value !== 'object' || depth > 4) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAgyContextWindow(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const rec = value as Record<string, unknown>;
  for (const key of CONTEXT_WINDOW_KEYS) {
    const raw = rec[key];
    const size =
      typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && raw.trim()
          ? Number(raw)
          : Number.NaN;
    if (Number.isFinite(size) && size > 0) {
      return {
        size: Math.round(size),
        model: typeof rec.model === 'string' ? rec.model : undefined,
      };
    }
  }
  for (const child of Object.values(rec)) {
    const found = findAgyContextWindow(child, depth + 1);
    if (found) return found;
  }
  return null;
}

export function handleAntigravityStreamLine(
  line: string,
  state: AntigravityStreamState,
  onChunk: (chunk: StreamChunk) => void,
) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (!trimmed.startsWith('{')) {
    onChunk({ type: 'text', delta: `${line}\n` });
    state.sawTextDelta = true;
    return;
  }

  let obj: Record<string, any>;
  try {
    obj = JSON.parse(trimmed) as Record<string, any>;
    if (!obj || typeof obj !== 'object') throw new Error('not object');
  } catch {
    onChunk({ type: 'text', delta: `${line}\n` });
    state.sawTextDelta = true;
    return;
  }

  const emitUsage = (u?: AgyUsage) => {
    if (!u || typeof u !== 'object') return;
    const cached = (u.cache_read_tokens ?? 0) + (u.cache_write_tokens ?? 0);
    const context = (u.input_tokens ?? 0) + cached;
    onChunk({
      type: 'usage',
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cachedTokens: cached > 0 ? cached : undefined,
        contextTokens: context > 0 ? context : undefined,
        totalTokens: u.total_tokens,
      },
    });
  };

  const emitConversationId = (id?: unknown) => {
    if (typeof id === 'string' && id && !state.conversationId) {
      state.conversationId = id;
      onChunk({ type: 'session_id', sessionId: id });
    }
  };

  const contextWindow = findAgyContextWindow(obj);
  if (contextWindow) {
    const sizeText = String(contextWindow.size);
    if (state.lastContextWindow !== sizeText) {
      state.lastContextWindow = sizeText;
      onChunk({
        type: 'context_window',
        contextWindow: sizeText,
        contextWindowModel: contextWindow.model,
      });
    }
  }

  const event = String(obj.event ?? '');

  if (event === 'init') {
    emitConversationId(obj.conversation_id ?? obj.init?.conversation_id);
    onChunk({ type: 'thinking', delta: '[Antigravity] Session initialized\n' });
    return;
  }

  if (event === 'step_update') {
    const s = (obj.step_update ?? {}) as Record<string, any>;
    emitConversationId(s.conversation_id);
    if (s.usage) emitUsage(s.usage as AgyUsage);
    if (s.step_type === 'agent_response' && typeof s.text_delta === 'string' && s.text_delta) {
      state.sawTextDelta = true;
      onChunk({ type: 'text', delta: s.text_delta });
    } else if (s.step_type === 'tool') {
      const name = String(s.tool_name ?? s.tool_info?.name ?? 'tool');
      const params =
        s.tool_info?.parameters && typeof s.tool_info.parameters === 'object'
          ? JSON.stringify(s.tool_info.parameters).slice(0, 180)
          : '';
      const errMsg = s.tool_info?.error?.message;
      const stepState = String(s.state ?? '').toUpperCase();
      const stepId =
        (typeof s.step_id === 'string' && s.step_id) ||
        (typeof s.tool_call_id === 'string' && s.tool_call_id) ||
        (typeof s.tool_info?.id === 'string' && s.tool_info.id) ||
        undefined;
      const classified = classifyToolActivity(name, s.tool_info?.parameters);
      const isClassifiedTool =
        classified.label === 'Searching the web' ||
        classified.label === 'Reading page' ||
        classified.kind === 'subagent';
      const activityKind = isClassifiedTool ? classified.kind : 'tool';
      const activityLabel = isClassifiedTool ? classified.label : name;
      const activityDetail = classified.detail ?? (params || undefined);
      if (stepState === 'DONE' || stepState === 'ERROR' || stepState === 'FAILED') {
        onChunk({
          type: 'activity',
          activity: {
            id: stepId,
            kind: activityKind,
            label: activityLabel,
            detail: errMsg ? String(errMsg).slice(0, 160) : activityDetail,
            status: stepState === 'DONE' && !errMsg ? 'done' : 'error',
          },
        });
        onChunk({
          type: 'thinking',
          delta: `[Tool] ${name}${params ? ` ${params}` : ''}${errMsg ? ` -> ${errMsg}` : ''}\n`,
        });
      } else if (
        stepState === 'RUNNING' ||
        stepState === 'ACTIVE' ||
        stepState === 'PENDING' ||
        stepState === 'IN_PROGRESS'
      ) {
        onChunk({
          type: 'activity',
          activity: {
            id: stepId,
            kind: activityKind,
            label: activityLabel,
            detail: activityDetail,
            status: 'running',
          },
        });
      }
    }
    return;
  }

  if (event === 'result') {
    const r = (obj.result ?? {}) as Record<string, any>;
    emitConversationId(r.conversation_id);
    if (r.usage) emitUsage(r.usage as AgyUsage);
    const status = String(r.status ?? 'SUCCESS').toUpperCase();
    if (status !== 'SUCCESS') {
      const msg =
        (typeof r.error === 'string' && r.error) ||
        `Antigravity CLI ended with status ${status}.`;
      state.lastError = msg;
      onChunk({ type: 'error', error: msg });
      return;
    }
    if (!state.sawTextDelta && typeof r.response === 'string' && r.response.trim()) {
      state.sawTextDelta = true;
      onChunk({ type: 'text', delta: r.response });
    }
    return;
  }

  // Unknown event shapes: surface compactly rather than dropping text.
  if (typeof obj.text === 'string' && obj.text) {
    state.sawTextDelta = true;
    onChunk({ type: 'text', delta: obj.text });
  }
}

export const antigravityCliProvider: AgentProvider = {
  id: 'antigravity-cli',
  displayName: 'Antigravity',
  shortName: 'Antigravity CLI',
  capabilities: {
    streaming: true,
    nativeThinking: false,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'antigravity',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-antigravity');
    const state = createAntigravityStreamState();
    let lineBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const processLine = (line: string) =>
      handleAntigravityStreamLine(line, state, guard.emit);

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
      cliKey: 'antigravity',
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
    if (result.shouldEmitDone) {
      guard.emit({ type: 'done' });
    }
    return result;
  },
};
