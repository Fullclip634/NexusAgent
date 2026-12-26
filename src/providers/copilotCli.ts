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
  /** True when the next text block should be separated by a blank line. */
  needsSeparator?: boolean;
  /** Last fatal error message, used by the CLI bridge for exit-code reporting. */
  lastError?: string;
}

export function createCopilotStreamState(): CopilotStreamState {
  return {
    sawAllowedDelta: false,
    sawMessageDelta: false,
    sawText: false,
    sawError: false,
    needsSeparator: false,
  };
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
}

function extractErrorText(value: unknown, depth = 0): string {
  if (value === null || value === undefined || depth > 4) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const inner = extractErrorText(parsed, depth + 1);
        if (inner) return inner;
      } catch {
        // Not JSON — use the raw string.
      }
    }
    return value;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    for (const key of ['message', 'error', 'detail']) {
      const inner = extractErrorText(rec[key], depth + 1);
      if (inner) return inner;
    }
  }
  return '';
}

function formatToolResult(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        const rec = asRecord(item);
        if (!rec) return '';
        return (
          (typeof rec.text === 'string' && rec.text) ||
          (typeof rec.content === 'string' && rec.content) ||
          ''
        );
      })
      .filter(Boolean)
      .join('\n');
  }
  const rec = asRecord(value);
  if (!rec) return String(value);
  const parts: string[] = [];
  const content = formatToolResult(rec.content);
  if (content) parts.push(content);
  const detailed = formatToolResult(rec.detailedContent);
  if (detailed) parts.push(detailed);
  const result = formatToolResult(rec.result);
  if (result) parts.push(result);
  return parts.join('\n');
}

function emitText(state: CopilotStreamState, delta: string, onChunk: (chunk: StreamChunk) => void) {
  if (!delta) return;
  let text = delta;
  if (state.needsSeparator && state.sawText) {
    text = `\n\n${text}`;
  }
  state.needsSeparator = false;
  state.sawText = true;
  onChunk({ type: 'text', delta: text });
}

/**
 * Parses JSONL events from the GitHub Copilot CLI (`copilot --output-format json`).
 * Handles `assistant.message_delta`, `assistant.message`, `tool.*`, `result`,
 * and session lifecycle events. Valid JSON envelopes are never echoed into the
 * chat transcript.
 */
export function handleCopilotStreamLine(
  line: string,
  state: CopilotStreamState,
  onChunk: (chunk: StreamChunk) => void,
) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (!trimmed.startsWith('{')) {
    emitText(state, `${line}\n`, onChunk);
    return;
  }

  let obj: Record<string, any>;
  try {
    obj = JSON.parse(trimmed) as Record<string, any>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('bad');
  } catch {
    emitText(state, `${line}\n`, onChunk);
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
      emitText(state, delta, onChunk);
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
        emitText(state, content, onChunk);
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
    state.needsSeparator = true;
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
    const detailRaw = formatToolResult(data.result);
    const errText = extractErrorText(data.error);
    const detailParts: string[] = [];
    if (errText) detailParts.push(`error: ${errText}`);
    if (detailRaw) detailParts.push(detailRaw.slice(0, 500));
    const detail = detailParts.join('\n');
    onChunk({
      type: 'thinking',
      delta: `[Tool] ${name ? `${name} ` : ''}completed${detail ? `\n${detail}` : ''}\n`,
    });
    return;
  }

  if (type === 'session.error' || type === 'error') {
    const msg =
      extractErrorText(obj.error) ||
      extractErrorText(data.error) ||
      extractErrorText(data.message) ||
      extractErrorText(obj.message) ||
      'Copilot CLI reported an error.';
    state.sawError = true;
    state.lastError = msg;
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
      const msg =
        extractErrorText(data.error) ||
        extractErrorText(obj.error) ||
        `Copilot CLI reported exit code ${data.exitCode}.`;
      state.sawError = true;
      state.lastError = msg;
      onChunk({ type: 'error', error: msg });
    }
    return;
  }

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
    return;
  }

  if (type === 'assistant.turn_start') {
    state.sawMessageDelta = false;
    state.needsSeparator = true;
    return;
  }

  if (type === 'session.resume' || type === 'session.resumed') {
    onChunk({ type: 'thinking', delta: '[Copilot] Resumed previous session.\n' });
    return;
  }

  // Known noisy lifecycle envelopes and any unknown valid JSON are ignored so
  // raw JSON never leaks into the chat transcript.
  return;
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
  ) {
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
      mcpServers: modelConfig.mcpServers,
      cliResumeId: modelConfig.cliSessionId,
      signal: workspaceContext.signal,
      getParsedError: () => state.lastError,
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
    return result;
  },
};
