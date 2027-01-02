export type ThemeMode = 'dark' | 'light';

export type CliToolKey =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'copilot'
  | 'codebuddy'
  | 'cline'
  | 'gemini'
  | 'kilo'
  | 'pi'
  | 'hermes'
  | 'cursor'
  | 'grok';

export type CliProviderId =
  | 'claude-cli'
  | 'codex-cli'
  | 'antigravity-cli'
  | 'opencode-cli'
  | 'copilot-cli'
  | 'codebuddy-cli'
  | 'cline-cli'
  | 'gemini-cli'
  | 'kilo-cli'
  | 'pi-cli'
  | 'hermes-cli'
  | 'cursor-cli'
  | 'grok-cli';

export type StaticApiProviderId = 'anthropic' | 'openai' | 'gemini';

export type OpenAiCompatibleProviderId = `openai-compatible:${string}`;

/** `custom` is retained only for migrating pre-connection settings/threads. */
export type ApiProviderId =
  | StaticApiProviderId
  | OpenAiCompatibleProviderId
  | 'custom';

export type ProviderId = CliProviderId | ApiProviderId;

export type OpenAIApiStyle = 'chat_completions' | 'responses';

/** How a provider should send reasoning/thinking parameters for a model. */
export type ReasoningMode = 'auto' | 'on' | 'off';

export type PromptMode = 'agentic' | 'chat';

export type PermissionMode = 'plan' | 'ask' | 'auto_edit' | 'full_auto';

export type DrawerTab = 'preview' | 'inspector' | 'git' | 'github' | 'tasks';

export type FileEditStatus = 'pending' | 'accepted' | 'rejected' | 'error';

export type ArtifactType = 'html' | 'svg' | 'markdown';

export interface TokenUsageInfo {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  /**
   * Tokens the CLI reported for the latest request's full context window
   * (input + cache read/write). Used to show real context usage for CLIs.
   */
  contextTokens?: number;
}

/** One account rate-limit / quota window reported by a local CLI. */
export interface RateLimitWindowInfo {
  id: string;
  label: string;
  /** Percentage of the allowance used (can exceed 100). */
  usedPercent: number;
  /** Rolling window length in minutes when the CLI reports it. */
  windowMinutes?: number;
  /** Unix epoch seconds when the window resets. */
  resetsAt?: number;
  /** Human-readable reset time when the CLI only provides text. */
  resetsAtText?: string;
  /** Remaining percentage (Antigravity quota buckets). */
  remainingPercent?: number;
}

/** Last known account limits for a CLI, either live from a run or fetched on demand. */
export interface CliUsageSnapshot {
  provider: CliToolKey;
  windows: RateLimitWindowInfo[];
  plan?: string | null;
  /** Text summary returned by the CLI (Claude `/usage`). */
  summaryText?: string | null;
  error?: string | null;
  source: 'live' | 'cli';
  fetchedAt: number;
}

export type CliAuthState = 'signed_in' | 'signed_out' | 'unknown' | 'error';

/** Where the context window shown in the composer came from. */
export type ContextWindowSource = 'settings' | 'runtime' | 'catalog' | 'family' | 'none';

export interface CliCapabilities {
  modelFlag: string | null;
  effortFlag: string | null;
  effortValues: string[];
  supportsStreamJson: boolean;
  supportsModelListing: boolean;
  rawHelpAvailable: boolean;
}

export interface CliModelInfo {
  id: string;
  label?: string | null;
  effortLevels?: string[];
  defaultEffort?: string | null;
  /** Context window reported by the CLI's own model catalog (e.g. "272000"). */
  contextWindow?: string | null;
}

/** Result of signing out of a local CLI. */
export interface CliLogoutResult {
  ok: boolean;
  message: string;
  /** Credential files removed by the file-based fallback. */
  removed: string[];
  usedCommand: boolean;
  /** True when an external terminal was opened for an interactive logout. */
  interactive: boolean;
}

export interface CliStatus {
  provider: CliToolKey;
  binaryName: string;
  resolvedPath: string | null;
  installed: boolean;
  version: string | null;
  loginCommand: string;
  authHint: string;
  /** Sign-in state probed from the CLI itself (falls back to "unknown"). */
  auth?: CliAuthState;
  authDetail?: string | null;
  authMethod?: string | null;
  loginExpiresAt?: string | null;
  /** Models discovered from the installed CLI version, never a stale fixed list. */
  models?: CliModelInfo[];
  modelsError?: string | null;
  capabilities?: CliCapabilities;
  checkedAt?: number;
}

