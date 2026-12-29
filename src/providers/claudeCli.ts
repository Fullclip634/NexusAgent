import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard } from './streamErrors';
import { rateLimitLabel } from '../lib/cliUsage';
import { countCompletedTasks, tasksFromClaudeTodoWrite } from '../lib/tasks';
import { classifyToolActivity } from './toolActivity';
import type { ActivityKind, RateLimitWindowInfo } from '../types';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface ClaudeStreamState {
  currentMsgSawText: boolean;
  currentMsgSawThinking: boolean;
  streamedAnyText: boolean;
  capturedSessionId?: string | null;
  /** Last fatal error message, used by the CLI bridge for exit-code reporting. */
  lastError?: string;
  /** Last permission-denial notice already surfaced to the transcript. */
  lastDenied?: string;
  /** Classified activity per tool-use id, reused when the tool result arrives. */
  toolActivities?: Record<string, { kind: ActivityKind; label: string; detail?: string }>;
}

export function createClaudeStreamState(): ClaudeStreamState {
  return {
    currentMsgSawText: false,
    currentMsgSawThinking: false,
    streamedAnyText: false,
    capturedSessionId: null,
  };
}

interface UsageShape {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** Normalizes Claude Code's `rate_limit_info` (camelCase or snake_case). */
export function parseClaudeRateLimits(info: Record<string, any>): RateLimitWindowInfo[] {
  const out: RateLimitWindowInfo[] = [];
  const push = (rawId: unknown, rawUtilization: unknown, rawResetsAt: unknown) => {
    const utilization = asNumber(rawUtilization);
    if (utilization === undefined) return;
    const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : 'primary';
    if (out.some((item) => item.id === id)) return;
    // Claude reports utilization as a 0-1 fraction (values above 1 mean over cap).
    const usedPercent =
      utilization <= 2
        ? Math.round(utilization * 1000) / 10
        : Math.round(utilization * 10) / 10;
    const resetsAt = asNumber(rawResetsAt);
    out.push({
      id,
      label: rateLimitLabel(id),
      usedPercent,
      resetsAt,
    });
  };

  const windows = info.unifiedWindows ?? info.unified_windows;
  if (Array.isArray(windows)) {
    for (const entry of windows) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, any>;
      const id =
        rec.window ?? rec.type ?? rec.id ?? rec.name ?? rec.rate_limit_type ?? rec.rateLimitType;
      push(
        id,
        rec.utilization ?? rec.used_percentage ?? rec.usedPercent ?? rec.used_percent,
        rec.resetsAt ?? rec.resets_at ?? rec.reset_at ?? rec.resetAt,
      );
    }
  } else if (windows && typeof windows === 'object') {
    for (const [key, entry] of Object.entries(windows as Record<string, any>)) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, any>;
      push(
        rec.window ?? rec.type ?? key,
        rec.utilization ?? rec.used_percentage ?? rec.usedPercent ?? rec.used_percent,
        rec.resetsAt ?? rec.resets_at ?? rec.reset_at ?? rec.resetAt,
      );
    }
  }

  const type = info.rateLimitType ?? info.rate_limit_type;
  push(
    type,
    info.utilization ?? info.used_percentage ?? info.usedPercent ?? info.used_percent,
    info.resetsAt ?? info.resets_at ?? info.reset_at ?? info.resetAt,
  );

  return out;
}

