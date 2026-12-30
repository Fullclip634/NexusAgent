import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { createStarterThread } from '../lib/starter';
import { createId, detectLanguageFromPath } from '../lib/diffUtils';
import { friendlyErrorMessage, toErrorMessage } from '../lib/errors';
import { pluralize } from '../lib/grammar';
import { EMPTY_REPLY_MESSAGE, isBlankAssistantReply } from '../lib/replyStatus';
import { isProviderUsable } from '../lib/providerReadiness';
import { extractArtifacts, extractFileEdits } from '../lib/parser';
import {
  buildMcpToolRegistry,
  executeAgentTool,
  filterBuiltinToolsForNativeSearch,
  filterBuiltinToolsForRuntime,
  filterBuiltinToolsForWorkspace,
  getAppHelpToolDefinition,
  getBuiltinToolDefinitions,
  isSecretFilePath,
  type ApprovalChoice,
  type ApprovalRequest,
} from '../lib/agentTools';
import {
  expandSlashPrompt,
  extractMentionedPaths,
  parseSlashCommand,
} from '../lib/slashCommands';
import {
  buildAgentToolDefinition,
  buildSubagentSystemPrompt,
  DEFAULT_SUBAGENT_TURNS,
  extractMentionedSubagents,
  getRegisteredSubagents,
  MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENT_TURNS,
  parseAgentMarkdown,
  resolveSubagent,
  subagentsDisabledNote,
  type SubagentDefinition,
} from '../lib/subagents';
import {
  buildProjectRulesBlock,
  buildSkillsCatalogBlock,
  filterEnabledSkills,
  invalidateProjectContextCache,
  isSkillDisabled,
  loadProjectRules,
  loadSkillContent,
  loadWorkspaceSkills,
  type SkillInfo,
} from '../lib/projectContext';
import {
  buildCompactionProviderMessages,
  buildCompactSummaryContent,
  COMPACT_INSTRUCTION,
  looksLikeUnsupportedToolsError,
  partitionForCompaction,
} from '../lib/compaction';
import type {
  ActivityUpdate,
  ModelConfig,
  ProviderMessage,
  ToolCallRequest,
  ToolResultMessage,
} from '../providers/types';
import {
  getKeychainBackend,
  loadMcpServerEnvSecrets,
  loadMcpServerHeaderSecrets,
  loadStoredApiKey,
  persistApiKey,
  resolveInitialApiKey,
  sanitizeSettingsForPersistence,
} from '../lib/keychain';
import { artifactTypeForPath } from '../lib/preview';
import { listMcpTools, type McpServerToolsReport } from '../lib/mcpBridge';
import {
  budgetState,
  budgetStateLabel,
  estimateCostUsd,
  getModelPricing,
  monthlySpendUsd,
} from '../lib/cost';
import { notifyTurnEnd } from '../lib/notifications';
import { stripControlTags } from '../lib/controlTags';
import {
  gitFileDiff,
  gitStatus,
  gitWorktreeAdd,
  gitWorktreeRemove,
  listCustomAgents,
} from '../lib/tauriBridge';
import {
  buildCliApprovalRequest,
  resolveCliApproval,
  type CliApprovalEvent,
} from '../lib/cliApprovals';
import { mergeRateLimitWindows } from '../lib/cliUsage';
import { extractPdfText } from '../lib/pdfText';
import {
  extractOfficeText,
  officeKindFromMime,
  officeKindFromName,
  officeMime,
} from '../lib/officeText';
import { readPersistedValue, writePersistedValue } from '../lib/storage';
import {
  CURRENT_SCHEMA_VERSION,
  migratePersistedState,
  normalizeStoredSchemaVersion,
  SCHEMA_VERSION_KEY,
} from '../lib/persistenceMigrations';
import type { DiagnosticsErrorEntry } from '../lib/diagnostics';
import {
  createWorkspaceEntry,
  deleteWorkspaceEntry,
  flattenTreePaths,
  isTauriRuntime,
  loadWorkspaceTree,
  pickWorkspaceFolder,
  readWorkspaceFileByRelative,
  readWorkspaceFileBytesBase64,
  renameWorkspaceEntry,
  revealWorkspacePathInOs,
  revertWorkspaceFile,
  saveTempAttachment,
  syncAllowedApiOrigins,
  writeWorkspaceFile,
} from '../lib/tauriBridge';
import {
  buildEffectiveSystemPrompt,
  cancelAgentCli,
  cancelCliInstall as cancelCliInstallRequest,
  CLI_AGENTIC_SYSTEM_PROMPT,
  CLI_PROVIDER_BY_TOOL,
  CLI_TOOL_KEYS,
  classifyToolActivity,
  DEFAULT_CLI_SETTINGS,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  DEFAULT_PROVIDER_SETTINGS,
  detectCliStatus,
  detectCliTools,
  fetchCliUsage,
  getApiCatalogEntry,
  getCliToolKey,
  getConnectionPreset,
  getEffortOptions,
  getProvider,
  installCliTool,
  isCliProvider,
  isConnectionConfigured,
  isOpenAiCompatibleProviderId,
  launchCliLogin,
  launchCliLogout,
  listenCliInstallProgress,
  NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT,
  NATIVE_TOOLS_SYSTEM_PROMPT,
  planCliInstalls,
  resolveApiModelId,
  resolveApiReasoningEffort,
  resolveCliReasoningEffort,
  splitCustomArgs,
  supportsNativeWebSearch,
  verifyProviderConnection,
} from '../providers';
import { CLI_TOOL_LABELS } from '../lib/cliStatus';
import type {
  ActivityItem,
  ActivityKind,
  ApiProviderId,
  AppSettings,
  ArtifactItem,
  AttachedDocument,
  AttachedFile,
  BackgroundTask,
  ChatMessage,
  CliInstallPlan,
  CliInstallState,
  CliProviderSettings,
  CliStatus,
  CliUsageSnapshot,
  ConnectionCheck,
  LocalFileInput,
  CliToolKey,
  DrawerTab,
  FileEditStatus,
  GitWorktreeInfo,
  InspectorState,
  ModifiedWorkspaceFile,
  SubagentActivityInfo,
  OpenAIApiStyle,
  PendingDocumentAttachment,
  PendingImageAttachment,
  PermissionMode,
  ProviderId,
  ProviderSettings,
  ProviderSettingsMap,
  QueuedMessage,
  RateLimitWindowInfo,
  RedoEntry,
  ThemeMode,
  Thread,
  ThreadRunState,
  ToastItem,
  TokenUsageInfo,
  ToolTranscriptMessage,
  WorkspaceNode,
} from '../types';
export type { PendingDocumentAttachment, PendingImageAttachment } from '../types';

function createDefaultCliProviders(): Record<CliToolKey, CliProviderSettings> {
  const entries = CLI_TOOL_KEYS.map((key) => [
    key,
    { ...DEFAULT_CLI_SETTINGS[key] },
  ]);
  return Object.fromEntries(entries) as Record<CliToolKey, CliProviderSettings>;
}

function createDefaultProviders(): ProviderSettingsMap {
  return {
    anthropic: { ...DEFAULT_PROVIDER_SETTINGS.anthropic },
    openai: { ...DEFAULT_PROVIDER_SETTINGS.openai },
    gemini: { ...DEFAULT_PROVIDER_SETTINGS.gemini },
    [DEFAULT_DEEPSEEK_CONNECTION_ID]: {
      ...DEFAULT_PROVIDER_SETTINGS[DEFAULT_DEEPSEEK_CONNECTION_ID]!,
    },
  };
}

function mergeProviders(saved?: ProviderSettingsMap): ProviderSettingsMap {
  const merged: ProviderSettingsMap = createDefaultProviders();
  if (!saved) return merged;
  for (const [providerId, cfg] of Object.entries(saved)) {
    if (!cfg) continue;
    const defaults =
      merged[providerId] ??
      DEFAULT_PROVIDER_SETTINGS[providerId] ?? {
        apiKey: '',
        baseUrl: '',
        customModel: '',
      };
    merged[providerId] = { ...defaults, ...cfg };
  }
  return merged;
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  promptMode: 'agentic',
  temperature: 0.2,
  maxTokens: 16384,
  customSystemPrompt: '',
  permissionMode: 'ask',
  mcpServers: [],
  cliProviders: createDefaultCliProviders(),
  providers: createDefaultProviders(),
};

const STORAGE_KEY_SETTINGS = 'settings_v1';
const STORAGE_KEY_THREADS = 'threads_v1';
const STORAGE_KEY_WORKSPACE = 'workspace_v1';
const STORAGE_KEY_CLI_USAGE = 'cli_usage_v1';
const STORAGE_KEY_CLI_CONTEXT_WINDOWS = 'cli_context_windows_v1';

let compactAbortController: AbortController | null = null;
let compactCliSessionId: string | null = null;
let compactThreadId: string | null = null;

interface ActiveRun {
  threadId: string;
  controller: AbortController;
  cliSessionId: string | null;
  providerId: ProviderId;
  startedAt: number;
}
const activeRuns = new Map<string, ActiveRun>();
/** Per-subagent abort controllers keyed by `${threadId}:${activityId}`. */
const subagentControllers = new Map<string, AbortController>();

/**
 * In-memory cache of MCP tool discovery. The Rust side keeps stdio/HTTP
 * sessions alive, so a second turn reuses both the sessions and this registry
 * instead of re-running `npx` or re-printing "Connecting…".
 */
let mcpToolsCache: { key: string; reports: McpServerToolsReport[] } | null = null;

function mcpCacheKeyFor(
  workspacePath: string | null,
  servers: { id: string; name: string; transport?: string; command: string; args: string[]; url?: string }[],
): string {
  return `${workspacePath ?? ''}::${JSON.stringify(
    servers.map((s) => [s.id, s.name, s.transport ?? 'stdio', s.command, s.args, s.url ?? '']),
  )}`;
}
const cliSessionToThread = new Map<string, string>();

interface PendingApprovalEntry {
  request: ApprovalRequest;
  resolve: (choice: ApprovalChoice) => void;
  threadId?: string;
}
interface PendingConfirmEntry {
  request: ConfirmRequest;
  resolve: (confirmed: boolean) => void;
}
const approvalQueue: PendingApprovalEntry[] = [];
const confirmQueue: PendingConfirmEntry[] = [];
const sessionGrants = new Set<string>();

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

function resolveCliFlag(
  override: string | undefined,
  detected: string | null | undefined,
  rawHelpAvailable: boolean | undefined,
): string | null {
  const clean = override?.trim();
  if (clean) {
    const lower = clean.toLowerCase();
    // Explicit opt-out for CLIs that should not receive this flag.
    if (lower === 'none' || lower === '-' || lower === 'off' || lower === 'disabled') {
      return '';
    }
    return clean;
  }
  if (rawHelpAvailable) return detected ?? '';
  return null;
}

/**
 * API providers report the prompt token count of the latest request, which is
 * the real size of the context window in use. CLIs report contextTokens
 * directly; for the rest we treat inputTokens as that figure.
 */
function withReportedContext(usage: TokenUsageInfo): TokenUsageInfo {
  if (usage.contextTokens !== undefined || usage.inputTokens === undefined) return usage;
  return { ...usage, contextTokens: usage.inputTokens };
}

function mergeTokenUsage(
  prev: TokenUsageInfo | undefined,
  next: TokenUsageInfo,
): TokenUsageInfo {
  const inputTokens = next.inputTokens ?? prev?.inputTokens;
  const outputTokens = next.outputTokens ?? prev?.outputTokens;
  const cachedTokens = next.cachedTokens ?? prev?.cachedTokens;
  const contextTokens = next.contextTokens ?? prev?.contextTokens;
  const summed = (inputTokens ?? 0) + (outputTokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    contextTokens,
    totalTokens: next.totalTokens ?? (summed > 0 ? summed : prev?.totalTokens),
  };
}

function sumTokenUsage(
  prev: TokenUsageInfo | undefined,
  round: TokenUsageInfo | undefined,
): TokenUsageInfo | undefined {
  if (!round) return prev;
  if (!prev) return round;
  const inputTokens = (prev.inputTokens ?? 0) + (round.inputTokens ?? 0);
  const outputTokens = (prev.outputTokens ?? 0) + (round.outputTokens ?? 0);
  const cachedTokens =
    prev.cachedTokens !== undefined || round.cachedTokens !== undefined
      ? (prev.cachedTokens ?? 0) + (round.cachedTokens ?? 0)
      : undefined;
  const totalSum = (prev.totalTokens ?? 0) + (round.totalTokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    contextTokens: round.contextTokens ?? prev.contextTokens,
    totalTokens: totalSum > 0 ? totalSum : inputTokens + outputTokens || undefined,
  };
}

/**
 * Chat messages that should be replayed to the provider for a new turn.
 * Drops the streaming assistant slot, local-only notices, and failed turns
 * that produced nothing: replaying a prompt whose turn errored before any
 * output would merge it with the next prompt (see
 * `normalizeConversationMessages`) and mislead the model. A failed turn that
 * did produce text or tool activity stays in history without its error flag
 * so the conversation keeps alternating.
 */
function buildRequestHistory(
  messages: ChatMessage[],
  currentAssistantId: string,
): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.id === currentAssistantId || m.localOnly) continue;
    if (m.error) {
      if (m.role !== 'assistant') continue;
      const producedOutput =
        Boolean(m.content.trim()) ||
        Boolean(m.contextMessages?.length) ||
        Boolean(m.activities?.length) ||
        Boolean(m.tasks?.length) ||
        Boolean(m.detectedFiles?.length);
      if (producedOutput) {
        out.push({ ...m, error: undefined });
      } else {
        const prev = out[out.length - 1];
        const prevRaw = messages[i - 1];
        if (prev && prev.role === 'user' && prevRaw && prev.id === prevRaw.id) {
          out.pop();
        }
      }
      continue;
    }
    out.push(m);
  }
  return out;
}

function normalizeConversationMessages(messages: ProviderMessage[]): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const m of messages) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.role === 'user' &&
      m.role === 'user' &&
      !prev.toolResults &&
      !m.toolResults
    ) {
      out[out.length - 1] = {
        ...prev,
        content:
          prev.content && m.content
            ? `${prev.content}\n\n${m.content}`
            : prev.content || m.content,
        ...(m.isCompactSummary || prev.isCompactSummary
          ? { isCompactSummary: true }
          : {}),
        ...(m.attachedImages || prev.attachedImages
          ? {
              attachedImages: [
                ...(prev.attachedImages ?? []),
                ...(m.attachedImages ?? []),
              ],
            }
          : {}),
        ...(m.attachedDocuments || prev.attachedDocuments
          ? {
              attachedDocuments: [
                ...(prev.attachedDocuments ?? []),
                ...(m.attachedDocuments ?? []),
              ],
            }
          : {}),
      };
    } else {
      out.push(m);
    }
  }
  return out;
}

function findSkillByName(skills: SkillInfo[], rawName: string): SkillInfo | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const target = norm(rawName);
  return skills.find((s) => norm(s.name) === target);
}

const apiKeySaveTimers: Partial<
  Record<ApiProviderId, ReturnType<typeof setTimeout>>
> = {};
const apiKeyErrorNotifiedAt: Partial<Record<ApiProviderId, number>> = {};

function persistSettings(settings: AppSettings) {
  void writePersistedValue(
    STORAGE_KEY_SETTINGS,
    sanitizeSettingsForPersistence(settings),
  );
}

function scheduleApiKeyPersist(
  providerId: ApiProviderId,
  apiKey: string,
  onError: (message: string) => void,
  onSuccess?: () => void,
) {
  const existing = apiKeySaveTimers[providerId];
  if (existing) clearTimeout(existing);
  apiKeySaveTimers[providerId] = setTimeout(() => {
    persistApiKey(providerId, apiKey)
      .then(() => {
        delete apiKeyErrorNotifiedAt[providerId];
        onSuccess?.();
      })
      .catch((err) => {
        const now = Date.now();
        const lastNotified = apiKeyErrorNotifiedAt[providerId] ?? 0;
        if (now - lastNotified > 8_000) {
          apiKeyErrorNotifiedAt[providerId] = now;
          onError(toErrorMessage(err));
        }
      });
  }, 500);
}

function syncProviderOrigins(settings: AppSettings) {
  void syncAllowedApiOrigins(
    Object.values(settings.providers)
      .map((cfg) => cfg?.baseUrl ?? '')
      .filter(Boolean),
  );
}

function defaultThreadTarget(
  settings: AppSettings,
  cliStatuses: CliStatus[],
): {
  providerId: ProviderId;
  model: string;
  /** No usable provider exists yet; callers should start neutral. */
  unset: boolean;
} {
  // Prefer any configured API connection (model from settings / preset /
  // last discovered catalog), then any connected local CLI. When nothing is
  // ready, stay neutral instead of pointing at a CLI that is not installed.
  for (const [id, cfg] of Object.entries(settings.providers)) {
    if (!cfg) continue;
    if (!isConnectionConfigured(id as ApiProviderId, settings.providers)) continue;
    const preset = getConnectionPreset(id as ApiProviderId, cfg);
    return {
      providerId: id as ApiProviderId,
      model: cfg.customModel.trim() || preset?.model || cfg.models?.[0] || '',
      unset: false,
    };
  }
  const cli = cliStatuses.find(
    (item) =>
      item.installed && item.auth !== 'signed_out' && item.auth !== 'error',
  );
  if (cli) {
    const providerId = CLI_PROVIDER_BY_TOOL[cli.provider];
    if (providerId) return { providerId, model: '', unset: false };
  }
  return { providerId: 'claude-cli', model: '', unset: true };
}

/** Applies a default target to an untouched thread, keeping the neutral flag in sync. */
function applyThreadTarget(thread: Thread, target: ReturnType<typeof defaultThreadTarget>): Thread {
  const { providerUnset: _previousUnset, ...rest } = thread;
  return {
    ...rest,
    providerId: target.providerId,
    model: target.model,
    ...(target.unset ? { providerUnset: true } : {}),
  };
}

/**
 * An untouched "New Thread" should not keep pointing at a CLI that was not
 * detected. Once detection finishes, move it to the same target a fresh
 * thread would pick — or to the neutral "Choose a model" state — unless the
 * user already chose something usable.
 */
function retargetUntouchedThread(
  thread: Thread,
  settings: AppSettings,
  cliStatuses: CliStatus[],
): Thread | null {
  if (thread.messages.length > 0) return null;
  if (!thread.providerUnset && isProviderUsable(thread.providerId, settings, cliStatuses)) {
    return null;
  }
  const target = defaultThreadTarget(settings, cliStatuses);
  if (
    target.providerId === thread.providerId &&
    target.model === thread.model &&
    Boolean(thread.providerUnset) === target.unset
  ) {
    return null;
  }
  return applyThreadTarget(thread, target);
}

function applyThemeClass(theme: ThemeMode) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.classList.toggle('light', theme === 'light');
}

/** Moves keyboard focus into the composer after the next paint. */
function focusComposerInput(): void {
  if (typeof document === 'undefined') return;
  window.requestAnimationFrame(() => {
    const input = document.getElementById('composer-input');
    if (input instanceof HTMLTextAreaElement) input.focus();
  });
}

const SLASH_THREAD_TITLES: Record<string, string> = {
  plan: 'Plan mode',
  help: 'Commands & help',
  review: 'Code review',
  explain: 'Code explanation',
  test: 'Tests',
  fix: 'Fix issue',
};

export function deriveThreadTitle(prompt: string): string {
  let clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Thread';
  // Title slash-command threads by what the user asked for, not by the command.
  const slash = parseSlashCommand(clean);
  if (slash?.kind === 'builtin') {
    clean = slash.args || SLASH_THREAD_TITLES[slash.name] || `/${slash.name}`;
  }
  return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
}

function mergeTurnModifiedFiles(
  existing: ModifiedWorkspaceFile[] | undefined,
  incoming: ModifiedWorkspaceFile[],
): ModifiedWorkspaceFile[] {
  const map = new Map<string, ModifiedWorkspaceFile>();
  for (const f of existing ?? []) {
    map.set(f.relativePath.replace(/\\/g, '/'), { ...f });
  }
  for (const f of incoming) {
    const key = f.relativePath.replace(/\\/g, '/');
    const prev = map.get(key);
    map.set(key, {
      ...f,
      relativePath: prev?.relativePath ?? f.relativePath,
      originalContent: prev ? prev.originalContent : f.originalContent,
      isNew: prev ? Boolean(prev.isNew) : f.isNew,
    });
  }
  return [...map.values()];
}

function collectInitialArtifact(thread: Thread | undefined): ArtifactItem | null {
  if (!thread) return null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const msg = thread.messages[i];
    if (msg.role !== 'assistant') continue;
    const found = extractArtifacts(msg.content, msg.id);
    if (found.length > 0) {
      const last = found[found.length - 1];
      return {
        ...last,
        messageId: msg.id,
        createdAt: msg.createdAt,
      };
    }
  }
  return null;
}

interface PersistedThreadsPayload {
  threads: Thread[];
  activeThreadId: string | null;
}

interface AppState {
  hydrated: boolean;
  settings: AppSettings;
  keychainBackend: string;
  keychainAvailable: boolean;
  /** Last failure to persist a provider's API key to the OS keychain, by provider id. */
  apiKeyErrors: Partial<Record<ApiProviderId, string>>;
  threads: Thread[];
  activeThreadId: string;
  workspacePath: string | null;
  fileTree: WorkspaceNode[];
  isLoadingTree: boolean;
  /** Custom subagent definitions discovered from .agents/agents and ~/.nexus/agents. */
  customAgents: SubagentDefinition[];
  /** Files that looked like agents but failed validation (shown in Settings). */
  customAgentErrors: Array<{ path: string; error: string }>;
  /** Discovered SKILL.md skills (workspace + user folders) for the Skills browser / slash menu. */
  skills: SkillInfo[];
  attachedFiles: AttachedFile[];
  pendingImages: PendingImageAttachment[];
  pendingDocuments: PendingDocumentAttachment[];

  cliStatuses: CliStatus[];
  isDetectingClis: boolean;
  /** Per-CLI sign-in / sign-out progress shown on the Settings CLI cards. */
  cliAuthBusy: Partial<Record<CliToolKey, 'signing_in' | 'signing_out'>>;
  /** Per-CLI one-click install plans reported by the desktop backend. */
  cliInstallPlans: Partial<Record<CliToolKey, CliInstallPlan>>;
  /** The running (or most recently finished) CLI install, if any. */
  cliInstall: CliInstallState | null;
  /** Context windows reported at runtime by CLI streams, keyed `${providerId}::${model}`. */
  cliContextWindows: Record<string, string>;
  /** Last known account rate-limit snapshots per CLI tool. */
  cliUsage: Partial<Record<CliToolKey, CliUsageSnapshot>>;
  cliUsageLoading: Partial<Record<CliToolKey, boolean>>;
  /** Result of the last live connection check / model fetch per API provider. */
  connectionChecks: Record<string, ConnectionCheck>;
  /** MCP tool discovery summary for the active workspace (null when none enabled). */
  mcpStatus: { total: number; connected: number; tools: number; errors: string[] } | null;

  isSidebarOpen: boolean;
  isDrawerOpen: boolean;
  drawerTab: DrawerTab;
  isTerminalOpen: boolean;
  activeArtifact: ArtifactItem | null;
  inspector: InspectorState | null;
  /** Background editor tabs kept open next to the active inspector file. */
  editorTabs: InspectorState[];
  isSettingsOpen: boolean;
  /** Provider/tab id the Settings dialog should open on (deep link), or null. */
  settingsTab: string | null;
  /** Checkpoints & rewind dialog (per-turn file snapshots). */
  isCheckpointsOpen: boolean;
  /** Built-in Help & getting started dialog. */
  isHelpOpen: boolean;
  /** Command palette / quick-open / search overlay mode (null when closed). */
  paletteMode: 'files' | 'commands' | 'threads' | 'search' | null;
  /** Threads with an active run (each thread runs independently). */
  runningThreadIds: string[];
  runStates: Record<string, ThreadRunState>;
  threadQueues: Record<string, QueuedMessage[]>;
  isCompacting: boolean;
  pendingApproval: ApprovalRequest | null;
  pendingConfirm: ConfirmRequest | null;
  toasts: ToastItem[];
  /** Session-only ring buffer of error toasts, shown in Settings → Diagnostics. */
  recentErrors: DiagnosticsErrorEntry[];
  /** In-memory stack of undone file edits that can be redone (most recent last). */
  redoStack: RedoEntry[];
  /** Background shell tasks started by the agent (runtime only). */
  backgroundTasks: BackgroundTask[];

