import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
import {
  createClaudeStreamState,
  handleClaudeJsonLine,
  type ClaudeStreamState,
} from './claudeCli';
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
  displayName: 'CodeBuddy / WorkBuddy (CLI)',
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
    let sawError = false;

    const wrappedOnChunk = (chunk: StreamChunk) => {
      if (chunk.type === 'error') sawError = true;
      if (chunk.type === 'text' && chunk.delta) state.streamedAnyText = true;
      onChunk(chunk);
    };

    const processLine = (line: string) =>
      handleCodebuddyStreamLine(line, state, wrappedOnChunk);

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
      onChunk: wrappedOnChunk,
    });

    if (lineBuffer.trim()) processLine(lineBuffer);

    if (
      !state.streamedAnyText &&
      !sawError &&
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
