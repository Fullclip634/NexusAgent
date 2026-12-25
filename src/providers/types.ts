import type {
  CliToolKey,
  McpServerConfig,
  ModifiedWorkspaceFile,
  ProviderId,
} from '../types';

export type { McpServerConfig };

export type ProviderTransport = 'http' | 'cli' | 'mcp';

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
  parseError?: string;
}

export interface ToolResultMessage {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
}

export interface ProviderMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  toolCalls?: ToolCallRequest[];
  toolResults?: ToolResultMessage[];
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
  /** Enabled MCP servers attached to the run (native config or tool-call bridge). */
  mcpServers?: McpServerConfig[];
  /** Native function-calling tool definitions (Direct API providers). */
  tools?: AgentToolDefinition[];
  /** Persistent Claude CLI session ID for `--resume`. */
  cliSessionId?: string;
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

export type StreamChunkType =
  | 'text'
  | 'thinking'
  | 'modified_files'
  | 'tool_calls'
  | 'session_id'
  | 'done'
  | 'error';

export interface StreamChunk {
  type: StreamChunkType;
  delta?: string;
  error?: string;
  modifiedFiles?: ModifiedWorkspaceFile[];
  toolCalls?: ToolCallRequest[];
  sessionId?: string;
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
