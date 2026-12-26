import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export interface OpenCodeStreamState {
  sessionId?: string;
  sawText: boolean;
  sawError: boolean;
  lastStepCost?: number;
}

export function createOpenCodeStreamState(): OpenCodeStreamState {
  return { sawText: false, sawError: false };
}

interface OpenCodeTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

/**
 * Parses JSONL events emitted by `opencode run --format json`.
 * Event shapes vary between OpenCode releases; the parser accepts both the
 * flat (`{ type, sessionID, part }`) and `properties`-wrapped envelopes.
 */
export function handleOpenCodeStreamLine(
  line: string,
  state: OpenCodeStreamState,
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
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      state.sawText = true;
      onChunk({ type: 'text', delta: `${line}\n` });
      return;
    }
  } catch {
    state.sawText = true;
    onChunk({ type: 'text', delta: `${line}\n` });
    return;
  }

  const props =
    obj.properties && typeof obj.properties === 'object'
      ? (obj.properties as Record<string, any>)
      : obj;
  const type = String(obj.type ?? props.type ?? '');
  const part =
    obj.part && typeof obj.part === 'object'
      ? (obj.part as Record<string, any>)
      : props.part && typeof props.part === 'object'
        ? (props.part as Record<string, any>)
        : undefined;

  const sessionId =
    (typeof obj.sessionID === 'string' && obj.sessionID) ||
    (typeof obj.session_id === 'string' && obj.session_id) ||
    (typeof props.sessionID === 'string' && props.sessionID) ||
    (typeof part?.sessionID === 'string' && part.sessionID) ||
    '';
  if (sessionId && !state.sessionId) {
    state.sessionId = sessionId;
    onChunk({ type: 'session_id', sessionId });
  }

  if (type === 'error' || obj.error || props.error) {
    const err = obj.error ?? props.error;
    const msg =
      (typeof err === 'string' && err) ||
      (err && typeof err === 'object' && typeof err.message === 'string'
        ? err.message
        : '') ||
      (typeof obj.message === 'string' && obj.message) ||
      'OpenCode reported an error.';
    state.sawError = true;
    onChunk({ type: 'error', error: msg });
    return;
  }

  if (type === 'text') {
    const text =
      (typeof part?.text === 'string' && part.text) ||
      (typeof props.text === 'string' && props.text) ||
      (typeof obj.text === 'string' && obj.text) ||
      '';
    if (text) {
      state.sawText = true;
      onChunk({ type: 'text', delta: text });
    }
    return;
  }

  if (type === 'reasoning' || type === 'thinking') {
    const text =
      (typeof part?.text === 'string' && part.text) ||
      (typeof props.text === 'string' && props.text) ||
      '';
    if (text) onChunk({ type: 'thinking', delta: text });
    return;
  }

  if (type === 'tool_use' || type === 'tool_call' || type === 'tool') {
    const name =
      (typeof part?.tool === 'string' && part.tool) ||
      (typeof part?.name === 'string' && part.name) ||
      (typeof props.tool === 'string' && props.tool) ||
      (typeof obj.tool === 'string' && obj.tool) ||
      'tool';
    onChunk({ type: 'thinking', delta: `[Tool] ${name}\n` });
    return;
  }

  if (type === 'step_finish') {
    const tokens = (part?.tokens ?? props.tokens ?? obj.tokens) as
      | OpenCodeTokens
      | undefined;
    const cost = part?.cost ?? props.cost ?? obj.cost;
    if (typeof cost === 'number') state.lastStepCost = cost;
    if (tokens && typeof tokens === 'object') {
      const input = tokens.input;
      const output = tokens.output;
      if (input !== undefined || output !== undefined) {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: input,
            outputTokens: output,
            cachedTokens: tokens.cache?.read,
            totalTokens:
              (input ?? 0) + (output ?? 0) > 0
                ? (input ?? 0) + (output ?? 0)
                : undefined,
          },
        });
      }
    }
    const reason = part?.reason ?? props.reason;
    if (typeof reason === 'string' && reason && reason !== 'stop') {
      onChunk({
        type: 'thinking',
        delta: `[OpenCode] Step finished: ${reason}\n`,
      });
    }
    return;
  }

  if (type === 'step_start') {
    return;
  }

  // Unknown valid JSON envelope — surface it rather than silently dropping content.
  state.sawText = true;
  onChunk({ type: 'text', delta: `${trimmed}\n` });
}

export const opencodeCliProvider: AgentProvider = {
  id: 'opencode-cli',
  displayName: 'OpenCode (Subscription CLI)',
  shortName: 'OpenCode CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'opencode',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-opencode');
    const state = createOpenCodeStreamState();
    let lineBuffer = '';

    const processLine = (line: string) => {
      handleOpenCodeStreamLine(line, state, onChunk);
    };

    const result = await executeCliStream({
      cliKey: 'opencode',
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
