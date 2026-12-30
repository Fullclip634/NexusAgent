import type {
  ActivityKind,
  ActivityStatus,
  CliToolKey,
  McpServerConfig,
  ModelCatalogEntry,
  ModifiedWorkspaceFile,
  PermissionMode,
  ProviderId,
  RateLimitWindowInfo,
  ReasoningMode,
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
  /** PDFs sent natively (Anthropic document blocks, Gemini inline data, OpenAI Responses input_file). */
  attachedDocuments?: Array<{ name: string; mimeType: string; data: string }>;
  toolCalls?: ToolCallRequest[];
  toolResults?: ToolResultMessage[];
  /** Marks a `/compact` summary turn so CLI prompt builders never truncate it. */
  isCompactSummary?: boolean;
  /** Raw OpenAI Responses output items (reasoning + function_call) for stateless replay. */
  responseOutputItems?: unknown[];
  /** OpenRouter normalized reasoning blocks to replay on assistant tool-call turns. */
  reasoningDetails?: unknown[];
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
  /** Auto-detect reasoning shape from model name, or force it on/off. */
  reasoningMode?: ReasoningMode;
  /** Local CLI runner configuration (`claude`, `codex`, `antigravity`). */
  cliBinaryPath?: string;
  cliArgsOverride?: string[];
  sessionId?: string;
  /** Enabled MCP servers attached to the run. */
  mcpServers?: McpServerConfig[];
  /** Native function-calling tool definitions (Direct API providers). */
  tools?: AgentToolDefinition[];
  /** Add the provider's server-side web search tool (Anthropic / OpenAI Responses / Gemini). */
  nativeWebSearch?: boolean;
  /** Catalog: reasoning cannot be disabled (OpenRouter `reasoning.mandatory`). */
  reasoningMandatory?: boolean;
  /** Catalog: default reasoning-enabled state (OpenRouter `reasoning.default_enabled`). */
  reasoningDefaultEnabled?: boolean;
  /** Persistent CLI session/conversation/thread ID for resume. */
  cliSessionId?: string;
  /** Route local CLI permission prompts through NexusAgent's approval dialog. */
  approvalBridge?: boolean;
  /** Flag names discovered from the installed CLI's `--help` (null = use default). */
  cliModelFlag?: string | null;
  cliEffortFlag?: string | null;
  /** Per-run timeout in ms; 0/undefined waits until the CLI exits. */
  cliTimeoutMs?: number;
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
  | 'model'
  | 'reasoning_details'
  | 'activity'
  | 'modified_files'
  | 'tool_calls'
  | 'tasks'
  | 'session_id'
  | 'usage'
  | 'context_window'
  | 'rate_limit'
  | 'done'
  | 'error';

export interface ActivityUpdate {
  /** Stable id when a provider emits start/finish updates for the same tool call. */
  id?: string;
  kind: ActivityKind;
  label?: string;
  detail?: string;
  status: ActivityStatus;
  /** Present for kind === 'subagent' rows (prompt, summary, model, tokens). */
  subagent?: import('../types').SubagentActivityInfo;
}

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
  /** Context window size reported by the CLI for a model (e.g. "200000"). */
  contextWindow?: string;
  /** Model id the context window was reported for (optional). */
  contextWindowModel?: string;
  /** Live account rate-limit windows reported by the CLI. */
  rateLimits?: RateLimitWindowInfo[];
  thinkingBlocks?: ThinkingBlockData[];
  responseOutputItems?: unknown[];
  /** Actual model id the provider reports serving (e.g. OpenRouter alias routing). */
  resolvedModel?: string;
  /** OpenRouter normalized reasoning blocks accumulated for the round. */
  reasoningDetails?: unknown[];
  /** Tool/command activity update for the live progress timeline. */
  activity?: ActivityUpdate;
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

export interface ConnectionVerification {
  ok: boolean;
  /** HTTP status of the probe that decided the result, when available. */
  status?: number;
  /** Extra context for the user (e.g. "Key rejected (401)."). */
  detail?: string;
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
  /**
   * Optional authenticated probe used by "Test connection". Providers whose
   * model-list endpoint is public (OpenRouter) or that need a real API call
   * implement this so an invalid key is never reported as verified.
   */
  verifyConnection?(
    baseUrl: string,
    apiKey: string,
    model?: string,
  ): Promise<ConnectionVerification>;
  /** Optional hook for dynamic model discovery. */
  listModels?(baseUrl: string, apiKey: string): Promise<string[]>;
  /**
   * Optional discovery with metadata. Providers that advertise context windows
   * or pricing (OpenRouter, Gemini, Groq) implement this; callers fall back to
   * listModels when it is absent.
   */
  listModelCatalog?(baseUrl: string, apiKey: string): Promise<ModelCatalogResult>;
}

export interface ModelCatalogResult {
  ids: string[];
  entries: Record<string, ModelCatalogEntry>;
}
