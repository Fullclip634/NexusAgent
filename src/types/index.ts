export type ThemeMode = 'dark' | 'light';

export type CliToolKey =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'copilot'
  | 'codebuddy'
  | 'cline';

export type CliProviderId =
  | 'claude-cli'
  | 'codex-cli'
  | 'antigravity-cli'
  | 'opencode-cli'
  | 'copilot-cli'
  | 'codebuddy-cli'
  | 'cline-cli';

export type StaticApiProviderId = 'anthropic' | 'openai' | 'gemini';

export type OpenAiCompatibleProviderId = `openai-compatible:${string}`;

/** `custom` is retained only for migrating pre-connection settings/threads. */
export type ApiProviderId =
  | StaticApiProviderId
  | OpenAiCompatibleProviderId
  | 'custom';

export type ProviderId = CliProviderId | ApiProviderId;

export type OpenAIApiStyle = 'chat_completions' | 'responses';

export type PromptMode = 'agentic' | 'chat';

export type PermissionMode = 'plan' | 'ask' | 'auto_edit' | 'full_auto';

export type DrawerTab = 'preview' | 'inspector';

export type FileEditStatus = 'pending' | 'accepted' | 'rejected' | 'error';

export type ArtifactType = 'html' | 'svg' | 'markdown';

export interface TokenUsageInfo {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
}

export interface CliStatus {
  provider: CliToolKey;
  binaryName: string;
  resolvedPath: string | null;
  installed: boolean;
  version: string | null;
  loginCommand: string;
  authHint: string;
}

export interface CliProviderSettings {
  binaryPath: string;
  customArgs: string;
}

export interface ModifiedWorkspaceFile {
  relativePath: string;
  status: string;
  originalContent: string;
  currentContent: string;
  isNew?: boolean;
  isDeleted?: boolean;
  originalBase64?: string;
  currentBase64?: string;
}

/** Serializable tool-call / tool-result transcript retained for follow-up turns. */
export interface ToolTranscriptMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  thinkingBlocks?: Array<{ type?: string; text: string; signature?: string; data?: string }>;
  toolCalls?: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    rawArguments?: string;
    parseError?: string;
    thoughtSignature?: string;
  }>;
  toolResults?: Array<{
    toolCallId: string;
    name: string;
    content: string;
    isError?: boolean;
  }>;
  responseOutputItems?: unknown[];
}

export interface ModelPreset {
  id: string;
  label: string;
  providerId: ProviderId;
  contextWindow?: string;
  supportsThinking?: boolean;
  supportsVision?: boolean;
  defaultApiStyle?: OpenAIApiStyle;
  isCli?: boolean;
}

export interface ProviderSettings {
  apiKey: string;
  baseUrl: string;
  customModel: string;
  openAiApiStyle?: OpenAIApiStyle;
  /** User-facing display name for named OpenAI-compatible connections. */
  name?: string;
  /** Preset key used to prefill this connection (e.g. `deepseek`). */
  preset?: string;
}

export type ProviderSettingsMap = {
  anthropic: ProviderSettings;
  openai: ProviderSettings;
  gemini: ProviderSettings;
  custom?: ProviderSettings;
  [providerId: string]: ProviderSettings | undefined;
};

export type McpTransport = 'stdio' | 'http' | 'sse';

export interface McpServerConfig {
  id: string;
  name: string;
  /** `stdio` runs a local process (default); `http` is Streamable HTTP; `sse` is legacy HTTP+SSE. */
  transport?: McpTransport;
  command: string;
  args: string[];
  /** Endpoint URL for remote transports (`http` / `sse`). */
  url?: string;
  /** HTTP headers for remote transports; values live in the OS keychain. */
  headers?: Record<string, string>;
  /** Names of header values stored in the OS keychain. */
  headerKeys?: string[];
  env?: Record<string, string>;
  /** Names of env vars whose secret values live in the OS keychain. */
  envKeys?: string[];
  enabled: boolean;
}

export interface AppSettings {
  theme: ThemeMode;
  promptMode: PromptMode;
  temperature: number;
  maxTokens: number;
  /** Optional reasoning effort for OpenAI reasoning models (`low` | `medium` | `high`). */
  reasoningEffort?: string;
  /** Maximum native tool-call rounds per turn (default 20, clamped 1..60). */
  maxToolRounds?: number;
  customSystemPrompt: string;
  permissionMode: PermissionMode;
  /** Route local CLI permission prompts (Claude Code, CodeBuddy, Codex) to the in-app approval dialog (default true). */
  cliApprovalBridge?: boolean;
  mcpServers: McpServerConfig[];
  cliProviders: Record<CliToolKey, CliProviderSettings>;
  providers: ProviderSettingsMap;
}

export interface WorkspaceNode {
  name: string;
  path: string;
  relativePath: string;
  isDir: boolean;
  children?: WorkspaceNode[];
}

export interface AttachedFile {
  path: string;
  relativePath: string;
  name: string;
  content: string;
  size: number;
  mimeType?: string;
}

export interface FileEditProposal {
  id: string;
  path: string;
  proposedContent: string;
  originalContent?: string;
  status: FileEditStatus;
  errorMessage?: string;
  appliedAt?: number;
}

export interface ArtifactItem {
  id: string;
  title: string;
  type: ArtifactType;
  content: string;
  language?: string;
  messageId: string;
  createdAt: number;
}

export type TaskStatus = 'pending' | 'in_progress' | 'done';

export interface TaskItem {
  id: string;
  content: string;
  status: TaskStatus;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  /** Live task checklist for this turn (from update_tasks or CLI todo events). */
  tasks?: TaskItem[];
  attachments?: AttachedFile[];
  providerId?: ProviderId;
  model?: string;
  createdAt: number;
  isStreaming?: boolean;
  error?: string;
  isCompactSummary?: boolean;
  localOnly?: boolean;
  turnRolledBack?: boolean;
  tokenUsage?: TokenUsageInfo;
  fileEditStatuses?: Record<
    string,
    {
      status: FileEditStatus;
      errorMessage?: string;
      originalContent?: string;
      /** True when accepting this edit created a brand-new file (reject must delete it). */
      wasNew?: boolean;
    }
  >;
  detectedFiles?: ModifiedWorkspaceFile[];
  modifiedFilesTruncated?: boolean;
  rolledBackPaths?: string[];
  attachedImages?: Array<{ data: string; mimeType: string }>;
  contextMessages?: ToolTranscriptMessage[];
}

export interface Thread {
  id: string;
  title: string;
  providerId: ProviderId;
  model: string;
  openAiApiStyle?: OpenAIApiStyle;
  messages: ChatMessage[];
  workspacePath: string | null;
  cliSessionIds?: Partial<Record<ProviderId, string>>;
  createdAt: number;
  updatedAt: number;
}

export interface InspectorState {
  mode: 'file' | 'diff';
  path: string;
  relativePath: string;
  language: string;
  originalContent: string;
  modifiedContent: string;
  originalBase64?: string;
  editId?: string;
  messageId?: string;
  isDirty?: boolean;
  proposedBaseline?: string;
  editStatus?: FileEditStatus;
}

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
}
