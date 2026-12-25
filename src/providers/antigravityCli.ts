import { createId } from '../lib/diffUtils';
import { buildCliPrompt, executeCliStream } from './cliBridge';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

export const antigravityCliProvider: AgentProvider = {
  id: 'antigravity-cli',
  displayName: 'Antigravity (Subscription CLI)',
  shortName: 'Antigravity CLI',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: false,
    transport: 'cli',
    cliToolKey: 'antigravity',
  },

  async sendMessage(
    messages: ProviderMessage[],
    modelConfig: ModelConfig,
    workspaceContext: WorkspaceContext,
    onChunk: (chunk: StreamChunk) => void,
  ): Promise<void> {
    const prompt = buildCliPrompt(messages, workspaceContext, modelConfig.systemPrompt);
    const sessionId = modelConfig.sessionId ?? createId('cli-antigravity');

    await executeCliStream({
      cliKey: 'antigravity',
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
        onChunk({ type: 'thinking', delta: chunk });
      },
      onInfo: (chunk) => {
        onChunk({ type: 'thinking', delta: chunk });
      },
      onChunk,
    });
  },
};
