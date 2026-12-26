import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface CopilotStreamState {
  sessionId?: string;
  sawAllowedDelta: boolean;
  sawMessageDelta: boolean;
  sawText: boolean;
  sawError: boolean;
}

export function createCopilotStreamState(): CopilotStreamState {
  return {
    sawAllowedDelta: false,
    sawMessageDelta: false,
    sawText: false,
    sawError: false,
  };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
}

/**
 * Parses JSONL events from the GitHub Copilot CLI (`copilot --output-format json`).
 * Handles `assistant.message_delta`, `assistant.message`, `tool.*`, `result`,
 * and session lifecycle events.
 */
export function handleCopilotStreamLine(
  line: string,
  state: CopilotStreamState,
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
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('bad');
  } catch {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  const type = String(obj.type ?? '');
  const data = asRecord(obj.data) ?? obj;

  const sid =
    (typeof obj.sessionId === 'string' && obj.sessionId) ||
    (typeof obj.session_id === 'string' && obj.session_id) ||
    (typeof data.sessionId === 'string' && data.sessionId) ||
    (typeof data.session_id === 'string' && data.session_id) ||
    '';
  if (sid && !state.sessionId) {
    state.sessionId = sid;
    onChunk({ type: 'session_id', sessionId: sid });
  }

  if (type === 'assistant.message_delta') {
    const delta =
      (typeof data.deltaContent === 'string' && data.deltaContent) ||
      (typeof data.delta === 'string' && data.delta) ||
      (typeof data.content === 'string' && data.content) ||
      '';
    if (delta) {
      state.sawMessageDelta = true;
      state.sawText = true;
      onChunk({ type: 'text', delta });
    }
    return;
  }

  if (type === 'assistant.message') {
    if (!state.sawMessageDelta) {
      const content =
        (typeof data.content === 'string' && data.content) ||
        (typeof data.text === 'string' && data.text) ||
        '';
      if (content) {
        state.sawText = true;
        onChunk({ type: 'text', delta: content });
      }
    }
    const requests = Array.isArray(data.toolRequests) ? data.toolRequests : [];
    for (const req of requests) {
      const tool = asRecord(req);
      const name =
        (typeof tool?.name === 'string' && tool.name) ||
        (typeof tool?.toolName === 'string' && tool.toolName) ||
        'tool';
      onChunk({ type: 'thinking', delta: `[Tool] ${name}\n` });
    }
    state.sawMessageDelta = false;
    return;
  }

  if (type === 'assistant.reasoning_delta' || type === 'assistant.reasoning') {
    const delta =
      (typeof data.deltaContent === 'string' && data.deltaContent) ||
      (typeof data.content === 'string' && data.content) ||
      (typeof data.text === 'string' && data.text) ||
      '';
    if (delta) onChunk({ type: 'thinking', delta });
    return;
  }

  if (type === 'tool.execution_start') {
    const name =
      (typeof data.toolName === 'string' && data.toolName) ||
      (typeof data.name === 'string' && data.name) ||
      'tool';
    onChunk({ type: 'thinking', delta: `[Tool] ${name}\n` });
    return;
  }

  if (type === 'tool.execution_complete') {
    const name =
      (typeof data.toolName === 'string' && data.toolName) ||
      (typeof data.name === 'string' && data.name);
    const result = asRecord(data.result);
    const detail =
      (typeof result?.content === 'string' && result.content.slice(0, 500)) ||
      (typeof data.error === 'string' && `error: ${data.error}`) ||
      '';
    onChunk({
      type: 'thinking',
      delta: `[Tool] ${name ? `${name} ` : ''}completed${detail ? `\n${detail}` : ''}\n`,
    });
    return;
  }

  if (type === 'session.error' || type === 'error') {
    const err = obj.error ?? data.error ?? data.message;
    const msg =
      (typeof err === 'string' && err) ||
      (err && typeof err === 'object' && typeof err.message === 'string'
        ? err.message
        : '') ||
      'Copilot CLI reported an error.';
    state.sawError = true;
    onChunk({ type: 'error', error: msg });
    return;
  }

  if (type === 'result') {
    const usage = asRecord(data.usage);
    if (usage) {
      const input =
        typeof usage.inputTokens === 'number'
          ? usage.inputTokens
          : typeof usage.prompt_tokens === 'number'
            ? usage.prompt_tokens
            : undefined;
      const output =
        typeof usage.outputTokens === 'number'
          ? usage.outputTokens
          : typeof usage.completion_tokens === 'number'
            ? usage.completion_tokens
            : undefined;
      if (input !== undefined || output !== undefined) {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: input,
            outputTokens: output,
            totalTokens:
              (input ?? 0) + (output ?? 0) > 0 ? (input ?? 0) + (output ?? 0) : undefined,
          },
        });
      }
    }
    if (data.exitCode !== undefined && Number(data.exitCode) !== 0) {
      state.sawError = true;
      onChunk({
        type: 'error',
        error:
          (typeof data.error === 'string' && data.error) ||
          `Copilot CLI reported exit code ${data.exitCode}.`,
      });
    }
    return;
  }

  if (
    type === 'session.idle' ||
    type === 'session.start' ||
    type === 'session.model_change' ||
    type === 'assistant.turn_start' ||
    type === 'assistant.turn_end' ||
    type === 'assistant.usage'
  ) {
    if (type === 'assistant.usage') {
      const usage = asRecord(data.usage) ?? data;
      const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : undefined;
      const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : undefined;
      if (input !== undefined || output !== undefined) {
        onChunk({
          type: 'usage',
          usage: { inputTokens: input, outputTokens: output },
        });
      }
    }
    return;
  }

  // Unknown valid JSON is surfaced as text so JSON answers are never dropped.
  state.sawText = true;
  onChunk({ type: 'text', delta: `${trimmed}\n` });
}

export const copilotCliProvider: AgentProvider = {
  id: 'copilot-cli',
  displayName: 'GitHub Copilot (Subscription CLI)',
  shortName: 'Copilot CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'copilot',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-copilot');
    const state = createCopilotStreamState();
    let lineBuffer = '';

    const processLine = (line: string) => handleCopilotStreamLine(line, state, onChunk);

    const result = await executeCliStream({
      cliKey: 'copilot',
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