export function handleClaudeJsonLine(
  line: string,
  state: ClaudeStreamState,
  onChunk: (chunk: StreamChunk) => void,
  emitFallback: (text: string) => void,
) {
  const trimmed = line.trim();
  if (!trimmed) return;

  if (!trimmed.startsWith('{')) {
    state.streamedAnyText = true;
    emitFallback(`${line}\n`);
    return;
  }

  let obj: Record<string, any>;

  try {
    obj = JSON.parse(trimmed) as typeof obj;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      state.streamedAnyText = true;
      emitFallback(`${line}\n`);
      return;
    }
  } catch {
    state.streamedAnyText = true;
    emitFallback(`${line}\n`);
    return;
  }

  const emitPermissionDenied = (detail: string) => {
    const clipped = detail.slice(0, 500);
    if (state.lastDenied === clipped) return;
    state.lastDenied = clipped;
    onChunk({ type: 'thinking', delta: `[Permission denied] ${clipped}\n` });
    onChunk({ type: 'text', delta: `\n[Permission denied] ${clipped}\n` });
  };

  const stringifyContent = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      return value
        .map((item) => {
          if (typeof item === 'string') return item;
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            if (typeof rec.text === 'string') return rec.text;
            if (typeof rec.content === 'string') return rec.content;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
    }
    if (typeof value === 'object') {
      const rec = value as Record<string, unknown>;
      if (typeof rec.text === 'string') return rec.text;
      if (typeof rec.content === 'string') return rec.content;
      try {
        return JSON.stringify(value);
      } catch {
        return '';
      }
    }
    return String(value);
  };

  const emitUsage = (u?: UsageShape) => {
    if (!u || typeof u !== 'object') return;
    if (
      u.input_tokens !== undefined ||
      u.output_tokens !== undefined ||
      u.cache_read_input_tokens !== undefined ||
      u.cache_creation_input_tokens !== undefined
    ) {
      const cacheRead = u.cache_read_input_tokens ?? 0;
      const cacheCreate = u.cache_creation_input_tokens ?? 0;
      const cached = cacheRead + cacheCreate;
      const context = (u.input_tokens ?? 0) + cached;
      onChunk({
        type: 'usage',
        usage: {
          inputTokens: u.input_tokens,
          outputTokens: u.output_tokens,
          cachedTokens: cached > 0 ? cached : undefined,
          contextTokens: context > 0 ? context : undefined,
          totalTokens:
            (u.input_tokens ?? 0) + (u.output_tokens ?? 0) || undefined,
        },
      });
    }
  };

  const emitRateLimits = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const windows = parseClaudeRateLimits(raw as Record<string, any>);
    if (windows.length > 0) {
      onChunk({ type: 'rate_limit', rateLimits: windows });
    }
  };

  const emitContextWindow = (raw: unknown, model?: string) => {
    const size = asNumber(raw);
    if (size === undefined || size <= 0) return;
    onChunk({
      type: 'context_window',
      contextWindow: String(Math.round(size)),
      contextWindowModel: model,
    });
  };

  const emitModelUsageContext = (modelUsage: unknown) => {
    if (!modelUsage || typeof modelUsage !== 'object' || Array.isArray(modelUsage)) return;
    for (const [modelId, entry] of Object.entries(modelUsage as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      emitContextWindow(rec.contextWindow ?? rec.context_window, modelId);
    }
  };

  if (
    typeof obj.session_id === 'string' &&
    obj.session_id.length > 0 &&
    !state.capturedSessionId
  ) {
    state.capturedSessionId = obj.session_id;
    onChunk({ type: 'session_id', sessionId: obj.session_id });
  }

  const rateLimitInfo = obj.rate_limit_info ?? obj.rateLimitInfo;
  if (rateLimitInfo) emitRateLimits(rateLimitInfo);
  if (obj.type === 'rate_limit_event') return;

  if (obj.type === 'stream_event') {
    if (obj.event?.type === 'message_start') {
      state.currentMsgSawText = false;
      state.currentMsgSawThinking = false;
      emitUsage(obj.event.message?.usage);
      return;
    }
    if (
      obj.event?.type === 'content_block_start' &&
      obj.event?.content_block?.type === 'tool_use'
    ) {
      const cb = obj.event.content_block as Record<string, any>;
      const toolName = typeof cb.name === 'string' ? cb.name : 'Tool';
      const classified = classifyToolActivity(toolName);
      onChunk({
        type: 'activity',
        activity: {
          id: typeof cb.id === 'string' ? cb.id : undefined,
          kind: classified.kind,
          label: classified.label,
          detail: classified.detail,
          status: 'running',
        },
      });
      return;
    }
    if (obj.event?.usage) emitUsage(obj.event.usage);
    if (obj.event?.delta) {
      const delta = obj.event.delta;
      if (delta.type === 'text_delta' && delta.text) {
        state.currentMsgSawText = true;
        state.streamedAnyText = true;
        onChunk({ type: 'text', delta: delta.text });
      } else if (delta.type === 'thinking_delta' && delta.thinking) {
        state.currentMsgSawThinking = true;
        onChunk({ type: 'thinking', delta: delta.thinking });
      }
      return;
    }
    return;
  }

  if (obj.type === 'content_block_delta' && obj.delta) {
    if (obj.delta.type === 'text_delta' && obj.delta.text) {
      state.currentMsgSawText = true;
      state.streamedAnyText = true;
      onChunk({ type: 'text', delta: obj.delta.text });
    } else if (obj.delta.type === 'thinking_delta' && obj.delta.thinking) {
      state.currentMsgSawThinking = true;
      onChunk({ type: 'thinking', delta: obj.delta.thinking });
    }
    return;
  }

  if (obj.type === 'system') {
    if (obj.subtype === 'permission_denied') {
      const detail =
        (typeof obj.message === 'string' && obj.message) ||
        (typeof obj.reason === 'string' && obj.reason) ||
        (typeof obj.tool_name === 'string' && obj.tool_name
          ? `Tool "${obj.tool_name}" was denied by permission settings.`
          : '') ||
        stringifyContent(obj.error) ||
        'Tool use was denied by permission settings.';
      emitPermissionDenied(detail);
      return;
    }
    if (obj.subtype === 'init') {
      emitContextWindow(obj.context_window ?? obj.contextWindow, obj.model);
      onChunk({ type: 'thinking', delta: '[Claude CLI] Session initialized\n' });
    }
    return;
  }

  if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_result') continue;
      const text = stringifyContent(block.content ?? block.text);
      if (!text) continue;
      const toolId = typeof block.tool_use_id === 'string' ? block.tool_use_id : undefined;
      const known = toolId ? state.toolActivities?.[toolId] : undefined;
      onChunk({
        type: 'activity',
        activity: {
          id: toolId,
          kind: known?.kind ?? 'tool',
          label: known?.label,
          detail: known?.detail ?? text.slice(0, 140),
          status: block.is_error ? 'error' : 'done',
        },
      });
      if (
        block.is_error &&
        /permission|denied|not allowed|requires approval|approval required|blocked|disallowed/i.test(
          text,
        )
      ) {
        emitPermissionDenied(text);
      } else if (block.is_error) {
        onChunk({ type: 'thinking', delta: `[Tool error] ${text.slice(0, 500)}\n` });
      } else {
        onChunk({ type: 'thinking', delta: `[Tool result] ${text.slice(0, 300)}\n` });
      }
    }
    return;
  }

  if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block.type === 'thinking' && block.thinking && !state.currentMsgSawThinking) {
        onChunk({ type: 'thinking', delta: `${block.thinking}\n` });
      } else if (block.type === 'tool_use' && block.name) {
        if (block.name === 'TodoWrite') {
          const tasks = tasksFromClaudeTodoWrite(block.input);
          if (tasks) {
            onChunk({ type: 'tasks', tasks });
            onChunk({
              type: 'thinking',
              delta: `[Tasks] ${countCompletedTasks(tasks)}/${tasks.length} done\n`,
            });
            onChunk({
              type: 'activity',
              activity: {
                id: typeof block.id === 'string' ? block.id : undefined,
                kind: 'task',
                label: 'Updated task list',
                status: 'done',
              },
            });
            continue;
          }
        }
        const inputPreview =
          typeof block.input === 'object' && block.input !== null
            ? JSON.stringify(block.input).slice(0, 220)
            : '';
        const classified = classifyToolActivity(block.name, block.input);
        const toolId = typeof block.id === 'string' ? block.id : undefined;
        if (toolId) {
          state.toolActivities = {
            ...(state.toolActivities ?? {}),
            [toolId]: classified,
          };
        }
        onChunk({
          type: 'activity',
          activity: {
            id: toolId,
            kind: classified.kind,
            label: classified.label,
            detail: classified.detail ?? (inputPreview || undefined),
            status: 'running',
          },
        });
        onChunk({
          type: 'thinking',
          delta: `[Tool] ${block.name}${inputPreview ? ` ${inputPreview}` : ''}\n`,
        });
      } else if (block.type === 'text' && block.text && !state.currentMsgSawText) {
        state.streamedAnyText = true;
        onChunk({ type: 'text', delta: block.text });
      }
    }
    state.currentMsgSawText = false;
    state.currentMsgSawThinking = false;
    return;
  }

  if (obj.type === 'result') {
    if (obj.usage) emitUsage(obj.usage);
    emitModelUsageContext(obj.modelUsage);
    emitContextWindow(obj.context_window ?? obj.context_window_size, obj.model);
    const isError = Boolean(obj.is_error) || (obj.subtype ? obj.subtype.startsWith('error') : false);
    if (isError) {
      const msg =
        (typeof obj.result === 'string' && obj.result) ||
        (typeof obj.error === 'string' ? obj.error : obj.error?.message) ||
        `Claude CLI reported an error (${obj.subtype || 'unknown'}).`;
      state.lastError = msg;
      onChunk({ type: 'error', error: msg });
      return;
    }
    if (!state.streamedAnyText && typeof obj.result === 'string' && obj.result.trim()) {
      state.streamedAnyText = true;
      onChunk({ type: 'text', delta: obj.result });
    }
    return;
  }

  // Known internal protocol frames that never represent user-facing answer text.
  const knownInternalTypes = new Set([
    'user',
    'system',
    'ping',
    'rate_limit_event',
    'tool_progress',
    'auth_status',
    'hook_started',
    'hook_response',
    'content_block_start',
    'content_block_stop',
    'message_start',
    'message_delta',
    'message_stop',
  ]);
  if (obj.type && knownInternalTypes.has(obj.type)) {
    return;
  }

  // Valid JSON that is NOT a known CLI envelope (e.g. model plain-text JSON answer
  // when fallback plain mode ran) must be surfaced as text, never dropped.
  state.streamedAnyText = true;
  emitFallback(`${line}\n`);
}

