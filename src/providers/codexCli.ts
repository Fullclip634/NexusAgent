import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import { createChunkErrorGuard } from './streamErrors';
import { rateLimitLabel, rateLimitLabelFromMinutes } from '../lib/cliUsage';
import { countCompletedTasks, tasksFromCodexTodoList } from '../lib/tasks';
import type { RateLimitWindowInfo } from '../types';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface CodexStreamState {
  threadId?: string;
  sawText: boolean;
  sawError: boolean;
  agentMessages: number;
  lastError?: string;
}

export function createCodexStreamState(): CodexStreamState {
  return { sawText: false, sawError: false, agentMessages: 0 };
}

const TRANSIENT_ERROR_RE =
  /reconnecting|retrying|retry\s+\d+\/\d+|temporarily unavailable|connection reset|stream disconnected|socket hang up|network error.*retry/i;

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** Normalizes Codex rate-limit snapshots (app-server and exec JSON shapes). */
export function parseCodexRateLimits(raw: unknown): RateLimitWindowInfo[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const root = raw as Record<string, any>;
  const snapshot =
    (root.rateLimits && typeof root.rateLimits === 'object' ? root.rateLimits : null) ??
    (root.rate_limits && typeof root.rate_limits === 'object' ? root.rate_limits : null) ??
    root;
  const out: RateLimitWindowInfo[] = [];
  const prefix =
    typeof snapshot.limitName === 'string'
      ? snapshot.limitName
      : typeof snapshot.limit_name === 'string'
        ? snapshot.limit_name
        : '';
  const push = (id: string, entry: unknown) => {
    if (!entry || typeof entry !== 'object') return;
    const rec = entry as Record<string, any>;
    const used = asNumber(rec.usedPercent ?? rec.used_percent);
    if (used === undefined) return;
    if (out.some((item) => item.id === id)) return;
    const minutes = asNumber(
      rec.windowDurationMins ?? rec.window_minutes ?? rec.windowDurationMinutes,
    );
    const resetsAt = asNumber(rec.resetsAt ?? rec.resets_at);
    const base = rateLimitLabelFromMinutes(minutes) ?? rateLimitLabel(id);
    out.push({
      id,
      label: prefix ? `${prefix} · ${base}` : base,
      usedPercent: Math.round(used * 10) / 10,
      windowMinutes: minutes,
      resetsAt,
    });
  };
  push('primary', snapshot.primary ?? snapshot.primary_limit);
  push('secondary', snapshot.secondary ?? snapshot.secondary_limit);
  return out;
}

function extractMessage(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message;
    if (rec.error !== undefined) return extractMessage(rec.error, '');
  }
  return fallback;
}

