import type {
  CliToolKey,
  ModifiedWorkspaceFile,
  ProviderId,
} from '../types';

export type ProviderTransport = 'http' | 'cli' | 'mcp';

export interface ProviderMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
}

export interface ModelConfig {
  providerId: ProviderId;
  model: string;
  apiKey: string;
  baseUrl: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  openAiApiStyle?: 'chat_completions' | 'responses';
  /** Local CLI runner configuration (`claude`, `codex`, `antigravity`). */
  cliBinaryPath?: string;
  cliArgsOverride?: string[];
  sessionId?: string;
  /** Reserved for future MCP server tool attachments. */
  mcpServers?: McpServerConfig[];
}

export interface WorkspaceContext {
  workspacePath: string | null;
  fileTreeSummary: string[];
  attachedFiles: Array<{
    relativePath: string;
    content: string;
  }>;
  signal?: AbortSignal;
}

export type StreamChunkType = 'text' | 'thinking' | 'modified_files' | 'done' | 'error';

export interface StreamChunk {
  type: StreamChunkType;
  delta?: string;
  error?: string;
  modifiedFiles?: ModifiedWorkspaceFile[];
}

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
}

export interface ProviderCapabilities {
  streaming: boolean;
  nativeThinking: boolean;
  supportsCustomBaseUrl: boolean;
  supportsResponsesApi?: boolean;
  transport: ProviderTransport;
  cliToolKey?: CliToolKey;
}

/**
 * Unified adapter interface supporting BOTH:
 * - Local Subscription CLI wrappers (`claude`, `codex`, `antigravity`)
 * - Direct HTTP SSE API providers (Anthropic, OpenAI, Gemini, Ollama / Custom)
 */
export interface AgentProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly shortName: string;
  readonly capabilities: ProviderCapabilities;
  sendMessage(
    messages: ProviderMessage[],
    modelConfig: ModelConfig,
    workspaceContext: WorkspaceContext,
    onChunk: (chunk: StreamChunk) => void,
  ): Promise<void>;
  /** Optional hook for dynamic model discovery (e.g. Ollama `/v1/models`). */
  listModels?(baseUrl: string, apiKey: string): Promise<string[]>;
}
