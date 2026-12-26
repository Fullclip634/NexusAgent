import { create } from 'zustand';
import { createStarterThread } from '../lib/demoWorkspace';
import { createId, detectLanguageFromPath } from '../lib/diffUtils';
import { toErrorMessage } from '../lib/errors';
import { extractArtifacts, extractFileEdits } from '../lib/parser';
import {
  buildMcpToolRegistry,
  executeAgentTool,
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
  buildProjectRulesBlock,
  buildSkillsCatalogBlock,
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
import { listMcpTools } from '../lib/mcpBridge';
import {
  buildCliApprovalRequest,
  resolveCliApproval,
  type CliApprovalEvent,
} from '../lib/cliApprovals';
import { readPersistedValue, writePersistedValue } from '../lib/storage';
import {
  createWorkspaceEntry,
  deleteWorkspaceEntry,
  flattenTreePaths,
  loadWorkspaceTree,
  pickWorkspaceFolder,
  readWorkspaceFileByRelative,
  readWorkspaceFileBytesBase64,
  renameWorkspaceEntry,
  revealWorkspacePathInOs,
  revertWorkspaceFile,
  syncAllowedApiOrigins,
  writeWorkspaceFile,
} from '../lib/tauriBridge';
import {
  buildEffectiveSystemPrompt,
  cancelAgentCli,
  CLI_AGENTIC_SYSTEM_PROMPT,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  DEFAULT_PROVIDER_SETTINGS,
  detectCliTools,
  getCliToolKey,
  getProvider,
  isCliProvider,
  launchCliLogin,
  MODEL_PRESETS,
  NATIVE_TOOLS_SYSTEM_PROMPT,
  splitCustomArgs,
} from '../providers';
import type {
  ApiProviderId,
  AppSettings,
  ArtifactItem,
  AttachedFile,
  ChatMessage,
  CliProviderSettings,
  CliStatus,
  CliToolKey,
  DrawerTab,
  FileEditStatus,
  InspectorState,
  ModifiedWorkspaceFile,
  OpenAIApiStyle,
  ProviderId,
  ProviderSettings,
  ProviderSettingsMap,
  ThemeMode,
  Thread,
  ToastItem,
  TokenUsageInfo,
  ToolTranscriptMessage,
  WorkspaceNode,
} from '../types';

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
  permissionMode: 'auto_edit',
  mcpServers: [],
  cliProviders: createDefaultCliProviders(),
  providers: createDefaultProviders(),
};

const STORAGE_KEY_SETTINGS = 'settings_v1';
const STORAGE_KEY_THREADS = 'threads_v1';
const STORAGE_KEY_WORKSPACE = 'workspace_v1';

let activeAbortController: AbortController | null = null;
let activeCliSessionId: string | null = null;
interface PendingApprovalEntry {
  request: ApprovalRequest;
  resolve: (choice: ApprovalChoice) => void;
}
interface PendingConfirmEntry {
  request: ConfirmRequest;
  resolve: (confirmed: boolean) => void;
}
const approvalQueue: PendingApprovalEntry[] = [];
const confirmQueue: PendingConfirmEntry[] = [];
const sessionGrants = new Set<string>();

export interface PendingImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  data: string;
}

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

