import { createStarterThread } from '../lib/starter';
import { toErrorMessage } from '../lib/errors';
import { isProviderUsable } from '../lib/providerReadiness';
import { extractArtifacts } from '../lib/parser';
import type {
  ApprovalChoice,
  ApprovalRequest,
} from '../lib/agentTools';
import { parseSlashCommand } from '../lib/slashCommands';
import type {
  SubagentDefinition,
} from '../lib/subagents';
import type {
  SkillInfo,
} from '../lib/projectContext';
import type {
  ProviderMessage,
} from '../providers/types';
import { persistApiKey,
  sanitizeSettingsForPersistence } from '../lib/keychain';
import type {
  CliApprovalEvent,
} from '../lib/cliApprovals';
import { writePersistedValue } from '../lib/storage';
import type { DiagnosticsErrorEntry } from '../lib/diagnostics';
import { syncAllowedApiOrigins } from '../lib/tauriBridge';
import { CLI_PROVIDER_BY_TOOL,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  DEFAULT_PROVIDER_SETTINGS,
  getConnectionPreset,
  isConnectionConfigured } from '../providers';
import type {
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
  InspectorState,
  ModifiedWorkspaceFile,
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
  ScheduledTask,
  ThreadGoal,
} from '../types';

export type { PendingDocumentAttachment, PendingImageAttachment } from '../types';

export function createDefaultCliProviders(): Record<CliToolKey, CliProviderSettings> {
  const entries = CLI_TOOL_KEYS.map((key) => [
    key,
    { ...DEFAULT_CLI_SETTINGS[key] },
  ]);
  return Object.fromEntries(entries) as Record<CliToolKey, CliProviderSettings>;
}

export function createDefaultProviders(): ProviderSettingsMap {
  return {
    anthropic: { ...DEFAULT_PROVIDER_SETTINGS.anthropic },
    openai: { ...DEFAULT_PROVIDER_SETTINGS.openai },
    gemini: { ...DEFAULT_PROVIDER_SETTINGS.gemini },
    [DEFAULT_DEEPSEEK_CONNECTION_ID]: {
      ...DEFAULT_PROVIDER_SETTINGS[DEFAULT_DEEPSEEK_CONNECTION_ID]!,
    },
  };
}

export function mergeProviders(saved?: ProviderSettingsMap): ProviderSettingsMap {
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

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  promptMode: 'agentic',
  temperature: 0.2,
  maxTokens: 16384,
  customSystemPrompt: '',
  permissionMode: 'ask',
  keepRunningInBackground: false,
  mcpServers: [],
  cliProviders: createDefaultCliProviders(),
  providers: createDefaultProviders(),
};

export const STORAGE_KEY_SETTINGS = 'settings_v1';
export const STORAGE_KEY_THREADS = 'threads_v1';
export const STORAGE_KEY_WORKSPACE = 'workspace_v1';
export const STORAGE_KEY_CLI_USAGE = 'cli_usage_v1';
export const STORAGE_KEY_CLI_CONTEXT_WINDOWS = 'cli_context_windows_v1';
export const STORAGE_KEY_SCHEDULED_TASKS = 'scheduled_tasks_v1';


export interface ActiveRun {
  threadId: string;
  controller: AbortController;
  cliSessionId: string | null;
  providerId: ProviderId;
  startedAt: number;
}
export const activeRuns = new Map<string, ActiveRun>();
/** Per-subagent abort controllers keyed by `${threadId}:${activityId}`. */
export const subagentControllers = new Map<string, AbortController>();

/**
 * In-memory cache of MCP tool discovery. The Rust side keeps stdio/HTTP
 * sessions alive, so a second turn reuses both the sessions and this registry
 * instead of re-running `npx` or re-printing "Connecting…".
 */