/**
 * How a CLI can be installed: `npm` means NexusAgent can run the official
 * `npm install -g` command itself; `manual` means the vendor ships an install
 * script that stays in the user's hands.
 */
export type CliInstallMethod = 'npm' | 'manual';

export interface CliInstallPlan {
  provider: CliToolKey;
  method: CliInstallMethod;
  /** The exact command shown to the user. */
  command: string;
  available: boolean;
  packageManager: string | null;
  packageManagerVersion: string | null;
  /** Why automatic installation is unavailable, when it is. */
  reason: string | null;
}

export interface CliInstallResult {
  provider: CliToolKey;
  installId: string;
  success: boolean;
  exitCode: number | null;
  cancelled: boolean;
  timedOut: boolean;
  command: string;
  message: string;
  outputTail: string[];
  durationMs: number;
}

/** Live state of the current (or last) one-click CLI install. */
export interface CliInstallState {
  provider: CliToolKey;
  installId: string;
  phase: 'running' | 'done' | 'failed' | 'cancelled';
  /** Recent npm output lines, oldest first. */
  lines: string[];
  /** Final explanation once the install stops running. */
  message: string | null;
}

export interface CliProviderSettings {
  binaryPath: string;
  customArgs: string;
  /** Extra model IDs (comma or newline separated) shown in the model picker. */
  customModels?: string;
  /** Optional effort-level override (comma separated); auto-detected when empty. */
  effortValues?: string;
  /** Run timeout in minutes; 0/undefined waits until the CLI exits. */
  timeoutMinutes?: number;
  /** Optional flag overrides for future CLI releases (auto-detected when empty). */
  modelFlag?: string;
  effortFlag?: string;
  /** Optional context-window hint for the context meter (e.g. "200k"). */
  contextWindow?: string;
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
  /** OpenRouter normalized reasoning blocks, echoed back on assistant tool-call turns. */
  reasoningDetails?: unknown[];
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

export interface ModelCatalogEntry {
  /** Human display name advertised by the provider's model catalog (e.g. "DeepSeek-V4.1-Flash"). */
  displayName?: string;
  /** Context window advertised by the provider's model catalog. */
  contextLength?: number;
  /** True when the provider lists the model at zero prompt and completion price. */
  free?: boolean;
  /** Advertised price in USD per input token (OpenRouter reports per-token prices). */
  promptPricePerToken?: number;
  /** Advertised price in USD per output token. */
  completionPricePerToken?: number;
  /** Reasoning effort tiers the catalog advertises for this model (e.g. OpenRouter `reasoning.supported_efforts`). */
  effortLevels?: string[];
  /** Default effort tier advertised by the catalog, when present. */
  defaultEffort?: string | null;
  /** Unix ms timestamp when the catalog says the model expires (OpenRouter `expiration_date`). */
  expiresAt?: number;
  /** True when the catalog says reasoning cannot be disabled (OpenRouter `reasoning.mandatory`). */
  reasoningMandatory?: boolean;
  /** Catalog default for reasoning when the user has not chosen (OpenRouter `reasoning.default_enabled`). */
  reasoningDefaultEnabled?: boolean;
}

/** Result of the last live check against an API provider (session only). */
export interface ConnectionCheck {
  state: 'ok' | 'error';
  checkedAt: number;
  latencyMs?: number;
  modelCount?: number;
  detail?: string;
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
  /** Models discovered from the provider's `/models` endpoint (cached, never secrets). */
  models?: string[];
  /** Metadata discovered with the model list (context length, free pricing). */
  modelCatalog?: Record<string, ModelCatalogEntry>;
  modelsFetchedAt?: number;
  /** User-added model IDs kept even if the provider does not list them. */
  customModels?: string[];
  /** Optional reasoning-effort options override; provider defaults apply when empty. */
  effortLevels?: string[];
  /** Auto-detect from the model name, or force modern reasoning params on/off. */
  reasoningMode?: ReasoningMode;
  /**
   * Use the provider's server-side web search (Anthropic web_search tool,
   * OpenAI Responses web_search, Gemini Google Search grounding) instead of
   * NexusAgent's built-in web_search / web_fetch tools.
   */
  nativeWebSearch?: boolean;
  /** Optional context-window override (e.g. "200k", "1M", "128000"). */
  contextWindow?: string;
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
  /** Fallback reasoning effort when a thread has no per-model override. */
  reasoningEffort?: string;
  /** Maximum native tool-call rounds per turn (default 20, clamped 1..60). */
  maxToolRounds?: number;
  customSystemPrompt: string;
  permissionMode: PermissionMode;
  /** Route local CLI permission prompts (Claude Code, CodeBuddy, Codex) to the in-app approval dialog (default true). */
  cliApprovalBridge?: boolean;
  /** Show a desktop notification when a turn finishes while the window is unfocused (default true). */
  notifyOnTurnEnd?: boolean;
  /** Let the model spawn subagents on its own in direct API chats (default false = only via @mention, /subagent or the composer chip). */
  subagentsAuto?: boolean;
  /** Skill SKILL.md paths the user turned off in Settings → Agent & Behavior → Skills. */
  disabledSkills?: string[];
  /** Monthly spend warning threshold in USD; 0 or unset turns the warning off. */
  monthlyBudgetUsd?: number;
  /**
   * Keep the app running in the background: closing the window hides it and
   * leaves a tray icon, so scheduled tasks keep firing (default false).
   */
  keepRunningInBackground?: boolean;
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

export interface GitFileStatus {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  oldPath?: string | null;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
  error?: string | null;
}

export interface GitDiffContent {
  original: string;
  modified: string;
  isBinary: boolean;
  originalExists: boolean;
  modifiedExists: boolean;
}

export interface GitBranch {
  name: string;
  current: boolean;
}

export interface GitWorktreeInfo {
  path: string;
  branch: string | null;
  head: string | null;
  isMain: boolean;
  detached: boolean;
  prunable: boolean;
  bare: boolean;
  /** Absolute path of the main working tree that owns this worktree. */
  repoRoot: string;
}

export interface AttachedFile {
  path: string;
  relativePath: string;
  name: string;
  content: string;
  size: number;
  mimeType?: string;
  /** Where the file came from: the open workspace or the user's computer. */
  source?: 'workspace' | 'upload';
  /** True when only the absolute path is passed (video, audio, archives) instead of its content. */
  referenceOnly?: boolean;
}

/** A file picked from disk, already read by the desktop shell or the browser. */
export interface LocalFileInput {
  name: string;
  path: string;
  size: number;
  mimeType?: string | null;
  kind: 'text' | 'image' | 'binary' | 'document';
  text?: string | null;
  base64?: string | null;
}

export interface PendingImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  data: string;
}

/** A PDF attached to a prompt; sent natively to models that accept documents. */
export interface PendingDocumentAttachment {
  id: string;
  name: string;
  mimeType: string;
  /** Base64 bytes of the original file. */
  data: string;
  /** Page count reported by the extractor, when known. */
  pages?: number;
  /** Text extracted for providers without native document input. */
  text?: string;
  /** True when extraction stopped at the page or character cap. */
  truncated?: boolean;
}

/** A PDF stored on a sent user message so it can be retried or resent. */
export interface AttachedDocument {
  name: string;
  mimeType: string;
  data: string;
  pages?: number;
  text?: string;
  truncated?: boolean;
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: AttachedFile[];
  images: PendingImageAttachment[];
  documents?: PendingDocumentAttachment[];
  createdAt: number;
}

export type ActivityKind =
  | 'tool'
  | 'command'
  | 'file'
  | 'mcp'
  | 'search'
  | 'web'
  | 'subagent'
  | 'task'
  | 'status';
export type ActivityStatus = 'running' | 'done' | 'error' | 'denied' | 'blocked' | 'stopped';

export interface SubagentActivityInfo {
  /** Agent name (built-in explore/plan/general or a custom agent). */
  name: string;
  model?: string;
  /** The task prompt handed to the subagent. */
  prompt?: string;
  /** Final summary returned to the parent model. */
  summary?: string;
  /** Total tokens used by the subagent run. */
  tokens?: number;
  error?: string;
  /** Tool steps performed by the subagent (shown when expanded). */
  steps?: Array<{ label: string; detail?: string; status: 'running' | 'done' | 'error' }>;
  /** Set when the subagent ran in an isolated Git worktree. */
  worktree?: { path: string; branch: string; kept: boolean };
  /** True when the subagent was launched with run_in_background. */
  background?: boolean;
}

export interface ActivityItem {
  id: string;
  kind: ActivityKind;
  label: string;
  detail?: string;
  status: ActivityStatus;
  startedAt: number;
  finishedAt?: number;
  /** Milliseconds spent waiting on an approval prompt during this step. */
  approvalWaitMs?: number;
  /** Details for kind === 'subagent' rows (prompt, summary, model, tokens). */
  subagent?: SubagentActivityInfo;
}

/** A shell command started in the background by the agent (not tied to one turn). */
export interface BackgroundTask {
  id: string;
  threadId: string;
  command: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  startedAt: number;
  finishedAt?: number;
  exitCode?: number | null;
  /** Combined stdout/stderr tail captured when the command finished. */
  output?: string;
  error?: string;
  /** Rust shell run id used to cancel the command. */
  runId: string;
}

export interface ThreadRunState {
  threadId: string;
  status: 'running' | 'waiting_approval' | 'stopping';
  providerId: ProviderId;
  model?: string;
  startedAt: number;
  lastActivityAt: number;
  activity?: ActivityItem;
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
  /** Wall-clock time spent actively reasoning, for the collapsed "Thought for Ns" label. */
  thinkingMs?: number;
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
  attachedDocuments?: AttachedDocument[];
  contextMessages?: ToolTranscriptMessage[];
  /** Live tool/command activity timeline for this assistant turn. */
  activities?: ActivityItem[];
  /** Name of the skill invoked with /skill-name for this user message. */
  skillName?: string;
  /** True when the user stopped this reply before it finished. */
  stopped?: boolean;
  /** True when the app closed mid-turn and this reply was persisted unfinished. */
  interrupted?: boolean;
  /** Estimated USD cost of this turn, from catalog pricing × reported tokens. */
  costUsd?: number;
}

export interface ThreadGoal {
  /** Durable objective the agent keeps working toward across automatic checkpoints. */
  objective: string;
  status: 'active' | 'paused' | 'done' | 'blocked';
  /** Automatic continuation prompts sent so far in the current run of this goal. */
  steps: number;
  createdAt: number;
  updatedAt: number;
  /** Why the goal was paused/blocked (cleared when resumed). */
  note?: string;
}

export interface Thread {
  id: string;
  title: string;
  /** Long-running `/goal` objective attached to this thread, if any. */
  goal?: ThreadGoal;
  providerId: ProviderId;
  model: string;
  /**
   * True while the thread has no real model choice yet (fresh install, or an
   * untouched thread whose provider is no longer usable). `providerId` is only
   * a placeholder in that state and must not be shown as a selection.
   */
  providerUnset?: boolean;
  /** Per-thread reasoning effort override (provider/model dependent). */
  effort?: string;
  /** Per-thread permission mode override; falls back to the global setting. */
  permissionMode?: PermissionMode;
  openAiApiStyle?: OpenAIApiStyle;
  messages: ChatMessage[];
  workspacePath: string | null;
  /** Set when this thread runs in a linked Git worktree; mirrors `workspacePath`. */
  worktreePath?: string;
  /** Branch checked out in the thread's worktree. */
  worktreeBranch?: string;
  /** Main repository folder that owns the worktree (used for cleanup). */
  worktreeRepoPath?: string;
  cliSessionIds?: Partial<Record<ProviderId, string>>;
  /** Allow the model to spawn subagents on its own for this thread (composer Subagents chip). */
  subagentsEnabled?: boolean;
  /** Mute OS notifications for this thread only. */
  muted?: boolean;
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
  /** 1-based line to reveal when a search result opens a file. */
  revealLine?: number;
  /** Short explanation shown under the file name for read-only diff previews. */
  diffLabel?: string;
}

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
  /** Optional one-click action shown on the toast (for example "Redo"). */
  actionLabel?: string;
  onAction?: () => void;
}

