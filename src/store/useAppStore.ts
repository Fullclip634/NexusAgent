import { create } from 'zustand';
import { createStarterThread } from '../lib/demoWorkspace';
import { createId, detectLanguageFromPath } from '../lib/diffUtils';
import { toErrorMessage } from '../lib/errors';
import { extractArtifacts, extractFileEdits } from '../lib/parser';
import {
  buildMcpToolRegistry,
  executeAgentTool,
  getBuiltinToolDefinitions,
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
  loadStoredApiKey,
  persistApiKey,
  resolveInitialApiKey,
  sanitizeSettingsForPersistence,
} from '../lib/keychain';
import { listMcpTools } from '../lib/mcpBridge';
import { readPersistedValue, writePersistedValue } from '../lib/storage';
import {
  flattenTreePaths,
  loadWorkspaceTree,
  pickWorkspaceFolder,
  readWorkspaceFileByRelative,
  revertWorkspaceFile,
  writeWorkspaceFile,
} from '../lib/tauriBridge';
import {
  buildEffectiveSystemPrompt,
  cancelAgentCli,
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
let approvalResolver: ((choice: ApprovalChoice) => void) | null = null;
const sessionGrants = new Set<string>();

const NATIVE_TOOLS_SYSTEM_NOTE = `You have direct workspace tools available (read_file, list_files, search_files, apply_patch, write_file, run_command, and any enabled MCP tools).
Rules for using tools:
- Inspect relevant files with read_file before editing them.
- Prefer apply_patch with unified diff hunks (--- a/path, +++ b/path, @@ ... @@) for targeted edits; use write_file for new files or complete rewrites.
- Changes made via apply_patch and write_file are ALREADY written to disk and shown in reviewable diff cards. Do NOT repeat tool-applied file contents inside <file_edit> tags.
- After tools finish, summarize what you changed concisely. Artifacts (<artifact>) are still welcome for demos and previews.`;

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

  cliStatuses: CliStatus[];
  isDetectingClis: boolean;

  isSidebarOpen: boolean;
  isDrawerOpen: boolean;
  drawerTab: DrawerTab;
  activeArtifact: ArtifactItem | null;
  inspector: InspectorState | null;
  isSettingsOpen: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  pendingApproval: ApprovalRequest | null;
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
  openArtifact: (artifact: ArtifactItem) => void;

  selectWorkspaceFolder: () => Promise<void>;
  refreshWorkspaceTree: () => Promise<void>;
  clearWorkspace: () => void;
  attachFileFromTree: (node: WorkspaceNode) => Promise<void>;
  removeAttachment: (path: string) => void;
  clearAttachments: () => void;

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

  createThread: () => void;
  selectThread: (threadId: string) => void;
  renameThread: (threadId: string, title: string) => void;
  deleteThread: (threadId: string) => void;
  setThreadModel: (
    providerId: ProviderId,
    model: string,
    apiStyle?: OpenAIApiStyle,
  ) => void;

  sendMessage: (text: string) => Promise<void>;
  stopStreaming: () => void;
  resolveApproval: (choice: ApprovalChoice) => void;
  compactActiveThread: () => Promise<void>;
  clearActiveThread: () => void;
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

  pushToast: (kind: ToastItem['kind'], message: string) => void;
  dismissToast: (id: string) => void;
}

const initialStarter = createStarterThread();
const initialArtifact = collectInitialArtifact(initialStarter);