export function mcpCacheKeyFor(
  workspacePath: string | null,
  servers: { id: string; name: string; transport?: string; command: string; args: string[]; url?: string }[],
): string {
  return `${workspacePath ?? ''}::${JSON.stringify(
    servers.map((s) => [s.id, s.name, s.transport ?? 'stdio', s.command, s.args, s.url ?? '']),
  )}`;
}
export const cliSessionToThread = new Map<string, string>();

export interface PendingApprovalEntry {
  request: ApprovalRequest;
  resolve: (choice: ApprovalChoice) => void;
  threadId?: string;
  /** Local CLI prompt id (`sessionId:requestId`) for bridge-timeout cleanup. */
  cliKey?: string;
  /**
   * Raised by a background subagent that outlives the parent turn: it must
   * survive the parent's turn-end cleanup instead of being force-denied.
   */
  detached?: boolean;
}
export interface PendingConfirmEntry {
  request: ConfirmRequest;
  resolve: (confirmed: boolean) => void;
}
export const approvalQueue: PendingApprovalEntry[] = [];
export const confirmQueue: PendingConfirmEntry[] = [];
export const sessionGrants = new Set<string>();

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export function resolveCliFlag(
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
export function withReportedContext(usage: TokenUsageInfo): TokenUsageInfo {
  if (usage.contextTokens !== undefined || usage.inputTokens === undefined) return usage;
  return { ...usage, contextTokens: usage.inputTokens };
}

export function mergeTokenUsage(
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

export function sumTokenUsage(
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
export function buildRequestHistory(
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

export function normalizeConversationMessages(messages: ProviderMessage[]): ProviderMessage[] {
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

export function findSkillByName(skills: SkillInfo[], rawName: string): SkillInfo | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const target = norm(rawName);
  return skills.find((s) => norm(s.name) === target);
}

export const apiKeySaveTimers: Partial<
  Record<ApiProviderId, ReturnType<typeof setTimeout>>
> = {};
export const apiKeyErrorNotifiedAt: Partial<Record<ApiProviderId, number>> = {};

export function persistSettings(settings: AppSettings) {
  void writePersistedValue(
    STORAGE_KEY_SETTINGS,
    sanitizeSettingsForPersistence(settings),
  );
}

/** Persists the local scheduled-prompt tasks (additive key, no schema change). */
export function persistScheduledTasks(tasks: unknown) {
  void writePersistedValue(STORAGE_KEY_SCHEDULED_TASKS, tasks);
}

export function scheduleApiKeyPersist(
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

export function syncProviderOrigins(settings: AppSettings) {
  void syncAllowedApiOrigins(
    Object.values(settings.providers)
      .map((cfg) => cfg?.baseUrl ?? '')
      .filter(Boolean),
  );
}

export function defaultThreadTarget(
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
export function applyThreadTarget(thread: Thread, target: ReturnType<typeof defaultThreadTarget>): Thread {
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
export function retargetUntouchedThread(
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

export function applyThemeClass(theme: ThemeMode) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.classList.toggle('light', theme === 'light');
}

/** Moves keyboard focus into the composer after the next paint. */
export function focusComposerInput(): void {
  if (typeof document === 'undefined') return;
  window.requestAnimationFrame(() => {
    const input = document.getElementById('composer-input');
    if (input instanceof HTMLTextAreaElement) input.focus();
  });
}

export const SLASH_THREAD_TITLES: Record<string, string> = {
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

export function mergeTurnModifiedFiles(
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

export function collectInitialArtifact(thread: Thread | undefined): ArtifactItem | null {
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

export interface PersistedThreadsPayload {
  threads: Thread[];
  activeThreadId: string | null;
}

export interface AppState {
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
  /** Last local-AI-app detection failure, or null after a successful run. */
  cliDetectError: string | null;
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
  /**
   * One-shot message from the desktop's remote bridge to the phone (for
   * example "that approval is stale"), carried inside the next snapshot so the
   * phone can show feedback for an action the desktop ignored.
   */
  remoteNotice: { message: string; at: number } | null;
  pendingConfirm: ConfirmRequest | null;
  toasts: ToastItem[];
  /** Session-only ring buffer of error toasts, shown in Settings → Diagnostics. */
  recentErrors: DiagnosticsErrorEntry[];
  /** In-memory stack of undone file edits that can be redone (most recent last). */
  redoStack: RedoEntry[];
  /** Background shell tasks started by the agent (runtime only). */
  backgroundTasks: BackgroundTask[];
  /** Local scheduled prompt tasks (run only while the app is open). */
  scheduledTasks: ScheduledTask[];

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
  /** `/goal`: sets (or replaces) the long-running objective on a thread. */
  setThreadGoal: (threadId: string, objective: string) => void;
  /** Patches an existing goal's status, checkpoint count or note. */
  updateThreadGoal: (
    threadId: string,
    patch: Partial<Pick<ThreadGoal, 'status' | 'steps' | 'note'>>,
  ) => void;
  clearThreadGoal: (threadId: string) => void;
  /** Scheduler: create or update a scheduled prompt task (recomputes nextRunAt). */
  saveScheduledTask: (task: ScheduledTask) => void;
  deleteScheduledTask: (id: string) => void;
  /** Flips enabled and recomputes/clears nextRunAt accordingly. */
  toggleScheduledTask: (id: string) => void;
  /** Records the outcome of a scheduled run and its next due time. */
  markScheduledTaskRun: (
    id: string,
    run: { at: number; status: string; threadId?: string; nextRunAt: number | null },
  ) => void;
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
  /** Runs a prompt in a given thread without switching the active thread. */
  sendMessageToThread: (threadId: string, text: string) => Promise<void>;
  /** Creates and starts a background thread for a scheduled task. */
  startScheduledRun: (taskName: string, prompt: string) => Promise<string | null>;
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
  setRemoteNotice: (notice: { message: string; at: number } | null) => void;
  /** Revokes every "Allow for this session" grant; returns how many were active. */
  clearSessionGrants: () => number;
  /**
   * Resolves the pending approval only when `approvalId` matches the request at
   * the head of the queue (used by LAN remote control so stale taps are ignored).
   */
  resolveApprovalById: (approvalId: string, choice: ApprovalChoice) => boolean;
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
export function pushEditorTab(tabs: InspectorState[], previous: InspectorState | null): InspectorState[] {
  if (!previous) return tabs;
  return [...tabs.filter((tab) => tab.relativePath !== previous.relativePath), previous];
}

export function removeEditorTab(tabs: InspectorState[], relativePath: string): InspectorState[] {
  return tabs.filter((tab) => tab.relativePath !== relativePath);
}

export const initialStarter = createStarterThread();
export const initialArtifact = collectInitialArtifact(initialStarter);

export function sanitizeContextMessagesForPersistence(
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

export const PERSIST_EMBEDDED_BUDGET_BYTES = 1_500_000;
/** A single persisted message is capped so one giant reply cannot dominate the store file. */
export const PERSIST_MESSAGE_CONTENT_LIMIT = 256_000;

export function estimateSerializedBytes(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

export function persistThreads(threads: Thread[], activeThreadId: string) {
  // One storage budget for ALL threads (not per thread): otherwise each extra
  // thread silently grants another full media allowance and the store can grow
  // without bound. Only payloads are stripped; text and metadata always stay.
  let mediaBudget = PERSIST_EMBEDDED_BUDGET_BYTES;
  const sanitized = threads.map((t) => {
    const messages = t.messages.map((m) => {
      const wasStreaming = Boolean(m.isStreaming);
      const clippedContent =
        m.content && m.content.length > PERSIST_MESSAGE_CONTENT_LIMIT
          ? `${m.content.slice(0, PERSIST_MESSAGE_CONTENT_LIMIT)}\n\n… (truncated on save; ${(
              m.content.length - PERSIST_MESSAGE_CONTENT_LIMIT
            ).toLocaleString()} characters were not stored)`
          : m.content;
      const cleaned: ChatMessage = {
        ...m,
        content: clippedContent,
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

