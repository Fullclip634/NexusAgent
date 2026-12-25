import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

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
    const prompt = buildCliPrompt(messages, workspaceContext, modelConfig.systemPrompt);
    const sessionId = modelConfig.sessionId ?? createId('cli-codex');

    await executeCliStream({
      cliKey: 'codex',
      prompt,
      workspacePath: workspaceContext.workspacePath,
      sessionId,
      customBinary: modelConfig.cliBinaryPath,
      argsOverride: modelConfig.cliArgsOverride,
      signal: workspaceContext.signal,
      onStdout: (chunk) => {
        onChunk({ type: 'text', delta: chunk });
      },
      onStderr: (chunk) => {
        // Codex CLI streams reasoning traces and shell execution logs to stderr
        onChunk({ type: 'thinking', delta: chunk });
      },
      onInfo: (chunk) => {
        onChunk({ type: 'thinking', delta: chunk });
      },
      onChunk,
    });
  },
};