function persistThreads(threads: Thread[], activeThreadId: string) {
  const sanitized = threads.map((t) => ({
    ...t,
    messages: t.messages.map((m) => ({
      ...m,
      isStreaming: false,
    })),
  }));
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
        : `Run the login command to authenticate.`,
  })),
  isDetectingClis: false,

  isSidebarOpen: true,
  isDrawerOpen: false,
  drawerTab: initialArtifact ? 'preview' : 'inspector',
  activeArtifact: initialArtifact,
  inspector: null,
  isSettingsOpen: false,
  isStreaming: false,
  isCompacting: false,
  pendingApproval: null,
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
        return {
          ...server,
          ...(Object.keys(env).length > 0 ? { env } : {}),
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

    set({
      hydrated: true,
      settings: mergedSettings,
      keychainBackend: keychainInfo.backend,
      keychainAvailable: keychainInfo.available,
      threads,
      activeThreadId,
      workspacePath: savedWorkspace ?? null,
      activeArtifact: artifact,
      drawerTab: artifact ? 'preview' : 'inspector',
    });
    // Immediately scrub any legacy plaintext keys from disk storage.
    persistSettings(mergedSettings);

    await Promise.all([
      get().detectClis(),
      savedWorkspace ? get().refreshWorkspaceTree() : Promise.resolve(),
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
    const next: AppSettings = { ...get().settings, ...partial };
    if (partial.theme) applyThemeClass(partial.theme);
    set({ settings: next });
    persistSettings(next);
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
    const nextSettings: AppSettings = { ...prev, providers };
    set({ settings: nextSettings, threads: nextThreads });
    persistSettings(nextSettings);
    persistThreads(nextThreads, get().activeThreadId);
    await persistApiKey(providerId, '').catch(() => undefined);
    get().pushToast('info', 'Removed API connection and cleared its stored key.');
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
        err instanceof Error ? err.message : `Unable to launch ${tool} login.`,
      );
    }
  },

  setSidebarOpen: (open) => set({ isSidebarOpen: open }),
  setDrawerOpen: (open) => set({ isDrawerOpen: open }),
  setDrawerTab: (tab) => set({ drawerTab: tab, isDrawerOpen: true }),

  openArtifact: (artifact) =>
    set({
      activeArtifact: artifact,
      drawerTab: 'preview',
      isDrawerOpen: true,
    }),

  selectWorkspaceFolder: async () => {
    try {
      const selected = await pickWorkspaceFolder();
      if (!selected) return;
      const activeId = get().activeThreadId;
      const nextThreads = get().threads.map((t) =>
        t.id === activeId ? { ...t, workspacePath: selected } : t,
      );
      sessionGrants.clear();
      set({ workspacePath: selected, threads: nextThreads, attachedFiles: [] });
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

  clearWorkspace: () => {
    sessionGrants.clear();
    const activeId = get().activeThreadId;
    const nextThreads = get().threads.map((t) =>
      t.id === activeId ? { ...t, workspacePath: null } : t,
    );
    set({ workspacePath: null, fileTree: [], attachedFiles: [], threads: nextThreads });
    void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, null);
    persistThreads(nextThreads, activeId);
  },

  attachFileFromTree: async (node) => {
    if (node.isDir) return;
    if (get().attachedFiles.some((f) => f.path === node.path)) {
      get().pushToast('info', `${node.name} is already attached.`);
      return;
    }
    try {
      const content = await readWorkspaceFileByRelative(
        get().workspacePath ?? '',
        node.relativePath,
      );
      if (content === null) throw new Error(`Could not read ${node.name} (not found or binary).`);
      const attachment: AttachedFile = {
        path: node.path,
        relativePath: node.relativePath,
        name: node.name,
        content,
        size: new TextEncoder().encode(content).length,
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

  openFileInInspector: async (node) => {
    if (node.isDir) return;
    const prevInspector = get().inspector;
    if (
      prevInspector?.isDirty &&
      typeof window !== 'undefined' &&
      !window.confirm('You have unsaved edits in the inspector. Discard them and open another file?')
    ) {
      return;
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
    let originalContent = fallbackOriginal ?? '';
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
      await writeWorkspaceFile(
        workspacePath,
        inspector.relativePath,
        inspector.modifiedContent,
      );
      set({
        inspector: {
          ...inspector,
          originalContent: inspector.modifiedContent,
          isDirty: false,
        },
      });
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Saved ${inspector.relativePath}`);
    } catch (err) {
      get().pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to save file.',
      );
    }
  },

  createThread: () => {
    const current = get().threads.find((t) => t.id === get().activeThreadId);
    const providerId: ProviderId = current?.providerId ?? 'claude-cli';
    const model = current?.model ?? 'claude-cli';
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
    });
    persistThreads(nextThreads, newThread.id);
  },

  selectThread: (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    const artifact = collectInitialArtifact(thread);
    const nextWorkspace = thread.workspacePath ?? null;
    const shouldSwitchWorkspace = nextWorkspace !== get().workspacePath;

    if (shouldSwitchWorkspace) {
      sessionGrants.clear();
    }

    set({
      activeThreadId: threadId,
      attachedFiles: [],
      activeArtifact: artifact,
      drawerTab: artifact ? 'preview' : 'inspector',
      ...(shouldSwitchWorkspace ? { workspacePath: nextWorkspace } : {}),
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

  deleteThread: (threadId) => {
    const remaining = get().threads.filter((t) => t.id !== threadId);
    if (remaining.length === 0) {
      const fresh: Thread = {
        id: createId('thread'),
        title: 'New Thread',
        providerId: 'claude-cli',
        model: 'claude-cli',
        messages: [],
        workspacePath: get().workspacePath,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set({ threads: [fresh], activeThreadId: fresh.id });
      persistThreads([fresh], fresh.id);
      return;
    }
    const nextActive =
      get().activeThreadId === threadId ? remaining[0].id : get().activeThreadId;
    set({ threads: remaining, activeThreadId: nextActive });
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
        content: [
          '### NexusAgent commands',
          '- `/clear` — clear this thread’s messages (keeps thread & settings)',
          '- `/compact` — summarize older turns to free context space',
          '- `/plan [task]` — switch to Plan (read-only) mode for built-in and MCP tools',
          '- `/review [focus]` — code review of workspace files',
          '- `/explain [focus]` — explain code architecture and flow',
          '- `/test [focus]` — write or improve tests and run them',
          '- `/fix [issue]` — diagnose and fix an issue',
          '- `/skill-name [args]` — run an installed skill (`.agents/skills`, `.codex/skills`, `.claude/skills`)',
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
    const mentionRels = workspacePath
      ? extractMentionedPaths(trimmedInput, knownRelPaths).slice(0, 6)
      : [];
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

    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: trimmedInput,
      attachments: combinedAttachments.length > 0 ? combinedAttachments : undefined,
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

    set({ threads: nextThreads, attachedFiles: [], isStreaming: true });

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
        approvalResolver = resolve;
        set({ pendingApproval: req });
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

      let baseSystemPrompt = buildEffectiveSystemPrompt(
        settings.promptMode,
        settings.customSystemPrompt,
        { ...workspaceContext, attachedFiles: [] },
      );
      const rulesBlock = buildProjectRulesBlock(rulesText);
      const skillsBlock = buildSkillsCatalogBlock(skillsList);
      if (rulesBlock) baseSystemPrompt += `\n\n${rulesBlock}`;
      if (skillsBlock) baseSystemPrompt += `\n\n${skillsBlock}`;

      const enabledMcpServers = settings.mcpServers.filter(
        (s) => s.enabled && s.command.trim().length > 0,
      );
      const adapter = getProvider(providerId);

      if (isCli) {
        if (enabledMcpServers.length > 0 && cliKey === 'claude') {
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[MCP] Passing ${enabledMcpServers.length} MCP server config(s) natively to Claude CLI via --mcp-config.\n`,
          }));
        }
        const cliResumeId = activeThread.cliSessionIds?.[providerId];
        if (cliResumeId) {
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[CLI] Resuming session ${cliResumeId}\n`,
          }));
        }

        let cliConversation: ProviderMessage[] = [];
        // historyMessages built below for consistency
        cliConversation = nextThreads
          .find((t) => t.id === activeThreadId)!
          .messages.filter((m) => m.id !== assistantMsgId && !m.error)
          .map((m) => ({
            role: m.role,
            content: m.id === userMsg.id ? effectivePrompt : m.content,
          }));

        const latestCliIdHolder: { id?: string | null } = { id: cliResumeId };
        await adapter.sendMessage(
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
              updateAssistant((m) => ({ ...m, detectedFiles: chunk.modifiedFiles }));
              void get().refreshWorkspaceTree();
            } else if (chunk.type === 'error' && chunk.error) {
              flushBuffered();
              updateAssistant((m) => ({ ...m, error: chunk.error }));
            } else if (chunk.type === 'usage' && chunk.usage) {
              updateAssistant((m) => ({ ...m, tokenUsage: chunk.usage }));
            }
          },
        );
        flushBuffered();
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
        let conversationMessages: ProviderMessage[] = nextThreads
          .find((t) => t.id === activeThreadId)!
          .messages.filter((m) => m.id !== assistantMsgId && !m.error)
          .map((m) => {
            let content = m.id === userMsg.id ? effectivePrompt : m.content;
            if (m.role === 'user' && m.attachments?.length) {
              const refs = m.attachments
                .map((a) => `\n\n[Attached: ${a.relativePath}]\n\`\`\`\n${a.content}\n\`\`\``)
                .join('');
              content += refs;
            }
            return { role: m.role, content };
          });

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

        const toolDefs = [...builtinDefs, ...mcpRegistry.tools];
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
          mcpServers: enabledMcpServers,
          sessionId,
        };

        const toolCtx = {
          workspacePath,
          permissionMode: activePermissionMode,
          sessionGrants,
          requestApproval,
          lookupMcpTool: mcpRegistry.lookup,
          signal: controller.signal,
        };

        for (let round = 0; ; round++) {
          if (controller.signal.aborted) break;
          const maxRounds = useNativeTools ? 12 : 1;
          if (round >= maxRounds) {
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}\n[Agent] Reached maximum of ${maxRounds} tool rounds for this turn. Send a follow-up to continue.\n`,
            }));
            break;
          }

          let roundText = '';
          let roundThinkingBlocks: import('../providers/types').ThinkingBlockData[] = [];
          let roundHadError = false;
          let roundToolCalls: ToolCallRequest[] = [];
          const modelCfg: ModelConfig = {
            ...baseModelConfig,
            systemPrompt: useNativeTools
              ? `${baseSystemPrompt}\n\n${NATIVE_TOOLS_SYSTEM_NOTE}`
              : baseSystemPrompt,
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
                  bufferedThinking += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'tool_calls' && chunk.toolCalls) {
                  roundToolCalls = [...roundToolCalls, ...chunk.toolCalls];
                } else if (chunk.type === 'error' && chunk.error) {
                  roundHadError = true;
                  updateAssistant((m) => ({ ...m, error: chunk.error }));
                } else if (chunk.type === 'usage' && chunk.usage) {
                  updateAssistant((m) => ({ ...m, tokenUsage: chunk.usage }));
                } else if (chunk.type === 'done' && chunk.thinkingBlocks?.length) {
                  roundThinkingBlocks = chunk.thinkingBlocks;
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
                thinking: `${m.thinking ?? ''}[Agent] Model/endpoint does not support native tools — retrying in standard prompt mode.\n`,
              }));
              continue;
            }
            throw roundErr;
          }

          flushBuffered();
          if (roundHadError || controller.signal.aborted) break;

          if (!useNativeTools || roundToolCalls.length === 0) break;

          // Native tool execution round: pair every tool_call_id with a result.
          conversationMessages = [
            ...conversationMessages,
            {
              role: 'assistant',
              content: roundText,
              toolCalls: roundToolCalls,
              ...(roundThinkingBlocks.length > 0
                ? { thinkingBlocks: roundThinkingBlocks }
                : {}),
            },
          ];
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}\n[Agent] Executing ${roundToolCalls.length} tool call(s): ${roundToolCalls.map((c) => c.name).join(', ')}\n`,
          }));

          const results: ToolResultMessage[] = [];
          const modifiedInRound = [];
          for (const call of roundToolCalls) {
            if (controller.signal.aborted) {
              results.push({
                toolCallId: call.id,
                name: call.name,
                content: 'Cancelled before execution by user.',
              });
              continue;
            }
            if (call.parseError) {
              results.push({
                toolCallId: call.id,
                name: call.name,
                content: `Invalid JSON arguments for ${call.name}: ${call.parseError}`,
                isError: true,
              });
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}  → ${call.name}: invalid JSON arguments\n`,
              }));
              continue;
            }
            const out = await executeAgentTool(call.name, call.arguments, toolCtx);
            results.push({
              toolCallId: call.id,
              name: call.name,
              content: out.content,
              isError: out.isError,
              ...(out.images && out.images.length > 0 ? { images: out.images } : {}),
            });
            if (out.modifiedFiles?.length) {
              modifiedInRound.push(...out.modifiedFiles);
            }
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}  → ${call.name}: ${out.isError ? 'error' : 'ok'}\n`,
            }));
          }

          if (modifiedInRound.length > 0) {
            const batch = [...modifiedInRound];
            updateAssistant((m) => ({
              ...m,
              detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
            }));
            void get().refreshWorkspaceTree();
          }

          conversationMessages = [
            ...conversationMessages,
            { role: 'user', content: '', toolResults: results },
          ];
          updateAssistant((m) => ({
            ...m,
            content: m.content ? `${m.content}\n\n` : m.content,
            thinking: `${m.thinking ?? ''}[Agent] Returned tool results to model (round ${round + 2}).\n`,
          }));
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
        if (approvalResolver) get().resolveApproval('deny');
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
    if (approvalResolver) get().resolveApproval('deny');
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
    const resolver = approvalResolver;
    approvalResolver = null;
    set({ pendingApproval: null });
    resolver?.(choice);
  },

  clearActiveThread: () => {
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
          cliBinaryPath: cliCfg?.binaryPath,
          cliArgsOverride: splitCustomArgs(cliCfg?.customArgs),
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
      get().pushToast('error', 'Workspace folder is required to roll back files.');
      return;
    }
    const alreadyRolled = new Set(message.rolledBackPaths ?? []);
    const targets = (message.detectedFiles ?? []).filter(
      (f) => !alreadyRolled.has(f.relativePath),
    );
    if (targets.length === 0) {
      get().pushToast('info', 'All files from this turn are already rolled back.');
      return;
    }

    let reverted = 0;
    const newlyRolledPaths = new Set<string>(message.rolledBackPaths ?? []);
    const statusPatch: ChatMessage['fileEditStatuses'] = { ...message.fileEditStatuses };
    const allTargets = message.detectedFiles ?? [];

    for (let i = targets.length - 1; i >= 0; i--) {
      const f = targets[i];
      try {
        const currentDisk = await readWorkspaceFileByRelative(
          workspacePath,
          f.relativePath,
        ).catch(() => null);
        const alreadyClean =
          currentDisk !== null && currentDisk === (f.originalContent ?? '');
        if (!alreadyClean) {
          const expectedNow = f.currentContent;
          if (currentDisk !== expectedNow) {
            // File changed externally since this agent turn; refuse blind overwrite.
            continue;
          }
        }
        await revertWorkspaceFile(
          workspacePath,
          f.relativePath,
          f.originalContent,
          Boolean(f.isNew),
        );
        reverted++;
        newlyRolledPaths.add(f.relativePath);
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
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    await get().refreshWorkspaceTree();
    get().pushToast(
      reverted > 0 && allComplete ? 'success' : reverted > 0 ? 'info' : 'error',
      allComplete
        ? `Rolled back ${allTargets.length} file(s) from this turn.`
        : `Rolled back ${reverted} file(s); skipped files with external edits since this turn (rollback stays available to retry).`,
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

    try {
      if (cliFile && !cliFile.isDeleted && content === cliFile.currentContent) {
        // Change is already written to disk by the tool/CLI. Keep is a review decision only;
        // never overwrite newer user edits on disk with a stale snapshot.
        setStatus('accepted', undefined, cliFile.originalContent);
        set({
          inspector:
            get().inspector?.editId === editId && get().inspector?.messageId === messageId
              ? { ...get().inspector!, isDirty: false, editStatus: 'accepted' }
              : get().inspector,
        });
        await get().refreshWorkspaceTree();
        get().pushToast('success', `Kept changes in ${relativePath}`);
        return;
      }

      if (cliFile?.isDeleted) {
        await revertWorkspaceFile(workspacePath, relativePath, '', true);
        setStatus('accepted', undefined, cliFile.originalContent);
        set({
          inspector:
            get().inspector?.editId === editId && get().inspector?.messageId === messageId
              ? { ...get().inspector!, isDirty: false, editStatus: 'accepted' }
              : get().inspector,
        });
        await get().refreshWorkspaceTree();
        get().pushToast('success', `Kept deletion of ${relativePath}`);
        return;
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
      );
      set({
        inspector:
          get().inspector?.editId === editId && get().inspector?.messageId === messageId
            ? {
                ...get().inspector!,
                originalContent: content,
                modifiedContent: content,
                proposedBaseline: content,
                isDirty: false,
                editStatus: 'accepted',
              }
            : get().inspector,
      });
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

    if (cliFile && workspacePath) {
      try {
        const currentDisk = await readWorkspaceFileByRelative(
          workspacePath,
          cliFile.relativePath,
        ).catch(() => null);
        const alreadyClean = currentDisk !== null && currentDisk === (cliFile.originalContent ?? '');
        if (!alreadyClean && currentDisk !== cliFile.currentContent) {
          const msg = `File ${cliFile.relativePath} has external edits since this turn; refusing to overwrite or delete your changes automatically.`;
          setStatus('error', msg);
          get().pushToast('error', msg);
          return;
        }
        await revertWorkspaceFile(
          workspacePath,
          cliFile.relativePath,
          cliFile.originalContent,
          Boolean(cliFile.isNew),
        );
        setStatus('rejected');
        set({
          inspector:
            get().inspector?.editId === editId && get().inspector?.messageId === messageId
              ? { ...get().inspector!, editStatus: 'rejected' }
              : get().inspector,
        });
        await get().refreshWorkspaceTree();
        get().pushToast(
          'info',
          cliFile.isNew && !alreadyClean
            ? `Removed new file ${cliFile.relativePath}`
            : `Reverted ${cliFile.relativePath} on disk`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to revert file.';
        setStatus('error', msg);
        get().pushToast('error', msg);
      }
      return;
    }

    setStatus('rejected');
    get().pushToast('info', 'Marked proposed edit as rejected');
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