export interface RedoFileEntry {
  relativePath: string;
  /** Text to write back; null removes the file (it was created by the turn). */
  content: string | null;
  /** Disk state expected right now (after the undo); undefined skips the check. */
  expected?: string | null;
}

/** Snapshot of a file undo so it can be redone without re-running the agent. */
export interface RedoEntry {
  id: string;
  threadId: string;
  messageId: string;
  /** null when the whole reply was rolled back. */
  editId: string | null;
  label: string;
  files: RedoFileEntry[];
  /** Status to restore for a single edit. */
  previousStatus?: FileEditStatus;
  /** Message-level state to restore for a turn rollback. */
  previousStatuses?: ChatMessage['fileEditStatuses'];
  previousRolledBackPaths?: string[];
  previousTurnRolledBack?: boolean;
}

export type ScheduledTaskSchedule =
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string };

/** A saved prompt the app runs on a local schedule while it is open. */
export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  schedule: ScheduledTaskSchedule;
  enabled: boolean;
  createdAt: number;
  /** Epoch ms of the next due run, or null when disabled/unscheduled. */
  nextRunAt: number | null;
  lastRunAt: number | null;
  /** Short outcome label of the last run (sent / skipped: … / error: …). */
  lastStatus?: string;
  /** Thread created for the last run. */
  lastThreadId?: string;
}