  hydrate: () => Promise<void>;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  updateSettings: (
    partial: Partial<Omit<AppSettings, 'providers' | 'cliProviders'>>,
  ) => void;
  updateProviderSettings: (
    providerId: ApiProviderId,
    partial: Partial<ProviderSettings>,
  ) => void;
  /** Writes an API key immediately (cancelling any debounced write) and reports the outcome. */
  persistApiKeyNow: (
    providerId: ApiProviderId,
    apiKey: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  removeApiConnection: (providerId: ApiProviderId) => Promise<void>;
  updateCliSettings: (
    tool: CliToolKey,
    partial: Partial<CliProviderSettings>,
  ) => void;
  /** Opens/closes Settings; `tab` deep-links to a provider or special tab (e.g. '__new__', 'clis', 'mcp', 'general'). */
  setSettingsOpen: (open: boolean, tab?: string) => void;
  setCheckpointsOpen: (open: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  /** Opens a read-only diff of a checkpoint file: current disk state → restore target. */
  previewCheckpointDiff: (messageId: string, relativePath: string) => Promise<void>;

  detectClis: () => Promise<void>;
  launchLogin: (tool: CliToolKey) => Promise<void>;
  /** Signs out of a CLI provider and re-probes its auth state, models and usage. */
  launchLogout: (tool: CliToolKey) => Promise<boolean>;
  /** Signs out, then opens the sign-in flow to switch accounts. */
  switchCliAccount: (tool: CliToolKey) => Promise<void>;
  /** Refreshes which CLIs can be installed automatically (probes npm once). */
  loadCliInstallPlans: () => Promise<void>;
  /** Runs the official install command for a CLI, then re-detects it. */
  startCliInstall: (tool: CliToolKey) => Promise<void>;
  cancelCliInstall: () => Promise<void>;
  clearCliInstall: () => void;
  recordCliContextWindow: (
    providerId: ProviderId,
    model: string,
    contextWindow: string,
  ) => void;
  recordCliRateLimits: (tool: CliToolKey, windows: RateLimitWindowInfo[]) => void;
  refreshCliUsage: (tool: CliToolKey) => Promise<void>;

  setSidebarOpen: (open: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  setDrawerTab: (tab: DrawerTab) => void;
  setTerminalOpen: (open: boolean) => void;
  openArtifact: (artifact: ArtifactItem) => void;

  selectWorkspaceFolder: () => Promise<void>;
  refreshWorkspaceTree: () => Promise<void>;
  /** Re-reads custom subagent definitions for the active workspace + user folder. */
  refreshCustomAgents: () => Promise<void>;
  /** Re-reads installed skills (clears the 20s skill cache first). */
  refreshSkills: (workspaceRoot?: string | null) => Promise<void>;
  /** Turns one skill on or off (persisted by SKILL.md path). */
  toggleSkillDisabled: (path: string, disabled: boolean) => void;
  clearWorkspace: () => Promise<void>;
  createWorkspaceEntry: (relativePath: string, isDir: boolean) => Promise<void>;
  renameWorkspaceEntry: (oldRelativePath: string, newRelativePath: string) => Promise<void>;
  deleteWorkspaceEntry: (relativePath: string, isDir: boolean) => Promise<void>;
  revealWorkspaceEntry: (relativePath: string) => Promise<void>;
  attachFileFromTree: (node: WorkspaceNode) => Promise<void>;
  removeAttachment: (path: string) => void;
  clearAttachments: () => void;
  addPendingImage: (image: { name: string; mimeType: string; data: string }) => void;
  removePendingImage: (id: string) => void;
  clearPendingImages: () => void;
  addPendingDocument: (
    doc: Omit<PendingDocumentAttachment, 'id'>,
  ) => void;
  removePendingDocument: (id: string) => void;
  clearPendingDocuments: () => void;
  attachLocalFiles: (files: LocalFileInput[]) => Promise<void>;

  openFileInInspector: (node: WorkspaceNode) => Promise<void>;
  /** Opens a workspace file directly in the Preview tab (HTML/SVG/Markdown). */
  previewWorkspaceFile: (node: WorkspaceNode) => Promise<void>;
  /** Opens a read-only diff of a workspace file against HEAD (Git panel). */
  openGitDiff: (relativePath: string, staged?: boolean) => Promise<void>;
  /** Opens a workspace file and reveals a specific 1-based line. */
  openFileAtLine: (relativePath: string, line: number) => Promise<void>;
  setPaletteMode: (mode: 'files' | 'commands' | 'threads' | 'search' | null) => void;
  switchEditorTab: (relativePath: string) => void;
  closeEditorTab: (relativePath: string) => Promise<void>;
  openDiffInInspector: (params: {
    messageId: string;
    editId: string;
    relativePath: string;
    proposedContent: string;
    fallbackOriginal?: string;
    preferDiskOriginal?: boolean;
  }) => Promise<void>;
  updateInspectorModified: (value: string) => void;
  saveInspectorFile: () => Promise<void>;

  createThread: () => Promise<void>;
  /** Creates a linked Git worktree for `branch` and opens a thread inside it. */
  createThreadInWorktree: (branch: string) => Promise<boolean>;
  selectThread: (threadId: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => void;
  toggleThreadMuted: (threadId: string) => void;
  deleteThread: (threadId: string) => Promise<void>;
  setThreadModel: (
    providerId: ProviderId,
    model: string,
    apiStyle?: OpenAIApiStyle,
  ) => void;
  setThreadEffort: (effort: string | undefined) => void;
  /** Sets the active thread's permission mode (falls back to the global default). */
  setThreadPermissionMode: (mode: PermissionMode) => void;
  /** Allows subagents for this thread without an @mention (composer Subagents chip). */
  setThreadSubagentsEnabled: (threadId: string, enabled: boolean) => void;
  /** Stops one running subagent without stopping the rest of the turn. */
  stopSubagent: (threadId: string, activityId: string) => void;
  refreshProviderModels: (providerId: ApiProviderId, silent?: boolean) => Promise<string[]>;
  /** Fetches models without toasting; returns the error so callers can show it inline. */
  probeProviderModels: (
    providerId: ApiProviderId,
  ) => Promise<{ ok: boolean; ids: string[]; error?: string }>;
  /** Runs an authenticated, token-free request and records latency/model count. */
  testConnection: (providerId: ApiProviderId) => Promise<ConnectionCheck>;
  /** Records a connection check without re-probing (e.g. carrying a just-passed new-connection test onto the saved connection). */
  recordConnectionCheck: (providerId: ApiProviderId, check: ConnectionCheck) => void;

  sendMessage: (text: string) => Promise<void>;
  /** Removes a failed reply and re-runs the user message that produced it. */
  retryMessage: (messageId: string) => Promise<void>;
  editAndResendMessage: (messageId: string, newText: string) => Promise<void>;
  deleteMessage: (messageId: string) => Promise<void>;
  forkThreadFromMessage: (messageId: string) => Promise<void>;
  stopStreaming: (threadId?: string) => void;
  registerBackgroundTask: (task: {
    id: string;
    threadId: string;
    command: string;
    runId: string;
  }) => void;
  finishBackgroundTask: (
    taskId: string,
    result: {
      exitCode: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
      cancelled?: boolean;
      durationMs?: number;
    },
  ) => void;
  failBackgroundTask: (taskId: string, error: string) => void;
  stopBackgroundTask: (taskId: string) => Promise<void>;
  clearFinishedBackgroundTasks: () => void;
  removeQueuedMessage: (threadId: string, queueId: string) => void;
  resolveApproval: (choice: ApprovalChoice) => void;
  /** Queues a local CLI permission prompt coming from the desktop runtime. */
  receiveCliApproval: (event: CliApprovalEvent) => void;
  compactActiveThread: () => Promise<void>;
  clearActiveThread: () => Promise<void>;
  rollbackTurn: (messageId: string) => Promise<void>;
  redoLastUndo: () => Promise<void>;
  acceptAllFileEdits: (messageId: string) => Promise<void>;
  rejectAllFileEdits: (messageId: string) => Promise<void>;

  acceptFileEdit: (
    messageId: string,
    editId: string,
    relativePath: string,
    content: string,
  ) => Promise<void>;
  rejectFileEdit: (messageId: string, editId: string) => Promise<void>;

  requestConfirm: (request: ConfirmRequest) => Promise<boolean>;
  resolveConfirm: (confirmed: boolean) => void;

  pushToast: (
    kind: ToastItem['kind'],
    message: string,
    action?: { label: string; run: () => void },
  ) => void;
  dismissToast: (id: string) => void;
}

/** Keeps the previous inspector as a background tab, de-duplicating by path. */
function pushEditorTab(tabs: InspectorState[], previous: InspectorState | null): InspectorState[] {
  if (!previous) return tabs;
  return [...tabs.filter((tab) => tab.relativePath !== previous.relativePath), previous];
}

function removeEditorTab(tabs: InspectorState[], relativePath: string): InspectorState[] {
  return tabs.filter((tab) => tab.relativePath !== relativePath);
}

const initialStarter = createStarterThread();
const initialArtifact = collectInitialArtifact(initialStarter);

function sanitizeContextMessagesForPersistence(
  contextMessages: ToolTranscriptMessage[],
): ToolTranscriptMessage[] {
  return contextMessages.map((cm) => ({
    ...cm,
    toolResults: cm.toolResults?.map((tr) => ({
      ...tr,
      content:
        tr.content.length > 4000
          ? `${tr.content.slice(0, 4000)}\n...[truncated]`
          : tr.content,
    })),
  }));
}

const PERSIST_EMBEDDED_BUDGET_BYTES = 1_500_000;

function estimateSerializedBytes(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

function persistThreads(threads: Thread[], activeThreadId: string) {
  const sanitized = threads.map((t) => {
    // Keep per-thread image/attachment payloads under a storage budget so
    // localStorage writes never fail wholesale; strip only when over budget.
    let mediaBudget = PERSIST_EMBEDDED_BUDGET_BYTES;
    const messages = t.messages.map((m) => {
      const wasStreaming = Boolean(m.isStreaming);
      const cleaned: ChatMessage = {
        ...m,
        isStreaming: false,
        // A message still streaming when persisted belongs to a turn that was
        // cut off (app closed/crashed). Mark it so the next launch can show
        // "Interrupted" and keep its diff cards / Undo available.
        ...(wasStreaming ? { interrupted: true } : {}),
        contextMessages: m.contextMessages
          ? sanitizeContextMessagesForPersistence(m.contextMessages)
          : undefined,
      };
      if (m.attachedImages?.length) {
        const cost = estimateSerializedBytes(m.attachedImages);
        if (cost <= mediaBudget) {
          mediaBudget -= cost;
        } else {
          delete cleaned.attachedImages;
        }
      }
      if (m.attachedDocuments?.length) {
        const kept: AttachedDocument[] = [];
        for (const doc of m.attachedDocuments) {
          const cost =
            estimateSerializedBytes(doc.data) +
            (doc.text ? estimateSerializedBytes(doc.text) : 0);
          if (cost <= mediaBudget) {
            mediaBudget -= cost;
            kept.push(doc);
          }
        }
        if (kept.length > 0) cleaned.attachedDocuments = kept;
        else delete cleaned.attachedDocuments;
      }
      if (m.attachments?.length) {
        cleaned.attachments = m.attachments.map((a) => {
          if (!a.content) return { ...a, content: '' };
          const cost = estimateSerializedBytes(a.content);
          if (cost <= mediaBudget) {
            mediaBudget -= cost;
            return { ...a };
          }
          return { ...a, content: '' };
        });
      }
      return cleaned;
    });
    return { ...t, messages };
  });
  void writePersistedValue<PersistedThreadsPayload>(STORAGE_KEY_THREADS, {
    threads: sanitized,
    activeThreadId,
  });
}

export const useAppStore = create<AppState>((set, get) => {
  const denyApprovalsForThread = (threadId: string) => {
    if (!approvalQueue.some((entry) => entry.threadId === threadId)) return;
    const kept: PendingApprovalEntry[] = [];
    for (const entry of approvalQueue) {
      if (entry.threadId === threadId) entry.resolve('deny');
      else kept.push(entry);
    }
    approvalQueue.length = 0;
    approvalQueue.push(...kept);
    const head = approvalQueue[0];
    set({ pendingApproval: head ? head.request : null });
  };

  /**
   * Removes a deleted thread's linked worktree when it is clean. Uncommitted
   * changes, shared folders, or removal errors leave the worktree in place and
   * tell the user; the branch itself is never deleted.
   */
  const cleanupThreadWorktree = async (thread: Thread) => {
    const worktreePath = thread.worktreePath;
    if (!worktreePath) return;
    const repoPath = thread.worktreeRepoPath ?? thread.workspacePath ?? '';
    const branchNote = thread.worktreeBranch
      ? ` The branch "${thread.worktreeBranch}" was kept.`
      : '';
    if (get().threads.some((t) => t.workspacePath === worktreePath)) {
      get().pushToast(
        'info',
        `Worktree kept at ${worktreePath} because another thread still uses it.${branchNote}`,
      );
      return;
    }
    let dirty = false;
    try {
      const status = await gitStatus(worktreePath);
      dirty = status.isRepo && status.files.length > 0;
    } catch {
      // A missing worktree folder is fine: removal prunes the stale git entry.
    }
    if (dirty) {
      get().pushToast(
        'info',
        `Worktree kept at ${worktreePath} because it has uncommitted changes.${branchNote}`,
      );
      return;
    }
    if (!repoPath) {
      get().pushToast('info', `Worktree kept at ${worktreePath}.${branchNote}`);
      return;
    }
    try {
      await gitWorktreeRemove(repoPath, worktreePath, false);
      get().pushToast('info', `Removed worktree at ${worktreePath}.${branchNote}`);
    } catch (err) {
      get().pushToast(
        'info',
        `Worktree kept at ${worktreePath}: ${toErrorMessage(err, 'removal failed')}.${branchNote}`,
      );
    }
  };

  const appendLocalMessage = (threadId: string, content: string, title?: string) => {
    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const msg: ChatMessage = {
      id: createId('msg'),
      role: 'assistant',
      providerId: thread.providerId,
      model: thread.model,
      content,
      localOnly: true,
      createdAt: Date.now(),
    };
    const next = state.threads.map((t) =>
      t.id === threadId
        ? {
            ...t,
            title: title && t.title === 'New Thread' ? title : t.title,
            messages: [...t.messages, msg],
            updatedAt: Date.now(),
          }
        : t,
    );
    set({ threads: next });
    persistThreads(next, state.activeThreadId);
  };

  const clearThreadMessages = (threadId: string) => {
    const state = get();
    const nextThreads = state.threads.map((t) =>
      t.id === threadId
        ? { ...t, messages: [], cliSessionIds: {}, updatedAt: Date.now() }
        : t,
    );
    sessionGrants.clear();
    const isActive = state.activeThreadId === threadId;
    set({
      threads: nextThreads,
      ...(isActive
        ? {
            activeArtifact: null,
            inspector: null,
            drawerTab: 'inspector' as DrawerTab,
            pendingImages: [],
            pendingDocuments: [],
          }
        : {}),
    });
    persistThreads(nextThreads, state.activeThreadId);
  };

  const compactThread = async (threadId: string): Promise<void> => {
    const state = get();
    if (state.isCompacting) {
      get().pushToast('info', 'A compaction is already running.');
      return;
    }
    if (activeRuns.has(threadId)) {
      get().pushToast('info', 'Wait for the active run to finish before compacting.');
      return;
    }
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const { toSummarize, keepRecent } = partitionForCompaction(thread.messages);
    if (toSummarize.length === 0) {
      get().pushToast('info', 'Not enough history to compact yet (need at least 6 messages).');
      return;
    }

    set({ isCompacting: true });
    compactThreadId = threadId;
    get().pushToast('info', 'Compacting earlier conversation history…');
    const controller = new AbortController();
    const compactSessionId = createId('compact');
    compactAbortController = controller;
    if (isCliProvider(thread.providerId)) {
      compactCliSessionId = compactSessionId;
    }
    try {
      const adapter = getProvider(thread.providerId);
      const isCli = isCliProvider(thread.providerId);
      const apiCfg = isCli
        ? null
        : state.settings.providers[thread.providerId as ApiProviderId] ?? null;
      const cliCfg = isCli ? state.settings.cliProviders[getCliToolKey(thread.providerId)!] : null;
      const cliStatus = isCli
        ? state.cliStatuses.find(
            (item) => item.provider === getCliToolKey(thread.providerId),
          )
        : undefined;
      let summary = '';
      let compactionError = '';
      await adapter.sendMessage(
        buildCompactionProviderMessages(toSummarize),
        {
          providerId: thread.providerId,
          model: isCli
            ? thread.model
            : resolveApiModelId(
                thread.providerId as ApiProviderId,
                thread.model,
                state.settings,
              ),
          apiKey: apiCfg?.apiKey ?? '',
          baseUrl: apiCfg?.baseUrl ?? '',
          temperature: 0.2,
          maxTokens: 1600,
          systemPrompt: COMPACT_INSTRUCTION,
          openAiApiStyle: thread.openAiApiStyle ?? apiCfg?.openAiApiStyle,
          permissionMode: 'plan',
          tools: [],
          mcpServers: [],
          cliBinaryPath: cliCfg?.binaryPath,
          cliArgsOverride: splitCustomArgs(cliCfg?.customArgs),
          cliSessionId: undefined,
          sessionId: compactSessionId,
          reasoningEffort: isCli
            ? resolveCliReasoningEffort(
                thread.providerId,
                thread.model,
                thread.effort,
                state.settings,
                state.cliStatuses,
              )
            : resolveApiReasoningEffort(
                thread.providerId as ApiProviderId,
                thread.model,
                thread.effort,
                state.settings,
              ),
          reasoningMode: apiCfg?.reasoningMode,
          cliModelFlag: resolveCliFlag(
            cliCfg?.modelFlag,
            cliStatus?.capabilities?.modelFlag,
            cliStatus?.capabilities?.rawHelpAvailable,
          ),
          cliEffortFlag: resolveCliFlag(
            cliCfg?.effortFlag,
            cliStatus?.capabilities?.effortFlag,
            cliStatus?.capabilities?.rawHelpAvailable,
          ),
          cliTimeoutMs:
            cliCfg?.timeoutMinutes && cliCfg.timeoutMinutes > 0
              ? cliCfg.timeoutMinutes * 60_000
              : undefined,
        },
        { workspacePath: thread.workspacePath, fileTreeSummary: [], attachedFiles: [], signal: controller.signal },
        (chunk) => {
          if (chunk.type === 'text' && chunk.delta) summary += chunk.delta;
          else if (chunk.type === 'error' && chunk.error) compactionError = chunk.error;
        },
      );
      if (controller.signal.aborted) return;
      if (compactionError) throw new Error(compactionError);
      if (!summary.trim()) throw new Error('Compaction returned an empty summary.');
      const summaryMsg: ChatMessage = {
        id: createId('summary'),
        role: 'user',
        content: buildCompactSummaryContent(summary),
        isCompactSummary: true,
        createdAt: Date.now(),
      };
      const nextMessages = [summaryMsg, ...keepRecent];
      const nextThreads = get().threads.map((t) =>
        t.id === thread.id
          ? { ...t, messages: nextMessages, cliSessionIds: {}, updatedAt: Date.now() }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
      get().pushToast('success', 'Conversation compacted.');
    } catch (err) {
      if (!controller.signal.aborted) {
        get().pushToast('error', toErrorMessage(err, 'Compaction failed.'));
      }
    } finally {
      if (compactAbortController === controller) {
        compactAbortController = null;
        compactThreadId = null;
        set({ isCompacting: false });
      }
      if (compactCliSessionId === compactSessionId) {
        compactCliSessionId = null;
      }
      const pendingQueue = get().threadQueues[threadId];
      if (
        pendingQueue &&
        pendingQueue.length > 0 &&
        get().threads.some((t) => t.id === threadId)
      ) {
        const [next, ...rest] = pendingQueue;
        set((state) => ({
          threadQueues: { ...state.threadQueues, [threadId]: rest },
        }));
        void startThreadRun(
          threadId,
          next.text,
          next.attachments,
          next.images,
          next.documents ?? [],
        );
      }
    }
  };


  const startThreadRun = async (
    threadId: string,
    rawText: string,
    queuedAttachments: AttachedFile[] = [],
    queuedImages: PendingImageAttachment[] = [],
    queuedDocuments: PendingDocumentAttachment[] = [],
    options: { skipUserMessage?: boolean } = {},
  ): Promise<void> => {
    let trimmedInput = rawText.trim();
    if (!trimmedInput || activeRuns.has(threadId)) return;

    const state = get();
    const { threads, settings } = state;
    const attachedFiles = queuedAttachments;
    const pendingImages = queuedImages;
    const pendingDocuments = queuedDocuments;
    const activeThread = threads.find((t) => t.id === threadId);
    if (!activeThread) return;
    // A run always uses its own thread's workspace, even when it starts from
    // the queue while another thread (with another workspace) is open.
    const workspacePath = activeThread.workspacePath ?? null;
    const fileTree =
      workspacePath && workspacePath === state.workspacePath
        ? state.fileTree
        : workspacePath
          ? await loadWorkspaceTree(workspacePath).catch(() => [])
          : [];

    // Pick up newly added skills for every run; direct API runs also reload custom agents.
    await get().refreshSkills();
    if (!isCliProvider(activeThread.providerId)) {
      await get().refreshCustomAgents();
    }

    // Handle builtin slash commands and skill invocations first.
    let slash = parseSlashCommand(trimmedInput);
    if (slash?.kind === 'builtin' && slash.name === 'clear') {
      clearThreadMessages(threadId);
      return;
    }
    if (slash?.kind === 'builtin' && slash.name === 'compact') {
      await compactThread(threadId);
      return;
    }
    if (slash?.kind === 'builtin' && slash.name === 'plan') {
      sessionGrants.clear();
      const planThreads = get().threads.map((t) =>
        t.id === threadId
          ? { ...t, permissionMode: 'plan' as PermissionMode, updatedAt: Date.now() }
          : t,
      );
      set({ threads: planThreads });
      persistThreads(planThreads, get().activeThreadId);
      if (!slash.args) {
        appendLocalMessage(
          threadId,
          'Switched permission mode to **Plan (read-only)** for built-in and MCP tools. Send a prompt (or use `/plan <task>`) to explore safely before editing.',
          'Plan mode',
        );
        return;
      }
    }
    if (slash?.kind === 'builtin' && slash.name === 'help') {
      appendLocalMessage(
        threadId,
        [
          '### NexusAgent commands',
          '- `/clear` — clear this thread’s messages (keeps thread & settings)',
          '- `/compact` — summarize older turns to free context space',
          '- `/plan [task]` — switch to Plan (read-only) mode for built-in and MCP tools',
          '- `/review [focus]` — code review of workspace files',
          '- `/explain [focus]` — explain code architecture and flow',
          '- `/test [focus]` — write or improve tests and run them',
          '- `/fix [issue]` — diagnose and fix an issue',
          '- `/skill-name [args]` — run an installed skill (`.agents/skills`, `.codex/skills`, `.claude/skills`, `.nexus/skills`, `.gemini/skills`)',
          '- `/subagent <agent> <task>` — run one task through a subagent (built-ins: explore, plan, general; or custom agents from `.agents/agents` and `~/.nexus/agents`)',
          '- `@filename` or `@"path with spaces"` — attach matching workspace files inline',
          '- `@explore`, `@plan`, `@general` or `@custom-agent` in a message — enable subagents for that message and restrict delegation to the mentioned agents',
          '- **Help** — open “Help & getting started” from the checklist, the setup banner, or Settings; the assistant also receives that guide.',
        ].join('\n'),
        'Commands & help',
      );
      return;
    }

    if (slash?.kind === 'builtin' && slash.name === 'subagent') {
      const agents = getRegisteredSubagents(get().customAgents);
      const parts = /^(\S+)\s+([\s\S]+)$/.exec(slash.args);
      const requested = parts?.[1]?.toLowerCase() ?? '';
      const task = parts?.[2]?.trim() ?? '';
      const resolved = requested ? resolveSubagent(agents, requested) : { error: '' };
      if (!resolved.agent || !task) {
        appendLocalMessage(
          threadId,
          [
            '### Subagents',
            'Usage: `/subagent <agent> <task>` — the same trigger as mentioning `@<agent>` in your message.',
            '',
            ...agents.map((a) => `- \`${a.name}\` — ${a.description}`),
            '',
            'Custom agents load from `.agents/agents/<name>.md` in the workspace and `~/.nexus/agents/<name>.md`.',
          ].join('\n'),
          'Subagents',
        );
        return;
      }
      // Normalize to an @mention so the trigger is visible in the thread and parsed uniformly.
      trimmedInput = `@${resolved.agent.name} ${task}`;
      slash = parseSlashCommand(trimmedInput);
    }

    let invokedSkillName: string | undefined;
    let effectivePrompt = trimmedInput;
    if (slash?.kind === 'builtin' && slash.name === 'plan') {
      effectivePrompt = slash.args;
    } else if (slash?.kind === 'builtin') {
      effectivePrompt = expandSlashPrompt(slash.name, slash.args);
    } else if (slash?.kind === 'skill') {
      const skills = await loadWorkspaceSkills(workspacePath ?? '');
      const skill = findSkillByName(skills, slash.name);
      if (!skill) {
        get().pushToast('error', `Skill "${slash.name}" not found in workspace or user skill folders.`);
        return;
      }
      if (isSkillDisabled(skill, settings.disabledSkills)) {
        get().pushToast(
          'error',
          `Skill "${skill.name}" is turned off. Turn it on in Settings → Agent & Behavior → Skills.`,
        );
        return;
      }
      invokedSkillName = skill.name;
      const body = await loadSkillContent(skill);
      effectivePrompt = [
        `Follow the instructions of this skill ("${skill.name}") to handle the user's request.`,
        '',
        '--- SKILL.md ---',
        body,
        '--- END SKILL.md ---',
        '',
        `User request: ${slash.args || 'Apply this skill to the current task in our workspace.'}`,
      ].join('\n');
    }

    // Fresh install: the thread starts without a chosen model. If a provider
    // became usable meanwhile, adopt it; otherwise open the model picker
    // instead of failing against an uninstalled placeholder CLI.
    if (activeThread.providerUnset) {
      const target = defaultThreadTarget(settings, get().cliStatuses);
      if (target.unset) {
        get().pushToast('info', 'Choose a model before sending a message.');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
        }
        return;
      }
      const nextThreads = get().threads.map((t) =>
        t.id === threadId ? applyThreadTarget(t, target) : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
      return startThreadRun(
        threadId,
        rawText,
        queuedAttachments,
        queuedImages,
        queuedDocuments,
        options,
      );
    }

    const providerId = activeThread.providerId;
    const activePermissionMode =
      get().threads.find((t) => t.id === threadId)?.permissionMode ??
      settings.permissionMode;
    const cliKey = getCliToolKey(providerId);
    const isCli = isCliProvider(providerId);
    const apiCfg = isCli ? null : settings.providers[providerId as ApiProviderId] ?? null;
    const cliCfg = cliKey ? settings.cliProviders[cliKey] : null;
    const cliStatus = cliKey
      ? get().cliStatuses.find((item) => item.provider === cliKey)
      : undefined;
    const effectiveModel = isCli
      ? activeThread.model
      : resolveApiModelId(providerId as ApiProviderId, activeThread.model, settings);
    // Providers that accept PDFs natively; every other API provider gets the
    // extracted text inlined instead.
    const usesOpenAiAdapter =
      providerId === 'openai' ||
      providerId === 'custom' ||
      isOpenAiCompatibleProviderId(providerId);
    const nativePdf =
      !isCli &&
      (providerId === 'anthropic' ||
        providerId === 'gemini' ||
        (usesOpenAiAdapter &&
          (activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle) === 'responses'));

    // A fresh install starts on a placeholder CLI target. Wait for detection
    // once, then refuse to create an empty failed turn for an unusable provider
    // and point the user at setup instead.
    if (isCli && (get().isDetectingClis || !cliStatus?.checkedAt)) {
      await get().detectClis();
      // Detection may have retargeted this untouched thread to another
      // provider; restart the turn against the updated target.
      const refreshed = get().threads.find((t) => t.id === threadId);
      if (
        refreshed &&
        (refreshed.providerId !== activeThread.providerId ||
          Boolean(refreshed.providerUnset) !== Boolean(activeThread.providerUnset))
      ) {
        return startThreadRun(
          threadId,
          rawText,
          queuedAttachments,
          queuedImages,
          queuedDocuments,
          options,
        );
      }
    }
    if (!isProviderUsable(providerId, settings, get().cliStatuses)) {
      const providerName = getProvider(providerId).shortName;
      get().pushToast(
        'info',
        isCli
          ? `${providerName} isn’t installed or signed in yet. Finish setup in Settings to send messages.`
          : `${providerName} isn’t connected yet. Add an API key in Settings to send messages.`,
      );
      get().setSettingsOpen(true, isCli ? 'clis' : providerId);
      return;
    }

    // Auto-attach @mentioned workspace files so both API and CLI receive their contents.
    const knownRelPaths = flattenTreePaths(fileTree, 1200).filter((p) => !p.endsWith('/'));
    let mentionRels = workspacePath
      ? extractMentionedPaths(trimmedInput, knownRelPaths).slice(0, 6)
      : [];
    const secretMentions = mentionRels.filter((rel) => isSecretFilePath(rel));
    if (secretMentions.length > 0) {
      const ok = await get().requestConfirm({
        title: `Attach ${pluralize(secretMentions.length, 'secret file')}?`,
        message: `You mentioned ${pluralize(
          secretMentions.length,
          'secret/credential file',
        )}: ${secretMentions.join(', ')}. Their contents will be sent to the model provider. Attach them anyway?`,
        confirmLabel: 'Attach secret files',
        danger: true,
      });
      if (!ok) {
        mentionRels = mentionRels.filter((rel) => !isSecretFilePath(rel));
      }
    }
    const mentionAttachments: AttachedFile[] = [];
    for (const rel of mentionRels) {
      const content = await readWorkspaceFileByRelative(workspacePath!, rel).catch(() => null);
      if (content !== null) {
        const clipped = content.slice(0, 50_000);
        mentionAttachments.push({
          path: `${workspacePath!.replace(/[\\/]+$/, '')}/${rel}`,
          relativePath: rel,
          name: rel.split('/').pop() ?? rel,
          content: clipped,
          size: new TextEncoder().encode(clipped).length,
        });
      }
    }
    const skippedReferences: string[] = [];
    const combinedAttachments = attachedFiles.filter((file) => {
      if (!file.referenceOnly || isCli) return true;
      skippedReferences.push(file.name);
      return false;
    });
    if (skippedReferences.length > 0) {
      get().pushToast(
        'info',
        `${skippedReferences.length} local file${
          skippedReferences.length === 1 ? '' : 's'
        } (${skippedReferences.slice(0, 2).join(', ')}${
          skippedReferences.length > 2 ? '…' : ''
        }) can only be opened by a local CLI agent and ${
          skippedReferences.length === 1 ? 'was' : 'were'
        } left out of this API request.`,
      );
    }
    for (const ma of mentionAttachments) {
      if (!combinedAttachments.some((a) => a.relativePath === ma.relativePath)) {
        combinedAttachments.push(ma);
      }
    }

    const userImages = pendingImages.map((img) => ({
      data: img.data,
      mimeType: img.mimeType,
    }));
    const userDocuments: AttachedDocument[] = pendingDocuments.map((doc) => ({
      name: doc.name,
      mimeType: doc.mimeType,
      data: doc.data,
      ...(doc.pages !== undefined ? { pages: doc.pages } : {}),
      ...(doc.text ? { text: doc.text } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
    }));
    if (!nativePdf && userDocuments.some((doc) => !doc.text?.trim())) {
      get().pushToast(
        'info',
        'A PDF has no selectable text (it may be scanned images). Switch to Claude, Gemini, or a local CLI agent to read it.',
      );
    }
    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: trimmedInput,
      ...(invokedSkillName ? { skillName: invokedSkillName } : {}),
      attachments: combinedAttachments.length > 0 ? combinedAttachments : undefined,
      attachedImages: userImages.length > 0 ? userImages : undefined,
      attachedDocuments: userDocuments.length > 0 ? userDocuments : undefined,
      createdAt: Date.now(),
    };

    const assistantMsgId = createId('msg');
    const sessionId = isCli ? createId(`cli-${cliKey ?? 'agent'}`) : undefined;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      providerId,
      model: effectiveModel,
      content: '',
      thinking: '',
      createdAt: Date.now(),
      isStreaming: true,
    };

    const isFirstMessage = activeThread.messages.length === 0;
    const nextThreads = threads.map((t) =>
      t.id === threadId
        ? {
            ...t,
            title: isFirstMessage ? deriveThreadTitle(trimmedInput) : t.title,
            messages: options.skipUserMessage
              ? [...t.messages, assistantMsg]
              : [...t.messages, userMsg, assistantMsg],
            updatedAt: Date.now(),
          }
        : t,
    );

    const controller = new AbortController();
    const startedAt = Date.now();
    const run: ActiveRun = {
      threadId,
      controller,
      cliSessionId: sessionId ?? null,
      providerId,
      startedAt,
    };
    activeRuns.set(threadId, run);
    if (sessionId) cliSessionToThread.set(sessionId, threadId);
    set((state) => ({
      // Functional update: another thread may have appended messages while
      // this run was loading its workspace / waiting on a confirmation.
      threads: state.threads.map((t) =>
        t.id === threadId
          ? {
              ...t,
              title:
                isFirstMessage && t.messages.length === 0
                  ? deriveThreadTitle(trimmedInput)
                  : t.title,
              messages: options.skipUserMessage
                ? [...t.messages, assistantMsg]
                : [...t.messages, userMsg, assistantMsg],
              updatedAt: Date.now(),
            }
          : t,
      ),
      runningThreadIds: state.runningThreadIds.includes(threadId)
        ? state.runningThreadIds
        : [...state.runningThreadIds, threadId],
      runStates: {
        ...state.runStates,
        [threadId]: {
          threadId,
          status: 'running',
          providerId,
          model: effectiveModel,
          startedAt,
          lastActivityAt: startedAt,
        },
      },
    }));

    // Persist the user message and in-flight assistant slot immediately so a
    // crash/close mid-turn never loses the prompt or the record of the turn.
    persistThreads(get().threads, get().activeThreadId);

    const workspaceContext = {
      workspacePath,
      fileTreeSummary: flattenTreePaths(fileTree, 140),
      attachedFiles: combinedAttachments.map((f) => ({
        relativePath: f.relativePath,
        content: f.content,
      })),
      signal: controller.signal,
    };

    const updateAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
      set((state) => ({
        threads: state.threads.map((t) =>
          t.id === threadId
            ? {
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantMsgId ? updater(m) : m,
                ),
                updatedAt: Date.now(),
              }
            : t,
        ),
      }));
    };

    // 40ms batched text/thinking flushing to avoid full re-render on every SSE token.
    let bufferedText = '';
    let bufferedThinking = '';
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    // Time spent actively reasoning: open while thinking deltas arrive, closed
    // when the answer or a tool call starts, accumulated across tool rounds.
    let thinkingStartedAt: number | null = null;
    let thinkingMs = 0;
    const openThinking = () => {
      if (thinkingStartedAt === null) thinkingStartedAt = Date.now();
    };
    const closeThinking = () => {
      if (thinkingStartedAt === null) return;
      thinkingMs += Date.now() - thinkingStartedAt;
      thinkingStartedAt = null;
    };
    const currentThinkingMs = () =>
      thinkingMs + (thinkingStartedAt !== null ? Date.now() - thinkingStartedAt : 0);
    const flushBuffered = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!bufferedText && !bufferedThinking) return;
      const dt = bufferedText;
      const dth = bufferedThinking;
      bufferedText = '';
      bufferedThinking = '';
      const elapsedThinking = currentThinkingMs();
      updateAssistant((m) => ({
        ...m,
        content: m.content + dt,
        thinking: (m.thinking ?? '') + dth,
        thinkingMs: elapsedThinking > 0 ? elapsedThinking : m.thinkingMs,
      }));
      touchRun();
    };
    const scheduleFlush = () => {
      if (!flushTimer) flushTimer = setTimeout(flushBuffered, 40);
    };

    let lastRunTouch = 0;
    const touchRun = (force = false) => {
      const now = Date.now();
      if (!force && now - lastRunTouch < 900) return;
      lastRunTouch = now;
      set((state) => {
        const prev = state.runStates[threadId];
        if (!prev) return {};
        return {
          runStates: {
            ...state.runStates,
            [threadId]: { ...prev, lastActivityAt: now },
          },
        };
      });
    };

    const applyActivity = (update: ActivityUpdate) => {
      const now = Date.now();
      let current: ActivityItem | undefined;
      updateAssistant((m) => {
        const activities = [...(m.activities ?? [])];
        const idx = update.id
          ? activities.findIndex((item) => item.id === update.id)
          : -1;
        if (idx >= 0) {
          const prev = activities[idx];
          current = {
            ...prev,
            kind: update.kind ?? prev.kind,
            label: update.label?.trim() || prev.label,
            detail: update.detail ?? prev.detail,
            status: update.status,
            finishedAt: update.status === 'running' ? undefined : now,
            ...(update.subagent ? { subagent: update.subagent } : {}),
          };
          activities[idx] = current;
        } else {
          current = {
            id: update.id ?? createId('act'),
            kind: update.kind,
            label: update.label?.trim() || 'Tool',
            detail: update.detail,
            status: update.status,
            startedAt: now,
            finishedAt: update.status === 'running' ? undefined : now,
            ...(update.subagent ? { subagent: update.subagent } : {}),
          };
          activities.push(current);
        }
        if (activities.length > 60) activities.splice(0, activities.length - 60);
        return { ...m, activities };
      });
      set((state) => {
        const prev = state.runStates[threadId];
        if (!prev) return {};
        return {
          runStates: {
            ...state.runStates,
            [threadId]: {
              ...prev,
              lastActivityAt: now,
              activity: current ?? prev.activity,
            },
          },
        };
      });
    };

    const requestApproval = (req: ApprovalRequest) =>
      new Promise<ApprovalChoice>((resolve) => {
        if (controller.signal.aborted) {
          resolve('deny');
          return;
        }
        const threadTitle = get().threads.find((t) => t.id === threadId)?.title;
        const enriched = threadTitle ? { ...req, threadLabel: threadTitle } : req;
        const approvalStartedAt = Date.now();
        const entry: PendingApprovalEntry = {
          request: enriched,
          threadId,
          resolve: (choice) => {
            // Attribute the time spent waiting on this prompt to the running
            // step so its duration reflects work, not the user's thinking time.
            const waited = Date.now() - approvalStartedAt;
            if (waited > 0) {
              updateAssistant((m) => {
                const activities = m.activities ?? [];
                let idx = -1;
                for (let i = activities.length - 1; i >= 0; i -= 1) {
                  if (activities[i].status === 'running') {
                    idx = i;
                    break;
                  }
                }
                if (idx < 0) return m;
                const next = [...activities];
                next[idx] = {
                  ...next[idx],
                  approvalWaitMs: (next[idx].approvalWaitMs ?? 0) + waited,
                };
                return { ...m, activities: next };
              });
            }
            resolve(choice);
            set((state) => {
              const prev = state.runStates[threadId];
              if (!prev || prev.status !== 'waiting_approval') return {};
              return {
                runStates: {
                  ...state.runStates,
                  [threadId]: {
                    ...prev,
                    status: 'running',
                    lastActivityAt: Date.now(),
                  },
                },
              };
            });
          },
        };
        approvalQueue.push(entry);
        set((state) => ({
          pendingApproval: approvalQueue[0].request,
          runStates: state.runStates[threadId]
            ? {
                ...state.runStates,
                [threadId]: {
                  ...state.runStates[threadId],
                  status: 'waiting_approval',
                  lastActivityAt: Date.now(),
                },
              }
            : state.runStates,
        }));
      });

    try {
      let [rulesText, skillsList] = ['', [] as SkillInfo[]] as [string, SkillInfo[]];
      if (workspacePath) {
        try {
          [rulesText, skillsList] = await Promise.all([
            loadProjectRules(workspacePath),
            loadWorkspaceSkills(workspacePath),
          ]);
        } catch {
          // Context extras should never block a message
        }
      }

      const cliBasePrompt =
        isCli && settings.promptMode === 'agentic' ? CLI_AGENTIC_SYSTEM_PROMPT : undefined;
      let baseSystemPrompt = buildEffectiveSystemPrompt(
        settings.promptMode,
        settings.customSystemPrompt,
        { ...workspaceContext, attachedFiles: [] },
        cliBasePrompt,
      );
      let nativeSystemPrompt = buildEffectiveSystemPrompt(
        settings.promptMode,
        settings.customSystemPrompt,
        { ...workspaceContext, attachedFiles: [] },
        workspacePath
          ? NATIVE_TOOLS_SYSTEM_PROMPT
          : NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT,
      );
      const rulesBlock = buildProjectRulesBlock(rulesText);
      const skillsBlock = buildSkillsCatalogBlock(
        filterEnabledSkills(skillsList, settings.disabledSkills),
      );
      if (rulesBlock) {
        baseSystemPrompt += `\n\n${rulesBlock}`;
        nativeSystemPrompt += `\n\n${rulesBlock}`;
      }
      if (skillsBlock) {
        baseSystemPrompt += `\n\n${skillsBlock}`;
        nativeSystemPrompt += `\n\n${skillsBlock}`;
      }

      const enabledMcpServers = settings.mcpServers.filter(
        (s) => s.enabled && s.command.trim().length > 0,
      );
      const adapter = getProvider(providerId);
      if (userImages.length > 0 && !isCli && !adapter.capabilities.supportsVision) {
        get().pushToast(
          'info',
          'Selected provider does not accept image input; images were ignored for this turn.',
        );
      }

      if (isCli) {
        if (
          enabledMcpServers.length > 0 &&
          cliKey &&
          ['claude', 'codebuddy', 'copilot'].includes(cliKey)
        ) {
          const mcpFlag = cliKey === 'copilot' ? '--additional-mcp-config' : '--mcp-config';
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[MCP] Passing ${enabledMcpServers.length} MCP server config(s) natively to ${cliKey} CLI via ${mcpFlag}.\n`,
          }));
        }
        const cliResumeId = activeThread.cliSessionIds?.[providerId];
        if (cliResumeId) {
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[CLI] Resuming session ${cliResumeId}\n`,
          }));
        }

        const cliConversation: ProviderMessage[] = buildRequestHistory(
          nextThreads.find((t) => t.id === threadId)!.messages,
          assistantMsgId,
        ).map((m) => {
            let content = m.id === userMsg.id ? effectivePrompt : m.content;
            if (m.id !== userMsg.id && m.role === 'user' && m.attachments?.length) {
              content += `\n\n[Previously attached files: ${m.attachments
                .map((a) => a.relativePath)
                .join(', ')}]`;
            }
            if (m.id !== userMsg.id && m.role === 'user' && m.attachedDocuments?.length) {
              content += `\n\n[Previously attached PDFs: ${m.attachedDocuments
                .map((doc) => doc.name)
                .join(', ')}]`;
            }
            return {
              role: m.role,
              content,
              ...(m.isCompactSummary ? { isCompactSummary: true } : {}),
            };
          });

        if (pendingImages.length > 0) {
          if (isTauriRuntime()) {
            const imagePaths: string[] = [];
            for (const img of pendingImages) {
              try {
                imagePaths.push(
                  await saveTempAttachment(img.name || 'image.png', img.data),
                );
              } catch (err) {
                get().pushToast(
                  'error',
                  toErrorMessage(err, `Could not prepare image ${img.name}.`),
                );
              }
            }
            if (imagePaths.length > 0) {
              effectivePrompt += `\n\n[Attached images — saved locally; open them with your file tools if the task needs them]\n${imagePaths
                .map((path) => `- ${path}`)
                .join('\n')}`;
            }
          } else {
            get().pushToast(
              'info',
              'Image attachments need the NexusAgent desktop app when using a local CLI.',
            );
          }
        }

        if (pendingDocuments.length > 0) {
          if (isTauriRuntime()) {
            const documentPaths: string[] = [];
            for (const doc of pendingDocuments) {
              try {
                documentPaths.push(
                  await saveTempAttachment(doc.name || 'document.pdf', doc.data),
                );
              } catch (err) {
                get().pushToast(
                  'error',
                  toErrorMessage(err, `Could not prepare ${doc.name}.`),
                );
              }
            }
            if (documentPaths.length > 0) {
              effectivePrompt += `\n\n[Attached PDFs — saved locally; open them with your file tools if the task needs them]\n${documentPaths
                .map((path) => `- ${path}`)
                .join('\n')}`;
            }
          } else {
            get().pushToast(
              'info',
              'PDF attachments need the NexusAgent desktop app when using a local CLI.',
            );
          }
        }

        const latestCliIdHolder: { id?: string | null } = { id: cliResumeId };
        const result = await adapter.sendMessage(
          cliConversation,
          {
            providerId,
            model: effectiveModel,
            apiKey: '',
            baseUrl: '',
            temperature: settings.temperature,
            maxTokens: settings.maxTokens,
            systemPrompt: baseSystemPrompt,
            cliBinaryPath: cliCfg?.binaryPath,
            cliArgsOverride: splitCustomArgs(cliCfg?.customArgs),
            mcpServers: enabledMcpServers,
            permissionMode: activePermissionMode,
            approvalBridge: settings.cliApprovalBridge !== false,
            cliSessionId: cliResumeId,
            sessionId,
            reasoningEffort: resolveCliReasoningEffort(
              providerId,
              activeThread.model,
              activeThread.effort,
              settings,
              get().cliStatuses,
            ),
            cliModelFlag: resolveCliFlag(
              cliCfg?.modelFlag,
              cliStatus?.capabilities?.modelFlag,
              cliStatus?.capabilities?.rawHelpAvailable,
            ),
            cliEffortFlag: resolveCliFlag(
              cliCfg?.effortFlag,
              cliStatus?.capabilities?.effortFlag,
              cliStatus?.capabilities?.rawHelpAvailable,
            ),
            cliTimeoutMs:
              cliCfg?.timeoutMinutes && cliCfg.timeoutMinutes > 0
                ? cliCfg.timeoutMinutes * 60_000
                : undefined,
          },
          workspaceContext,
          (chunk) => {
            if (chunk.type === 'text' && chunk.delta) {
              closeThinking();
              bufferedText += chunk.delta;
              scheduleFlush();
            } else if (chunk.type === 'thinking' && chunk.delta) {
              openThinking();
              bufferedThinking += chunk.delta;
              scheduleFlush();
            } else if (chunk.type === 'session_id' && chunk.sessionId !== undefined) {
              latestCliIdHolder.id = chunk.sessionId || null;
            } else if (chunk.type === 'activity' && chunk.activity) {
              flushBuffered();
              applyActivity(chunk.activity);
            } else if (chunk.type === 'modified_files' && chunk.modifiedFiles) {
              flushBuffered();
              updateAssistant((m) => ({
                ...m,
                detectedFiles: chunk.modifiedFiles,
                modifiedFilesTruncated: Boolean(chunk.modifiedFilesTruncated),
              }));
              persistThreads(get().threads, get().activeThreadId);
              if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
            } else if (chunk.type === 'error' && chunk.error) {
              closeThinking();
              flushBuffered();
              updateAssistant((m) => ({ ...m, error: chunk.error }));
            } else if (chunk.type === 'usage' && chunk.usage) {
              const usage = withReportedContext(chunk.usage);
              updateAssistant((m) => ({
                ...m,
                tokenUsage: mergeTokenUsage(m.tokenUsage, usage),
              }));
            } else if (chunk.type === 'context_window' && chunk.contextWindow) {
              const thread = get().threads.find((t) => t.id === threadId);
              if (thread) {
                get().recordCliContextWindow(
                  thread.providerId,
                  thread.model,
                  chunk.contextWindow,
                );
                if (chunk.contextWindowModel && chunk.contextWindowModel !== thread.model) {
                  get().recordCliContextWindow(
                    thread.providerId,
                    chunk.contextWindowModel,
                    chunk.contextWindow,
                  );
                }
              }
            } else if (chunk.type === 'rate_limit' && chunk.rateLimits?.length) {
              const thread = get().threads.find((t) => t.id === threadId);
              const tool = thread ? getCliToolKey(thread.providerId) : undefined;
              if (tool) get().recordCliRateLimits(tool, chunk.rateLimits);
            } else if (chunk.type === 'tasks' && chunk.tasks) {
              flushBuffered();
              const tasks = chunk.tasks;
              updateAssistant((m) => ({ ...m, tasks }));
            }
          },
        );
        flushBuffered();
        if (result && result.startedNewSession && latestCliIdHolder.id === cliResumeId) {
          latestCliIdHolder.id = null;
        }
        if (latestCliIdHolder.id !== cliResumeId) {
          const savedSid = latestCliIdHolder.id || undefined;
          set((state) => ({
            threads: state.threads.map((t) => {
              if (t.id !== threadId) return t;
              const nextIds = { ...t.cliSessionIds };
              if (savedSid) nextIds[providerId] = savedSid;
              else delete nextIds[providerId];
              return { ...t, cliSessionIds: nextIds };
            }),
          }));
        }
      } else {
        // Direct API mode: native function-calling agent loop over built-in + MCP tools.
        const rawHistory = buildRequestHistory(
          nextThreads.find((t) => t.id === threadId)!.messages,
          assistantMsgId,
        );

        const mappedHistory: ProviderMessage[] = [];
        for (const m of rawHistory) {
          if (m.role === 'assistant' && m.contextMessages && m.contextMessages.length > 0) {
            for (const cm of m.contextMessages) {
              mappedHistory.push({
                role: cm.role,
                content: cm.content,
                ...(cm.thinking ? { thinking: cm.thinking } : {}),
                ...(cm.thinkingBlocks ? { thinkingBlocks: cm.thinkingBlocks } : {}),
                ...(cm.toolCalls ? { toolCalls: cm.toolCalls } : {}),
                ...(cm.toolResults ? { toolResults: cm.toolResults } : {}),
                ...(cm.responseOutputItems
                  ? { responseOutputItems: cm.responseOutputItems }
                  : {}),
                ...(cm.reasoningDetails?.length
                  ? { reasoningDetails: cm.reasoningDetails }
                  : {}),
              });
            }
            continue;
          }
          const isCurrentUser = m.id === userMsg.id;
          let content = isCurrentUser ? effectivePrompt : m.content;
          if (m.role === 'user' && m.attachments?.length) {
            if (isCurrentUser) {
              content += m.attachments
                .map((a) => `\n\n[Attached: ${a.relativePath}]\n\`\`\`\n${a.content}\n\`\`\``)
                .join('');
            } else {
              content += `\n\n[Previously attached files: ${m.attachments
                .map((a) => a.relativePath)
                .join(', ')}]`;
            }
          }
          if (m.role === 'user' && m.attachedDocuments?.length) {
            if (isCurrentUser) {
              content += m.attachedDocuments
                .map((doc) => {
                  const pages = doc.pages
                    ? ` (${doc.pages} page${doc.pages === 1 ? '' : 's'})`
                    : '';
                  const label = `[Attached PDF: ${doc.name}${pages}]`;
                  if (nativePdf) return `\n\n${label}`;
                  const body = doc.text?.trim()
                    ? doc.text.trim()
                    : 'No selectable text could be extracted from this PDF (it may be scanned images).';
                  return `\n\n${label}\n\`\`\`\n${body}\n\`\`\``;
                })
                .join('');
            } else {
              content += `\n\n[Previously attached PDFs: ${m.attachedDocuments
                .map((doc) => doc.name)
                .join(', ')}]`;
            }
          }
          const images =
            isCurrentUser && userImages.length > 0 && adapter.capabilities.supportsVision
              ? userImages
              : undefined;
          const documents =
            isCurrentUser && nativePdf && userDocuments.length > 0
              ? userDocuments.map((doc) => ({
                  name: doc.name,
                  mimeType: doc.mimeType,
                  data: doc.data,
                }))
              : undefined;
          mappedHistory.push({
            role: m.role,
            content,
            ...(m.isCompactSummary ? { isCompactSummary: true } : {}),
            ...(images ? { attachedImages: images } : {}),
            ...(documents ? { attachedDocuments: documents } : {}),
          });
        }
        let conversationMessages: ProviderMessage[] =
          normalizeConversationMessages(mappedHistory);

        // Server-side search (Anthropic / OpenAI Responses / Gemini) replaces the
        // built-in web tools when the connection enables it; Plan mode stays offline.
        const apiStyleForRun = activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle;
        const nativeWebSearchActive =
          !isCli &&
          activePermissionMode !== 'plan' &&
          Boolean(apiCfg?.nativeWebSearch) &&
          supportsNativeWebSearch(providerId, apiStyleForRun);
        const builtinDefs =
          settings.promptMode === 'agentic'
            ? filterBuiltinToolsForNativeSearch(
                filterBuiltinToolsForRuntime(
                  filterBuiltinToolsForWorkspace(
                    getBuiltinToolDefinitions(activePermissionMode),
                    Boolean(workspacePath),
                  ),
                  isTauriRuntime(),
                ),
                nativeWebSearchActive,
              )
            : [];

        // Subagents (direct API chats only). Explicit by default: the Agent tool is
        // offered only when the user mentioned an @agent, enabled the thread's
        // Subagents chip, or turned on automatic delegation in Settings.
        const registeredSubagents = getRegisteredSubagents(get().customAgents);
        const mentionedSubagents = extractMentionedSubagents(trimmedInput, registeredSubagents);
        const mentionRestriction =
          mentionedSubagents.length > 0
            ? mentionedSubagents.map((name) => name.toLowerCase())
            : null;
        const availableSubagents = mentionRestriction
          ? registeredSubagents.filter((agent) =>
              mentionRestriction.includes(agent.name.toLowerCase()),
            )
          : registeredSubagents;
        const subagentsAuto = Boolean(settings.subagentsAuto);
        const subagentsTriggered =
          subagentsAuto ||
          Boolean(activeThread.subagentsEnabled) ||
          mentionedSubagents.length > 0;
        const subagentsAllowed =
          settings.promptMode === 'agentic' &&
          Boolean(workspacePath) &&
          subagentsTriggered &&
          availableSubagents.length > 0;
        const subagentToolDef = subagentsAllowed
          ? buildAgentToolDefinition(availableSubagents)
          : null;
        let mcpRegistry = buildMcpToolRegistry([]);

        const mcpCacheKey = mcpCacheKeyFor(workspacePath, enabledMcpServers);
        if (enabledMcpServers.length > 0) {
          let reports: McpServerToolsReport[];
          if (mcpToolsCache?.key === mcpCacheKey) {
            // Sessions and tools are already live from an earlier turn.
            reports = mcpToolsCache.reports;
          } else {
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}[MCP] Connecting to ${enabledMcpServers.length} enabled MCP server(s)…\n`,
            }));
            reports = await listMcpTools(enabledMcpServers, workspacePath);
            mcpToolsCache = { key: mcpCacheKey, reports };
            for (const r of reports) {
              const line = r.error
                ? `[MCP] ${r.serverName}: failed (${r.error})\n`
                : `[MCP] ${r.serverName}: ${r.tools.length} tool(s) ready\n`;
              updateAssistant((m) => ({ ...m, thinking: (m.thinking ?? '') + line }));
            }
          }
          const allTools = reports.flatMap((r) => r.tools);
          mcpRegistry = buildMcpToolRegistry(allTools);
          set({
            mcpStatus: {
              total: reports.length,
              connected: reports.filter((r) => !r.error).length,
              tools: allTools.length,
              errors: reports
                .filter((r) => r.error)
                .map((r) => `${r.serverName}: ${r.error}`),
            },
          });
        }

        const advertisedMcpTools =
          activePermissionMode === 'plan'
            ? mcpRegistry.tools.filter(
                (t) => mcpRegistry.lookup(t.name)?.readOnlyHint === true,
              )
            : mcpRegistry.tools;
        const toolDefs = [
          ...builtinDefs,
          ...(settings.promptMode === 'agentic' ? [getAppHelpToolDefinition()] : []),
          ...(subagentToolDef ? [subagentToolDef] : []),
          ...advertisedMcpTools,
        ];
        if (subagentsAllowed) {
          const note = mentionRestriction
            ? `Subagent note: the user explicitly mentioned ${mentionedSubagents
                .map((name) => `@${name}`)
                .join(', ')}. Delegate to the mentioned subagent(s) with the Agent tool (subagent_type: ${availableSubagents
                .map((a) => a.name)
                .join(', ')}) and then summarize their results for the user.`
            : 'Subagent note: subagents are enabled for this thread. Use the Agent tool when independent research, review or implementation work can be delegated; do not spawn subagents for trivial tasks.';
          nativeSystemPrompt += `\n\n${note}`;
          baseSystemPrompt += `\n\n${note}`;
        } else if (settings.promptMode === 'agentic') {
          const note = workspacePath
            ? subagentsDisabledNote()
            : 'Subagents need a workspace folder. If the user asks for subagents, ask them to open a project folder first.';
          nativeSystemPrompt += `\n\n${note}`;
          baseSystemPrompt += `\n\n${note}`;
        }
        let useNativeTools = toolDefs.length > 0;
        let retriedWithoutTools = false;

        const effectiveCatalogEntry = getApiCatalogEntry(
          providerId as ApiProviderId,
          effectiveModel,
          settings,
        );
        const baseModelConfig: ModelConfig = {
          providerId,
          model: effectiveModel,
          apiKey: apiCfg?.apiKey ?? '',
          baseUrl: apiCfg?.baseUrl ?? '',
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          systemPrompt: baseSystemPrompt,
          openAiApiStyle: activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle,
          nativeWebSearch: nativeWebSearchActive,
          reasoningEffort: resolveApiReasoningEffort(
            providerId as ApiProviderId,
            effectiveModel,
            activeThread.effort,
            settings,
          ),
          reasoningMode: apiCfg?.reasoningMode,
          reasoningMandatory: effectiveCatalogEntry?.reasoningMandatory,
          reasoningDefaultEnabled: effectiveCatalogEntry?.reasoningDefaultEnabled,
          mcpServers: enabledMcpServers,
          sessionId,
        };

        const toolCtx = {
          workspacePath,
          permissionMode: activePermissionMode,
          sessionGrants,
          requestApproval,
          lookupMcpTool: mcpRegistry.lookup,
          allowedToolNames: new Set(toolDefs.map((t) => t.name)),
          signal: controller.signal,
          threadId,
          registerBackgroundTask: (task: {
            id: string;
            threadId: string;
            command: string;
            runId: string;
          }) => get().registerBackgroundTask(task),
          finishBackgroundTask: (
            taskId: string,
            result: {
              exitCode: number | null;
              stdout: string;
              stderr: string;
              timedOut: boolean;
              cancelled?: boolean;
              durationMs?: number;
            },
          ) => get().finishBackgroundTask(taskId, result),
          failBackgroundTask: (taskId: string, error: string) =>
            get().failBackgroundTask(taskId, error),
          getBackgroundTask: (taskId: string) =>
            get().backgroundTasks.find((task) => task.id === taskId),
        };

        const maxToolRounds = Math.min(
          60,
          Math.max(1, Math.floor(Number(settings.maxToolRounds) || 20)),
        );

        /**
         * Runs one subagent to completion in its own context and returns its final
         * summary. Tool calls are executed with the same executor, permission mode
         * (inherited, or stricter when the agent asks for plan) and approval dialog.
         */
        type SubagentStep = {
          label: string;
          detail?: string;
          status: 'running' | 'done' | 'error';
        };
        const describeSubagentStep = (
          name: string,
          args: Record<string, unknown> | undefined,
        ): { label: string; detail?: string } => {
          const classified = classifyToolActivity(name, args);
          const rawDetail =
            classified.detail ??
            [args?.command, args?.path, args?.file_path, args?.relative_path, args?.pattern, args?.query].find(
              (value): value is string => typeof value === 'string' && value.trim().length > 0,
            );
          return {
            label: classified.label,
            detail:
              typeof rawDetail === 'string'
                ? rawDetail.replace(/\s+/g, ' ').trim().slice(0, 140)
                : undefined,
          };
        };

        /**
         * Runs one subagent to completion in its own fresh context. Supports nested
         * subagents (up to MAX_SUBAGENT_DEPTH levels), isolated Git worktrees, MCP
         * server allow-lists and preloaded skills. Returns the summary plus a compact
         * step list for the activity row.
         */
        const runSubagent = async (
          def: SubagentDefinition,
          prompt: string,
          activityId: string,
          options: {
            depth?: number;
            parentSignal?: AbortSignal;
            parentPermissionMode?: PermissionMode;
          } = {},
        ): Promise<{
          status: 'done' | 'error' | 'stopped';
          summary: string;
          error?: string;
          usage?: TokenUsageInfo;
          model: string;
          modifiedFiles: ModifiedWorkspaceFile[];
          steps: SubagentStep[];
          worktree?: { path: string; branch: string; kept: boolean };
        }> => {
          const depth = options.depth ?? 1;
          const subModel = def.model?.trim() || effectiveModel;
          const maxTurns = Math.min(
            MAX_SUBAGENT_TURNS,
            Math.max(1, Math.floor(Number(def.maxTurns) || DEFAULT_SUBAGENT_TURNS)),
          );
          const baseMode: PermissionMode = options.parentPermissionMode ?? activePermissionMode;
          const subMode: PermissionMode =
            def.permissionMode === 'plan' ? 'plan' : baseMode;
          const steps: SubagentStep[] = [];
          const parentSignal = options.parentSignal ?? controller.signal;
          const subController = new AbortController();
          const onParentAbort = () => subController.abort();
          if (parentSignal.aborted) subController.abort();
          else parentSignal.addEventListener('abort', onParentAbort, { once: true });
          const runKey = `${threadId}:${activityId}`;
          subagentControllers.set(runKey, subController);
          const cleanupSub = () => {
            parentSignal.removeEventListener('abort', onParentAbort);
            if (subagentControllers.get(runKey) === subController) {
              subagentControllers.delete(runKey);
            }
          };
          let worktreeBase: string | null = null;
          let worktreeInfo: { path: string; branch: string } | undefined;
          let usage: TokenUsageInfo | undefined;
          const modifiedFiles: ModifiedWorkspaceFile[] = [];

          const finalize = async (result: {
            status: 'done' | 'error' | 'stopped';
            summary: string;
            error?: string;
            usage?: TokenUsageInfo;
            model: string;
            modifiedFiles: ModifiedWorkspaceFile[];
          }): Promise<{
            status: 'done' | 'error' | 'stopped';
            summary: string;
            error?: string;
            usage?: TokenUsageInfo;
            model: string;
            modifiedFiles: ModifiedWorkspaceFile[];
            steps: SubagentStep[];
            worktree?: { path: string; branch: string; kept: boolean };
          }> => {
            cleanupSub();
            if (!worktreeInfo) {
              return { ...result, steps };
            }
            const base = worktreeBase;
            let kept = true;
            const status = await gitStatus(worktreeInfo.path).catch(() => null);
            if (base && status && status.isRepo && status.files.length === 0) {
              await gitWorktreeRemove(base, worktreeInfo.path, false).catch(() => undefined);
              kept = false;
            }
            const note = kept
              ? `\n\n[Isolated worktree: changes are on branch ${worktreeInfo.branch} at ${worktreeInfo.path}. They are not in the main workspace.]`
              : '\n\n[Isolated worktree was clean and has been removed.]';
            return {
              ...result,
              summary: result.status === 'done' ? `${result.summary}${note}` : result.summary,
              // Edits inside an isolated worktree are not part of the main workspace.
              modifiedFiles: [],
              steps,
              worktree: { ...worktreeInfo, kept },
            };
          };

          try {
            let subWorkspace = workspacePath;
            if (def.isolation === 'worktree' && workspacePath) {
              const branch = `nexus-agent/${def.name}-${Date.now().toString(36)}`;
              try {
                const wt = await gitWorktreeAdd(workspacePath, branch);
                worktreeBase = workspacePath;
                worktreeInfo = { path: wt.path, branch: wt.branch ?? branch };
                subWorkspace = wt.path;
                steps.push({
                  label: 'worktree',
                  detail: `${worktreeInfo.branch} → ${worktreeInfo.path}`.slice(0, 140),
                  status: 'done',
                });
              } catch (err) {
                return finalize({
                  status: 'error',
                  summary: '',
                  error: `Could not create an isolated worktree: ${toErrorMessage(err)}`,
                  model: subModel,
                  modifiedFiles: [],
                });
              }
            }

            const allowSet =
              def.tools && def.tools.length > 0
                ? new Set(def.tools.map((tool) => tool.toLowerCase()))
                : null;
            const subBuiltins = filterBuiltinToolsForRuntime(
              filterBuiltinToolsForWorkspace(
                getBuiltinToolDefinitions(subMode),
                Boolean(subWorkspace),
              ),
              isTauriRuntime(),
            );
            const mcpAllowed =
              def.mcpServers && def.mcpServers.length > 0
                ? new Set(def.mcpServers.map((server) => server.toLowerCase()))
                : null;
            const subMcps = advertisedMcpTools.filter((tool) => {
              if (!mcpAllowed) return true;
              const info = mcpRegistry.lookup(tool.name);
              if (!info) return false;
              return (
                mcpAllowed.has((info.serverName ?? '').toLowerCase()) ||
                mcpAllowed.has(info.serverId.toLowerCase())
              );
            });
            const canNest = depth < MAX_SUBAGENT_DEPTH && availableSubagents.length > 0;
            const nestedAgentTool = canNest
              ? buildAgentToolDefinition(availableSubagents)
              : null;
            const subToolDefs = [
              ...subBuiltins,
              ...(nestedAgentTool ? [nestedAgentTool] : []),
              ...subMcps,
            ].filter(
              (tool) => !allowSet || allowSet.has(tool.name.toLowerCase()),
            );
            const subToolCtx = {
              ...toolCtx,
              workspacePath: subWorkspace,
              permissionMode: subMode,
              allowedToolNames: new Set(subToolDefs.map((tool) => tool.name)),
              requestApproval: (req: ApprovalRequest) =>
                requestApproval({ ...req, subagentLabel: def.name }),
              signal: subController.signal,
            };

            let skillsBlock = '';
            if (def.skills && def.skills.length > 0) {
              const enabledSkills = filterEnabledSkills(get().skills, settings.disabledSkills);
              const chunks: string[] = [];
              for (const skillName of def.skills.slice(0, 4)) {
                const match = enabledSkills.find(
                  (skill) => skill.name.toLowerCase() === skillName.toLowerCase(),
                );
                if (!match) continue;
                const body = await loadSkillContent(match).catch(() => '');
                if (body.trim()) {
                  chunks.push(`--- Skill: ${match.name} ---\n${body.slice(0, 12_000)}`);
                }
              }
              skillsBlock = chunks.join('\n\n');
            }

            const subSystemPrompt = buildSubagentSystemPrompt(def, {
              workspacePath: subWorkspace,
              permissionMode: subMode,
              toolNames: subToolDefs.map((tool) => tool.name),
              canNest: subToolDefs.some((tool) => tool.name === 'Agent'),
              rulesBlock,
              skillsBlock,
              model: subModel,
            });
            const subCatalogEntry =
              subModel === effectiveModel
                ? effectiveCatalogEntry
                : getApiCatalogEntry(providerId as ApiProviderId, subModel, settings);
            const subModelConfig: ModelConfig = {
              ...baseModelConfig,
              model: subModel,
              systemPrompt: subSystemPrompt,
              nativeWebSearch: false,
              reasoningEffort:
                subModel === effectiveModel
                  ? baseModelConfig.reasoningEffort
                  : resolveApiReasoningEffort(
                      providerId as ApiProviderId,
                      subModel,
                      undefined,
                      settings,
                    ),
              reasoningMandatory: subCatalogEntry?.reasoningMandatory,
              reasoningDefaultEnabled: subCatalogEntry?.reasoningDefaultEnabled,
              tools: subToolDefs,
            };
            const subWorkspaceContext = {
              ...workspaceContext,
              workspacePath: subWorkspace,
              fileTreeSummary: [],
              attachedFiles: [],
              signal: subController.signal,
            };
            let convo: ProviderMessage[] = [{ role: 'user', content: prompt }];
            let finalText = '';
            const stoppedResult = () =>
              finalize({
                status: 'stopped',
                summary: '',
                usage,
                model: subModel,
                modifiedFiles,
              });
            for (let turn = 0; turn < maxTurns; turn += 1) {
              if (subController.signal.aborted) {
                return stoppedResult();
              }
              let roundText = '';
              let roundToolCalls: ToolCallRequest[] = [];
              let roundUsage: TokenUsageInfo | undefined;
              let roundError = '';
              let roundResponseItems: unknown[] = [];
              let roundReasoningDetails: unknown[] = [];
              try {
                await adapter.sendMessage(
                  convo,
                  subModelConfig,
                  subWorkspaceContext,
                  (chunk) => {
                    if (chunk.type === 'text' && chunk.delta) {
                      roundText += chunk.delta;
                    } else if (chunk.type === 'reasoning_details' && chunk.reasoningDetails?.length) {
                      roundReasoningDetails = chunk.reasoningDetails;
                    } else if (chunk.type === 'tool_calls' && chunk.toolCalls) {
                      roundToolCalls = [...roundToolCalls, ...chunk.toolCalls];
                      if (chunk.responseOutputItems?.length) {
                        roundResponseItems = [...chunk.responseOutputItems];
                      }
                    } else if (chunk.type === 'error' && chunk.error) {
                      roundError = chunk.error;
                    } else if (chunk.type === 'usage' && chunk.usage) {
                      roundUsage = mergeTokenUsage(roundUsage, withReportedContext(chunk.usage));
                    }
                  },
                );
              } catch (err) {
                if (subController.signal.aborted) {
                  return stoppedResult();
                }
                return finalize({
                  status: 'error',
                  summary: '',
                  error: toErrorMessage(err, 'Subagent request failed.'),
                  usage,
                  model: subModel,
                  modifiedFiles,
                });
              }
              if (roundUsage) usage = sumTokenUsage(usage, roundUsage);
              if (subController.signal.aborted) return stoppedResult();
              if (roundError) {
                return finalize({
                  status: 'error',
                  summary: '',
                  error: roundError,
                  usage,
                  model: subModel,
                  modifiedFiles,
                });
              }
              if (roundToolCalls.length === 0) {
                finalText = roundText;
                break;
              }
              convo = [
                ...convo,
                {
                  role: 'assistant',
                  content: roundText,
                  toolCalls: roundToolCalls,
                  ...(roundResponseItems.length > 0
                    ? { responseOutputItems: roundResponseItems }
                    : {}),
                  ...(roundReasoningDetails.length > 0
                    ? { reasoningDetails: roundReasoningDetails }
                    : {}),
                },
              ];
              const results: ToolResultMessage[] = [];
              for (const toolCall of roundToolCalls) {
                if (subController.signal.aborted) break;
                if (toolCall.parseError) {
                  steps.push({
                    label: toolCall.name,
                    detail: 'invalid JSON arguments',
                    status: 'error',
                  });
                  results.push({
                    toolCallId: toolCall.id,
                    name: toolCall.name,
                    content: `Invalid JSON arguments for ${toolCall.name}: ${toolCall.parseError}`,
                    isError: true,
                  });
                  continue;
                }
                if (toolCall.name === 'Agent' || toolCall.name === 'Task') {
                  // Depth first: at the limit, Agent is (correctly) not advertised,
                  // so checking the allow-list first would tell the model "not
                  // allowed to spawn" instead of the real depth-limit reason.
                  if (depth >= MAX_SUBAGENT_DEPTH) {
                    const msg = `Nested subagent depth limit reached (max ${MAX_SUBAGENT_DEPTH} levels).`;
                    steps.push({
                      label: 'Subagent',
                      detail: 'blocked — depth limit reached',
                      status: 'error',
                    });
                    results.push({
                      toolCallId: toolCall.id,
                      name: toolCall.name,
                      content: msg,
                      isError: true,
                    });
                    continue;
                  }
                  if (!subToolCtx.allowedToolNames.has('Agent')) {
                    const msg = `The "${def.name}" subagent is not allowed to spawn nested subagents.`;
                    steps.push({
                      label: 'Subagent',
                      detail: 'blocked — Agent tool not allowed',
                      status: 'error',
                    });
                    results.push({
                      toolCallId: toolCall.id,
                      name: toolCall.name,
                      content: msg,
                      isError: true,
                    });
                    continue;
                  }
                  const childArgs = toolCall.arguments ?? {};
                  const requested = String(
                    childArgs.subagent_type ?? childArgs.agent ?? '',
                  ).trim();
                  const childPrompt = String(childArgs.prompt ?? '').trim();
                  const childLabel =
                    String(childArgs.description ?? '').trim() || childPrompt.slice(0, 80);
                  const pool = availableSubagents;
                  const resolvedChild = resolveSubagent(pool, requested);
                  if (!resolvedChild.agent || !childPrompt) {
                    const msg = !resolvedChild.agent
                      ? resolvedChild.error ?? 'Unknown subagent.'
                      : 'The Agent tool requires a non-empty prompt.';
                    steps.push({
                      label: 'Subagent',
                      detail: msg.slice(0, 140),
                      status: 'error',
                    });
                    results.push({
                      toolCallId: toolCall.id,
                      name: toolCall.name,
                      content: msg,
                      isError: true,
                    });
                    continue;
                  }
                  const child = resolvedChild.agent;
                  steps.push({
                    label: `Subagent · ${child.name}`,
                    detail: childLabel.slice(0, 140) || undefined,
                    status: 'running',
                  });
                  const childRun = await runSubagent(
                    child,
                    childPrompt,
                    `${activityId}:${toolCall.id}`,
                    {
                      depth: depth + 1,
                      parentSignal: subController.signal,
                      parentPermissionMode: subMode,
                    },
                  );
                  const childStep = steps[steps.length - 1];
                  childStep.status = childRun.status === 'done' ? 'done' : 'error';
                  for (const nestedStep of childRun.steps.slice(0, 20)) {
                    steps.push({
                      label: `↳ ${nestedStep.label}`,
                      detail: nestedStep.detail,
                      status: nestedStep.status,
                    });
                  }
                  if (childRun.usage) usage = sumTokenUsage(usage, childRun.usage);
                  if (!worktreeInfo && childRun.modifiedFiles.length > 0) {
                    modifiedFiles.push(...childRun.modifiedFiles);
                  }
                  const content =
                    childRun.status === 'done'
                      ? childRun.summary
                      : childRun.status === 'stopped'
                        ? 'Nested subagent was stopped by the user.'
                        : `Nested subagent failed: ${childRun.error ?? 'unknown error'}`;
                  results.push({
                    toolCallId: toolCall.id,
                    name: toolCall.name,
                    content,
                    isError: childRun.status !== 'done',
                  });
                  continue;
                }
                const step = describeSubagentStep(toolCall.name, toolCall.arguments);
                steps.push({ ...step, status: 'running' });
                const out = await executeAgentTool(toolCall.name, toolCall.arguments, subToolCtx);
                steps[steps.length - 1] = {
                  ...step,
                  status: out.isError ? 'error' : 'done',
                };
                if (out.modifiedFiles?.length) modifiedFiles.push(...out.modifiedFiles);
                results.push({
                  toolCallId: toolCall.id,
                  name: toolCall.name,
                  content: out.content,
                  isError: out.isError,
                  ...(out.images && out.images.length > 0 ? { images: out.images } : {}),
                });
              }
              if (subController.signal.aborted) return stoppedResult();
              convo = [...convo, { role: 'user', content: '', toolResults: results }];
              finalText = roundText;
              if (turn === maxTurns - 1) {
                finalText = roundText.trim()
                  ? roundText
                  : `Subagent stopped after reaching its ${maxTurns}-turn limit before returning a final summary.`;
              }
            }
            if (subController.signal.aborted) return stoppedResult();
            return finalize({
              status: 'done',
              summary: finalText.trim() || '(subagent returned no summary)',
              usage,
              model: subModel,
              modifiedFiles,
            });
          } catch (err) {
            if (subController.signal.aborted) {
              return finalize({
                status: 'stopped',
                summary: '',
                model: subModel,
                modifiedFiles: [],
              });
            }
            return finalize({
              status: 'error',
              summary: '',
              error: toErrorMessage(err, 'Subagent failed.'),
              model: subModel,
              modifiedFiles: [],
            });
          }
        };

        let turnUsage: TokenUsageInfo | undefined;
        const turnToolMessages: ToolTranscriptMessage[] = [];
        let lastRoundText = '';
        let lastRoundResponseItems: unknown[] = [];

        for (let round = 0; ; round++) {
          if (controller.signal.aborted) break;
          if (round >= maxToolRounds) {
            const notice = `[Stopped after ${maxToolRounds} tool rounds — send a follow-up message to continue.]`;
            updateAssistant((m) => ({
              ...m,
              content: m.content ? `${m.content}\n\n${notice}` : notice,
              thinking: `${m.thinking ?? ''}\n[Agent] Reached maximum of ${maxToolRounds} tool rounds for this turn. Send a follow-up to continue.\n`,
            }));
            break;
          }

          let roundText = '';
          let roundThinking = '';
          let roundThinkingBlocks: import('../providers/types').ThinkingBlockData[] = [];
          let roundHadError = false;
          let roundErrorMessage = '';
          let roundToolCalls: ToolCallRequest[] = [];
          let roundResponseItems: unknown[] = [];
          let roundReasoningDetails: unknown[] = [];
          let roundUsage: TokenUsageInfo | undefined;
          const assistantContentBeforeRound =
            get()
              .threads.find((t) => t.id === threadId)
              ?.messages.find((m) => m.id === assistantMsgId)?.content ?? '';
          const modelCfg: ModelConfig = {
            ...baseModelConfig,
            systemPrompt: useNativeTools ? nativeSystemPrompt : baseSystemPrompt,
            ...(useNativeTools ? { tools: toolDefs } : {}),
          };

          try {
            await adapter.sendMessage(
              conversationMessages,
              modelCfg,
              workspaceContext,
              (chunk) => {
                if (chunk.type === 'text' && chunk.delta) {
                  closeThinking();
                  roundText += chunk.delta;
                  bufferedText += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'thinking' && chunk.delta) {
                  openThinking();
                  roundThinking += chunk.delta;
                  bufferedThinking += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'model' && chunk.resolvedModel) {
                  const served = chunk.resolvedModel;
                  updateAssistant((m) => (m.model === served ? m : { ...m, model: served }));
                } else if (chunk.type === 'reasoning_details' && chunk.reasoningDetails?.length) {
                  roundReasoningDetails = chunk.reasoningDetails;
                } else if (chunk.type === 'tool_calls' && chunk.toolCalls) {
                  closeThinking();
                  roundToolCalls = [...roundToolCalls, ...chunk.toolCalls];
                  if (chunk.responseOutputItems?.length) {
                    roundResponseItems = [...chunk.responseOutputItems];
                  }
                } else if (chunk.type === 'error' && chunk.error) {
                  closeThinking();
                  roundHadError = true;
                  roundErrorMessage = chunk.error;
                  updateAssistant((m) => ({ ...m, error: chunk.error }));
                } else if (chunk.type === 'usage' && chunk.usage) {
                  roundUsage = mergeTokenUsage(roundUsage, withReportedContext(chunk.usage));
                } else if (chunk.type === 'activity' && chunk.activity) {
                  applyActivity(chunk.activity);
                } else if (chunk.type === 'done') {
                  if (chunk.thinkingBlocks?.length) {
                    roundThinkingBlocks = chunk.thinkingBlocks;
                  }
                  if (
                    chunk.responseOutputItems?.length &&
                    roundResponseItems.length === 0
                  ) {
                    roundResponseItems = [...chunk.responseOutputItems];
                  }
                }
              },
            );
          } catch (roundErr) {
            flushBuffered();
            const msg = toErrorMessage(roundErr);
            if (
              !retriedWithoutTools &&
              useNativeTools &&
              looksLikeUnsupportedToolsError(msg)
            ) {
              retriedWithoutTools = true;
              useNativeTools = false;
              round -= 1;
              updateAssistant((m) => ({
                ...m,
                content: assistantContentBeforeRound,
                error: undefined,
                thinking: `${m.thinking ?? ''}[Agent] Model/endpoint does not support native tools — retrying in standard prompt mode.\n`,
              }));
              continue;
            }
            throw roundErr;
          }

          flushBuffered();
          if (roundUsage) {
            turnUsage = sumTokenUsage(turnUsage, roundUsage);
            updateAssistant((m) => ({ ...m, tokenUsage: turnUsage }));
          }
          if (
            roundHadError &&
            !controller.signal.aborted &&
            !retriedWithoutTools &&
            useNativeTools &&
            looksLikeUnsupportedToolsError(roundErrorMessage)
          ) {
            retriedWithoutTools = true;
            useNativeTools = false;
            round -= 1;
            updateAssistant((m) => ({
              ...m,
              content: assistantContentBeforeRound,
              error: undefined,
              thinking: `${m.thinking ?? ''}[Agent] Model/endpoint does not support native tools — retrying in standard prompt mode.\n`,
            }));
            continue;
          }
          if (roundHadError || controller.signal.aborted) break;

          lastRoundText = roundText;
          lastRoundResponseItems = roundResponseItems;

          if (!useNativeTools || roundToolCalls.length === 0) break;

          // Native tool execution round: pair every tool_call_id with a result.
          conversationMessages = [
            ...conversationMessages,
            {
              role: 'assistant',
              content: roundText,
              ...(roundThinking.trim() ? { thinking: roundThinking } : {}),
              toolCalls: roundToolCalls,
              ...(roundThinkingBlocks.length > 0
                ? { thinkingBlocks: roundThinkingBlocks }
                : {}),
              ...(roundResponseItems.length > 0
                ? { responseOutputItems: roundResponseItems }
                : {}),
              ...(roundReasoningDetails.length > 0
                ? { reasoningDetails: roundReasoningDetails }
                : {}),
            },
          ];
          turnToolMessages.push({
            role: 'assistant',
            content: roundText,
            ...(roundThinking.trim() ? { thinking: roundThinking } : {}),
            ...(roundThinkingBlocks.length > 0
              ? { thinkingBlocks: roundThinkingBlocks }
              : {}),
            toolCalls: roundToolCalls,
            ...(roundResponseItems.length > 0
              ? { responseOutputItems: roundResponseItems }
              : {}),
            ...(roundReasoningDetails.length > 0
              ? { reasoningDetails: roundReasoningDetails }
              : {}),
          });
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}\n[Agent] Executing ${pluralize(
              roundToolCalls.length,
              'tool call',
            )}: ${roundToolCalls.map((c) => c.name).join(', ')}\n`,
          }));

