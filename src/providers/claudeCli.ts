import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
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
}

export function createClaudeStreamState(): ClaudeStreamState {
  return {
    currentMsgSawText: false,
    currentMsgSawThinking: false,
    streamedAnyText: false,
    capturedSessionId: null,
  };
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

  try {
    const obj = JSON.parse(trimmed) as {
      type?: string;
      subtype?: string;
      event?: {
        type?: string;
        delta?: { type?: string; text?: string; thinking?: string };
      };
      message?: {
        content?: Array<{
          type?: string;
          text?: string;
          thinking?: string;
          name?: string;
          input?: unknown;
        }>;
      };
      content?: Array<{ type?: string; text?: string; thinking?: string }>;
      result?: string;
      delta?: { type?: string; text?: string; thinking?: string };
      session_id?: string;
    };

    if (
      typeof obj.session_id === 'string' &&
      obj.session_id.length > 0 &&
      !state.capturedSessionId
    ) {
      state.capturedSessionId = obj.session_id;
      onChunk({ type: 'session_id', sessionId: obj.session_id });
    }

    if (obj.type === 'stream_event' && obj.event?.type === 'message_start') {
      state.currentMsgSawText = false;
      state.currentMsgSawThinking = false;
      return;
    }

    // Unwrap stream_event envelopes used by `claude --output-format stream-json`
    if (obj.type === 'stream_event' && obj.event?.delta) {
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

    if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
      for (const block of obj.message.content) {
        if (block.type === 'thinking' && block.thinking && !state.currentMsgSawThinking) {
          onChunk({ type: 'thinking', delta: `${block.thinking}\n` });
        } else if (block.type === 'tool_use' && block.name) {
          const inputPreview =
            typeof block.input === 'object' && block.input !== null
              ? JSON.stringify(block.input).slice(0, 220)
              : '';
          onChunk({
            type: 'thinking',
            delta: `[Tool] ${block.name}${inputPreview ? ` ${inputPreview}` : ''}\n`,
          });
        } else if (block.type === 'text' && block.text && !state.currentMsgSawText) {
          state.streamedAnyText = true;
          onChunk({ type: 'text', delta: block.text });
        }
      }
      // Reset per-message flags so subsequent turns in multi-turn tool runs emit cleanly
      state.currentMsgSawText = false;
      state.currentMsgSawThinking = false;
      return;
    }

    if (obj.type === 'user' && Array.isArray(obj.content)) {
      return;
    }

    if (obj.type === 'system' && obj.subtype === 'init') {
      onChunk({ type: 'thinking', delta: '[Claude CLI] Session initialized\n' });
      return;
    }

    if (
      obj.type === 'result' &&
      !state.streamedAnyText &&
      typeof obj.result === 'string' &&
      obj.result.trim()
    ) {
      state.streamedAnyText = true;
      onChunk({ type: 'text', delta: obj.result });
      return;
    }
  } catch {
    state.streamedAnyText = true;
    emitFallback(`${line}\n`);
  }
}

export const claudeCliProvider: AgentProvider = {
  id: 'claude-cli',
  displayName: 'Claude (Subscription CLI)',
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
  ): Promise<void> {
    const prompt = buildCliPrompt(messages, workspaceContext, modelConfig.systemPrompt);
    const sessionId = modelConfig.sessionId ?? createId('cli-claude');
    let lineBuffer = '';
    const streamState = createClaudeStreamState();

    const wrappedOnChunk = (chunk: StreamChunk) => {
      if (chunk.type === 'text' && chunk.delta) {
        streamState.streamedAnyText = true;
      }
      onChunk(chunk);
    };

    const result = await executeCliStream({
      cliKey: 'claude',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      mcpServers: modelConfig.mcpServers,
      claudeSessionId: modelConfig.cliSessionId,
      signal: workspaceContext.signal,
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
        onChunk({ type: 'thinking', delta: chunk });
      },
      onInfo: (chunk) => {
        onChunk({ type: 'thinking', delta: chunk });
      },
      onChunk: wrappedOnChunk,
    });

    if (lineBuffer.trim()) {
      handleClaudeJsonLine(lineBuffer, streamState, wrappedOnChunk, (plain) =>
        wrappedOnChunk({ type: 'text', delta: plain }),
      );
    }

    if (result.usedFallback && !streamState.capturedSessionId) {
      onChunk({ type: 'session_id', sessionId: '' });
    }

    if (!streamState.streamedAnyText && !result.cancelled && result.exitCode === 0) {
      onChunk({
        type: 'text',
        delta: 'Completed with no text output. Check Thought / Tool Execution logs or workspace diffs.',
      });
    }
  },
};
