import type {
  CliToolKey,
  McpServerConfig,
  ModifiedWorkspaceFile,
  PermissionMode,
  ProviderId,
  TaskItem,
  TokenUsageInfo,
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
  thoughtSignature?: string;
}

export interface ToolResultMessage {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
  images?: Array<{ data: string; mimeType: string }>;
}

export interface ThinkingBlockData {
  type?: string;
  text: string;
  signature?: string;
  data?: string;
}

export interface ProviderMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  thinkingBlocks?: ThinkingBlockData[];
  attachedImages?: Array<{ data: string; mimeType: string }>;
  toolCalls?: ToolCallRequest[];
  toolResults?: ToolResultMessage[];
  /** Marks a `/compact` summary turn so CLI prompt builders never truncate it. */
  isCompactSummary?: boolean;
  /** Raw OpenAI Responses output items (reasoning + function_call) for stateless replay. */
  responseOutputItems?: unknown[];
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
  permissionMode?: PermissionMode;
  reasoningEffort?: string;
  /** Local CLI runner configuration (`claude`, `codex`, `antigravity`). */
  cliBinaryPath?: string;
  cliArgsOverride?: string[];
  sessionId?: string;
  /** Enabled MCP servers attached to the run. */
  mcpServers?: McpServerConfig[];
  /** Native function-calling tool definitions (Direct API providers). */
  tools?: AgentToolDefinition[];
  /** Persistent CLI session/conversation/thread ID for resume. */
  cliSessionId?: string;
  /** Route Claude Code permission prompts through NexusAgent's approval dialog. */
  approvalBridge?: boolean;
}

export interface WorkspaceContext {
  workspacePath: string | null;
  fileTreeSummary: string[];
  attachedFiles: Array<{
    relativePath: string;
    content: string;
    mimeType?: string;
  }>;
  signal?: AbortSignal;
}

export type StreamChunkType =
  | 'text'
  | 'thinking'
  | 'modified_files'
  | 'tool_calls'
  | 'tasks'
  | 'session_id'
  | 'usage'
  | 'done'
  | 'error';

export interface StreamChunk {
  type: StreamChunkType;
  delta?: string;
  error?: string;
  modifiedFiles?: ModifiedWorkspaceFile[];
  modifiedFilesTruncated?: boolean;
  /** Full task checklist snapshot from a CLI todo event. */
  tasks?: TaskItem[];
  toolCalls?: ToolCallRequest[];
  sessionId?: string;
  usage?: TokenUsageInfo;
  thinkingBlocks?: ThinkingBlockData[];
  responseOutputItems?: unknown[];
}

export interface ProviderCapabilities {
  streaming: boolean;
  nativeThinking: boolean;
  supportsCustomBaseUrl: boolean;
  supportsResponsesApi?: boolean;
  supportsVision?: boolean;
  transport: ProviderTransport;
  cliToolKey?: CliToolKey;
}

export interface ProviderRunResult {
  startedNewSession?: boolean;
}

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
  ): Promise<ProviderRunResult | void>;
  /** Optional hook for dynamic model discovery. */
  listModels?(baseUrl: string, apiKey: string): Promise<string[]>;
}