export const claudeCliProvider: AgentProvider = {
  id: 'claude-cli',
  displayName: 'Claude',
  shortName: 'Claude CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'claude',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-claude');
    let lineBuffer = '';
    const streamState = createClaudeStreamState();
    const guard = createChunkErrorGuard(onChunk);

    const wrappedOnChunk = (chunk: StreamChunk) => {
      if (chunk.type === 'text' && chunk.delta) {
        streamState.streamedAnyText = true;
      }
      guard.emit(chunk);
    };

    const flushLineBuffer = () => {
      if (!lineBuffer.trim()) {
        lineBuffer = '';
        return;
      }
      const trailing = lineBuffer;
      lineBuffer = '';
      handleClaudeJsonLine(trailing, streamState, wrappedOnChunk, (plain) =>
        wrappedOnChunk({ type: 'text', delta: plain }),
      );
    };

    const result = await executeCliStream({
      cliKey: 'claude',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      mcpServers: modelConfig.mcpServers,
      permissionMode: modelConfig.permissionMode,
      approvalBridge: modelConfig.approvalBridge,
      cliResumeId: modelConfig.cliSessionId,
      ...cliModelRunOptions(modelConfig),
      signal: workspaceContext.signal,
      getParsedError: () => streamState.lastError,
      hasEmittedError: guard.hasError,
      flushStdout: flushLineBuffer,
      onStdout: (chunk) => {
        lineBuffer += chunk;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const line of lines) {
          handleClaudeJsonLine(line, streamState, wrappedOnChunk, (plain) =>
            wrappedOnChunk({ type: 'text', delta: plain }),
          );
        }
      },
      onStderr: (chunk) => {
        guard.emit({ type: 'thinking', delta: chunk });
      },
      onInfo: (chunk) => {
        guard.emit({ type: 'thinking', delta: chunk });
      },
      onChunk: wrappedOnChunk,
    });

    flushLineBuffer();

    // Only a genuinely fresh session (expired resume) should clear the stored
    // session id. Flag fallbacks preserve resume and must not wipe it.
    if (result.startedNewSession && !streamState.capturedSessionId) {
      wrappedOnChunk({ type: 'session_id', sessionId: '' });
    }

    if (
      !streamState.streamedAnyText &&
      !guard.hasError() &&
      !result.cancelled &&
      result.exitCode === 0 &&
      !result.timedOut
    ) {
      wrappedOnChunk({
        type: 'text',
        delta: 'No reply received. Check the tool activity for details.',
      });
    }
    if (result.shouldEmitDone) {
      wrappedOnChunk({ type: 'done' });
    }
    return result;
  },
};