function mergeTokenUsage(
  prev: TokenUsageInfo | undefined,
  next: TokenUsageInfo,
): TokenUsageInfo {
  const inputTokens = next.inputTokens ?? prev?.inputTokens;
  const outputTokens = next.outputTokens ?? prev?.outputTokens;
  const cachedTokens = next.cachedTokens ?? prev?.cachedTokens;
  const summed = (inputTokens ?? 0) + (outputTokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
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
    totalTokens: totalSum > 0 ? totalSum : inputTokens + outputTokens || undefined,
  };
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
) {
  const existing = apiKeySaveTimers[providerId];
  if (existing) clearTimeout(existing);
  apiKeySaveTimers[providerId] = setTimeout(() => {
    persistApiKey(providerId, apiKey).catch((err) => {
      const now = Date.now();
      const lastNotified = apiKeyErrorNotifiedAt[providerId] ?? 0;
      if (now - lastNotified > 8_000) {
        apiKeyErrorNotifiedAt[providerId] = now;
        onError(
          err instanceof Error
            ? `Could not save API key to OS keychain: ${err.message}`
            : 'Could not save API key to OS keychain.',
        );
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

function defaultThreadTarget(settings: AppSettings): {
  providerId: ProviderId;
  model: string;
} {
  const deepseek = settings.providers[DEFAULT_DEEPSEEK_CONNECTION_ID];
  if (deepseek?.apiKey?.trim()) {
    return {
      providerId: DEFAULT_DEEPSEEK_CONNECTION_ID,
      model: deepseek.customModel.trim() || 'deepseek-chat',
    };
  }
  return { providerId: 'claude-cli', model: 'claude-cli' };
}

function applyThemeClass(theme: ThemeMode) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.classList.toggle('light', theme === 'light');
}

function deriveThreadTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Thread';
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
  threads: Thread[];
  activeThreadId: string;
  workspacePath: string | null;
  fileTree: WorkspaceNode[];
  isLoadingTree: boolean;
  attachedFiles: AttachedFile[];
  pendingImages: PendingImageAttachment[];

  cliStatuses: CliStatus[];
  isDetectingClis: boolean;

  isSidebarOpen: boolean;
  isDrawerOpen: boolean;
  drawerTab: DrawerTab;
  isTerminalOpen: boolean;
  activeArtifact: ArtifactItem | null;
  inspector: InspectorState | null;
  isSettingsOpen: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  pendingApproval: ApprovalRequest | null;
  pendingConfirm: ConfirmRequest | null;
  toasts: ToastItem[];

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
  removeApiConnection: (providerId: ApiProviderId) => Promise<void>;
  updateCliSettings: (
    tool: CliToolKey,
    partial: Partial<CliProviderSettings>,
  ) => void;
  setSettingsOpen: (open: boolean) => void;

  detectClis: () => Promise<void>;
  launchLogin: (tool: CliToolKey) => Promise<void>;

  setSidebarOpen: (open: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  setDrawerTab: (tab: DrawerTab) => void;
  setTerminalOpen: (open: boolean) => void;
  openArtifact: (artifact: ArtifactItem) => void;

  selectWorkspaceFolder: () => Promise<void>;
  refreshWorkspaceTree: () => Promise<void>;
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

  openFileInInspector: (node: WorkspaceNode) => Promise<void>;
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
  selectThread: (threadId: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => void;
  deleteThread: (threadId: string) => Promise<void>;
  setThreadModel: (
    providerId: ProviderId,
    model: string,
    apiStyle?: OpenAIApiStyle,
  ) => void;

  sendMessage: (text: string) => Promise<void>;
  stopStreaming: () => void;
  resolveApproval: (choice: ApprovalChoice) => void;
  /** Queues a local CLI permission prompt coming from the desktop runtime. */
  receiveCliApproval: (event: CliApprovalEvent) => void;
  compactActiveThread: () => Promise<void>;
  clearActiveThread: () => Promise<void>;
  rollbackTurn: (messageId: string) => Promise<void>;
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

  pushToast: (kind: ToastItem['kind'], message: string) => void;
  dismissToast: (id: string) => void;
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
      const cleaned: ChatMessage = {
        ...m,
        isStreaming: false,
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

export const useAppStore = create<AppState>((set, get) => ({
  hydrated: false,
  settings: DEFAULT_SETTINGS,
  keychainBackend: 'OS Keychain',
  keychainAvailable: true,
  threads: [initialStarter],
  activeThreadId: initialStarter.id,
  workspacePath: null,
  fileTree: [],
  isLoadingTree: false,
  attachedFiles: [],
  pendingImages: [],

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
            : key === 'antigravity'
              ? 'agy login'
              : key === 'codebuddy'
                ? 'codebuddy'
                : `${key} login`,
    authHint:
      key === 'codebuddy'
        ? 'Run `codebuddy`, then use `/login` (or set CODEBUDDY_API_KEY / CODEBUDDY_AUTH_TOKEN).'
        : `Run the sign-in command in your terminal.`,
  })),
  isDetectingClis: false,

  isSidebarOpen: true,
  isDrawerOpen: false,
  drawerTab: initialArtifact ? 'preview' : 'inspector',
  isTerminalOpen: false,
  activeArtifact: initialArtifact,
  inspector: null,
  isSettingsOpen: false,
  isStreaming: false,
  isCompacting: false,
  pendingApproval: null,
  pendingConfirm: null,
  toasts: [],

  hydrate: async () => {
    const [savedSettings, savedThreadsPayload, savedWorkspace] =
      await Promise.all([
        readPersistedValue<Partial<AppSettings>>(STORAGE_KEY_SETTINGS),
        readPersistedValue<PersistedThreadsPayload>(STORAGE_KEY_THREADS),
        readPersistedValue<string>(STORAGE_KEY_WORKSPACE),
      ]);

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
          permissionMode: savedSettings.permissionMode ?? 'auto_edit',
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

    const threads =
      savedThreadsPayload?.threads && savedThreadsPayload.threads.length > 0
        ? savedThreadsPayload.threads
        : [initialStarter];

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
      drawerTab: artifact ? 'preview' : 'inspector',
    });
    // Immediately scrub any legacy plaintext keys from disk storage.
    persistSettings(mergedSettings);
    syncProviderOrigins(mergedSettings);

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
    set({ settings: next });
    persistSettings(next);
    if (partial.mcpServers !== undefined) syncProviderOrigins(next);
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
    if (partial.apiKey !== undefined) {
      scheduleApiKeyPersist(providerId, partial.apiKey, (message) =>
        get().pushToast('error', message),
      );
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
    const fallbackModel = fallback.customModel.trim() || 'deepseek-chat';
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

  setSettingsOpen: (open) => set({ isSettingsOpen: open }),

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
      set({ cliStatuses: statuses, isDetectingClis: false });
    } catch {
      set({ isDetectingClis: false });
    }
  },

  launchLogin: async (tool) => {
    try {
      const customPath = get().settings.cliProviders[tool].binaryPath;
      const message = await launchCliLogin(tool, customPath);
      get().pushToast('info', message);
    } catch (err) {
      get().pushToast(
        'error',
        err instanceof Error ? err.message : `Unable to start sign-in for ${tool}.`,
      );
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
    if (get().isStreaming || get().isCompacting) {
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
      if (get().isStreaming || get().isCompacting) {
        get().pushToast('info', 'Stop the active run before switching workspaces.');
        return;
      }
      const activeId = get().activeThreadId;
      const nextThreads = get().threads.map((t) =>
        t.id === activeId ? { ...t, workspacePath: selected } : t,
      );
      sessionGrants.clear();
      set({
        workspacePath: selected,
        threads: nextThreads,
        attachedFiles: [],
        pendingImages: [],
        inspector: null,
      });
      persistThreads(nextThreads, activeId);
      void writePersistedValue(STORAGE_KEY_WORKSPACE, selected);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Opened workspace: ${selected.split(/[\\/]/).pop()}`);
    } catch (err) {
      get().pushToast(
        'error',
        err instanceof Error ? err.message : 'Unable to open workspace folder.',
      );
    }
  },

  refreshWorkspaceTree: async () => {
    const root = get().workspacePath;
    if (!root) {
      set({ fileTree: [] });
      return;
    }
    set({ isLoadingTree: true });
    try {
      const tree = await loadWorkspaceTree(root);
      set({ fileTree: tree, isLoadingTree: false });
    } catch (err) {
      set({ isLoadingTree: false });
      get().pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to scan workspace directory.',
      );
    }
  },

  clearWorkspace: async () => {
    if (get().isStreaming || get().isCompacting) {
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
    const nextThreads = get().threads.map((t) =>
      t.id === activeId ? { ...t, workspacePath: null } : t,
    );
    set({
      workspacePath: null,
      fileTree: [],
      attachedFiles: [],
      pendingImages: [],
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
        err instanceof Error ? err.message : `Could not read ${node.name}.`,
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
        `Skipped ${image.name}: image is too large (max ~1.8MB encoded).`,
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

  openFileInInspector: async (node) => {
    if (node.isDir) return;
    const prevInspector = get().inspector;
    if (prevInspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and open another file?',
        confirmLabel: 'Discard & Open',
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
      set({
        inspector: {
          mode: 'file',
          path: node.path,
          relativePath: node.relativePath,
          language: detectLanguageFromPath(node.relativePath),
          originalContent: content,
          modifiedContent: content,
          isDirty: false,
        },
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast(
        'error',
        err instanceof Error ? err.message : `Unable to open ${node.name}.`,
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
        err instanceof Error ? err.message : 'Failed to save file.',
      );
    }
  },

  createThread: async () => {
    if (get().isStreaming || get().isCompacting) {
      get().pushToast('info', 'Stop the active run before creating a new thread.');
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
    const current = get().threads.find((t) => t.id === get().activeThreadId);
    const fallbackTarget = defaultThreadTarget(get().settings);
    const providerId: ProviderId = current?.providerId ?? fallbackTarget.providerId;
    const model = current?.model ?? fallbackTarget.model;
    const now = Date.now();
    const newThread: Thread = {
      id: createId('thread'),
      title: 'New Thread',
      providerId,
      model,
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
    if (get().isStreaming || get().isCompacting) {
      get().pushToast('info', 'Stop the active run before switching threads.');
      return;
    }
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

  deleteThread: async (threadId) => {
    if (get().isStreaming || get().isCompacting) {
      get().pushToast('info', 'Stop the active run before deleting a thread.');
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
    const wasActive = get().activeThreadId === threadId;
    const remaining = get().threads.filter((t) => t.id !== threadId);
    if (remaining.length === 0) {
      const deletedThread = get().threads.find((t) => t.id === threadId);
      const fallbackTarget = defaultThreadTarget(get().settings);
      const fresh: Thread = {
        id: createId('thread'),
        title: 'New Thread',
        providerId: deletedThread?.providerId ?? fallbackTarget.providerId,
        model: deletedThread?.model ?? fallbackTarget.model,
        messages: [],
        workspacePath: get().workspacePath,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set({
        threads: [fresh],
        activeThreadId: fresh.id,
        ...(wasActive
          ? {
              attachedFiles: [],
              pendingImages: [],
              inspector: null,
              activeArtifact: null,
              drawerTab: 'inspector' as DrawerTab,
            }
          : {}),
      });
      persistThreads([fresh], fresh.id);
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
  },

  setThreadModel: (providerId, model, apiStyle) => {
    const matchedPreset = MODEL_PRESETS.find(
      (p) => p.providerId === providerId && p.id === model,
    );
    const connectionStyle =
      providerId === 'custom' ||
      (typeof providerId === 'string' && providerId.startsWith('openai-compatible:'))
        ? get().settings.providers[providerId]?.openAiApiStyle
        : undefined;
    const resolvedApiStyle =
      apiStyle ?? matchedPreset?.defaultApiStyle ?? connectionStyle;
    const nextThreads = get().threads.map((t) => {
      if (t.id !== get().activeThreadId) return t;
      const { openAiApiStyle: _previousStyle, ...rest } = t;
      return {
        ...rest,
        providerId,
        model,
        ...(resolvedApiStyle ? { openAiApiStyle: resolvedApiStyle } : {}),
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
  },

  sendMessage: async (text) => {
    const trimmedInput = text.trim();
    if (!trimmedInput || get().isStreaming || get().isCompacting) return;

    const {
      activeThreadId,
      threads,
      settings,
      workspacePath,
      fileTree,
      attachedFiles,
      pendingImages,
    } = get();

    const activeThread = threads.find((t) => t.id === activeThreadId);
    if (!activeThread) return;

    // Handle builtin slash commands and skill invocations first.
    const slash = parseSlashCommand(trimmedInput);
    if (slash?.kind === 'builtin' && slash.name === 'clear') {
      get().clearActiveThread();
      return;
    }
    if (slash?.kind === 'builtin' && slash.name === 'compact') {
      await get().compactActiveThread();
      return;
    }
    if (slash?.kind === 'builtin' && slash.name === 'plan') {
      get().updateSettings({ permissionMode: 'plan' });
      if (!slash.args) {
        const planMsg: ChatMessage = {
          id: createId('msg'),
          role: 'assistant',
          providerId: activeThread.providerId,
          model: activeThread.model,
          content: 'Switched permission mode to **Plan (read-only)** for built-in and MCP tools. Send a prompt (or use `/plan <task>`) to explore safely before editing.',
          localOnly: true,
          createdAt: Date.now(),
        };
        const next = threads.map((t) =>
          t.id === activeThreadId
            ? { ...t, messages: [...t.messages, planMsg], updatedAt: Date.now() }
            : t,
        );
        set({ threads: next });
        persistThreads(next, activeThreadId);
        return;
      }
    }
    if (slash?.kind === 'builtin' && slash.name === 'help') {
      const helpMsg: ChatMessage = {
        id: createId('msg'),
        role: 'assistant',
        providerId: activeThread.providerId,
        model: activeThread.model,
        localOnly: true,
        content: [
          '### NexusAgent commands',
          '- `/clear` — clear this thread’s messages (keeps thread & settings)',
          '- `/compact` — summarize older turns to free context space',
          '- `/plan [task]` — switch to Plan (read-only) mode for built-in and MCP tools',
          '- `/review [focus]` — code review of workspace files',
          '- `/explain [focus]` — explain code architecture and flow',
          '- `/test [focus]` — write or improve tests and run them',
          '- `/fix [issue]` — diagnose and fix an issue',
          '- `/skill-name [args]` — run an installed skill (`.agents/skills`, `.codex/skills`, `.claude/skills`, `.nexus/skills`, `.gemini/skills`)',
          '- `@filename` or `@"path with spaces"` — attach matching workspace files inline',
        ].join('\n'),
        createdAt: Date.now(),
      };
      const next = threads.map((t) =>
        t.id === activeThreadId
          ? { ...t, messages: [...t.messages, helpMsg], updatedAt: Date.now() }
          : t,
      );
      set({ threads: next });
      persistThreads(next, activeThreadId);
      return;
    }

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

    const providerId = activeThread.providerId;
    const cliKey = getCliToolKey(providerId);
    const isCli = isCliProvider(providerId);
    const apiCfg = isCli ? null : settings.providers[providerId as ApiProviderId] ?? null;
    const cliCfg = cliKey ? settings.cliProviders[cliKey] : null;
    const effectiveModel = isCli
      ? activeThread.model
      : activeThread.model.trim() || apiCfg?.customModel.trim() || '';

    // Auto-attach @mentioned workspace files so both API and CLI receive their contents.
    const knownRelPaths = flattenTreePaths(fileTree, 1200).filter((p) => !p.endsWith('/'));
    let mentionRels = workspacePath
      ? extractMentionedPaths(trimmedInput, knownRelPaths).slice(0, 6)
      : [];
    const secretMentions = mentionRels.filter((rel) => isSecretFilePath(rel));
    if (secretMentions.length > 0) {
      const ok = await get().requestConfirm({
        title: 'Attach secret file(s)?',
        message: `You mentioned secret/credential file(s): ${secretMentions.join(', ')}. Their contents will be sent to the model provider. Attach them anyway?`,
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
    const combinedAttachments = [...attachedFiles];
    for (const ma of mentionAttachments) {
      if (!combinedAttachments.some((a) => a.relativePath === ma.relativePath)) {
        combinedAttachments.push(ma);
      }
    }

    const userImages = pendingImages.map((img) => ({
      data: img.data,
      mimeType: img.mimeType,
    }));
    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: trimmedInput,
      attachments: combinedAttachments.length > 0 ? combinedAttachments : undefined,
      attachedImages: userImages.length > 0 ? userImages : undefined,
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
      t.id === activeThreadId
        ? {
            ...t,
            title: isFirstMessage ? deriveThreadTitle(trimmedInput) : t.title,
            messages: [...t.messages, userMsg, assistantMsg],
            updatedAt: Date.now(),
          }
        : t,
    );

    set({ threads: nextThreads, attachedFiles: [], pendingImages: [], isStreaming: true });

    const controller = new AbortController();
    activeAbortController = controller;
    activeCliSessionId = sessionId ?? null;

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
          t.id === activeThreadId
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
      updateAssistant((m) => ({
        ...m,
        content: m.content + dt,
        thinking: (m.thinking ?? '') + dth,
      }));
    };
    const scheduleFlush = () => {
      if (!flushTimer) flushTimer = setTimeout(flushBuffered, 40);
    };

    const requestApproval = (req: ApprovalRequest) =>
      new Promise<ApprovalChoice>((resolve) => {
        if (controller.signal.aborted) {
          resolve('deny');
          return;
        }
        approvalQueue.push({ request: req, resolve });
        set({ pendingApproval: approvalQueue[0].request });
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
        NATIVE_TOOLS_SYSTEM_PROMPT,
      );
      const rulesBlock = buildProjectRulesBlock(rulesText);
      const skillsBlock = buildSkillsCatalogBlock(skillsList);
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
      if (userImages.length > 0 && !adapter.capabilities.supportsVision) {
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

        const cliConversation: ProviderMessage[] = nextThreads
          .find((t) => t.id === activeThreadId)!
          .messages.filter((m) => m.id !== assistantMsgId && !m.error && !m.localOnly)
          .map((m) => {
            let content = m.id === userMsg.id ? effectivePrompt : m.content;
            if (m.id !== userMsg.id && m.role === 'user' && m.attachments?.length) {
              content += `\n\n[Previously attached files: ${m.attachments
                .map((a) => a.relativePath)
                .join(', ')}]`;
            }
            return {
              role: m.role,
              content,
              ...(m.isCompactSummary ? { isCompactSummary: true } : {}),
            };
          });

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
            permissionMode: settings.permissionMode,
            approvalBridge: settings.cliApprovalBridge !== false,
            cliSessionId: cliResumeId,
            sessionId,
          },
          workspaceContext,
          (chunk) => {
            if (chunk.type === 'text' && chunk.delta) {
              bufferedText += chunk.delta;
              scheduleFlush();
            } else if (chunk.type === 'thinking' && chunk.delta) {
              bufferedThinking += chunk.delta;
              scheduleFlush();
            } else if (chunk.type === 'session_id' && chunk.sessionId !== undefined) {
              latestCliIdHolder.id = chunk.sessionId || null;
            } else if (chunk.type === 'modified_files' && chunk.modifiedFiles) {
              flushBuffered();
              updateAssistant((m) => ({
                ...m,
                detectedFiles: chunk.modifiedFiles,
                modifiedFilesTruncated: Boolean(chunk.modifiedFilesTruncated),
              }));
              void get().refreshWorkspaceTree();
            } else if (chunk.type === 'error' && chunk.error) {
              flushBuffered();
              updateAssistant((m) => ({ ...m, error: chunk.error }));
            } else if (chunk.type === 'usage' && chunk.usage) {
              updateAssistant((m) => ({
                ...m,
                tokenUsage: mergeTokenUsage(m.tokenUsage, chunk.usage!),
              }));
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
              if (t.id !== activeThreadId) return t;
              const nextIds = { ...t.cliSessionIds };
              if (savedSid) nextIds[providerId] = savedSid;
              else delete nextIds[providerId];
              return { ...t, cliSessionIds: nextIds };
            }),
          }));
        }
      } else {
        // Direct API mode: native function-calling agent loop over built-in + MCP tools.
        const rawHistory = nextThreads
          .find((t) => t.id === activeThreadId)!
          .messages.filter((m) => m.id !== assistantMsgId && !m.error && !m.localOnly);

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
          const images =
            isCurrentUser && userImages.length > 0 && adapter.capabilities.supportsVision
              ? userImages
              : undefined;
          mappedHistory.push({
            role: m.role,
            content,
            ...(m.isCompactSummary ? { isCompactSummary: true } : {}),
            ...(images ? { attachedImages: images } : {}),
          });
        }
        let conversationMessages: ProviderMessage[] =
          normalizeConversationMessages(mappedHistory);

        const activePermissionMode = get().settings.permissionMode;
        const builtinDefs =
          workspacePath && settings.promptMode === 'agentic'
            ? getBuiltinToolDefinitions(activePermissionMode)
            : [];
        let mcpRegistry = buildMcpToolRegistry([]);

        if (enabledMcpServers.length > 0) {
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[MCP] Connecting to ${enabledMcpServers.length} enabled MCP server(s)…\n`,
          }));
          const reports = await listMcpTools(enabledMcpServers, workspacePath);
          const allTools = reports.flatMap((r) => r.tools);
          mcpRegistry = buildMcpToolRegistry(allTools);
          for (const r of reports) {
            const line = r.error
              ? `[MCP] ${r.serverName}: failed (${r.error})\n`
              : `[MCP] ${r.serverName}: ${r.tools.length} tool(s) ready\n`;
            updateAssistant((m) => ({ ...m, thinking: (m.thinking ?? '') + line }));
          }
        }

        const advertisedMcpTools =
          activePermissionMode === 'plan'
            ? mcpRegistry.tools.filter(
                (t) => mcpRegistry.lookup(t.name)?.readOnlyHint === true,
              )
            : mcpRegistry.tools;
        const toolDefs = [...builtinDefs, ...advertisedMcpTools];
        let useNativeTools = toolDefs.length > 0;
        let retriedWithoutTools = false;
        if (useNativeTools) {
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[Agent] Native tool mode: ${toolDefs.length} tool(s) available · permission mode: ${activePermissionMode}\n`,
          }));
        }

        const baseModelConfig: ModelConfig = {
          providerId,
          model: effectiveModel,
          apiKey: apiCfg?.apiKey ?? '',
          baseUrl: apiCfg?.baseUrl ?? '',
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          systemPrompt: baseSystemPrompt,
          openAiApiStyle: activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle,
          reasoningEffort: settings.reasoningEffort || undefined,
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
        };

        const maxToolRounds = Math.min(
          60,
          Math.max(1, Math.floor(Number(settings.maxToolRounds) || 20)),
        );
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
          let roundUsage: TokenUsageInfo | undefined;
          const assistantContentBeforeRound =
            get()
              .threads.find((t) => t.id === activeThreadId)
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
                  roundText += chunk.delta;
                  bufferedText += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'thinking' && chunk.delta) {
                  roundThinking += chunk.delta;
                  bufferedThinking += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'tool_calls' && chunk.toolCalls) {
                  roundToolCalls = [...roundToolCalls, ...chunk.toolCalls];
                  if (chunk.responseOutputItems?.length) {
                    roundResponseItems = [...chunk.responseOutputItems];
                  }
                } else if (chunk.type === 'error' && chunk.error) {
                  roundHadError = true;
                  roundErrorMessage = chunk.error;
                  updateAssistant((m) => ({ ...m, error: chunk.error }));
                } else if (chunk.type === 'usage' && chunk.usage) {
                  roundUsage = mergeTokenUsage(roundUsage, chunk.usage);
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
          });
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}\n[Agent] Executing ${roundToolCalls.length} tool call(s): ${roundToolCalls.map((c) => c.name).join(', ')}\n`,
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
            const out = await executeAgentTool(call.name, call.arguments, toolCtx);
            if (out.modifiedFiles?.length) modifiedInRound.push(...out.modifiedFiles);
            if (out.modifiedFilesTruncated) truncatedInRound = true;
            if (out.tasks) {
              const tasks = out.tasks;
              updateAssistant((m) => ({ ...m, tasks }));
            }
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}  → ${call.name}: ${out.isError ? 'error' : 'ok'}\n`,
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
              while (cj < roundToolCalls.length && isParallelSafe(roundToolCalls[cj])) cj++;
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
            void get().refreshWorkspaceTree();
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

      updateAssistant((m) => ({ ...m, isStreaming: false }));

      const finishedThread = get().threads.find((t) => t.id === activeThreadId);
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
        updateAssistant((m) => ({ ...m, isStreaming: false }));
      } else {
        const message = toErrorMessage(err, 'Request failed unexpectedly.');
        updateAssistant((m) => ({ ...m, error: message, isStreaming: false }));
      }
    } finally {
      flushBuffered();
      const isOwner = activeAbortController === controller;
      if (isOwner) {
        while (approvalQueue.length > 0) get().resolveApproval('deny');
        activeAbortController = null;
        set({ isStreaming: false });
      }
      if (sessionId && activeCliSessionId === sessionId) {
        activeCliSessionId = null;
      }
      persistThreads(get().threads, get().activeThreadId);
    }
  },

  stopStreaming: () => {
    while (approvalQueue.length > 0) get().resolveApproval('deny');
    let cancellationPending = false;
    if (activeCliSessionId) {
      // The CLI runner only resolves after the process tree is killed and the
      // final `cli-stream` exit event is emitted; keep the UI in the streaming
      // state until then instead of claiming an early stop.
      void cancelAgentCli(activeCliSessionId);
      activeCliSessionId = null;
      cancellationPending = true;
    }
    if (activeAbortController) {
      // Keep the controller assigned until the in-flight request's `finally`
      // block runs: it is the owner check that clears `isStreaming` /
      // `isCompacting` once the abort (or CLI cancellation) has settled.
      activeAbortController.abort();
      cancellationPending = true;
    }
    if (!cancellationPending) {
      set({ isStreaming: false, isCompacting: false });
    }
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
    if (activeCliSessionId !== event.sessionId) {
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
    const request = buildCliApprovalRequest(event, get().workspacePath);
    approvalQueue.push({
      request,
      resolve: (choice) => {
        if (choice === 'always') sessionGrants.add(grantKey);
        void resolveCliApproval(event.sessionId, event.requestId, choice);
      },
    });
    set({ pendingApproval: approvalQueue[0].request });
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
    if (get().isStreaming || get().isCompacting) {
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
    const activeId = get().activeThreadId;
    const nextThreads = get().threads.map((t) =>
      t.id === activeId
        ? { ...t, messages: [], cliSessionIds: {}, updatedAt: Date.now() }
        : t,
    );
    sessionGrants.clear();
    set({
      threads: nextThreads,
      activeArtifact: null,
      inspector: null,
      drawerTab: 'inspector',
      pendingImages: [],
    });
    persistThreads(nextThreads, activeId);
    get().pushToast('info', 'Cleared thread messages.');
  },

  compactActiveThread: async () => {
    const state = get();
    if (state.isStreaming || state.isCompacting) return;
    const thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (!thread) return;
    const { toSummarize, keepRecent } = partitionForCompaction(thread.messages);
    if (toSummarize.length === 0) {
      get().pushToast('info', 'Not enough history to compact yet (need at least 6 messages).');
      return;
    }

    set({ isCompacting: true });
    get().pushToast('info', 'Compacting earlier conversation history…');
    const controller = new AbortController();
    const compactSessionId = createId('compact');
    activeAbortController = controller;
    if (isCliProvider(thread.providerId)) {
      activeCliSessionId = compactSessionId;
    }
    try {
      const adapter = getProvider(thread.providerId);
      const isCli = isCliProvider(thread.providerId);
      const apiCfg = isCli
        ? null
        : state.settings.providers[thread.providerId as ApiProviderId] ?? null;
      const cliCfg = isCli ? state.settings.cliProviders[getCliToolKey(thread.providerId)!] : null;
      let summary = '';
      let compactionError = '';
      await adapter.sendMessage(
        buildCompactionProviderMessages(toSummarize),
        {
          providerId: thread.providerId,
          model: thread.model,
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
      if (activeAbortController === controller) {
        activeAbortController = null;
        set({ isCompacting: false });
      }
      if (activeCliSessionId === compactSessionId) {
        activeCliSessionId = null;
      }
    }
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

    let reverted = 0;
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
    get().pushToast(
      reverted > 0 && allComplete ? 'success' : reverted > 0 ? 'info' : 'error',
      allComplete
        ? `Undid changes to ${allTargets.length} file(s) from this reply.`
        : `Undid changes to ${reverted} file(s); skipped files with external edits since this reply (you can retry the undo).`,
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
      const msg = err instanceof Error ? err.message : 'Failed to write file.';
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
          await revertWorkspaceFile(
            workspacePath,
            cliFile.relativePath,
            cliFile.originalContent ?? '',
            Boolean(cliFile.isNew),
            cliFile.originalBase64,
          );
        }
        setStatus('rejected');
        patchInspectorRejected(cliFile.isNew ? '' : (cliFile.originalContent ?? ''));
        await get().refreshWorkspaceTree();
        get().pushToast(
          'info',
          cliFile.isNew && !alreadyClean
            ? `Removed new file ${cliFile.relativePath}`
            : `Undid changes to ${cliFile.relativePath} on disk`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to undo file changes.';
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
        get().pushToast(
          'info',
          wasNew ? `Removed new file ${acceptedEdit.path}` : `Undid changes to ${acceptedEdit.path}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to undo file changes.';
        setStatus('error', msg);
        get().pushToast('error', msg);
      }
      return;
    }

    setStatus('rejected');
    patchInspectorRejected();
    get().pushToast('info', 'Rejected proposed edit (file was not modified).');
  },

  pushToast: (kind, message) => {
    const id = createId('toast');
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, kind, message }],
    }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 3800);
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
}));