          const results: ToolResultMessage[] = [];
          const modifiedInRound: ModifiedWorkspaceFile[] = [];
          let truncatedInRound = false;
          const executeOne = async (call: ToolCallRequest): Promise<ToolResultMessage> => {
            if (controller.signal.aborted) {
              return {
                toolCallId: call.id,
                name: call.name,
                content: 'Cancelled before execution by user.',
              };
            }
            if (call.parseError) {
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}  → ${call.name}: invalid JSON arguments\n`,
              }));
              return {
                toolCallId: call.id,
                name: call.name,
                content: `Invalid JSON arguments for ${call.name}: ${call.parseError}`,
                isError: true,
              };
            }
            const activityId = `tool-${call.id}`;
            if (call.name === 'Agent' || call.name === 'Task') {
              const rawArgs = call.arguments ?? {};
              const requestedType = String(
                rawArgs.subagent_type ?? rawArgs.agent ?? '',
              ).trim();
              const taskPrompt = String(rawArgs.prompt ?? '').trim();
              const taskLabel =
                String(rawArgs.description ?? '').trim() || taskPrompt.slice(0, 80);
              const runInBackground =
                rawArgs.run_in_background === true || rawArgs.run_in_background === 'true';
              if (!subagentsAllowed) {
                applyActivity({
                  id: activityId,
                  kind: 'subagent',
                  label: 'Subagent',
                  detail: 'Subagents are disabled for this message',
                  status: 'error',
                });
                updateAssistant((m) => ({
                  ...m,
                  thinking: `${m.thinking ?? ''}  → ${call.name}: blocked (subagents disabled for this message)\n`,
                }));
                return {
                  toolCallId: call.id,
                  name: call.name,
                  content:
                    'Subagents are disabled for this message. Ask the user to mention @agent, use /subagent <agent> <task>, switch on the Subagents chip, or enable automatic subagent delegation in Settings.',
                  isError: true,
                };
              }
              const resolved = resolveSubagent(availableSubagents, requestedType);
              const agentDef = resolved.agent;
              if (!agentDef || !taskPrompt) {
                const reason = !agentDef
                  ? resolved.error ?? 'Unknown subagent.'
                  : 'The Agent tool requires a non-empty prompt.';
                applyActivity({
                  id: activityId,
                  kind: 'subagent',
                  label: 'Subagent',
                  detail: reason.slice(0, 180),
                  status: 'error',
                });
                return {
                  toolCallId: call.id,
                  name: call.name,
                  content: reason,
                  isError: true,
                };
              }
              const runLabel = `Subagent · ${agentDef.name}`;
              const runModel = agentDef.model?.trim() || effectiveModel;
              const runDetail = taskLabel.slice(0, 140) || undefined;
              const baseSubagent: SubagentActivityInfo = {
                name: agentDef.name,
                model: runModel,
                prompt: taskPrompt,
                ...(runInBackground ? { background: true } : {}),
              };
              applyActivity({
                id: activityId,
                kind: 'subagent',
                label: runLabel,
                detail: runDetail,
                status: 'running',
                subagent: baseSubagent,
              });
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}[Agent] Running subagent ${agentDef.name}: ${taskLabel || taskPrompt.slice(0, 80)}\\n`,
              }));
              if (runInBackground) {
                const backgroundDetail = taskLabel.slice(0, 140) || undefined;
                const finishBackground = (
                  sub: Awaited<ReturnType<typeof runSubagent>>,
                ) => {
                  const tokens = sub.usage
                    ? sub.usage.totalTokens ??
                      (sub.usage.inputTokens ?? 0) + (sub.usage.outputTokens ?? 0)
                    : undefined;
                  if (sub.usage) {
                    if (activeRuns.has(threadId) && !controller.signal.aborted) {
                      turnUsage = sumTokenUsage(turnUsage, sub.usage);
                      updateAssistant((m) => ({ ...m, tokenUsage: turnUsage }));
                    } else {
                      updateAssistant((m) => ({
                        ...m,
                        tokenUsage: sumTokenUsage(m.tokenUsage, sub.usage),
                      }));
                    }
                  }
                  if (sub.modifiedFiles.length > 0) {
                    const batch = [...sub.modifiedFiles];
                    updateAssistant((m) => ({
                      ...m,
                      detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
                    }));
                    if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
                  }
                  const finalStatus: 'done' | 'stopped' | 'error' =
                    sub.status === 'done'
                      ? 'done'
                      : sub.status === 'stopped'
                        ? 'stopped'
                        : 'error';
                  applyActivity({
                    id: activityId,
                    kind: 'subagent',
                    label: runLabel,
                    detail:
                      sub.status === 'error'
                        ? (sub.error ?? 'Subagent failed').slice(0, 180)
                        : backgroundDetail,
                    status: finalStatus,
                    subagent: {
                      name: agentDef.name,
                      model: sub.model,
                      prompt: taskPrompt,
                      background: true,
                      ...(sub.status === 'done' && sub.summary
                        ? { summary: sub.summary.slice(0, 12_000) }
                        : {}),
                      ...(sub.status === 'error' && sub.error ? { error: sub.error } : {}),
                      ...(tokens !== undefined ? { tokens } : {}),
                      ...(sub.steps.length > 0 ? { steps: sub.steps.slice(0, 40) } : {}),
                      ...(sub.worktree ? { worktree: sub.worktree } : {}),
                    },
                  });
                  updateAssistant((m) => ({
                    ...m,
                    thinking: `${m.thinking ?? ''}  → ${runLabel} (background): ${sub.status}\\n`,
                  }));
                  const stillExists = get().threads.some((t) => t.id === threadId);
                  if (stillExists) {
                    const bodyText =
                      sub.status === 'done'
                        ? sub.summary
                        : sub.status === 'stopped'
                          ? 'Stopped by the user before finishing.'
                          : `Failed: ${sub.error ?? 'unknown error'}`;
                    const outcome =
                      sub.status === 'done'
                        ? 'finished'
                        : sub.status === 'stopped'
                          ? 'stopped'
                          : 'failed';
                    const notice: ChatMessage = {
                      id: createId('msg'),
                      role: 'assistant',
                      providerId,
                      model: sub.model,
                      createdAt: Date.now(),
                      content: `**Background subagent · ${agentDef.name}** ${outcome}:\n\n${bodyText}`,
                    };
                    set((state) => ({
                      threads: state.threads.map((t) =>
                        t.id === threadId
                          ? { ...t, messages: [...t.messages, notice], updatedAt: Date.now() }
                          : t,
                      ),
                    }));
                    persistThreads(get().threads, get().activeThreadId);
                  }
                  get().pushToast(
                    sub.status === 'done' ? 'success' : 'error',
                    sub.status === 'done'
                      ? `Background subagent ${agentDef.name} finished.`
                      : `Background subagent ${agentDef.name} ${sub.status}.`,
                  );
                };
                void runSubagent(agentDef, taskPrompt, activityId)
                  .then(finishBackground)
                  .catch((err) => {
                    const message = toErrorMessage(err, 'Background subagent failed.');
                    applyActivity({
                      id: activityId,
                      kind: 'subagent',
                      label: runLabel,
                      detail: message.slice(0, 180),
                      status: 'error',
                      subagent: {
                        name: agentDef.name,
                        model: runModel,
                        prompt: taskPrompt,
                        background: true,
                        error: message,
                      },
                    });
                  });
                updateAssistant((m) => ({
                  ...m,
                  thinking: `${m.thinking ?? ''}[Agent] Started subagent ${agentDef.name} in the background\\n`,
                }));
                return {
                  toolCallId: call.id,
                  name: call.name,
                  content: `Subagent "${agentDef.name}" was started in the background (id: ${activityId}). Do not wait for it — its result will be posted to this thread automatically when it finishes. Continue with other work or finish your answer.`,
                  isError: false,
                };
              }
              const sub = await runSubagent(agentDef, taskPrompt, activityId);
              if (sub.usage) {
                turnUsage = sumTokenUsage(turnUsage, sub.usage);
                updateAssistant((m) => ({ ...m, tokenUsage: turnUsage }));
              }
              const subTokens = sub.usage
                ? sub.usage.totalTokens ??
                  (sub.usage.inputTokens ?? 0) + (sub.usage.outputTokens ?? 0)
                : undefined;
              if (sub.modifiedFiles.length > 0) {
                const batch = [...sub.modifiedFiles];
                updateAssistant((m) => ({
                  ...m,
                  detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
                }));
                persistThreads(get().threads, get().activeThreadId);
                if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
              }
              const finalStatus: 'done' | 'stopped' | 'error' =
                sub.status === 'done' ? 'done' : sub.status === 'stopped' ? 'stopped' : 'error';
              const finalDetail =
                sub.status === 'error'
                  ? (sub.error ?? 'Subagent failed').slice(0, 180)
                  : runDetail;
              applyActivity({
                id: activityId,
                kind: 'subagent',
                label: runLabel,
                detail: finalDetail,
                status: finalStatus,
                subagent: {
                  name: agentDef.name,
                  model: sub.model,
                  prompt: taskPrompt,
                  ...(sub.status === 'done' && sub.summary
                    ? { summary: sub.summary.slice(0, 12_000) }
                    : {}),
                  ...(sub.status === 'error' && sub.error ? { error: sub.error } : {}),
                  ...(subTokens !== undefined ? { tokens: subTokens } : {}),
                  ...(sub.steps.length > 0 ? { steps: sub.steps.slice(0, 40) } : {}),
                  ...(sub.worktree ? { worktree: sub.worktree } : {}),
                },
              });
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}  → ${runLabel}: ${sub.status}\n`,
              }));
              const content =
                sub.status === 'done'
                  ? sub.summary || '(subagent returned no summary)'
                  : sub.status === 'stopped'
                    ? 'Subagent was stopped by the user before finishing.'
                    : `Subagent failed: ${sub.error ?? 'unknown error'}`;
              return {
                toolCallId: call.id,
                name: call.name,
                content,
                isError: sub.status !== 'done',
              };
            }
            const detailParts = [
              call.arguments?.command,
              call.arguments?.path,
              call.arguments?.file_path,
              call.arguments?.relative_path,
              call.arguments?.pattern,
              call.arguments?.query,
            ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
            const mcpTool = mcpRegistry.lookup(call.name);
            const classified = classifyToolActivity(call.name, call.arguments);
            const isWebTool =
              classified.label === 'Searching the web' ||
              classified.label === 'Reading page';
            const toolDetail = isWebTool
              ? classified.detail
              : detailParts[0]?.slice(0, 180);
            const toolKind: ActivityKind =
              call.name === 'run_command'
                ? 'command'
                : call.name === 'search_files'
                  ? 'search'
                  : isWebTool
                    ? classified.kind
                    : mcpTool || call.name.includes('__') || call.name.startsWith('mcp')
                      ? 'mcp'
                      : ['read_file', 'list_files', 'write_file', 'apply_patch', 'delete_file'].includes(
                            call.name,
                          )
                        ? 'file'
                        : 'tool';
            const activityLabel = mcpTool
              ? `${mcpTool.serverName}/${mcpTool.toolName}`
              : isWebTool
                ? classified.label
                : call.name;
            applyActivity({
              id: activityId,
              kind: toolKind,
              label: activityLabel,
              detail: toolDetail,
              status: 'running',
            });
            let out = await executeAgentTool(call.name, call.arguments, toolCtx);
            if (
              out.isError &&
              mcpRegistry.lookup(call.name) &&
              /not connected|not running|connection (closed|lost)|broken pipe/i.test(out.content)
            ) {
              // The cached session died (for example `npx` crashed). Reconnect
              // once and retry the call transparently.
              mcpToolsCache = null;
              try {
                const refreshed = await listMcpTools(enabledMcpServers, workspacePath);
                mcpToolsCache = { key: mcpCacheKey, reports: refreshed };
                mcpRegistry = buildMcpToolRegistry(refreshed.flatMap((r) => r.tools));
                toolCtx.lookupMcpTool = mcpRegistry.lookup;
                toolCtx.allowedToolNames = new Set(
                  [
                    ...builtinDefs,
                    ...(subagentToolDef ? [subagentToolDef] : []),
                    ...mcpRegistry.tools,
                  ].map((t) => t.name),
                );
                out = await executeAgentTool(call.name, call.arguments, toolCtx);
              } catch {
                // Keep the original error if reconnecting fails.
              }
            }
            applyActivity({
              id: activityId,
              kind: toolKind,
              label: activityLabel,
              detail: out.isError ? out.content.slice(0, 180) : toolDetail,
              status: out.deniedBy
                ? out.deniedBy === 'user'
                  ? 'denied'
                  : 'blocked'
                : out.isError
                  ? 'error'
                  : 'done',
            });
            if (out.syntaxWarnings?.length) {
              const [first, ...rest] = out.syntaxWarnings;
              get().pushToast(
                'error',
                `Syntax check failed: ${first}${
                  rest.length > 0
                    ? ` (+${pluralize(rest.length, 'more file')})`
                    : ''
                }`,
              );
            }
            if (out.modifiedFiles?.length) {
              modifiedInRound.push(...out.modifiedFiles);
              const batch = [...out.modifiedFiles];
              updateAssistant((m) => ({
                ...m,
                detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
              }));
              // Persist right after an edit so a crash mid-turn keeps the diff
              // card and its Undo action.
              persistThreads(get().threads, get().activeThreadId);
            }
            if (out.modifiedFilesTruncated) truncatedInRound = true;
            if (out.tasks) {
              const tasks = out.tasks;
              updateAssistant((m) => ({ ...m, tasks }));
            }
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}  → ${call.name}: ${
                out.deniedBy ? 'denied' : out.isError ? 'error' : 'ok'
              }\n`,
            }));
            return {
              toolCallId: call.id,
              name: call.name,
              content: out.content,
              isError: out.isError,
              ...(out.images && out.images.length > 0 ? { images: out.images } : {}),
            };
          };
          const isParallelSafe = (call: ToolCallRequest): boolean => {
            if (call.parseError || controller.signal.aborted) return false;
            if (call.name === 'Agent' || call.name === 'Task') return subagentsAllowed;
            const mcpLookup = mcpRegistry.lookup(call.name);
            if (mcpLookup) return mcpLookup.readOnlyHint === true;
            if (call.name === 'read_file') {
              return !isSecretFilePath(String(call.arguments?.path ?? ''));
            }
            return call.name === 'list_files' || call.name === 'search_files';
          };
          for (let ci = 0; ci < roundToolCalls.length; ) {
            if (isParallelSafe(roundToolCalls[ci])) {
              let cj = ci;
              while (
                cj < roundToolCalls.length &&
                isParallelSafe(roundToolCalls[cj]) &&
                cj - ci < 4
              ) {
                cj++;
              }
              const batch = await Promise.all(
                roundToolCalls.slice(ci, cj).map((call) => executeOne(call)),
              );
              results.push(...batch);
              ci = cj;
            } else {
              results.push(await executeOne(roundToolCalls[ci]));
              ci += 1;
            }
          }

          if (modifiedInRound.length > 0) {
            const batch = [...modifiedInRound];
            updateAssistant((m) => ({
              ...m,
              detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
              ...(truncatedInRound ? { modifiedFilesTruncated: true } : {}),
            }));
            if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
          } else if (truncatedInRound) {
            updateAssistant((m) => ({ ...m, modifiedFilesTruncated: true }));
          }

          conversationMessages = [
            ...conversationMessages,
            { role: 'user', content: '', toolResults: results },
          ];
          turnToolMessages.push({
            role: 'user',
            content: '',
            toolResults: results.map((r) => ({
              toolCallId: r.toolCallId,
              name: r.name,
              content:
                r.content.length > 8000
                  ? `${r.content.slice(0, 8000)}\n...[truncated]`
                  : r.content,
              isError: r.isError,
            })),
          });
          updateAssistant((m) => ({
            ...m,
            content: m.content ? `${m.content}\n\n` : m.content,
            thinking: `${m.thinking ?? ''}[Agent] Returned tool results to model (round ${round + 2}).\n`,
          }));
        }

        if (turnToolMessages.length > 0 && !controller.signal.aborted) {
          const transcript: ToolTranscriptMessage[] = [...turnToolMessages];
          // Never persist an empty assistant turn: it corrupts replayed history
          // (and tool-result-only endings are valid without a trailing message).
          if (lastRoundText.trim() || lastRoundResponseItems.length > 0) {
            transcript.push({
              role: 'assistant',
              content: lastRoundText,
              ...(lastRoundResponseItems.length > 0
                ? { responseOutputItems: lastRoundResponseItems }
                : {}),
            });
          }
          updateAssistant((m) => ({ ...m, contextMessages: transcript }));
        }
      }

      // Strip provider control tags before the reply is saved to history.
      const wasAborted = controller.signal.aborted;
      updateAssistant((m) => {
        const clean = stripControlTags(m.content);
        return {
          ...m,
          content: clean,
          isStreaming: false,
          ...(wasAborted ? { stopped: true } : {}),
          ...(!wasAborted &&
          isBlankAssistantReply({ ...m, content: clean, isStreaming: false })
            ? { error: EMPTY_REPLY_MESSAGE }
            : {}),
        };
      });

      const finishedThread = get().threads.find((t) => t.id === threadId);
      const finishedMsg = finishedThread?.messages.find((m) => m.id === assistantMsgId);
      if (finishedMsg && !finishedMsg.error && !controller.signal.aborted) {
        const artifacts = extractArtifacts(finishedMsg.content, finishedMsg.id);
        if (artifacts.length > 0) {
          const latest = artifacts[artifacts.length - 1];
          set({
            activeArtifact: {
              ...latest,
              messageId: finishedMsg.id,
              createdAt: finishedMsg.createdAt,
            },
            drawerTab: 'preview',
            isDrawerOpen: true,
          });
        }
      }
    } catch (err) {
      flushBuffered();
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        updateAssistant((m) => ({ ...m, isStreaming: false, stopped: true }));
      } else {
        const message = toErrorMessage(err, 'Request failed unexpectedly.');
        updateAssistant((m) => ({ ...m, error: message, isStreaming: false }));
      }
    } finally {
      closeThinking();
      flushBuffered();
      if (thinkingMs > 0) {
        const totalThinkingMs = thinkingMs;
        updateAssistant((m) => ({ ...m, thinkingMs: totalThinkingMs }));
      }
      // Estimate this turn's cost from catalog pricing × reported tokens.
      const costThread = get().threads.find((t) => t.id === threadId);
      const costMessage = costThread?.messages.find((m) => m.id === assistantMsgId);
      if (costThread && costMessage?.tokenUsage) {
        const pricing = getModelPricing(
          get().settings,
          costThread.providerId,
          costThread.model,
        );
        const cost = estimateCostUsd(costMessage.tokenUsage, pricing);
        if (cost !== undefined) {
          const spendBefore = monthlySpendUsd(get().threads);
          set((state) => ({
            threads: state.threads.map((t) =>
              t.id === threadId
                ? {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.id === assistantMsgId ? { ...m, costUsd: cost } : m,
                    ),
                  }
                : t,
            ),
          }));
          const budget = get().settings.monthlyBudgetUsd;
          const before = budgetState(spendBefore, budget);
          const after = budgetState(spendBefore + cost, budget);
          if (after !== before) {
            const label = budgetStateLabel(after, budget);
            if (label) get().pushToast(after === 'over' ? 'error' : 'info', label);
          }
        }
      }
      // Notify when a reply finishes while the user is in another window.
      if (costThread && costMessage) {
        void notifyTurnEnd({
          settings: get().settings,
          thread: costThread,
          message: costMessage,
        });
      }
      activeRuns.delete(threadId);
      if (sessionId) cliSessionToThread.delete(sessionId);
      denyApprovalsForThread(threadId);
      set((state) => {
        const { [threadId]: _removed, ...restRunStates } = state.runStates;
        return {
          runningThreadIds: state.runningThreadIds.filter((id) => id !== threadId),
          runStates: restRunStates,
        };
      });
      persistThreads(get().threads, get().activeThreadId);
      const pendingQueue = get().threadQueues[threadId];
      if (
        pendingQueue &&
        pendingQueue.length > 0 &&
        get().threads.some((t) => t.id === threadId)
      ) {
        const [next, ...rest] = pendingQueue;
        set((state) => ({
          threadQueues: { ...state.threadQueues, [threadId]: rest },
        }));
        void startThreadRun(
          threadId,
          next.text,
          next.attachments,
          next.images,
          next.documents ?? [],
        );
      }
    }
  };

  return {
  hydrated: false,
  settings: DEFAULT_SETTINGS,
  keychainBackend: 'OS Keychain',
  keychainAvailable: true,
  apiKeyErrors: {},
  threads: [initialStarter],
  activeThreadId: initialStarter.id,
  workspacePath: null,
  fileTree: [],
  isLoadingTree: false,
  customAgents: [],
  customAgentErrors: [],
  skills: [],
  attachedFiles: [],
  pendingImages: [],
  pendingDocuments: [],

  cliStatuses: CLI_TOOL_KEYS.map((key) => ({
    provider: key,
    binaryName:
      key === 'antigravity' ? 'agy' : key === 'codebuddy' ? 'codebuddy' : key,
    resolvedPath: null,
    installed: false,
    version: null,
    loginCommand:
      key === 'claude'
        ? 'claude auth login'
        : key === 'opencode'
          ? 'opencode auth login'
          : key === 'cline'
            ? 'cline auth'
            : key === 'gemini'
              ? 'gemini'
              : key === 'kilo'
                ? 'kilo auth login'
                : key === 'pi'
                  ? 'pi'
                  : key === 'hermes'
                    ? 'hermes auth'
                    : key === 'antigravity'
                      ? 'agy login'
                      : key === 'codebuddy'
                        ? 'codebuddy'
                        : `${key} login`,
    authHint:
      key === 'codebuddy'
        ? 'Run `codebuddy`, then use `/login` (or set CODEBUDDY_API_KEY / CODEBUDDY_AUTH_TOKEN).'
        : `Run the sign-in command in your terminal.`,
    auth: 'unknown',
    authDetail: null,
    authMethod: null,
    loginExpiresAt: null,
    models: [],
    modelsError: null,
    capabilities: {
      modelFlag: null,
      effortFlag: null,
      effortValues: [],
      supportsStreamJson: false,
      supportsModelListing: false,
      rawHelpAvailable: false,
    },
    checkedAt: 0,
  })),
  isDetectingClis: false,
  cliAuthBusy: {},
  cliInstallPlans: {},
  cliInstall: null,
  mcpStatus: null,
  cliContextWindows: {},
  connectionChecks: {},
  cliUsage: {},
  cliUsageLoading: {},

  isSidebarOpen: true,
  isDrawerOpen: false,
  drawerTab: 'preview',
  isTerminalOpen: false,
  activeArtifact: initialArtifact,
  inspector: null,
  editorTabs: [],
  isSettingsOpen: false,
  settingsTab: null,
  isCheckpointsOpen: false,
  isHelpOpen: false,
  paletteMode: null,
  backgroundTasks: [],
  runningThreadIds: [],
  runStates: {},
  threadQueues: {},
  isCompacting: false,
  pendingApproval: null,
  pendingConfirm: null,
  toasts: [],
  recentErrors: [],
  redoStack: [],

  hydrate: async () => {
    const [
      rawSettings,
      rawThreadsPayload,
      rawWorkspace,
      rawCliUsage,
      rawCliContextWindows,
      rawSchemaVersion,
    ] = await Promise.all([
      readPersistedValue<Partial<AppSettings>>(STORAGE_KEY_SETTINGS),
      readPersistedValue<PersistedThreadsPayload>(STORAGE_KEY_THREADS),
      readPersistedValue<string>(STORAGE_KEY_WORKSPACE),
      readPersistedValue<Partial<Record<CliToolKey, CliUsageSnapshot>>>(STORAGE_KEY_CLI_USAGE),
      readPersistedValue<Record<string, string>>(STORAGE_KEY_CLI_CONTEXT_WINDOWS),
      readPersistedValue<number>(SCHEMA_VERSION_KEY),
    ]);
    // Run the schema migrations before any persisted value is interpreted, then
    // stamp the version so older builds (which have no label) are upgraded once.
    const persistedVersion = normalizeStoredSchemaVersion(rawSchemaVersion);
    const migration = migratePersistedState(
      {
        settings: rawSettings,
        threads: rawThreadsPayload,
        workspace: rawWorkspace,
        cliUsage: rawCliUsage,
        cliContextWindows: rawCliContextWindows,
      },
      persistedVersion,
    );
    const {
      settings: savedSettings,
      threads: savedThreadsPayload,
      workspace: savedWorkspace,
      cliUsage: savedCliUsage,
      cliContextWindows: savedCliContextWindows,
    } = migration.bundle;
    if (!migration.newerThanSupported && persistedVersion !== CURRENT_SCHEMA_VERSION) {
      void writePersistedValue(SCHEMA_VERSION_KEY, CURRENT_SCHEMA_VERSION);
    }

    const cliProviders = Object.fromEntries(
      CLI_TOOL_KEYS.map((key) => [
        key,
        {
          ...DEFAULT_CLI_SETTINGS[key],
          ...savedSettings?.cliProviders?.[key],
        },
      ]),
    ) as Record<CliToolKey, CliProviderSettings>;

    const mergedSettings: AppSettings = savedSettings
      ? {
          ...DEFAULT_SETTINGS,
          ...savedSettings,
          cliProviders,
          providers: mergeProviders(savedSettings.providers),
          permissionMode: savedSettings.permissionMode ?? 'ask',
          mcpServers: Array.isArray(savedSettings.mcpServers)
            ? savedSettings.mcpServers
            : [],
        }
      : {
          ...DEFAULT_SETTINGS,
          cliProviders: createDefaultCliProviders(),
          providers: createDefaultProviders(),
        };

    const keychainInfo = await getKeychainBackend();
    mergedSettings.providers = { ...mergedSettings.providers };
    for (const id of Object.keys(mergedSettings.providers)) {
      const cfg = mergedSettings.providers[id];
      if (!cfg) continue;
      const keychainValue = await loadStoredApiKey(id as ApiProviderId);
      const resolved = resolveInitialApiKey(cfg.apiKey, keychainValue);
      mergedSettings.providers[id] = {
        ...cfg,
        apiKey: resolved.apiKey,
      };
      if (resolved.needsMigration) {
        await persistApiKey(id as ApiProviderId, resolved.apiKey).catch(
          () => undefined,
        );
      }
    }

    // Load MCP env secret values from the OS keychain into memory (never persisted to disk).
    mergedSettings.mcpServers = await Promise.all(
      mergedSettings.mcpServers.map(async (server) => {
        const env = await loadMcpServerEnvSecrets(server);
        const headers = await loadMcpServerHeaderSecrets(server);
        return {
          ...server,
          ...(Object.keys(env).length > 0 ? { env } : {}),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        };
      }),
    );

    applyThemeClass(mergedSettings.theme);

    const loadedThreads =
      savedThreadsPayload?.threads && savedThreadsPayload.threads.length > 0
        ? savedThreadsPayload.threads
        : [initialStarter];
    // Mark turns that were still streaming when the app closed as interrupted
    // so they render neutrally and offer Retry, while keeping their diff cards.
    const threads = loadedThreads.map((t) => ({
      ...t,
      messages: t.messages.map((m) =>
        m.interrupted || m.isStreaming
          ? { ...m, isStreaming: false, interrupted: true }
          : m,
      ),
    }));

    const activeThreadId =
      savedThreadsPayload?.activeThreadId &&
      threads.some((t) => t.id === savedThreadsPayload.activeThreadId)
        ? savedThreadsPayload.activeThreadId
        : threads[0].id;

    const activeThread = threads.find((t) => t.id === activeThreadId);
    const artifact = collectInitialArtifact(activeThread);
    const initialWorkspace = activeThread?.workspacePath ?? savedWorkspace ?? null;

    set({
      hydrated: true,
      settings: mergedSettings,
      keychainBackend: keychainInfo.backend,
      keychainAvailable: keychainInfo.available,
      threads,
      activeThreadId,
      workspacePath: initialWorkspace,
      activeArtifact: artifact,
      drawerTab: 'preview',
      cliUsage:
        savedCliUsage && typeof savedCliUsage === 'object' ? savedCliUsage : {},
      cliContextWindows:
        savedCliContextWindows && typeof savedCliContextWindows === 'object'
          ? savedCliContextWindows
          : {},
    });
    // Immediately scrub any legacy plaintext keys from disk storage.
    persistSettings(mergedSettings);
    syncProviderOrigins(mergedSettings);

    // Keep model pickers current without blocking startup: refresh stale
    // provider catalogs silently in the background (24h cache).
    const staleAfterMs = 24 * 60 * 60 * 1000;
    for (const [id, cfg] of Object.entries(mergedSettings.providers)) {
      if (!cfg) continue;
      const stale = !cfg.modelsFetchedAt || Date.now() - cfg.modelsFetchedAt > staleAfterMs;
      if (stale && isConnectionConfigured(id as ApiProviderId, mergedSettings.providers)) {
        void get().refreshProviderModels(id as ApiProviderId, true);
      }
    }

    await Promise.all([
      get().detectClis(),
      initialWorkspace ? get().refreshWorkspaceTree() : Promise.resolve(),
    ]);
  },

  setTheme: (theme) => {
    applyThemeClass(theme);
    const next = { ...get().settings, theme };
    set({ settings: next });
    persistSettings(next);
  },

  toggleTheme: () => {
    get().setTheme(get().settings.theme === 'dark' ? 'light' : 'dark');
  },

  updateSettings: (partial) => {
    const prev = get().settings;
    const next: AppSettings = { ...prev, ...partial };
    if (partial.theme) applyThemeClass(partial.theme);
    if (
      partial.permissionMode !== undefined &&
      partial.permissionMode !== prev.permissionMode
    ) {
      // Session "Always" grants must never survive a permission-mode change.
      sessionGrants.clear();
    }
    set((state) => ({
      settings: next,
      // Changing the default in Settings applies to every thread; per-thread
      // overrides picked in the composer are reset to follow the new default.
      ...(partial.permissionMode !== undefined
        ? {
            threads: state.threads.map((t) =>
              t.permissionMode === undefined
                ? t
                : { ...t, permissionMode: undefined, updatedAt: Date.now() },
            ),
          }
        : {}),
    }));
    if (partial.permissionMode !== undefined) {
      persistThreads(get().threads, get().activeThreadId);
    }
    persistSettings(next);
    if (partial.mcpServers !== undefined) {
      mcpToolsCache = null;
      set({ mcpStatus: null });
      syncProviderOrigins(next);
    }
  },

  updateProviderSettings: (providerId, partial) => {
    const prev = get().settings;
    const existing = prev.providers[providerId];
    const base: ProviderSettings = existing ?? {
      apiKey: '',
      baseUrl: '',
      customModel: '',
    };
    const next: AppSettings = {
      ...prev,
      providers: {
        ...prev.providers,
        [providerId]: {
          ...base,
          ...partial,
        },
      },
    };
    set({ settings: next });
    persistSettings(next);
    syncProviderOrigins(next);
    // If the active thread is still untouched and pointed at an unusable
    // provider (e.g. the fresh-install CLI placeholder), move it to the
    // connection the user just configured.
    const state = get();
    const activeIndex = state.threads.findIndex((t) => t.id === state.activeThreadId);
    if (activeIndex >= 0) {
      const retargeted = retargetUntouchedThread(
        state.threads[activeIndex],
        next,
        state.cliStatuses,
      );
      if (retargeted) {
        const threads = state.threads.map((t, index) =>
          index === activeIndex ? retargeted : t,
        );
        set({ threads });
        persistThreads(threads, state.activeThreadId);
      }
    }
    if (partial.apiKey !== undefined) {
      const apiKey = partial.apiKey;
      set((state) => {
        if (!(providerId in state.apiKeyErrors)) return {};
        const apiKeyErrors = { ...state.apiKeyErrors };
        delete apiKeyErrors[providerId];
        return { apiKeyErrors };
      });
      scheduleApiKeyPersist(
        providerId,
        apiKey,
        (message) => {
          set((state) => ({
            apiKeyErrors: { ...state.apiKeyErrors, [providerId]: message },
          }));
          get().pushToast(
            'error',
            `Could not save API key to OS keychain: ${message}`,
          );
        },
        () => {
          set((state) => {
            if (!(providerId in state.apiKeyErrors)) return {};
            const apiKeyErrors = { ...state.apiKeyErrors };
            delete apiKeyErrors[providerId];
            return { apiKeyErrors };
          });
        },
      );
    }
  },

  persistApiKeyNow: async (providerId, apiKey) => {
    const pending = apiKeySaveTimers[providerId];
    if (pending) {
      clearTimeout(pending);
      delete apiKeySaveTimers[providerId];
    }
    try {
      await persistApiKey(providerId, apiKey);
      delete apiKeyErrorNotifiedAt[providerId];
      set((state) => {
        if (!(providerId in state.apiKeyErrors)) return {};
        const apiKeyErrors = { ...state.apiKeyErrors };
        delete apiKeyErrors[providerId];
        return { apiKeyErrors };
      });
      return { ok: true };
    } catch (err) {
      const error = toErrorMessage(err);
      set((state) => ({
        apiKeyErrors: { ...state.apiKeyErrors, [providerId]: error },
      }));
      return { ok: false, error };
    }
  },

  removeApiConnection: async (providerId) => {
    if (
      providerId === 'anthropic' ||
      providerId === 'openai' ||
      providerId === 'gemini'
    ) {
      return;
    }
    if (providerId === DEFAULT_DEEPSEEK_CONNECTION_ID) {
      get().pushToast('info', 'The default DeepSeek connection cannot be removed.');
      return;
    }
    const prev = get().settings;
    if (!prev.providers[providerId]) return;
    const providers: ProviderSettingsMap = { ...prev.providers };
    delete providers[providerId];
    const fallback =
      providers[DEFAULT_DEEPSEEK_CONNECTION_ID] ??
      DEFAULT_PROVIDER_SETTINGS[DEFAULT_DEEPSEEK_CONNECTION_ID]!;
    const fallbackProviderId: ApiProviderId = DEFAULT_DEEPSEEK_CONNECTION_ID;
    const fallbackStyle: OpenAIApiStyle =
      fallback.openAiApiStyle ?? 'chat_completions';
    const fallbackModel =
      fallback.customModel.trim() ||
      getConnectionPreset(fallbackProviderId, fallback)?.model ||
      '';
    const nextThreads: Thread[] = get().threads.map((t) => {
      if (t.providerId !== providerId) return t;
      const { openAiApiStyle: _oldStyle, ...rest } = t;
      return {
        ...rest,
        providerId: fallbackProviderId,
        model: fallbackModel,
        openAiApiStyle: fallbackStyle,
        cliSessionIds: {},
        updatedAt: Date.now(),
      };
    });
    const pendingKeyTimer = apiKeySaveTimers[providerId];
    if (pendingKeyTimer) {
      clearTimeout(pendingKeyTimer);
      delete apiKeySaveTimers[providerId];
    }
    delete apiKeyErrorNotifiedAt[providerId];
    const nextSettings: AppSettings = { ...prev, providers };
    set({ settings: nextSettings, threads: nextThreads });
    persistSettings(nextSettings);
    persistThreads(nextThreads, get().activeThreadId);
    syncProviderOrigins(nextSettings);
    try {
      await persistApiKey(providerId, '');
      get().pushToast('info', 'Removed API connection and cleared its stored key.');
    } catch (err) {
      get().pushToast(
        'error',
        `Removed API connection, but could not delete its stored key: ${toErrorMessage(err)}`,
      );
    }
  },

  updateCliSettings: (tool, partial) => {
    const prev = get().settings;
    const next: AppSettings = {
      ...prev,
      cliProviders: {
        ...prev.cliProviders,
        [tool]: {
          ...prev.cliProviders[tool],
          ...partial,
        },
      },
    };
    set({ settings: next });
    persistSettings(next);
  },

  setSettingsOpen: (open, tab) =>
    set({ isSettingsOpen: open, settingsTab: open ? (tab ?? null) : null }),
  setCheckpointsOpen: (open) => set({ isCheckpointsOpen: open }),
  setHelpOpen: (open) => set({ isHelpOpen: open }),

  previewCheckpointDiff: async (messageId, relativePath) => {
    const ownerThread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    const message = ownerThread?.messages.find((m) => m.id === messageId);
    const file = message?.detectedFiles?.find((f) => f.relativePath === relativePath);
    if (!ownerThread || !file) return;
    if (file.originalBase64 || file.currentBase64) {
      get().pushToast(
        'info',
        `${relativePath} is a binary file — no text diff to preview.`,
      );
      return;
    }
    const workspaceRoot = ownerThread.workspacePath ?? get().workspacePath;
    if (!workspaceRoot) {
      get().pushToast('info', 'Open a workspace folder to preview checkpoint files.');
      return;
    }
    let current = '';
    if (!file.isDeleted) {
      const disk = await readWorkspaceFileByRelative(workspaceRoot, relativePath).catch(
        () => null,
      );
      current = disk ?? '';
    }
    const target = file.isNew ? '' : (file.originalContent ?? '');
    const state = get();
    set({
      inspector: {
        mode: 'diff',
        path: `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`,
        relativePath,
        language: detectLanguageFromPath(relativePath),
        originalContent: current,
        modifiedContent: target,
        isDirty: false,
        diffLabel: file.isNew
          ? 'Checkpoint preview — restore deletes this new file'
          : 'Checkpoint preview — left is now, right is after restore',
      },
      editorTabs: removeEditorTab(
        pushEditorTab(state.editorTabs, state.inspector),
        relativePath,
      ),
      drawerTab: 'inspector',
      isDrawerOpen: true,
    });
  },

  detectClis: async () => {
    set({ isDetectingClis: true });
    try {
      const cli = get().settings.cliProviders;
      const customPaths: Partial<Record<CliToolKey, string>> = {};
      for (const key of CLI_TOOL_KEYS) {
        const path = cli[key]?.binaryPath.trim();
        if (path) customPaths[key] = path;
      }
      const statuses = await detectCliTools(customPaths);
      const state = get();
      const nextThreads = state.threads.map((thread) => {
        if (thread.id !== state.activeThreadId) return thread;
        return retargetUntouchedThread(thread, state.settings, statuses) ?? thread;
      });
      const retargeted = nextThreads.some((thread, index) => thread !== state.threads[index]);
      set({
        cliStatuses: statuses,
        isDetectingClis: false,
        ...(retargeted ? { threads: nextThreads } : {}),
      });
      if (retargeted) persistThreads(nextThreads, state.activeThreadId);
    } catch {
      set({ isDetectingClis: false });
    }
  },

  launchLogin: async (tool) => {
    const setBusy = (value: 'signing_in' | null) => {
      set((state) => {
        const next = { ...state.cliAuthBusy };
        if (value) next[tool] = value;
        else delete next[tool];
        return { cliAuthBusy: next };
      });
    };
    setBusy('signing_in');
    try {
      const customPath = get().settings.cliProviders[tool].binaryPath;
      const message = await launchCliLogin(tool, customPath);
      get().pushToast(
        'info',
        `${message} Finish signing in there — NexusAgent re-checks the connection automatically.`,
      );
      // Login happens in an external terminal/browser and often takes longer
      // than a few seconds. Poll only this CLI with a gentle backoff until it
      // reports connected (up to ~5 minutes), so a slow sign-in is still picked
      // up without the user pressing Re-detect or re-probing every other CLI.
      let attempts = 0;
      const maxAttempts = 24;
      const delays = [4000, 4000, 7000, 10000];
      const poll = async () => {
        if (attempts >= maxAttempts) {
          setBusy(null);
          return;
        }
        attempts += 1;
        try {
          const status = await detectCliStatus(tool, customPath);
          if (status) {
            set((state) => ({
              cliStatuses: state.cliStatuses.some((item) => item.provider === tool)
                ? state.cliStatuses.map((item) => (item.provider === tool ? status : item))
                : [...state.cliStatuses, status],
            }));
            if (status.installed && status.auth === 'signed_in') {
              setBusy(null);
              return;
            }
          }
        } catch {
          // Keep polling; a transient probe failure should not end the watch.
        }
        if (attempts >= maxAttempts) {
          setBusy(null);
          return;
        }
        const delay = delays[attempts - 1] ?? 15000;
        setTimeout(() => {
          void poll();
        }, delay);
      };
      setTimeout(() => {
        void poll();
      }, delays[0]);
    } catch (err) {
      setBusy(null);
      get().pushToast(
        'error',
        toErrorMessage(err, `Unable to start sign-in for ${tool}.`),
      );
    }
  },

  launchLogout: async (tool) => {
    set((state) => ({ cliAuthBusy: { ...state.cliAuthBusy, [tool]: 'signing_out' } }));
    try {
      const customPath = get().settings.cliProviders[tool].binaryPath;
      const result = await launchCliLogout(tool, customPath);
      get().pushToast(
        'success',
        result.message || `${CLI_TOOL_LABELS[tool]} signed out.`,
      );
      const applyStatus = (status: CliStatus) => {
        set((state) => ({
          cliStatuses: state.cliStatuses.some((item) => item.provider === tool)
            ? state.cliStatuses.map((item) => (item.provider === tool ? status : item))
            : [...state.cliStatuses, status],
        }));
      };
      // Re-probe auth, models and context window, then refresh account usage.
      if (result.interactive) {
        // The logout runs in an external terminal (provider picker/prompt): poll
        // this CLI until it reports a non signed-in state (up to ~2 minutes).
        for (let attempt = 0; attempt < 40; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          try {
            const status = await detectCliStatus(tool, customPath);
            if (status) {
              applyStatus(status);
              if (status.auth !== 'signed_in') break;
            }
          } catch {
            // Keep polling; a transient probe failure should not end the watch.
          }
        }
      } else {
        const status = await detectCliStatus(tool, customPath);
        if (status) applyStatus(status);
      }
      try {
        await get().refreshCliUsage(tool);
      } catch {
        // Usage refresh is best-effort after sign-out.
      }
      return true;
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Unable to sign out of ${CLI_TOOL_LABELS[tool]}.`),
      );
      return false;
    } finally {
      set((state) => {
        const next = { ...state.cliAuthBusy };
        delete next[tool];
        return { cliAuthBusy: next };
      });
    }
  },

  switchCliAccount: async (tool) => {
    const signedOut = await get().launchLogout(tool);
    if (signedOut) await get().launchLogin(tool);
  },

  loadCliInstallPlans: async () => {
    try {
      const plans = await planCliInstalls();
      const next: Partial<Record<CliToolKey, CliInstallPlan>> = {};
      for (const plan of plans) next[plan.provider] = plan;
      set({ cliInstallPlans: next });
    } catch {
      // Install planning is advisory (it probes npm); keep the last known plans.
    }
  },

  startCliInstall: async (tool) => {
    if (get().cliInstall?.phase === 'running') return;
    const installId = createId('cli-install');
    const label = CLI_TOOL_LABELS[tool];
    set({
      cliInstall: {
        provider: tool,
        installId,
        phase: 'running',
        lines: [],
        message: null,
      },
    });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listenCliInstallProgress((event) => {
        if (event.installId !== installId) return;
        set((state) => {
          const current = state.cliInstall;
          if (!current || current.installId !== installId) return {};
          return {
            cliInstall: {
              ...current,
              lines: [...current.lines, event.line].slice(-120),
            },
          };
        });
      });
      const result = await installCliTool(tool, installId);
      if (result.success) {
        set((state) =>
          state.cliInstall?.installId === installId
            ? {
                cliInstall: {
                  ...state.cliInstall,
                  phase: 'done',
                  message: 'Installed. Checking the connection…',
                },
              }
            : {},
        );
        await get().detectClis();
        const detected = get().cliStatuses.find((item) => item.provider === tool)?.installed;
        if (detected) {
          set({ cliInstall: null });
          get().pushToast('success', `${label} installed and detected.`);
        } else {
          set((state) =>
            state.cliInstall?.installId === installId
              ? {
                  cliInstall: {
                    ...state.cliInstall,
                    phase: 'done',
                    message:
                      'npm finished, but NexusAgent still cannot find this CLI. Check the log, or set its program path under Advanced.',
                  },
                }
              : {},
          );
          get().pushToast(
            'info',
            `${label} was installed, but it is not detected yet. Check its program path in Settings.`,
          );
        }
      } else if (result.cancelled) {
        set((state) =>
          state.cliInstall?.installId === installId
            ? {
                cliInstall: {
                  ...state.cliInstall,
                  phase: 'cancelled',
                  message: result.message,
                },
              }
            : {},
        );
        get().pushToast('info', `${label} installation cancelled.`);
      } else {
        set((state) =>
          state.cliInstall?.installId === installId
            ? {
                cliInstall: {
                  ...state.cliInstall,
                  phase: 'failed',
                  message: result.message,
                  lines:
                    result.outputTail.length > 0
                      ? result.outputTail.slice(-120)
                      : state.cliInstall.lines,
                },
              }
            : {},
        );
        get().pushToast('error', `${label} was not installed. ${result.message}`);
      }
    } catch (err) {
      const message = toErrorMessage(err, `Unable to install ${label}.`);
      set((state) =>
        state.cliInstall?.installId === installId
          ? { cliInstall: { ...state.cliInstall, phase: 'failed', message } }
          : {},
      );
      get().pushToast('error', message);
      // npm may be missing or was just installed; refresh the plan so the card
      // shows the right guidance.
      void get().loadCliInstallPlans();
    } finally {
      unlisten?.();
    }
  },

  cancelCliInstall: async () => {
    const current = get().cliInstall;
    if (!current || current.phase !== 'running') return;
    try {
      await cancelCliInstallRequest(current.installId);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Unable to cancel the installation.'));
    }
  },

  clearCliInstall: () => set({ cliInstall: null }),

  recordCliContextWindow: (providerId, model, contextWindow) => {
    const clean = contextWindow.trim();
    if (!clean) return;
    const key = `${providerId}::${model.trim()}`;
    const prev = get().cliContextWindows;
    if (prev[key] === clean) return;
    const next = { ...prev, [key]: clean };
    set({ cliContextWindows: next });
    void writePersistedValue(STORAGE_KEY_CLI_CONTEXT_WINDOWS, next);
  },

  recordCliRateLimits: (tool, windows) => {
    if (windows.length === 0) return;
    const prev = get().cliUsage;
    const existing = prev[tool];
    const snapshot: CliUsageSnapshot = {
      provider: tool,
      windows: mergeRateLimitWindows(existing?.windows ?? [], windows),
      plan: existing?.plan ?? null,
      summaryText: existing?.summaryText ?? null,
      error: null,
      source: 'live',
      fetchedAt: Date.now(),
    };
    const next = { ...prev, [tool]: snapshot };
    set({ cliUsage: next });
    void writePersistedValue(STORAGE_KEY_CLI_USAGE, next);
  },

  refreshCliUsage: async (tool) => {
    if (get().cliUsageLoading[tool]) return;
    set((state) => ({
      cliUsageLoading: { ...state.cliUsageLoading, [tool]: true },
    }));
    try {
      const customPath = get().settings.cliProviders[tool]?.binaryPath;
      const snapshot = await fetchCliUsage(tool, customPath);
      const prev = get().cliUsage[tool];
      let merged: CliUsageSnapshot;
      if (snapshot.error && snapshot.windows.length === 0 && prev) {
        merged = {
          ...prev,
          error: snapshot.error,
          fetchedAt: snapshot.fetchedAt || Date.now(),
        };
      } else if (snapshot.error && snapshot.windows.length === 0) {
        merged = snapshot;
      } else {
        const windows = mergeRateLimitWindows(prev?.windows ?? [], snapshot.windows);
        merged = {
          ...snapshot,
          provider: tool,
          windows,
          plan: snapshot.plan ?? prev?.plan ?? null,
          summaryText: snapshot.summaryText ?? prev?.summaryText ?? null,
          // Keep the live source when a text-only refresh (Claude `/usage`)
          // leaves previously reported limit windows in place.
          source:
            snapshot.windows.length > 0
              ? snapshot.source
              : (prev?.source ?? snapshot.source),
        };
      }
      const next = { ...get().cliUsage, [tool]: merged };
      set({ cliUsage: next });
      void writePersistedValue(STORAGE_KEY_CLI_USAGE, next);
    } catch (err) {
      const prev = get().cliUsage[tool];
      const message = toErrorMessage(err, `Could not read ${tool} usage.`);
      const merged: CliUsageSnapshot = {
        ...(prev ?? {
          provider: tool,
          windows: [],
          plan: null,
          summaryText: null,
          source: 'cli' as const,
          fetchedAt: 0,
        }),
        error: message,
        fetchedAt: Date.now(),
      };
      const next = { ...get().cliUsage, [tool]: merged };
      set({ cliUsage: next });
      void writePersistedValue(STORAGE_KEY_CLI_USAGE, next);
    } finally {
      set((state) => ({
        cliUsageLoading: { ...state.cliUsageLoading, [tool]: false },
      }));
    }
  },

  setSidebarOpen: (open) => set({ isSidebarOpen: open }),
  setDrawerOpen: (open) => set({ isDrawerOpen: open }),
  setDrawerTab: (tab) => set({ drawerTab: tab, isDrawerOpen: true }),
  setTerminalOpen: (open) => set({ isTerminalOpen: open }),

  openArtifact: (artifact) =>
    set({
      activeArtifact: artifact,
      drawerTab: 'preview',
      isDrawerOpen: true,
    }),

  selectWorkspaceFolder: async () => {
    if (
      activeRuns.has(get().activeThreadId) ||
      (get().isCompacting && compactThreadId === get().activeThreadId)
    ) {
      get().pushToast('info', 'Stop the active run before switching workspaces.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message: 'You have unsaved edits in the inspector. Discard them and switch workspaces?',
        confirmLabel: 'Discard & Switch',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const selected = await pickWorkspaceFolder();
      if (!selected) return;
      if (
        activeRuns.has(get().activeThreadId) ||
        (get().isCompacting && compactThreadId === get().activeThreadId)
      ) {
        get().pushToast('info', 'Stop the active run before switching workspaces.');
        return;
      }
      const activeId = get().activeThreadId;
      const nextThreads = get().threads.map((t) => {
        if (t.id !== activeId) return t;
        // Picking a folder detaches the thread from any worktree it used.
        const {
          worktreePath: _worktreePath,
          worktreeBranch: _worktreeBranch,
          worktreeRepoPath: _worktreeRepoPath,
          ...rest
        } = t;
        return { ...rest, workspacePath: selected };
      });
      sessionGrants.clear();
      set({
        workspacePath: selected,
        threads: nextThreads,
        attachedFiles: [],
        pendingImages: [],
        pendingDocuments: [],
        inspector: null,
      });
      persistThreads(nextThreads, activeId);
      void writePersistedValue(STORAGE_KEY_WORKSPACE, selected);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Opened workspace: ${selected.split(/[\\/]/).pop()}`);
    } catch (err) {
      const message = toErrorMessage(err, 'Unable to open workspace folder.');
      const previewOnly = message.includes('requires the NexusAgent desktop app');
      get().pushToast(previewOnly ? 'info' : 'error', message);
    }
  },

  refreshCustomAgents: async () => {
    if (!isTauriRuntime()) {
      if (get().customAgents.length > 0 || get().customAgentErrors.length > 0) {
        set({ customAgents: [], customAgentErrors: [] });
      }
      return;
    }
    const root = get().workspacePath;
    const files = await listCustomAgents(root);
    const agents: SubagentDefinition[] = [];
    const errors: Array<{ path: string; error: string }> = [];
    for (const file of files) {
      const parsed = parseAgentMarkdown(
        file.content,
        file.source,
        file.path,
        file.relativePath ?? undefined,
        file.name,
      );
      if (parsed.agent) agents.push(parsed.agent);
      else if (parsed.error) errors.push({ path: file.relativePath ?? file.path, error: parsed.error });
    }
    set({ customAgents: agents, customAgentErrors: errors });
  },

  refreshSkills: async (workspaceRoot) => {
    if (!isTauriRuntime()) {
      if (get().skills.length > 0) set({ skills: [] });
      return;
    }
    const root = workspaceRoot === undefined ? get().workspacePath : workspaceRoot;
    invalidateProjectContextCache();
    const list = await loadWorkspaceSkills(root ?? '').catch(() => []);
    set({ skills: list });
  },

  toggleSkillDisabled: (path, disabled) => {
    const current = get().settings.disabledSkills ?? [];
    const next = disabled
      ? Array.from(new Set([...current, path]))
      : current.filter((item) => item !== path);
    get().updateSettings({ disabledSkills: next.length > 0 ? next : undefined });
  },

  refreshWorkspaceTree: async () => {
    const root = get().workspacePath;
    if (!root) {
      set({ fileTree: [] });
      void get().refreshCustomAgents();
      void get().refreshSkills();
      return;
    }
    set({ isLoadingTree: true });
    void get().refreshCustomAgents();
    void get().refreshSkills();
    try {
      const tree = await loadWorkspaceTree(root);
      set({ fileTree: tree, isLoadingTree: false });
    } catch (err) {
      set({ isLoadingTree: false });
      get().pushToast(
        'error',
        toErrorMessage(err, 'Failed to scan workspace directory.'),
      );
    }
  },

  clearWorkspace: async () => {
    if (
      activeRuns.has(get().activeThreadId) ||
      (get().isCompacting && compactThreadId === get().activeThreadId)
    ) {
      get().pushToast('info', 'Stop the active run before clearing the workspace.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message: 'You have unsaved edits in the inspector. Discard them and clear the workspace?',
        confirmLabel: 'Discard & Clear',
        danger: true,
      });
      if (!ok) return;
    }
    sessionGrants.clear();
    const activeId = get().activeThreadId;
    const nextThreads = get().threads.map((t) => {
      if (t.id !== activeId) return t;
      const {
        worktreePath: _worktreePath,
        worktreeBranch: _worktreeBranch,
        worktreeRepoPath: _worktreeRepoPath,
        ...rest
      } = t;
      return { ...rest, workspacePath: null };
    });
    set({
      workspacePath: null,
      fileTree: [],
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      threads: nextThreads,
    });
    void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, null);
    persistThreads(nextThreads, activeId);
  },

  createWorkspaceEntry: async (relativePath, isDir) => {
    const root = get().workspacePath;
    if (!root) return;
    const trimmed = relativePath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!trimmed) return;
    try {
      await createWorkspaceEntry(root, trimmed, isDir);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `${isDir ? 'Folder' : 'File'} created: ${trimmed}`);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not create entry.'));
    }
  },

  renameWorkspaceEntry: async (oldRelativePath, newRelativePath) => {
    const root = get().workspacePath;
    if (!root) return;
    const trimmed = newRelativePath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!trimmed || trimmed === oldRelativePath) return;
    try {
      await renameWorkspaceEntry(root, oldRelativePath, trimmed);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Renamed to ${trimmed}`);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not rename entry.'));
    }
  },

  deleteWorkspaceEntry: async (relativePath, isDir) => {
    const root = get().workspacePath;
    if (!root) return;
    const secret = isSecretFilePath(relativePath);
    const ok = await get().requestConfirm({
      title: isDir ? 'Delete folder?' : 'Delete file?',
      message: secret
        ? `"${relativePath}" looks like a secret/credential file. Permanently delete it from disk?`
        : `Permanently delete "${relativePath}" from the workspace? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteWorkspaceEntry(root, relativePath);
      const prefix = `${relativePath}/`;
      const inspectorPath = get().inspector?.relativePath;
      set({
        attachedFiles: get().attachedFiles.filter(
          (f) => f.relativePath !== relativePath && !f.relativePath.startsWith(prefix),
        ),
        ...(inspectorPath === relativePath || inspectorPath?.startsWith(prefix)
          ? { inspector: null }
          : {}),
      });
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Deleted ${relativePath}`);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not delete entry.'));
    }
  },

  revealWorkspaceEntry: async (relativePath) => {
    const root = get().workspacePath;
    if (!root) return;
    try {
      await revealWorkspacePathInOs(root, relativePath);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not reveal entry in file manager.'));
    }
  },

  attachFileFromTree: async (node) => {
    if (node.isDir) return;
    if (get().attachedFiles.some((f) => f.path === node.path)) {
      get().pushToast('info', `${node.name} is already attached.`);
      return;
    }
    if (get().attachedFiles.length >= 12) {
      get().pushToast(
        'info',
        'Attachment limit reached (12 files). Remove a file before attaching more.',
      );
      return;
    }
    if (isSecretFilePath(node.relativePath)) {
      const ok = await get().requestConfirm({
        title: 'Attach secret file?',
        message: `"${node.relativePath}" looks like a secret/credential file. Its contents will be sent to the model provider when you send a message. Attach anyway?`,
        confirmLabel: 'Attach secret file',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const content = await readWorkspaceFileByRelative(
        get().workspacePath ?? '',
        node.relativePath,
      );
      if (content === null) throw new Error(`Could not read ${node.name} (not found or binary).`);
      const clipped =
        content.length > 100_000
          ? `${content.slice(0, 100_000)}\n...[truncated at 100KB]`
          : content;
      const attachment: AttachedFile = {
        path: node.path,
        relativePath: node.relativePath,
        name: node.name,
        content: clipped,
        size: new TextEncoder().encode(clipped).length,
      };
      set((state) => ({
        attachedFiles: [...state.attachedFiles, attachment],
      }));
      get().pushToast('info', `Attached ${node.relativePath}`);
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Could not read ${node.name}.`),
      );
    }
  },

  removeAttachment: (path) =>
    set((state) => ({
      attachedFiles: state.attachedFiles.filter((f) => f.path !== path),
    })),

  clearAttachments: () => set({ attachedFiles: [] }),

  addPendingImage: (image) => {
    if (get().pendingImages.length >= 4) {
      get().pushToast('info', 'Image limit reached (max 4 images per message).');
      return;
    }
    if (image.data.length > 2_500_000) {
      get().pushToast(
        'info',
        `Skipped ${image.name}: image is too large (max 1.8 MB per image).`,
      );
      return;
    }
    set((state) => ({
      pendingImages: [
        ...state.pendingImages,
        {
          id: createId('img'),
          name: image.name,
          mimeType: image.mimeType,
          data: image.data,
        },
      ],
    }));
  },

  removePendingImage: (id) =>
    set((state) => ({
      pendingImages: state.pendingImages.filter((img) => img.id !== id),
    })),

  clearPendingImages: () => set({ pendingImages: [] }),

  addPendingDocument: (doc) => {
    if (get().pendingDocuments.length >= 4) {
      get().pushToast('info', 'PDF limit reached (max 4 PDFs per message).');
      return;
    }
    set((state) => ({
      pendingDocuments: [
        ...state.pendingDocuments,
        { id: createId('doc'), ...doc },
      ],
    }));
  },

  removePendingDocument: (id) =>
    set((state) => ({
      pendingDocuments: state.pendingDocuments.filter((doc) => doc.id !== id),
    })),

  clearPendingDocuments: () => set({ pendingDocuments: [] }),

  attachLocalFiles: async (files) => {
    if (files.length === 0) return;
    const activeThread = get().threads.find((t) => t.id === get().activeThreadId);
    const cliActive = activeThread ? isCliProvider(activeThread.providerId) : false;
    for (const file of files) {
      if (file.kind === 'image' && file.base64) {
        const mime = file.mimeType ?? 'image/png';
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) {
          get().pushToast(
            'info',
            `${file.name}: only PNG, JPEG, WebP, and GIF images can be sent as images.`,
          );
          continue;
        }
        get().addPendingImage({ name: file.name, mimeType: mime, data: file.base64 });
        continue;
      }
      // PDFs and Office documents are read here for API models; local CLI
      // agents get the original file by path instead (below).
      if (file.kind === 'document' && file.base64 && !cliActive) {
        const officeKind =
          officeKindFromName(file.name) ?? officeKindFromMime(file.mimeType);
        if (officeKind) {
          if (get().attachedFiles.some((item) => item.path === file.path)) {
            get().pushToast('info', `${file.name} is already attached.`);
            continue;
          }
          if (get().attachedFiles.length >= 12) {
            get().pushToast(
              'info',
              'Attachment limit reached (12 files). Remove a file before attaching more.',
            );
            continue;
          }
          try {
            const { text } = await extractOfficeText(
              file.name,
              file.mimeType,
              file.base64,
            );
            const clipped =
              text.length > 100_000
                ? `${text.slice(0, 100_000)}\n...[truncated at 100KB]`
                : text;
            if (!clipped.trim()) {
              get().pushToast('info', `${file.name} has no readable text.`);
              continue;
            }
            set((state) => ({
              attachedFiles: [
                ...state.attachedFiles,
                {
                  path: file.path,
                  relativePath: file.name,
                  name: file.name,
                  content: clipped,
                  size: new TextEncoder().encode(clipped).length,
                  mimeType: file.mimeType ?? officeMime(officeKind),
                  source: 'upload',
                },
              ],
            }));
            get().pushToast('info', `Attached ${file.name}`);
          } catch (err) {
            get().pushToast(
              'error',
              toErrorMessage(err, `Could not read ${file.name}.`),
            );
          }
          continue;
        }
        if (get().pendingDocuments.some((doc) => doc.name === file.name)) {
          get().pushToast('info', `${file.name} is already attached.`);
          continue;
        }
        if (get().pendingDocuments.length >= 4) {
          get().pushToast('info', 'PDF limit reached (max 4 PDFs per message).');
          continue;
        }
        try {
          const extracted = await extractPdfText(file.base64);
          get().addPendingDocument({
            name: file.name,
            mimeType: file.mimeType ?? 'application/pdf',
            data: file.base64,
            pages: extracted.pages,
            text: extracted.text,
            ...(extracted.truncated ? { truncated: true } : {}),
          });
          get().pushToast(
            'info',
            extracted.text.trim()
              ? `Attached ${file.name} (${extracted.pages} page${
                  extracted.pages === 1 ? '' : 's'
                })`
              : `${file.name} has no selectable text (scanned?). Claude, Gemini, and CLI agents can still read it.`,
          );
        } catch (err) {
          get().pushToast(
            'error',
            toErrorMessage(err, `Could not read ${file.name}.`),
          );
        }
        continue;
      }
      if (get().attachedFiles.some((item) => item.path === file.path)) {
        get().pushToast('info', `${file.name} is already attached.`);
        continue;
      }
      if (get().attachedFiles.length >= 12) {
        get().pushToast(
          'info',
          'Attachment limit reached (12 files). Remove a file before attaching more.',
        );
        continue;
      }
      if (file.kind === 'text' && file.text != null) {
        const clipped =
          file.text.length > 100_000
            ? `${file.text.slice(0, 100_000)}\n...[truncated at 100KB]`
            : file.text;
        set((state) => ({
          attachedFiles: [
            ...state.attachedFiles,
            {
              path: file.path,
              relativePath: file.name,
              name: file.name,
              content: clipped,
              size: new TextEncoder().encode(clipped).length,
              mimeType: file.mimeType ?? undefined,
              source: 'upload',
            },
          ],
        }));
        get().pushToast('info', `Attached ${file.name}`);
        continue;
      }
      if (!cliActive) {
        get().pushToast(
          'info',
          `${file.name} is a ${file.mimeType ?? 'binary'} file. Only local CLI agents can open it — switch to a CLI provider, or attach text and images instead.`,
        );
        continue;
      }
      const sizeLabel =
        file.size >= 1_048_576
          ? `${(file.size / 1_048_576).toFixed(1)} MB`
          : `${Math.max(1, Math.round(file.size / 1024))} KB`;
      set((state) => ({
        attachedFiles: [
          ...state.attachedFiles,
          {
            path: file.path,
            relativePath: file.name,
            name: file.name,
            content: `[Local file attached by the user — not inlined: ${file.name} (${sizeLabel}, ${
              file.mimeType ?? 'binary'
            }).\nAbsolute path: ${file.path}\nUse your file or shell tools to open or process it if the task needs it.]`,
            size: file.size,
            mimeType: file.mimeType ?? undefined,
            source: 'upload',
            referenceOnly: true,
          },
        ],
      }));
      get().pushToast('info', `Attached ${file.name} by path (the CLI agent can open it).`);
    }
  },

  openFileInInspector: async (node) => {
    if (node.isDir) return;
    try {
      const content = await readWorkspaceFileByRelative(
        get().workspacePath ?? '',
        node.relativePath,
      );
      if (content === null) throw new Error(`Could not read ${node.name} (not found or binary).`);
      const state = get();
      const nextInspector: InspectorState = {
        mode: 'file',
        path: node.path,
        relativePath: node.relativePath,
        language: detectLanguageFromPath(node.relativePath),
        originalContent: content,
        modifiedContent: content,
        isDirty: false,
      };
      set({
        inspector: nextInspector,
        editorTabs: removeEditorTab(
          pushEditorTab(state.editorTabs, state.inspector),
          node.relativePath,
        ),
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Unable to open ${node.name}.`),
      );
    }
  },

  previewWorkspaceFile: async (node) => {
    if (node.isDir) return;
    const workspaceRoot = get().workspacePath;
    if (!workspaceRoot) {
      get().pushToast('info', 'Open a workspace folder to preview files.');
      return;
    }
    const type = artifactTypeForPath(node.relativePath);
    if (!type) {
      get().pushToast('info', `${node.name} has no visual preview — opening it in the editor.`);
      void get().openFileInInspector(node);
      return;
    }
    try {
      const content = await readWorkspaceFileByRelative(workspaceRoot, node.relativePath);
      if (content === null) throw new Error(`Could not read ${node.name}.`);
      get().openArtifact({
        id: `workspace-preview:${node.path}`,
        title: node.name,
        type,
        content,
        messageId: 'workspace-file',
        createdAt: Date.now(),
      });
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, `Unable to preview ${node.name}.`));
    }
  },

  switchEditorTab: (relativePath) => {
    const state = get();
    if (state.inspector?.relativePath === relativePath) return;
    const target = state.editorTabs.find((tab) => tab.relativePath === relativePath);
    if (!target) return;
    const tabs = removeEditorTab(pushEditorTab(state.editorTabs, state.inspector), relativePath);
    set({
      inspector: target,
      editorTabs: tabs,
      drawerTab: 'inspector',
      isDrawerOpen: true,
    });
  },

  closeEditorTab: async (relativePath) => {
    const state = get();
    const closingActive = state.inspector?.relativePath === relativePath;
    if (closingActive && state.inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Close without saving?',
        message: `${relativePath} has unsaved edits. Closing the tab will discard them.`,
        confirmLabel: 'Discard & close',
        danger: true,
      });
      if (!ok) return;
    }
    if (!closingActive) {
      set({ editorTabs: removeEditorTab(state.editorTabs, relativePath) });
      return;
    }
    const remaining = [...state.editorTabs];
    const next = remaining.pop() ?? null;
    set({ inspector: next, editorTabs: remaining });
  },

  openFileAtLine: async (relativePath, line) => {
    const workspaceRoot = get().workspacePath;
    if (!workspaceRoot) return;
    try {
      const content = await readWorkspaceFileByRelative(workspaceRoot, relativePath);
      if (content === null) throw new Error(`Could not read ${relativePath}.`);
      const state = get();
      set({
        inspector: {
          mode: 'file',
          path: `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`,
          relativePath,
          language: detectLanguageFromPath(relativePath),
          originalContent: content,
          modifiedContent: content,
          isDirty: false,
          revealLine: line,
        },
        editorTabs: removeEditorTab(
          pushEditorTab(state.editorTabs, state.inspector),
          relativePath,
        ),
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, `Could not open ${relativePath}.`));
    }
  },

  setPaletteMode: (mode) => set({ paletteMode: mode }),

  openGitDiff: async (relativePath, staged = false) => {
    const workspaceRoot = get().workspacePath;
    if (!workspaceRoot) {
      get().pushToast('info', 'Open a workspace folder to view Git changes.');
      return;
    }
    try {
      const diff = await gitFileDiff(workspaceRoot, relativePath, staged);
      if (diff.isBinary) {
        get().pushToast('info', `${relativePath} is a binary file — no text diff to show.`);
        return;
      }
      const state = get();
      set({
        inspector: {
          mode: 'diff',
          path: `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`,
          relativePath,
          language: detectLanguageFromPath(relativePath),
          originalContent: diff.original,
          modifiedContent: diff.modified,
          isDirty: false,
        },
        editorTabs: removeEditorTab(
          pushEditorTab(state.editorTabs, state.inspector),
          relativePath,
        ),
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Could not load the diff for ${relativePath}.`),
      );
    }
  },

  openDiffInInspector: async ({
    messageId,
    editId,
    relativePath,
    proposedContent,
    fallbackOriginal,
    preferDiskOriginal = false,
  }) => {
    const workspaceRoot = get().workspacePath;
    const ownerMessage = get()
      .threads.flatMap((t) => t.messages)
      .find((m) => m.id === messageId);
    const storedStatus = ownerMessage?.fileEditStatuses?.[editId];
    let originalContent =
      fallbackOriginal ?? storedStatus?.originalContent ?? '';
    let fullPath = relativePath;

    if (workspaceRoot) {
      try {
        const diskContent = await readWorkspaceFileByRelative(
          workspaceRoot,
          relativePath,
        );
        if (diskContent !== null && (preferDiskOriginal || fallbackOriginal === undefined)) {
          originalContent = diskContent;
        }
        fullPath = `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`;
      } catch {
        // Keep fallback original content when disk file cannot be read
      }
    }

    const state = get();
    set({
      inspector: {
        mode: 'diff',
        path: fullPath,
        relativePath,
        language: detectLanguageFromPath(relativePath),
        originalContent,
        modifiedContent: proposedContent,
        editId,
        messageId,
        isDirty: false,
        proposedBaseline: proposedContent,
        editStatus: storedStatus?.status ?? 'pending',
      },
      editorTabs: removeEditorTab(
        pushEditorTab(state.editorTabs, state.inspector),
        relativePath,
      ),
      drawerTab: 'inspector',
      isDrawerOpen: true,
    });
  },

  updateInspectorModified: (value) =>
    set((state) => {
      if (!state.inspector) return state;
      return {
        inspector: {
          ...state.inspector,
          modifiedContent: value,
          isDirty:
            state.inspector.mode === 'diff'
              ? value !== (state.inspector.proposedBaseline ?? value)
              : value !== state.inspector.originalContent,
        },
      };
    }),

  saveInspectorFile: async () => {
    const { inspector, workspacePath } = get();
    if (!inspector) return;
    if (!workspacePath) {
      get().pushToast('error', 'Select a workspace folder before saving to disk.');
      return;
    }
    try {
      const savedContent = inspector.modifiedContent;
      await writeWorkspaceFile(
        workspacePath,
        inspector.relativePath,
        savedContent,
      );
      set({
        inspector:
          inspector.mode === 'diff'
            ? {
                ...inspector,
                modifiedContent: savedContent,
                proposedBaseline: savedContent,
                isDirty: false,
                editStatus: 'accepted',
              }
            : {
                ...inspector,
                originalContent: savedContent,
                modifiedContent: savedContent,
                isDirty: false,
              },
      });
      if (inspector.mode === 'diff' && inspector.messageId && inspector.editId) {
        const editId = inspector.editId;
        const messageId = inspector.messageId;
        const nextThreads = get().threads.map((t) => ({
          ...t,
          messages: t.messages.map((m) => {
            if (m.id !== messageId) return m;
            const prevEntry = m.fileEditStatuses?.[editId];
            return {
              ...m,
              fileEditStatuses: {
                ...m.fileEditStatuses,
                [editId]: {
                  status: 'accepted' as FileEditStatus,
                  originalContent:
                    prevEntry?.originalContent ?? inspector.originalContent,
                },
              },
            };
          }),
        }));
        set({ threads: nextThreads });
        persistThreads(nextThreads, get().activeThreadId);
      }
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Saved ${inspector.relativePath}`);
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, 'Failed to save file.'),
      );
    }
  },

  createThreadInWorktree: async (branch) => {
    const branchName = branch.trim();
    if (!branchName) {
      get().pushToast('error', 'Enter a branch name for the worktree.');
      return false;
    }
    const baseWorkspace = get().workspacePath;
    if (!baseWorkspace) {
      get().pushToast('error', 'Open a project folder first to create a worktree.');
      return false;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and create a new worktree thread?',
        confirmLabel: 'Discard & Create',
        danger: true,
      });
      if (!ok) return false;
    }
    let worktree: GitWorktreeInfo;
    try {
      worktree = await gitWorktreeAdd(baseWorkspace, branchName);
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, 'Could not create the Git worktree.'),
      );
      return false;
    }
    const current = get().threads.find((t) => t.id === get().activeThreadId);
    const fallbackTarget = defaultThreadTarget(get().settings, get().cliStatuses);
    const inheritCurrent = Boolean(
      current &&
        !current.providerUnset &&
        isProviderUsable(
          current.providerId,
          get().settings,
          get().cliStatuses,
        ),
    );
    const providerId: ProviderId = inheritCurrent
      ? current!.providerId
      : fallbackTarget.providerId;
    const model = inheritCurrent ? current!.model : fallbackTarget.model;
    const providerUnset = !inheritCurrent && fallbackTarget.unset;
    const now = Date.now();
    const worktreeFields = {
      workspacePath: worktree.path,
      worktreePath: worktree.path,
      worktreeBranch: worktree.branch ?? branchName,
      worktreeRepoPath: worktree.repoRoot || baseWorkspace,
    };
    // Move an untouched starter thread into the worktree instead of leaving a
    // second empty "New Thread" behind. Threads already tied to a worktree are
    // never repurposed, so their folder is not abandoned.
    const reuseEmpty =
      current &&
      current.messages.length === 0 &&
      !current.worktreePath &&
      !activeRuns.has(current.id);
    let nextThreads: Thread[];
    let activeId: string;
    if (reuseEmpty && current) {
      const moved: Thread = { ...current, ...worktreeFields, updatedAt: now };
      nextThreads = get().threads.map((t) => (t.id === current.id ? moved : t));
      activeId = current.id;
    } else {
      const newThread: Thread = {
        id: createId('thread'),
        title: 'New Thread',
        providerId,
        model,
        ...(providerUnset ? { providerUnset: true } : {}),
        messages: [],
        ...worktreeFields,
        createdAt: now,
        updatedAt: now,
      };
      nextThreads = [newThread, ...get().threads];
      activeId = newThread.id;
    }
    sessionGrants.clear();
    set({
      threads: nextThreads,
      activeThreadId: activeId,
      workspacePath: worktree.path,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      activeArtifact: null,
      drawerTab: 'inspector',
    });
    void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, worktree.path);
    persistThreads(nextThreads, activeId);
    await get().refreshWorkspaceTree();
    get().pushToast(
      'success',
      `Created worktree on branch "${worktree.branch ?? branchName}".`,
    );
    return true;
  },

  createThread: async () => {
    const current = get().threads.find((t) => t.id === get().activeThreadId);
    if (current && current.messages.length === 0) {
      // Reuse the already-empty thread instead of stacking more "New Thread"s.
      focusComposerInput();
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and create a new thread?',
        confirmLabel: 'Discard & Create',
        danger: true,
      });
      if (!ok) return;
    }
    const fallbackTarget = defaultThreadTarget(get().settings, get().cliStatuses);
    const inheritCurrent = Boolean(
      current &&
        !current.providerUnset &&
        isProviderUsable(
          current.providerId,
          get().settings,
          get().cliStatuses,
        ),
    );
    const providerId: ProviderId = inheritCurrent
      ? current!.providerId
      : fallbackTarget.providerId;
    const model = inheritCurrent ? current!.model : fallbackTarget.model;
    const providerUnset = !inheritCurrent && fallbackTarget.unset;
    const now = Date.now();
    const newThread: Thread = {
      id: createId('thread'),
      title: 'New Thread',
      providerId,
      model,
      ...(providerUnset ? { providerUnset: true } : {}),
      messages: [],
      workspacePath: get().workspacePath,
      createdAt: now,
      updatedAt: now,
    };
    const nextThreads = [newThread, ...get().threads];
    set({
      threads: nextThreads,
      activeThreadId: newThread.id,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      activeArtifact: null,
      drawerTab: 'inspector',
    });
    persistThreads(nextThreads, newThread.id);
  },

  selectThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    if (threadId === get().activeThreadId) return;
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message: 'You have unsaved edits in the inspector. Discard them and switch threads?',
        confirmLabel: 'Discard & Switch',
        danger: true,
      });
      if (!ok) return;
    }
    const artifact = collectInitialArtifact(thread);
    const nextWorkspace = thread.workspacePath ?? null;
    const shouldSwitchWorkspace = nextWorkspace !== get().workspacePath;

    if (shouldSwitchWorkspace) {
      sessionGrants.clear();
    }

    set({
      activeThreadId: threadId,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      activeArtifact: artifact,
      drawerTab: artifact ? 'preview' : 'inspector',
      ...(shouldSwitchWorkspace
        ? { workspacePath: nextWorkspace, inspector: null }
        : {}),
    });
    if (shouldSwitchWorkspace) {
      void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, nextWorkspace);
      void get().refreshWorkspaceTree();
    }
    persistThreads(get().threads, threadId);
  },

  renameThread: (threadId, title) => {
    const clean = title.trim();
    if (!clean) return;
    const nextThreads = get().threads.map((t) =>
      t.id === threadId ? { ...t, title: clean, updatedAt: Date.now() } : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
  },

  toggleThreadMuted: (threadId) => {
    const nextThreads = get().threads.map((t) =>
      t.id === threadId ? { ...t, muted: !t.muted } : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    const target = nextThreads.find((t) => t.id === threadId);
    get().pushToast(
      'info',
      target?.muted
        ? 'Desktop notifications muted for this thread.'
        : 'Desktop notifications on for this thread.',
    );
  },

  registerBackgroundTask: (task) => {
    const entry: BackgroundTask = {
      ...task,
      status: 'running',
      startedAt: Date.now(),
    };
    set((state) => ({
      backgroundTasks: [...state.backgroundTasks.slice(-19), entry],
    }));
  },

  finishBackgroundTask: (taskId, result) => {
    const command = get().backgroundTasks.find((task) => task.id === taskId)?.command ?? '';
    const status: BackgroundTask['status'] = result.cancelled
      ? 'cancelled'
      : result.timedOut || (result.exitCode !== null && result.exitCode !== 0)
        ? 'error'
        : 'done';
    const combined = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join('\n');
    const output = combined.length > 12_000 ? combined.slice(-12_000) : combined;
    set((state) => ({
      backgroundTasks: state.backgroundTasks.map((task) =>
        task.id === taskId
          ? {
              ...task,
              status,
              exitCode: result.exitCode,
              output,
              finishedAt: Date.now(),
            }
          : task,
      ),
    }));
    const label = command.slice(0, 60);
    if (status === 'done') {
      get().pushToast('success', `Background task finished: ${label}`);
    } else if (status === 'error') {
      get().pushToast(
        'error',
        `Background task failed: ${label}${
          result.exitCode !== null ? ` (exit ${result.exitCode})` : ''
        }`,
      );
    }
  },

  failBackgroundTask: (taskId, error) => {
    set((state) => ({
      backgroundTasks: state.backgroundTasks.map((task) =>
        task.id === taskId
          ? { ...task, status: 'error', error, finishedAt: Date.now() }
          : task,
      ),
    }));
    get().pushToast('error', `Background task failed: ${error}`);
  },

  stopBackgroundTask: async (taskId) => {
    const task = get().backgroundTasks.find((t) => t.id === taskId);
    if (!task || task.status !== 'running') return;
    try {
      const cancelled = await invoke<boolean>('cancel_agent_shell', { runId: task.runId });
      if (cancelled) {
        set((state) => ({
          backgroundTasks: state.backgroundTasks.map((t) =>
            t.id === taskId && t.status === 'running'
              ? { ...t, status: 'cancelled', finishedAt: Date.now() }
              : t,
          ),
        }));
      } else {
        get().pushToast('info', 'That background task already finished.');
      }
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not stop the background task.'));
    }
  },

  clearFinishedBackgroundTasks: () => {
    set((state) => ({
      backgroundTasks: state.backgroundTasks.filter((task) => task.status === 'running'),
    }));
  },

  deleteThread: async (threadId) => {
    if (get().isCompacting && compactThreadId === threadId) {
      get().pushToast('info', 'Wait for compaction to finish before deleting this thread.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and delete this thread?',
        confirmLabel: 'Discard & Delete',
        danger: true,
      });
      if (!ok) return;
    }
    if (activeRuns.has(threadId)) {
      get().stopStreaming(threadId);
    }
    set((state) => {
      const { [threadId]: _removedQueue, ...restQueues } = state.threadQueues;
      return { threadQueues: restQueues };
    });
    const wasActive = get().activeThreadId === threadId;
    const deletedThread = get().threads.find((t) => t.id === threadId);
    const remaining = get().threads.filter((t) => t.id !== threadId);
    if (remaining.length === 0) {
      const fallbackTarget = defaultThreadTarget(get().settings, get().cliStatuses);
      const previousWorkspace = get().workspacePath;
      const freshWorkspace = deletedThread?.worktreePath
        ? (deletedThread.worktreeRepoPath ?? null)
        : previousWorkspace;
      const fresh: Thread = {
        id: createId('thread'),
        title: 'New Thread',
        providerId: deletedThread?.providerId ?? fallbackTarget.providerId,
        model: deletedThread?.model ?? fallbackTarget.model,
        ...(deletedThread
          ? deletedThread.providerUnset
            ? { providerUnset: true }
            : {}
          : fallbackTarget.unset
            ? { providerUnset: true }
            : {}),
        messages: [],
        workspacePath: freshWorkspace,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set({
        threads: [fresh],
        activeThreadId: fresh.id,
        ...(freshWorkspace !== previousWorkspace
          ? { workspacePath: freshWorkspace }
          : {}),
        ...(wasActive
          ? {
              attachedFiles: [],
              pendingImages: [],
              pendingDocuments: [],
              inspector: null,
              activeArtifact: null,
              drawerTab: 'inspector' as DrawerTab,
            }
          : {}),
      });
      if (freshWorkspace !== previousWorkspace) {
        void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, freshWorkspace);
        void get().refreshWorkspaceTree();
      }
      persistThreads([fresh], fresh.id);
      if (deletedThread?.worktreePath) void cleanupThreadWorktree(deletedThread);
      return;
    }
    const nextActive = wasActive ? remaining[0].id : get().activeThreadId;
    const nextActiveThread = remaining.find((t) => t.id === nextActive);
    const nextWorkspace = wasActive
      ? (nextActiveThread?.workspacePath ?? null)
      : get().workspacePath;
    const shouldSwitchWorkspace = wasActive && nextWorkspace !== get().workspacePath;
    const artifact = wasActive
      ? collectInitialArtifact(nextActiveThread)
      : get().activeArtifact;
    if (shouldSwitchWorkspace) sessionGrants.clear();
    set({
      threads: remaining,
      activeThreadId: nextActive,
      ...(wasActive
        ? {
            attachedFiles: [],
            pendingImages: [],
            pendingDocuments: [],
            inspector: null,
            activeArtifact: artifact,
            drawerTab: (artifact ? 'preview' : 'inspector') as DrawerTab,
          }
        : {}),
      ...(shouldSwitchWorkspace ? { workspacePath: nextWorkspace } : {}),
    });
    if (shouldSwitchWorkspace) {
      void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, nextWorkspace);
      void get().refreshWorkspaceTree();
    }
    persistThreads(remaining, nextActive);
    if (deletedThread?.worktreePath) void cleanupThreadWorktree(deletedThread);
  },

  setThreadModel: (providerId, model, apiStyle) => {
    const state = get();
    const connectionStyle =
      providerId === 'custom' ||
      (typeof providerId === 'string' && providerId.startsWith('openai-compatible:'))
        ? state.settings.providers[providerId]?.openAiApiStyle
        : undefined;
    const resolvedApiStyle = apiStyle ?? connectionStyle;
    const effortOptions = getEffortOptions(
      providerId,
      model,
      state.settings,
      state.cliStatuses,
    );
    const nextThreads = state.threads.map((t) => {
      if (t.id !== state.activeThreadId) return t;
      const {
        openAiApiStyle: _previousStyle,
        effort: previousEffort,
        providerUnset: _previousUnset,
        ...rest
      } = t;
      const nextEffort =
        previousEffort && effortOptions.includes(previousEffort)
          ? previousEffort
          : undefined;
      return {
        ...rest,
        providerId,
        model,
        ...(nextEffort ? { effort: nextEffort } : {}),
        ...(resolvedApiStyle ? { openAiApiStyle: resolvedApiStyle } : {}),
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, state.activeThreadId);
  },

  setThreadEffort: (effort) => {
    const activeThreadId = get().activeThreadId;
    const nextThreads = get().threads.map((t) => {
      if (t.id !== activeThreadId) return t;
      const { effort: _previousEffort, ...rest } = t;
      return {
        ...rest,
        ...(effort ? { effort } : {}),
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, activeThreadId);
  },

  setThreadPermissionMode: (mode) => {
    const activeThreadId = get().activeThreadId;
    const current = get().threads.find((t) => t.id === activeThreadId);
    const effective = current?.permissionMode ?? get().settings.permissionMode;
    if (effective !== mode) sessionGrants.clear();
    const nextThreads = get().threads.map((t) => {
      if (t.id !== activeThreadId) return t;
      return {
        ...t,
        permissionMode: mode === get().settings.permissionMode ? undefined : mode,
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, activeThreadId);
  },

  setThreadSubagentsEnabled: (threadId, enabled) => {
    const nextThreads = get().threads.map((t) =>
      t.id === threadId
        ? { ...t, subagentsEnabled: enabled ? true : undefined, updatedAt: Date.now() }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
  },

  stopSubagent: (threadId, activityId) => {
    const child = subagentControllers.get(`${threadId}:${activityId}`);
    if (child) {
      child.abort();
      return;
    }
    get().pushToast('info', 'That subagent is no longer running.');
  },

  probeProviderModels: async (providerId) => {
    const state = get();
    const cfg = state.settings.providers[providerId];
    if (!cfg) return { ok: false, ids: [], error: 'This connection is not configured.' };
    const adapter = getProvider(providerId);
    if (!adapter.listModels && !adapter.listModelCatalog) {
      return { ok: false, ids: [], error: 'This provider does not support model listing.' };
    }
    try {
      const catalog = adapter.listModelCatalog
        ? await adapter.listModelCatalog(cfg.baseUrl, cfg.apiKey)
        : { ids: (await adapter.listModels?.(cfg.baseUrl, cfg.apiKey)) ?? [], entries: {} };
      const clean = [...new Set(catalog.ids.map((id) => id.trim()).filter(Boolean))].slice(
        0,
        500,
      );
      const allowed = new Set(clean);
      const entries: NonNullable<ProviderSettings['modelCatalog']> = {};
      for (const [id, entry] of Object.entries(catalog.entries)) {
        if (allowed.has(id)) entries[id] = entry;
      }
      const latest = get();
      const latestCfg = latest.settings.providers[providerId];
      if (latestCfg) {
        const nextSettings: AppSettings = {
          ...latest.settings,
          providers: {
            ...latest.settings.providers,
            [providerId]: {
              ...latestCfg,
              models: clean,
              modelCatalog: entries,
              modelsFetchedAt: Date.now(),
            },
          },
        };
        set({ settings: nextSettings });
        persistSettings(nextSettings);
      }
      // Fetching a model catalog does NOT prove the API key works: many
      // endpoints (e.g. OpenRouter) serve /models publicly. Leave the verified
      // state to the authenticated `testConnection` check; the models count and
      // refresh time are already shown from `models` / `modelsFetchedAt`.
      return { ok: true, ids: clean };
    } catch (err) {
      const detail = toErrorMessage(err, 'Could not reach the provider.');
      return { ok: false, ids: [], error: detail };
    }
  },

  refreshProviderModels: async (providerId, silent = false) => {
    const result = await get().probeProviderModels(providerId);
    if (result.ok) {
      if (!silent) {
        get().pushToast(
          'success',
          `Found ${result.ids.length} model${result.ids.length === 1 ? '' : 's'} from the provider.`,
        );
      }
    } else if (!silent) {
      get().pushToast('error', `Could not fetch models: ${result.error}`);
    }
    return result.ids;
  },

  recordConnectionCheck: (providerId, check) =>
    set({ connectionChecks: { ...get().connectionChecks, [providerId]: check } }),

  testConnection: async (providerId) => {
    const state = get();
    const cfg = state.settings.providers[providerId];
    const recordCheck = (check: ConnectionCheck) => {
      set({
        connectionChecks: { ...get().connectionChecks, [providerId]: check },
      });
    };
    if (!cfg) {
      const check: ConnectionCheck = {
        state: 'error',
        checkedAt: Date.now(),
        detail: 'This connection is not configured.',
      };
      recordCheck(check);
      return check;
    }

    const startedAt = Date.now();
    // First prove the API key is accepted by an authenticated endpoint. Model
    // listing alone is not enough: OpenRouter's /models is public and returns
    // 200 for invalid keys.
    let verification: Awaited<ReturnType<typeof verifyProviderConnection>>;
    try {
      verification = await verifyProviderConnection(providerId, cfg);
    } catch (err) {
      const detail = friendlyErrorMessage(
        toErrorMessage(err, 'Could not reach the provider.'),
      );
      const check: ConnectionCheck = {
        state: 'error',
        checkedAt: Date.now(),
        latencyMs: Date.now() - startedAt,
        detail,
      };
      recordCheck(check);
      return check;
    }
    if (!verification.ok) {
      const check: ConnectionCheck = {
        state: 'error',
        checkedAt: Date.now(),
        latencyMs: Date.now() - startedAt,
        detail:
          verification.detail ??
          'Connection check failed. Check the API key and base URL in Settings.',
      };
      recordCheck(check);
      return check;
    }

    // Auth is valid — refresh the model catalog for the picker. A provider that
    // does not expose /models (or returns a listing error) still stays verified.
    const probe = await get().probeProviderModels(providerId);
    if (!probe.ok) {
      const check: ConnectionCheck = {
        state: 'ok',
        checkedAt: Date.now(),
        latencyMs: Date.now() - startedAt,
        modelCount: 0,
        detail: verification.detail
          ? `${verification.detail} Model list unavailable: ${probe.error ?? 'unknown error'}`
          : `Key accepted. Model list unavailable: ${probe.error ?? 'unknown error'}`,
      };
      recordCheck(check);
      return check;
    }
    // Auth succeeded and the model list refreshed — always record the verified
    // state so Settings (dot + label) reflects it, even when no earlier check
    // existed (e.g. the very first Test connection click).
    const check: ConnectionCheck = {
      state: 'ok',
      checkedAt: Date.now(),
      latencyMs: Date.now() - startedAt,
      modelCount: probe.ids.length,
      ...(verification.detail ? { detail: verification.detail } : {}),
    };
    recordCheck(check);
    return check;
  },

  sendMessage: async (text) => {
    const trimmedInput = text.trim();
    if (!trimmedInput) return;
    const state = get();
    const activeThreadId = state.activeThreadId;
    const activeThread = state.threads.find((t) => t.id === activeThreadId);
    if (!activeThread) return;
    const queued: QueuedMessage = {
      id: createId('queued'),
      text: trimmedInput,
      attachments: [...state.attachedFiles],
      images: [...state.pendingImages],
      documents: [...state.pendingDocuments],
      createdAt: Date.now(),
    };
    if (
      activeRuns.has(activeThreadId) ||
      (state.isCompacting && compactThreadId === activeThreadId)
    ) {
      set((current) => ({
        threadQueues: {
          ...current.threadQueues,
          [activeThreadId]: [
            ...(current.threadQueues[activeThreadId] ?? []),
            queued,
          ],
        },
        attachedFiles: [],
        pendingImages: [],
        pendingDocuments: [],
      }));
      get().pushToast(
        'info',
        'Message queued — it will run automatically when the current turn finishes.',
      );
      return;
    }
    set({ attachedFiles: [], pendingImages: [], pendingDocuments: [] });
    await startThreadRun(
      activeThreadId,
      trimmedInput,
      queued.attachments,
      queued.images,
      queued.documents ?? [],
    );
  },

  retryMessage: async (messageId) => {
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    const index = thread.messages.findIndex((m) => m.id === messageId);
    const failed = thread.messages[index];
    if (!failed || failed.role !== 'assistant') return;
    const prevUser = [...thread.messages.slice(0, index)]
      .reverse()
      .find((m) => m.role === 'user');
    if (!prevUser) return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before retrying.');
      return;
    }
    if (thread.providerUnset) {
      get().pushToast('info', 'Choose a model before retrying this reply.');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
      }
      return;
    }
    if (!isProviderUsable(thread.providerId, get().settings, get().cliStatuses)) {
      const providerName = getProvider(thread.providerId).shortName;
      get().pushToast(
        'info',
        isCliProvider(thread.providerId)
          ? `${providerName} isn’t installed or signed in yet. Finish setup in Settings to retry.`
          : `${providerName} isn’t connected yet. Add an API key in Settings to retry.`,
      );
      get().setSettingsOpen(true, isCliProvider(thread.providerId) ? 'clis' : thread.providerId);
      return;
    }
    const nextThreads: Thread[] = get().threads.map((t) =>
      t.id === thread.id
        ? { ...t, messages: t.messages.slice(0, index), updatedAt: Date.now() }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    const images: PendingImageAttachment[] = (prevUser.attachedImages ?? []).map(
      (img, i) => ({
        id: `${messageId}-retry-image-${i}`,
        name: `image-${i + 1}`,
        mimeType: img.mimeType,
        data: img.data,
      }),
    );
    const documents: PendingDocumentAttachment[] = (
      prevUser.attachedDocuments ?? []
    ).map((doc, i) => ({
      id: `${messageId}-retry-document-${i}`,
      name: doc.name,
      mimeType: doc.mimeType,
      data: doc.data,
      ...(doc.pages !== undefined ? { pages: doc.pages } : {}),
      ...(doc.text !== undefined ? { text: doc.text } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
    }));
    await startThreadRun(
      thread.id,
      prevUser.content,
      prevUser.attachments ?? [],
      images,
      documents,
      { skipUserMessage: true },
    );
  },

  editAndResendMessage: async (messageId, newText) => {
    const trimmed = newText.trim();
    if (!trimmed) {
      get().pushToast('info', 'Message cannot be empty.');
      return;
    }
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    const index = thread.messages.findIndex((m) => m.id === messageId);
    const target = thread.messages[index];
    if (!target || target.role !== 'user') return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before editing this message.');
      return;
    }
    if (thread.providerUnset) {
      get().pushToast('info', 'Choose a model before resending this message.');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
      }
      return;
    }
    if (!isProviderUsable(thread.providerId, get().settings, get().cliStatuses)) {
      const providerName = getProvider(thread.providerId).shortName;
      get().pushToast(
        'info',
        isCliProvider(thread.providerId)
          ? `${providerName} isn’t installed or signed in yet. Finish setup in Settings to resend.`
          : `${providerName} isn’t connected yet. Add an API key in Settings to resend.`,
      );
      get().setSettingsOpen(true, isCliProvider(thread.providerId) ? 'clis' : thread.providerId);
      return;
    }
    const edited: ChatMessage = { ...target, content: trimmed };
    const nextThreads: Thread[] = get().threads.map((t) =>
      t.id === thread.id
        ? {
            ...t,
            messages: [...t.messages.slice(0, index), edited],
            updatedAt: Date.now(),
          }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    const images: PendingImageAttachment[] = (target.attachedImages ?? []).map(
      (img, i) => ({
        id: `${messageId}-edit-image-${i}`,
        name: `image-${i + 1}`,
        mimeType: img.mimeType,
        data: img.data,
      }),
    );
    const documents: PendingDocumentAttachment[] = (
      target.attachedDocuments ?? []
    ).map((doc, i) => ({
      id: `${messageId}-edit-document-${i}`,
      name: doc.name,
      mimeType: doc.mimeType,
      data: doc.data,
      ...(doc.pages !== undefined ? { pages: doc.pages } : {}),
      ...(doc.text !== undefined ? { text: doc.text } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
    }));
    await startThreadRun(
      thread.id,
      trimmed,
      target.attachments ?? [],
      images,
      documents,
      { skipUserMessage: true },
    );
  },

  deleteMessage: async (messageId) => {
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before deleting a message.');
      return;
    }
    const nextThreads: Thread[] = get().threads.map((t) =>
      t.id === thread.id
        ? {
            ...t,
            messages: t.messages.filter((m) => m.id !== messageId),
            updatedAt: Date.now(),
          }
        : t,
    );
    const state = get();
    set({
      threads: nextThreads,
      ...(state.activeArtifact?.messageId === messageId
        ? { activeArtifact: null }
        : {}),
    });
    persistThreads(nextThreads, state.activeThreadId);
  },

  forkThreadFromMessage: async (messageId) => {
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before forking this thread.');
      return;
    }
    const index = thread.messages.findIndex((m) => m.id === messageId);
    if (index < 0) return;
    const now = Date.now();
    // Fresh message ids keep actions/status keys unambiguous across the fork.
    const messages = thread.messages.slice(0, index + 1).map((message) => {
      const nextId = createId('msg');
      return {
        ...message,
        id: nextId,
        isStreaming: false,
        ...(message.fileEditStatuses
          ? {
              fileEditStatuses: Object.fromEntries(
                Object.entries(message.fileEditStatuses).map(([key, value]) => [
                  key.replaceAll(message.id, nextId),
                  value,
                ]),
              ),
            }
          : {}),
      };
    });
    const newThread: Thread = {
      id: createId('thread'),
      title: `${thread.title} (fork)`,
      providerId: thread.providerId,
      model: thread.model,
      ...(thread.providerUnset ? { providerUnset: true } : {}),
      ...(thread.effort ? { effort: thread.effort } : {}),
      ...(thread.permissionMode ? { permissionMode: thread.permissionMode } : {}),
      ...(thread.openAiApiStyle ? { openAiApiStyle: thread.openAiApiStyle } : {}),
      ...(thread.subagentsEnabled ? { subagentsEnabled: true } : {}),
      messages,
      workspacePath: thread.workspacePath,
      ...(thread.worktreePath ? { worktreePath: thread.worktreePath } : {}),
      ...(thread.worktreeBranch ? { worktreeBranch: thread.worktreeBranch } : {}),
      ...(thread.worktreeRepoPath ? { worktreeRepoPath: thread.worktreeRepoPath } : {}),
      createdAt: now,
      updatedAt: now,
    };
    const nextThreads = [newThread, ...get().threads];
    set({
      threads: nextThreads,
      activeThreadId: newThread.id,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      activeArtifact: null,
      drawerTab: 'preview',
    });
    persistThreads(nextThreads, newThread.id);
    get().pushToast('success', `Forked into “${newThread.title}”.`);
  },

  stopStreaming: (threadId) => {
    const targetId = threadId ?? get().activeThreadId;
    const run = activeRuns.get(targetId);
    if (run) {
      const queuedCount = get().threadQueues[targetId]?.length ?? 0;
      if (queuedCount > 0) {
        set((state) => {
          const { [targetId]: _removed, ...rest } = state.threadQueues;
          return { threadQueues: rest };
        });
        get().pushToast(
          'info',
          `Stopped and cleared ${queuedCount} queued message${queuedCount === 1 ? '' : 's'}.`,
        );
      }
      denyApprovalsForThread(targetId);
      set((state) => {
        const prev = state.runStates[targetId];
        if (!prev) return {};
        return {
          runStates: {
            ...state.runStates,
            [targetId]: { ...prev, status: 'stopping' },
          },
        };
      });
      if (run.cliSessionId) {
        void cancelAgentCli(run.cliSessionId);
      }
      run.controller.abort();
      return;
    }
    if (compactAbortController && compactThreadId === targetId) {
      compactAbortController.abort();
      if (compactCliSessionId) {
        void cancelAgentCli(compactCliSessionId);
      }
    }
  },

  removeQueuedMessage: (threadId, queueId) => {
    set((state) => {
      const current = state.threadQueues[threadId];
      if (!current) return {};
      const next = current.filter((item) => item.id !== queueId);
      if (next.length > 0) {
        return { threadQueues: { ...state.threadQueues, [threadId]: next } };
      }
      const { [threadId]: _removed, ...rest } = state.threadQueues;
      return { threadQueues: rest };
    });
  },

  resolveApproval: (choice) => {
    const next = approvalQueue.shift();
    next?.resolve(choice);
    const head = approvalQueue[0];
    set({ pendingApproval: head ? head.request : null });
  },

  receiveCliApproval: (event) => {
    // Drop prompts from a run that already ended or was cancelled; the bridge
    // is gone by then and the request can no longer be answered.
    const threadId = cliSessionToThread.get(event.sessionId);
    if (!threadId || !activeRuns.has(threadId)) {
      void resolveCliApproval(event.sessionId, event.requestId, 'deny');
      return;
    }
    // "Allow for this session" grants are tracked in the same set as Direct
    // API tool approvals, so a permission-mode or workspace change clears both.
    const grantKey = `cli:${event.toolName}`;
    if (sessionGrants.has(grantKey)) {
      void resolveCliApproval(event.sessionId, event.requestId, 'allow');
      return;
    }
    const threadTitle = get().threads.find((t) => t.id === threadId)?.title;
    const baseRequest = buildCliApprovalRequest(event, get().workspacePath);
    const request = threadTitle
      ? { ...baseRequest, threadLabel: threadTitle }
      : baseRequest;
    approvalQueue.push({
      request,
      threadId,
      resolve: (choice) => {
        if (choice === 'always') sessionGrants.add(grantKey);
        void resolveCliApproval(event.sessionId, event.requestId, choice);
        set((state) => {
          const prev = state.runStates[threadId];
          if (!prev || prev.status !== 'waiting_approval') return {};
          return {
            runStates: {
              ...state.runStates,
              [threadId]: {
                ...prev,
                status: 'running',
                lastActivityAt: Date.now(),
              },
            },
          };
        });
      },
    });
    set((state) => ({
      pendingApproval: approvalQueue[0].request,
      runStates: state.runStates[threadId]
        ? {
            ...state.runStates,
            [threadId]: {
              ...state.runStates[threadId],
              status: 'waiting_approval',
              lastActivityAt: Date.now(),
            },
          }
        : state.runStates,
    }));
  },

  requestConfirm: (request) =>
    new Promise<boolean>((resolve) => {
      confirmQueue.push({ request, resolve });
      set({ pendingConfirm: confirmQueue[0].request });
    }),

  resolveConfirm: (confirmed) => {
    const next = confirmQueue.shift();
    next?.resolve(confirmed);
    const head = confirmQueue[0];
    set({ pendingConfirm: head ? head.request : null });
  },

  clearActiveThread: async () => {
    const activeId = get().activeThreadId;
    if (
      activeRuns.has(activeId) ||
      (get().isCompacting && compactThreadId === activeId)
    ) {
      get().pushToast('info', 'Stop the active run before clearing this thread.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and clear this thread?',
        confirmLabel: 'Discard & Clear',
        danger: true,
      });
      if (!ok) return;
    }
    clearThreadMessages(activeId);
    get().pushToast('info', 'Cleared thread messages.');
  },

  compactActiveThread: async () => {
    await compactThread(get().activeThreadId);
  },

  rollbackTurn: async (messageId) => {
    const ownerThread = get().threads.find((t) => t.messages.some((m) => m.id === messageId));
    const message = ownerThread?.messages.find((m) => m.id === messageId);
    if (!message || message.turnRolledBack) return;
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;
    if (!workspacePath) {
      get().pushToast('error', 'Workspace folder is required to undo file changes.');
      return;
    }
    const alreadyRolled = new Set(message.rolledBackPaths ?? []);
    const targets = (message.detectedFiles ?? []).filter(
      (f) => !alreadyRolled.has(f.relativePath),
    );
    if (targets.length === 0) {
      get().pushToast('info', 'All changes from this reply are already undone.');
      return;
    }
    const confirmed = await get().requestConfirm({
      title: 'Undo all changes from this reply?',
      message: `Revert ${pluralize(targets.length, 'file')} to ${
        targets.length === 1 ? 'its' : 'their'
      } content before this reply. You can redo right after.`,
      confirmLabel: 'Undo all',
      danger: true,
    });
    if (!confirmed) return;

    let reverted = 0;
    let hasBinaryReverted = false;
    const revertedFiles: RedoEntry['files'] = [];
    const newlyRolledPaths = new Set<string>(message.rolledBackPaths ?? []);
    const statusPatch: ChatMessage['fileEditStatuses'] = { ...message.fileEditStatuses };
    const allTargets = message.detectedFiles ?? [];
    const restoredByPath = new Map<string, string>();

    for (let i = targets.length - 1; i >= 0; i--) {
      const f = targets[i];
      const isBinary = Boolean(f.originalBase64 || f.currentBase64);
      try {
        if (isBinary) {
          const diskB64 = await readWorkspaceFileBytesBase64(
            workspacePath,
            f.relativePath,
          ).catch(() => null);
          const alreadyClean = f.isNew
            ? diskB64 === null
            : diskB64 === (f.originalBase64 ?? null);
          if (!alreadyClean) {
            if (f.isDeleted) {
              if (diskB64 !== null) continue;
            } else if (f.currentBase64 !== undefined) {
              if (diskB64 !== f.currentBase64) continue;
            } else {
              continue;
            }
          }
          await revertWorkspaceFile(
            workspacePath,
            f.relativePath,
            f.originalContent ?? '',
            Boolean(f.isNew),
            f.originalBase64,
          );
        } else {
          const currentDisk = await readWorkspaceFileByRelative(
            workspacePath,
            f.relativePath,
          ).catch(() => null);
          const alreadyClean = f.isNew
            ? currentDisk === null
            : currentDisk === (f.originalContent ?? '');
          if (!alreadyClean) {
            const expectedNow = f.isDeleted ? null : (f.currentContent ?? '');
            if (currentDisk !== expectedNow) {
              // File changed externally since this agent turn; refuse blind overwrite.
              continue;
            }
          }
          await revertWorkspaceFile(
            workspacePath,
            f.relativePath,
            f.originalContent ?? '',
            Boolean(f.isNew),
            undefined,
          );
        }
        reverted++;
        if (isBinary) hasBinaryReverted = true;
        revertedFiles.push({
          relativePath: f.relativePath,
          content: f.isDeleted ? null : (f.currentContent ?? ''),
          expected: f.isNew ? null : (f.originalContent ?? ''),
        });
        newlyRolledPaths.add(f.relativePath);
        restoredByPath.set(
          f.relativePath,
          f.isNew || f.isDeleted ? '' : (f.originalContent ?? ''),
        );
        for (const t of allTargets) {
          if (t.relativePath === f.relativePath) {
            const idx = allTargets.indexOf(t);
            statusPatch[`${messageId}-cli-file-${idx}`] = { status: 'rejected' };
          }
        }
      } catch {
        // Leave failed files unmarked so user can retry or revert manually.
      }
    }

    const allComplete = allTargets.every((t) => newlyRolledPaths.has(t.relativePath));
    const nextThreads = get().threads.map((t) =>
      t.id === (ownerThread?.id ?? get().activeThreadId)
        ? {
            ...t,
            messages: t.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    fileEditStatuses: statusPatch,
                    rolledBackPaths: [...newlyRolledPaths],
                    turnRolledBack: allComplete,
                  }
                : m,
            ),
          }
        : t,
    );
    const currentInspector = get().inspector;
    const restoredForInspector =
      currentInspector && currentInspector.messageId === messageId
        ? restoredByPath.get(currentInspector.relativePath)
        : undefined;
    set({
      threads: nextThreads,
      ...(currentInspector && restoredForInspector !== undefined
        ? {
            inspector: {
              ...currentInspector,
              originalContent: restoredForInspector,
              modifiedContent: restoredForInspector,
              proposedBaseline: restoredForInspector,
              isDirty: false,
              editStatus: 'rejected' as FileEditStatus,
            },
          }
        : {}),
    });
    persistThreads(nextThreads, get().activeThreadId);
    await get().refreshWorkspaceTree();
    const canRedo = reverted > 0 && !hasBinaryReverted;
    if (canRedo) {
      set({
        redoStack: [
          ...get().redoStack.slice(-9),
          {
            id: createId('redo'),
            threadId: ownerThread?.id ?? get().activeThreadId,
            messageId,
            editId: null,
            label: pluralize(reverted, 'file'),
            files: revertedFiles,
            previousStatuses: message.fileEditStatuses,
            previousRolledBackPaths: message.rolledBackPaths,
            previousTurnRolledBack: message.turnRolledBack,
          },
        ],
      });
    }
    const skipped = targets.length - reverted;
    get().pushToast(
      reverted > 0 && allComplete ? 'success' : reverted > 0 ? 'info' : 'error',
      reverted === 0
        ? `Could not undo: ${pluralize(skipped, 'file')} ${
            skipped === 1 ? 'was' : 'were'
          } changed outside this reply. Check the files and try again.`
        : allComplete
          ? `Undid changes to ${pluralize(reverted, 'file')} from this reply.`
          : `Undid changes to ${pluralize(reverted, 'file')}; skipped ${pluralize(
              skipped,
              'file',
            )} with external edits since this reply (you can retry the undo).`,
      canRedo
        ? { label: 'Redo', run: () => void get().redoLastUndo() }
        : undefined,
    );
  },

  acceptAllFileEdits: async (messageId) => {
    const msg = get().threads.flatMap((t) => t.messages).find((m) => m.id === messageId);
    if (!msg) return;
    const edits = extractFileEdits(msg.content, messageId).filter((e) => {
      const st = msg.fileEditStatuses?.[e.id]?.status;
      return !st || st === 'pending';
    });
    for (const e of edits) {
      await get().acceptFileEdit(messageId, e.id, e.path, e.content);
    }
    const cliTargets = (msg.detectedFiles ?? [])
      .map((_, idx) => ({ editId: `${messageId}-cli-file-${idx}`, file: msg.detectedFiles![idx] }))
      .filter(({ editId }) => {
        const st = msg.fileEditStatuses?.[editId]?.status;
        return !st || st === 'pending';
      });
    for (const { editId, file } of cliTargets) {
      await get().acceptFileEdit(messageId, editId, file.relativePath, file.currentContent);
    }
  },

  rejectAllFileEdits: async (messageId) => {
    const msg = get().threads.flatMap((t) => t.messages).find((m) => m.id === messageId);
    if (!msg) return;
    const edits = extractFileEdits(msg.content, messageId).filter((e) => {
      const st = msg.fileEditStatuses?.[e.id]?.status;
      return !st || st === 'pending';
    });
    for (const e of edits) {
      await get().rejectFileEdit(messageId, e.id);
    }
    const cliIds = (msg.detectedFiles ?? [])
      .map((_, idx) => `${messageId}-cli-file-${idx}`)
      .filter((id) => {
        const st = msg.fileEditStatuses?.[id]?.status;
        return !st || st === 'pending';
      })
      .reverse();
    for (const id of cliIds) {
      await get().rejectFileEdit(messageId, id);
    }
  },

  acceptFileEdit: async (messageId, editId, relativePath, content) => {
    const ownerThread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    const ownerThreadId = ownerThread?.id ?? get().activeThreadId;
    const ownerMessage = ownerThread?.messages.find((m) => m.id === messageId);
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;

    if (!workspacePath) {
      get().pushToast(
        'error',
        'Select a workspace folder in the left sidebar first to write edits to disk.',
      );
      return;
    }

    const cliPrefix = `${messageId}-cli-file-`;
    const cliFile = editId.startsWith(cliPrefix)
      ? ownerMessage?.detectedFiles?.[Number(editId.slice(cliPrefix.length))]
      : undefined;

    const setStatus = (
      status: FileEditStatus,
      errorMessage?: string,
      originalContent?: string,
      wasNew?: boolean,
    ) => {
      const nextThreads: Thread[] = get().threads.map((t) =>
        t.id === ownerThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId) return m;
                const prevEntry = m.fileEditStatuses?.[editId];
                return {
                  ...m,
                  fileEditStatuses: {
                    ...m.fileEditStatuses,
                    [editId]: {
                      status,
                      errorMessage,
                      originalContent:
                        originalContent ?? prevEntry?.originalContent,
                      wasNew: wasNew ?? prevEntry?.wasNew,
                    },
                  },
                };
              }),
            }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
    };

    const patchInspectorAccepted = (savedContent: string) => {
      set({
        inspector:
          get().inspector?.editId === editId && get().inspector?.messageId === messageId
            ? {
                ...get().inspector!,
                ...(get().inspector!.mode === 'diff'
                  ? {}
                  : { originalContent: savedContent }),
                modifiedContent: savedContent,
                proposedBaseline: savedContent,
                isDirty: false,
                editStatus: 'accepted',
              }
            : get().inspector,
      });
    };

    try {
      if (cliFile && !cliFile.isDeleted && content === cliFile.currentContent) {
        // Change is already written to disk by the tool/CLI. Keep is a review decision only;
        // never overwrite newer user edits on disk with a stale snapshot.
        setStatus('accepted', undefined, cliFile.originalContent, cliFile.isNew);
        patchInspectorAccepted(content);
        await get().refreshWorkspaceTree();
        get().pushToast('success', `Kept changes in ${relativePath}`);
        return;
      }

      if (cliFile?.isDeleted) {
        const stillThere = await readWorkspaceFileBytesBase64(
          workspacePath,
          relativePath,
        ).catch(() => null);
        if (stillThere !== null) {
          await revertWorkspaceFile(workspacePath, relativePath, '', true);
        }
        setStatus('accepted', undefined, cliFile.originalContent, cliFile.isNew);
        patchInspectorAccepted('');
        await get().refreshWorkspaceTree();
        get().pushToast('success', `Kept deletion of ${relativePath}`);
        return;
      }

      if (cliFile && !cliFile.isDeleted && content !== cliFile.currentContent) {
        const diskNow = await readWorkspaceFileByRelative(
          workspacePath,
          relativePath,
        ).catch(() => null);
        if (diskNow !== null && diskNow !== cliFile.currentContent) {
          const msg = `File ${relativePath} has external edits since this turn; refusing to overwrite your changes automatically.`;
          setStatus('error', msg);
          get().pushToast('error', msg);
          return;
        }
      }

      const prevDisk = await readWorkspaceFileByRelative(
        workspacePath,
        relativePath,
      ).catch(() => null);
      await writeWorkspaceFile(workspacePath, relativePath, content);
      setStatus(
        'accepted',
        undefined,
        cliFile ? cliFile.originalContent : (prevDisk ?? ''),
        cliFile ? cliFile.isNew : prevDisk === null,
      );
      patchInspectorAccepted(content);
      await get().refreshWorkspaceTree();
      get().pushToast(
        'success',
        cliFile ? `Updated ${relativePath} with your inspector edits` : `Wrote ${relativePath} to disk`,
      );
    } catch (err) {
      const msg = toErrorMessage(err, 'Failed to write file.');
      setStatus('error', msg);
      get().pushToast('error', msg);
    }
  },

  rejectFileEdit: async (messageId, editId) => {
    const ownerThread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    const ownerThreadId = ownerThread?.id ?? get().activeThreadId;
    const ownerMessage = ownerThread?.messages.find((m) => m.id === messageId);
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;

    const cliPrefix = `${messageId}-cli-file-`;
    const cliFile = editId.startsWith(cliPrefix)
      ? ownerMessage?.detectedFiles?.[Number(editId.slice(cliPrefix.length))]
      : undefined;

    const setStatus = (status: FileEditStatus, errorMessage?: string) => {
      const nextThreads: Thread[] = get().threads.map((t) =>
        t.id === ownerThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId) return m;
                const prevEntry = m.fileEditStatuses?.[editId];
                return {
                  ...m,
                  fileEditStatuses: {
                    ...m.fileEditStatuses,
                    [editId]: {
                      status,
                      errorMessage,
                      originalContent: prevEntry?.originalContent,
                    },
                  },
                };
              }),
            }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
    };

    const patchInspectorRejected = (restored?: string) => {
      set({
        inspector:
          get().inspector?.editId === editId && get().inspector?.messageId === messageId
            ? {
                ...get().inspector!,
                editStatus: 'rejected',
                isDirty: false,
                ...(restored !== undefined
                  ? {
                      originalContent: restored,
                      modifiedContent: restored,
                      proposedBaseline: restored,
                    }
                  : {}),
              }
            : get().inspector,
      });
    };

    const markPathRolledBack = (relativePath: string) => {
      const nextThreads: Thread[] = get().threads.map((t) =>
        t.id === ownerThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId) return m;
                const rolled = new Set(m.rolledBackPaths ?? []);
                rolled.add(relativePath);
                const detected = m.detectedFiles ?? [];
                return {
                  ...m,
                  rolledBackPaths: [...rolled],
                  turnRolledBack:
                    detected.length > 0 &&
                    detected.every((f) => rolled.has(f.relativePath)),
                };
              }),
            }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
    };

    if (cliFile && workspacePath) {
      try {
        const isBinary = Boolean(cliFile.originalBase64 || cliFile.currentBase64);
        let alreadyClean = false;
        if (isBinary) {
          const diskB64 = await readWorkspaceFileBytesBase64(
            workspacePath,
            cliFile.relativePath,
          ).catch(() => null);
          alreadyClean = cliFile.isNew
            ? diskB64 === null
            : diskB64 === (cliFile.originalBase64 ?? null);
          const expectedNow = cliFile.isDeleted ? null : (cliFile.currentBase64 ?? null);
          if (!alreadyClean && diskB64 !== expectedNow) {
            const msg = `File ${cliFile.relativePath} has external edits since this turn; refusing to overwrite or delete your changes automatically.`;
            setStatus('error', msg);
            get().pushToast('error', msg);
            return;
          }
        } else {
          const currentDisk = await readWorkspaceFileByRelative(
            workspacePath,
            cliFile.relativePath,
          ).catch(() => null);
          alreadyClean = cliFile.isNew
            ? currentDisk === null
            : currentDisk === (cliFile.originalContent ?? '');
          const expectedNow = cliFile.isDeleted ? null : (cliFile.currentContent ?? '');
          if (!alreadyClean && currentDisk !== expectedNow) {
            const msg = `File ${cliFile.relativePath} has external edits since this turn; refusing to overwrite or delete your changes automatically.`;
            setStatus('error', msg);
            get().pushToast('error', msg);
            return;
          }
        }
        if (!alreadyClean) {
          const confirmed = await get().requestConfirm({
            title: 'Undo file changes?',
            message: `Revert ${cliFile.relativePath} to its content before this turn. You can redo right after.`,
            confirmLabel: 'Undo file',
            danger: true,
          });
          if (!confirmed) return;
          await revertWorkspaceFile(
            workspacePath,
            cliFile.relativePath,
            cliFile.originalContent ?? '',
            Boolean(cliFile.isNew),
            cliFile.originalBase64,
          );
        }
        setStatus('rejected');
        markPathRolledBack(cliFile.relativePath);
        patchInspectorRejected(cliFile.isNew ? '' : (cliFile.originalContent ?? ''));
        await get().refreshWorkspaceTree();
        const canRedo = !isBinary && !alreadyClean;
        if (canRedo) {
          set({
            redoStack: [
              ...get().redoStack.slice(-9),
              {
                id: createId('redo'),
                threadId: ownerThreadId,
                messageId,
                editId,
                label: cliFile.relativePath,
                files: [
                  {
                    relativePath: cliFile.relativePath,
                    content: cliFile.isDeleted ? null : (cliFile.currentContent ?? ''),
                    expected: cliFile.isNew ? null : (cliFile.originalContent ?? ''),
                  },
                ],
                previousStatus:
                  ownerMessage?.fileEditStatuses?.[editId]?.status ?? 'pending',
              },
            ],
          });
        }
        get().pushToast(
          'info',
          cliFile.isNew && !alreadyClean
            ? `Removed new file ${cliFile.relativePath}`
            : `Undid changes to ${cliFile.relativePath} on disk`,
          canRedo
            ? { label: 'Redo', run: () => void get().redoLastUndo() }
            : undefined,
        );
      } catch (err) {
        const msg = toErrorMessage(err, 'Failed to undo file changes.');
        setStatus('error', msg);
        get().pushToast('error', msg);
      }
      return;
    }

    const prevEntry = ownerMessage?.fileEditStatuses?.[editId];
    const acceptedEdit = extractFileEdits(ownerMessage?.content ?? '', messageId).find(
      (e) => e.id === editId,
    );
    if (prevEntry?.status === 'accepted' && workspacePath && acceptedEdit) {
      try {
        const wasNew = Boolean(prevEntry.wasNew);
        const currentDisk = await readWorkspaceFileByRelative(
          workspacePath,
          acceptedEdit.path,
        ).catch(() => null);
        const alreadyClean = wasNew && currentDisk === null;
        if (!alreadyClean && currentDisk !== null && currentDisk !== acceptedEdit.content) {
          const msg = `File ${acceptedEdit.path} has external edits since it was accepted; refusing to overwrite your changes automatically.`;
          setStatus('error', msg);
          get().pushToast('error', msg);
          return;
        }
        if (!alreadyClean) {
          const confirmed = await get().requestConfirm({
            title: 'Undo file changes?',
            message: `Revert ${acceptedEdit.path} to its content before this edit was applied. You can redo right after.`,
            confirmLabel: 'Undo file',
            danger: true,
          });
          if (!confirmed) return;
          await revertWorkspaceFile(
            workspacePath,
            acceptedEdit.path,
            prevEntry.originalContent ?? '',
            wasNew,
            undefined,
          );
        }
        setStatus('rejected');
        patchInspectorRejected(wasNew ? '' : (prevEntry.originalContent ?? ''));
        await get().refreshWorkspaceTree();
        const canRedo = !alreadyClean;
        if (canRedo) {
          set({
            redoStack: [
              ...get().redoStack.slice(-9),
              {
                id: createId('redo'),
                threadId: ownerThreadId,
                messageId,
                editId,
                label: acceptedEdit.path,
                files: [
                  {
                    relativePath: acceptedEdit.path,
                    content: acceptedEdit.content,
                    expected: wasNew ? null : (prevEntry.originalContent ?? ''),
                  },
                ],
                previousStatus: 'accepted',
              },
            ],
          });
        }
        get().pushToast(
          'info',
          wasNew ? `Removed new file ${acceptedEdit.path}` : `Undid changes to ${acceptedEdit.path}`,
          canRedo
            ? { label: 'Redo', run: () => void get().redoLastUndo() }
            : undefined,
        );
      } catch (err) {
        const msg = toErrorMessage(err, 'Failed to undo file changes.');
        setStatus('error', msg);
        get().pushToast('error', msg);
      }
      return;
    }

    setStatus('rejected');
    patchInspectorRejected();
    get().pushToast('info', 'Rejected proposed edit (file was not modified).');
  },

  redoLastUndo: async () => {
    const entry = get().redoStack[get().redoStack.length - 1];
    if (!entry) return;
    const ownerThread = get().threads.find((t) => t.id === entry.threadId);
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;
    if (!workspacePath) {
      get().pushToast('error', 'Workspace folder is required to redo file changes.');
      return;
    }
    try {
      // Refuse to overwrite files that changed after the undo.
      for (const file of entry.files) {
        if (file.expected === undefined) continue;
        const current = await readWorkspaceFileByRelative(
          workspacePath,
          file.relativePath,
        ).catch(() => null);
        if ((current ?? null) !== (file.expected ?? null)) {
          get().pushToast(
            'error',
            `File ${file.relativePath} changed since the undo; redo skipped.`,
          );
          return;
        }
      }
      for (const file of entry.files) {
        if (file.content === null) {
          const current = await readWorkspaceFileByRelative(
            workspacePath,
            file.relativePath,
          ).catch(() => null);
          if (current !== null) {
            await revertWorkspaceFile(workspacePath, file.relativePath, '', true);
          }
        } else {
          await writeWorkspaceFile(workspacePath, file.relativePath, file.content);
        }
      }
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Failed to redo file changes.'));
      return;
    }
    const nextThreads: Thread[] = get().threads.map((t) => {
      if (t.id !== entry.threadId) return t;
      return {
        ...t,
        messages: t.messages.map((m) => {
          if (m.id !== entry.messageId) return m;
          if (entry.editId) {
            const statuses = { ...(m.fileEditStatuses ?? {}) };
            const current = statuses[entry.editId];
            statuses[entry.editId] = {
              ...(current ?? {}),
              status: entry.previousStatus ?? 'pending',
            };
            const rolled = new Set(m.rolledBackPaths ?? []);
            for (const file of entry.files) rolled.delete(file.relativePath);
            return {
              ...m,
              fileEditStatuses: statuses,
              rolledBackPaths: [...rolled],
              turnRolledBack: false,
            };
          }
          return {
            ...m,
            fileEditStatuses: entry.previousStatuses,
            rolledBackPaths: entry.previousRolledBackPaths,
            turnRolledBack: entry.previousTurnRolledBack ?? false,
          };
        }),
      };
    });
    set({ threads: nextThreads, redoStack: get().redoStack.slice(0, -1) });
    persistThreads(nextThreads, get().activeThreadId);
    await get().refreshWorkspaceTree();
    get().pushToast('success', `Redid changes to ${pluralize(entry.files.length, 'file')}.`);
  },

  pushToast: (kind, message, action) => {
    const id = createId('toast');
    const text = kind === 'error' ? friendlyErrorMessage(message) : message;
    set((state) => ({
      toasts: [
        ...state.toasts.slice(-3),
        {
          id,
          kind,
          message: text,
          actionLabel: action?.label,
          onAction: action?.run,
        },
      ],
      ...(kind === 'error'
        ? {
            recentErrors: [
              ...state.recentErrors.slice(-19),
              { at: Date.now(), message: text.slice(0, 300) },
            ],
          }
        : {}),
    }));
    globalThis.setTimeout(() => {
      get().dismissToast(id);
    }, 3800);
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
  };
});
