import { createId } from '../lib/diffUtils';
import { buildCliPrompt, cliModelRunOptions, executeCliStream } from './cliBridge';
import {
  createClaudeStreamState,
  handleClaudeJsonLine,
  type ClaudeStreamState,
} from './claudeCli';
import { createChunkErrorGuard } from './streamErrors';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

/**
 * CodeBuddy CLI (WorkBuddy) emits Anthropic Claude Code-compatible
 * `stream-json` envelopes (`system`, `stream_event`, `assistant`, `result`)
 * when invoked with `-p --output-format stream-json --verbose
 * --include-partial-messages`, so its parser builds on the Claude adapters.
 */
export type CodebuddyStreamState = ClaudeStreamState;

export function createCodebuddyStreamState(): CodebuddyStreamState {
  return createClaudeStreamState();
}

export function handleCodebuddyStreamLine(
  line: string,
  state: CodebuddyStreamState,
  onChunk: (chunk: StreamChunk) => void,
) {
  handleClaudeJsonLine(line, state, onChunk, (plain) =>
    onChunk({ type: 'text', delta: plain }),
  );
}

export const codebuddyCliProvider: AgentProvider = {
  id: 'codebuddy-cli',
  displayName: 'CodeBuddy / WorkBuddy',
  shortName: 'CodeBuddy CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'codebuddy',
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
    const sessionId = modelConfig.sessionId ?? createId('cli-codebuddy');
    const state = createCodebuddyStreamState();
    let lineBuffer = '';
    const guard = createChunkErrorGuard(onChunk);

    const wrappedOnChunk = (chunk: StreamChunk) => {
      if (chunk.type === 'text' && chunk.delta) state.streamedAnyText = true;
      guard.emit(chunk);
    };

    const processLine = (line: string) =>
      handleCodebuddyStreamLine(line, state, wrappedOnChunk);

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
      cliKey: 'codebuddy',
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
      onChunk: wrappedOnChunk,
    });

    flushLineBuffer();

    if (
      !state.streamedAnyText &&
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
