import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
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
}

export function createCodexStreamState(): CodexStreamState {
  return { sawText: false };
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

  if (type === 'thread.started' && typeof obj.thread_id === 'string' && obj.thread_id) {
    if (!state.threadId) {
      state.threadId = obj.thread_id;
      onChunk({ type: 'session_id', sessionId: obj.thread_id });
    }
    return;
  }

  if (type === 'item.completed' && obj.item && typeof obj.item === 'object') {
    const item = obj.item as Record<string, any>;
    const itemType = String(item.type ?? '');
    if (itemType === 'agent_message' && typeof item.text === 'string' && item.text) {
      state.sawText = true;
      onChunk({ type: 'text', delta: item.text });
    } else if (itemType === 'reasoning' && typeof item.text === 'string' && item.text) {
      onChunk({ type: 'thinking', delta: `${item.text}\n` });
    } else if (itemType === 'command_execution') {
      const cmd = String(item.command ?? '').slice(0, 200);
      const out = String(item.aggregated_output ?? item.output ?? '').slice(0, 1200);
      onChunk({
        type: 'thinking',
        delta: `[Command] ${cmd}${item.exit_code !== undefined ? ` (exit ${item.exit_code})` : ''}${out ? `\n${out}` : ''}\n`,
      });
    } else if (itemType === 'file_change') {
      onChunk({
        type: 'thinking',
        delta: `[File changes] ${JSON.stringify(item.changes ?? item.files ?? '').slice(0, 300)}\n`,
      });
    } else if (itemType === 'mcp_tool_call') {
      onChunk({
        type: 'thinking',
        delta: `[MCP] ${item.server ?? ''}/${item.tool ?? item.name ?? ''}\n`,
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
        totalTokens:
          (u.input_tokens ?? 0) + (u.output_tokens ?? 0) || undefined,
      },
    });
    return;
  }

  if (type === 'turn.failed' || type === 'error') {
    const errObj = obj.error as Record<string, unknown> | string | undefined;
    const msg =
      (typeof errObj === 'string' && errObj) ||
      (errObj && typeof errObj === 'object' && typeof errObj.message === 'string' ? errObj.message : undefined) ||
      (typeof obj.message === 'string' ? obj.message : 'Codex turn failed.');
    onChunk({ type: 'error', error: msg });
  }
}

export const codexCliProvider: AgentProvider = {
  id: 'codex-cli',
  displayName: 'Codex (Subscription CLI)',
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
  ): Promise<void> {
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

    const processLine = (line: string) =>
      handleCodexStreamLine(line, state, onChunk);

    await executeCliStream({
      cliKey: 'codex',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      permissionMode: modelConfig.permissionMode,
      cliResumeId: modelConfig.cliSessionId,
      signal: workspaceContext.signal,
      onStdout: (chunk) => {
        lineBuffer += chunk;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const l of lines) processLine(l);
      },
      onStderr: (chunk) => {
        onChunk({ type: 'thinking', delta: chunk });
      },
      onInfo: (chunk) => {
        onChunk({ type: 'thinking', delta: chunk });
      },
      onChunk,
    });

    if (lineBuffer.trim()) processLine(lineBuffer);
  },
};