export function handleCodexStreamLine(
  line: string,
  state: CodexStreamState,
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
    if (!obj || typeof obj !== 'object') throw new Error('not object');
  } catch {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  const type = String(obj.type ?? '');

  const rateLimits = parseCodexRateLimits(obj.rate_limits ?? obj.rateLimits ?? obj);
  if (rateLimits.length > 0 && (obj.rate_limits || obj.rateLimits || obj.primary || obj.secondary)) {
    onChunk({ type: 'rate_limit', rateLimits });
  }

  const directContext = asNumber(
    obj.context_window ?? obj.contextWindow ?? obj.context_window_size ?? obj.contextWindowSize,
  );
  if (directContext && directContext > 0) {
    onChunk({
      type: 'context_window',
      contextWindow: String(Math.round(directContext)),
      contextWindowModel: typeof obj.model === 'string' ? obj.model : undefined,
    });
  }

  if (type === 'thread.started' && typeof obj.thread_id === 'string' && obj.thread_id) {
    if (!state.threadId) {
      state.threadId = obj.thread_id;
      onChunk({ type: 'session_id', sessionId: obj.thread_id });
    }
    return;
  }

  if (type === 'item.started' || type === 'item.completed' || type === 'item.updated') {
    if (!obj.item || typeof obj.item !== 'object') return;
    const item = obj.item as Record<string, any>;
    const itemType = String(item.type ?? '');
    if (itemType === 'agent_message') {
      if (type === 'item.completed' && typeof item.text === 'string' && item.text) {
        state.sawText = true;
        onChunk({
          type: 'text',
          delta: `${state.agentMessages > 0 ? '\n\n' : ''}${item.text}`,
        });
        state.agentMessages += 1;
      }
    } else if (itemType === 'error') {
      if (type !== 'item.completed' && type !== 'item.updated') return;
      const msg = extractMessage(item.message ?? item.text ?? item.error, 'Codex item error');
      if (item.severity === 'warning' || TRANSIENT_ERROR_RE.test(msg)) {
        onChunk({ type: 'thinking', delta: `[Codex] ${msg}\n` });
        return;
      }
      state.sawError = true;
      state.lastError = msg;
      onChunk({ type: 'error', error: msg });
    } else if (itemType === 'reasoning' && type === 'item.completed' && typeof item.text === 'string' && item.text) {
      onChunk({ type: 'thinking', delta: `${item.text}\n` });
    } else if (type === 'item.started') {
      const id = typeof item.id === 'string' ? item.id : undefined;
      if (itemType === 'command_execution') {
        onChunk({
          type: 'activity',
          activity: {
            id,
            kind: 'command',
            label: 'Running command',
            detail: String(item.command ?? '').slice(0, 180),
            status: 'running',
          },
        });
      } else if (itemType === 'file_change') {
        onChunk({
          type: 'activity',
          activity: { id, kind: 'file', label: 'Editing files', status: 'running' },
        });
      } else if (itemType === 'mcp_tool_call') {
        onChunk({
          type: 'activity',
          activity: {
            id,
            kind: 'mcp',
            label: `${item.server ?? 'MCP'}/${item.tool ?? item.name ?? 'tool'}`,
            status: 'running',
          },
        });
      } else if (itemType === 'web_search') {
        onChunk({
          type: 'activity',
          activity: {
            id,
            kind: 'web',
            label: 'Web search',
            detail: String(item.query ?? '').slice(0, 140),
            status: 'running',
          },
        });
      } else if (itemType === 'collab_tool_call') {
        const subName = String(
          item.tool ?? item.name ?? item.agent ?? item.subagent_type ?? '',
        )
          .trim()
          .slice(0, 60);
        const subTask = String(item.description ?? item.prompt ?? item.message ?? '')
          .trim()
          .slice(0, 140);
        onChunk({
          type: 'activity',
          activity: {
            id,
            kind: 'subagent',
            label: subName ? `Subagent · ${subName}` : 'Subagent',
            detail: subTask || undefined,
            status: 'running',
          },
        });
      }
    } else if (itemType === 'command_execution' && type === 'item.completed') {
      const cmd = String(item.command ?? '').slice(0, 200);
      const out = String(item.aggregated_output ?? item.output ?? '').slice(0, 1200);
      onChunk({
        type: 'activity',
        activity: {
          id: typeof item.id === 'string' ? item.id : undefined,
          kind: 'command',
          label: 'Command',
          detail: cmd,
          status: item.exit_code !== undefined && item.exit_code !== 0 ? 'error' : 'done',
        },
      });
      onChunk({
        type: 'thinking',
        delta: `[Command] ${cmd}${item.exit_code !== undefined ? ` (exit ${item.exit_code})` : ''}${out ? `\n${out}` : ''}\n`,
      });
    } else if (itemType === 'file_change' && type === 'item.completed') {
      onChunk({
        type: 'activity',
        activity: {
          id: typeof item.id === 'string' ? item.id : undefined,
          kind: 'file',
          label: 'Files updated',
          status: 'done',
        },
      });
      onChunk({
        type: 'thinking',
        delta: `[File changes] ${JSON.stringify(item.changes ?? item.files ?? '').slice(0, 300)}\n`,
      });
    } else if (itemType === 'mcp_tool_call' && type === 'item.completed') {
      const errPart = item.error ? ` (error: ${extractMessage(item.error, '').slice(0, 200)})` : '';
      onChunk({
        type: 'activity',
        activity: {
          id: typeof item.id === 'string' ? item.id : undefined,
          kind: 'mcp',
          label: `${item.server ?? ''}/${item.tool ?? item.name ?? ''}`,
          detail: item.error ? extractMessage(item.error, '').slice(0, 140) : undefined,
          status: item.error ? 'error' : 'done',
        },
      });
      onChunk({
        type: 'thinking',
        delta: `[MCP] ${item.server ?? ''}/${item.tool ?? item.name ?? ''}${errPart}\n`,
      });
    } else if (itemType === 'web_search') {
      const action = item.action && typeof item.action === 'object' ? item.action : undefined;
      const query = String(action?.query ?? item.query ?? '').slice(0, 200);
      onChunk({
        type: 'activity',
        activity: {
          id: typeof item.id === 'string' ? item.id : undefined,
          kind: 'web',
          label: 'Web search',
          detail: query || undefined,
          status: type === 'item.completed' ? 'done' : 'running',
        },
      });
      onChunk({
        type: 'thinking',
        delta: `[Web search]${query ? ` ${query}` : ''}\n`,
      });
    } else if (itemType === 'todo_list') {
      const tasks = tasksFromCodexTodoList(item.items);
      if (tasks) {
        onChunk({ type: 'tasks', tasks });
        onChunk({
          type: 'thinking',
          delta: `[Tasks] ${countCompletedTasks(tasks)}/${tasks.length} done\n`,
        });
      }
    } else if (itemType === 'collab_tool_call' && type === 'item.completed') {
      const subName = String(
        item.tool ?? item.name ?? item.agent ?? item.subagent_type ?? '',
      )
        .trim()
        .slice(0, 60);
      const subTask = String(item.description ?? item.prompt ?? item.message ?? '')
        .trim()
        .slice(0, 140);
      const subError = item.error ? extractMessage(item.error, '').slice(0, 160) : '';
      onChunk({
        type: 'activity',
        activity: {
          id: typeof item.id === 'string' ? item.id : undefined,
          kind: 'subagent',
          label: subName ? `Subagent · ${subName}` : 'Subagent',
          detail: subError || subTask || undefined,
          status: subError ? 'error' : 'done',
        },
      });
      onChunk({
        type: 'thinking',
        delta: `[Subagent tool] ${subName}${subTask ? ` — ${subTask}` : ''}${subError ? ` -> ${subError}` : ''}\n`,
      });
    }
    return;
  }

  if (type === 'turn.completed' && obj.usage && typeof obj.usage === 'object') {
    const u = obj.usage as Record<string, number | undefined>;
    onChunk({
      type: 'usage',
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cachedTokens: u.cached_input_tokens,
        contextTokens: u.input_tokens,
        totalTokens:
          (u.input_tokens ?? 0) + (u.output_tokens ?? 0) || undefined,
      },
    });
    return;
  }

  if (type === 'turn.failed') {
    const msg = extractMessage(obj.error, extractMessage(obj.message, 'Codex turn failed.'));
    state.sawError = true;
    state.lastError = msg;
    onChunk({ type: 'error', error: msg });
    return;
  }

  if (type === 'error') {
    const msg = extractMessage(obj.error ?? obj.message, 'Codex reported an error.');
    if (obj.severity === 'warning' || TRANSIENT_ERROR_RE.test(msg)) {
      onChunk({ type: 'thinking', delta: `[Codex] ${msg}\n` });
      return;
    }
    state.sawError = true;
    state.lastError = msg;
    onChunk({ type: 'error', error: msg });
  }
}

export const codexCliProvider: AgentProvider = {
  id: 'codex-cli',
  displayName: 'Codex',
  shortName: 'Codex CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'codex',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-codex');
    const state = createCodexStreamState();
    let lineBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const streamOnChunk = (chunk: StreamChunk) => {
      if (chunk.type === 'error') state.sawError = true;
      guard.emit(chunk);
    };

    const processLine = (line: string) =>
      handleCodexStreamLine(line, state, streamOnChunk);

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
      cliKey: 'codex',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      mcpServers: modelConfig.mcpServers,
      permissionMode: modelConfig.permissionMode,
      cliResumeId: modelConfig.cliSessionId,
      ...cliModelRunOptions(modelConfig),
      signal: workspaceContext.signal,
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
      onChunk: streamOnChunk,
      getParsedError: () => state.lastError,
      hasEmittedError: guard.hasError,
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
      streamOnChunk({
        type: 'text',
        delta: 'No reply received. Check the tool activity for details.',
      });
    }
    if (result.shouldEmitDone) {
      streamOnChunk({ type: 'done' });
    }
    return result;
  },
};
