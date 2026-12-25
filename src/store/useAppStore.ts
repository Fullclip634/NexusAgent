import { create } from 'zustand';
import { createStarterThread } from '../lib/demoWorkspace';
import { createId, detectLanguageFromPath } from '../lib/diffUtils';
import { extractArtifacts } from '../lib/parser';
import {
  API_PROVIDER_IDS,
  getKeychainBackend,
  loadStoredApiKey,
  persistApiKey,
  resolveInitialApiKey,
  sanitizeSettingsForPersistence,
} from '../lib/keychain';
import {
  buildMcpToolsPrompt,
  callMcpTool,
  formatMcpToolResult,
  listMcpTools,
  parseMcpToolCalls,
} from '../lib/mcpBridge';
import { readPersistedValue, writePersistedValue } from '../lib/storage';
import {
  flattenTreePaths,
  loadWorkspaceTree,
  pickWorkspaceFolder,
  readWorkspaceFile,
  readWorkspaceFileByRelative,
  revertWorkspaceFile,
  writeWorkspaceFile,
} from '../lib/tauriBridge';
import {
  buildEffectiveSystemPrompt,
  cancelAgentCli,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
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
  OpenAIApiStyle,
  ProviderId,
  ProviderSettings,
  ThemeMode,
  Thread,
  ToastItem,
  WorkspaceNode,
} from '../types';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  promptMode: 'agentic',
  temperature: 0.2,
  maxTokens: 4096,
  customSystemPrompt: '',
  mcpServers: [],
  cliProviders: {
    claude: { ...DEFAULT_CLI_SETTINGS.claude },
    codex: { ...DEFAULT_CLI_SETTINGS.codex },
    antigravity: { ...DEFAULT_CLI_SETTINGS.antigravity },
  },
  providers: {
    anthropic: { ...DEFAULT_PROVIDER_SETTINGS.anthropic },
    openai: { ...DEFAULT_PROVIDER_SETTINGS.openai },
    gemini: { ...DEFAULT_PROVIDER_SETTINGS.gemini },
    custom: { ...DEFAULT_PROVIDER_SETTINGS.custom },
  },
};

const STORAGE_KEY_SETTINGS = 'settings_v1';
const STORAGE_KEY_THREADS = 'threads_v1';
const STORAGE_KEY_WORKSPACE = 'workspace_v1';

let activeAbortController: AbortController | null = null;
let activeCliSessionId: string | null = null;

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
    binaryName: key,
    resolvedPath: null,
    installed: false,
    version: null,
    loginCommand: `${key} login`,
    authHint: `Run \`${key} login\` to authenticate.`,
  })),
  isDetectingClis: false,

  isSidebarOpen: true,
  isDrawerOpen: true,
  drawerTab: initialArtifact ? 'preview' : 'inspector',
  activeArtifact: initialArtifact,
  inspector: null,
  isSettingsOpen: false,
  isStreaming: false,
  toasts: [],

  hydrate: async () => {
    const [savedSettings, savedThreadsPayload, savedWorkspace] =
      await Promise.all([
        readPersistedValue<Partial<AppSettings>>(STORAGE_KEY_SETTINGS),
        readPersistedValue<PersistedThreadsPayload>(STORAGE_KEY_THREADS),
        readPersistedValue<string>(STORAGE_KEY_WORKSPACE),
      ]);

    const mergedSettings: AppSettings = savedSettings
      ? {
          ...DEFAULT_SETTINGS,
          ...savedSettings,
          cliProviders: {
            claude: {
              ...DEFAULT_CLI_SETTINGS.claude,
              ...savedSettings.cliProviders?.claude,
            },
            codex: {
              ...DEFAULT_CLI_SETTINGS.codex,
              ...savedSettings.cliProviders?.codex,
            },
            antigravity: {
              ...DEFAULT_CLI_SETTINGS.antigravity,
              ...savedSettings.cliProviders?.antigravity,
            },
          },
          providers: {
            anthropic: {
              ...DEFAULT_PROVIDER_SETTINGS.anthropic,
              ...savedSettings.providers?.anthropic,
            },
            openai: {
              ...DEFAULT_PROVIDER_SETTINGS.openai,
              ...savedSettings.providers?.openai,
            },
            gemini: {
              ...DEFAULT_PROVIDER_SETTINGS.gemini,
              ...savedSettings.providers?.gemini,
            },
            custom: {
              ...DEFAULT_PROVIDER_SETTINGS.custom,
              ...savedSettings.providers?.custom,
            },
          },
          mcpServers: Array.isArray(savedSettings.mcpServers)
            ? savedSettings.mcpServers
            : [],
        }
      : { ...DEFAULT_SETTINGS };

    const keychainInfo = await getKeychainBackend();
    mergedSettings.providers = { ...mergedSettings.providers };
    for (const id of API_PROVIDER_IDS) {
      const keychainValue = await loadStoredApiKey(id);
      const resolved = resolveInitialApiKey(
        mergedSettings.providers[id].apiKey,
        keychainValue,
      );
      mergedSettings.providers[id] = {
        ...mergedSettings.providers[id],
        apiKey: resolved.apiKey,
      };
      if (resolved.needsMigration) {
        await persistApiKey(id, resolved.apiKey).catch(() => undefined);
      }
    }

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
    const next: AppSettings = {
      ...prev,
      providers: {
        ...prev.providers,
        [providerId]: {
          ...prev.providers[providerId],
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
      if (cli.claude.binaryPath.trim()) customPaths.claude = cli.claude.binaryPath.trim();
      if (cli.codex.binaryPath.trim()) customPaths.codex = cli.codex.binaryPath.trim();
      if (cli.antigravity.binaryPath.trim()) {
        customPaths.antigravity = cli.antigravity.binaryPath.trim();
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
    set({ workspacePath: null, fileTree: [], attachedFiles: [] });
    void writePersistedValue(STORAGE_KEY_WORKSPACE, null);
  },

  attachFileFromTree: async (node) => {
    if (node.isDir) return;
    if (get().attachedFiles.some((f) => f.path === node.path)) {
      get().pushToast('info', `${node.name} is already attached.`);
      return;
    }
    try {
      const content = await readWorkspaceFile(node.path);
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
    try {
      const content = await readWorkspaceFile(node.path);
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
    fallbackOriginal = '',
  }) => {
    const workspaceRoot = get().workspacePath;
    let originalContent = fallbackOriginal;
    let fullPath = relativePath;

    if (workspaceRoot) {
      try {
        const diskContent = await readWorkspaceFileByRelative(
          workspaceRoot,
          relativePath,
        );
        if (diskContent !== null && !fallbackOriginal) {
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
          isDirty: value !== state.inspector.originalContent,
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
    const shouldSwitchWorkspace =
      Boolean(thread.workspacePath) &&
      thread.workspacePath !== get().workspacePath;

    set({
      activeThreadId: threadId,
      attachedFiles: [],
      activeArtifact: artifact,
      drawerTab: artifact ? 'preview' : 'inspector',
      ...(shouldSwitchWorkspace ? { workspacePath: thread.workspacePath } : {}),
    });
    if (shouldSwitchWorkspace && thread.workspacePath) {
      void writePersistedValue(STORAGE_KEY_WORKSPACE, thread.workspacePath);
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
    const resolvedApiStyle = apiStyle ?? matchedPreset?.defaultApiStyle;
    const nextThreads = get().threads.map((t) =>
      t.id === get().activeThreadId
        ? {
            ...t,
            providerId,
            model,
            openAiApiStyle: resolvedApiStyle,
            updatedAt: Date.now(),
          }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
  },

  sendMessage: async (text) => {
    const trimmed = text.trim();
    if (!trimmed || get().isStreaming) return;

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

    const providerId = activeThread.providerId;
    const cliKey = getCliToolKey(providerId);
    const isCli = isCliProvider(providerId);

    const apiCfg = isCli
      ? null
      : settings.providers[providerId as ApiProviderId];
    const cliCfg = cliKey ? settings.cliProviders[cliKey] : null;

    const effectiveModel = isCli
      ? activeThread.model
      : activeThread.model.trim() || apiCfg?.customModel.trim() || '';

    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: trimmed,
      attachments: attachedFiles.length > 0 ? [...attachedFiles] : undefined,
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
            title: isFirstMessage ? deriveThreadTitle(trimmed) : t.title,
            messages: [...t.messages, userMsg, assistantMsg],
            updatedAt: Date.now(),
          }
        : t,
    );

    set({
      threads: nextThreads,
      attachedFiles: [],
      isStreaming: true,
    });

    const controller = new AbortController();
    activeAbortController = controller;
    activeCliSessionId = sessionId ?? null;

    const workspaceContext = {
      workspacePath,
      fileTreeSummary: flattenTreePaths(fileTree, 140),
      attachedFiles: userMsg.attachments
        ? userMsg.attachments.map((f) => ({
            relativePath: f.relativePath,
            content: f.content,
          }))
        : [],
      signal: controller.signal,
    };

    // Pass attachedFiles: [] here so files are included once (in historyMessages for API mode,
    // and in buildCliPrompt for CLI mode) rather than duplicated in the system prompt.
    let systemPrompt = buildEffectiveSystemPrompt(
      settings.promptMode,
      settings.customSystemPrompt,
      { ...workspaceContext, attachedFiles: [] },
    );

    const historyMessages = nextThreads
      .find((t) => t.id === activeThreadId)!
      .messages.filter((m) => m.id !== assistantMsgId && !m.error)
      .map((m) => {
        if (m.role === 'user' && m.attachments?.length && !isCli) {
          const refs = m.attachments
            .map(
              (a) =>
                `\n\n[Attached: ${a.relativePath}]\n\`\`\`\n${a.content}\n\`\`\``,
            )
            .join('');
          return {
            role: m.role,
            content: `${m.content}${refs}`,
          };
        }
        return {
          role: m.role,
          content: m.content,
        };
      });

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

    try {
      const adapter = getProvider(providerId);
      const enabledMcpServers = settings.mcpServers.filter(
        (s) => s.enabled && s.command.trim().length > 0,
      );

      let conversationMessages = historyMessages.map((m) => ({
        role: m.role,
        content: m.content,
      }));

      if (isCli && enabledMcpServers.length > 0 && cliKey === 'claude') {
        updateAssistant((m) => ({
          ...m,
          thinking: `${m.thinking ?? ''}[MCP] Passing ${enabledMcpServers.length} MCP server config(s) natively to Claude CLI via --mcp-config.\n`,
        }));
      } else if (isCli && enabledMcpServers.length > 0) {
        updateAssistant((m) => ({
          ...m,
          thinking: `${m.thinking ?? ''}[MCP] Native CLI MCP injection is supported for Claude CLI; Direct API mode also supports MCP tool calls.\n`,
        }));
      }

      let mcpPromptSuffix = '';
      let knownMcpToolKeys = new Set<string>();
      if (!isCli && enabledMcpServers.length > 0) {
        updateAssistant((m) => ({
          ...m,
          thinking: `${m.thinking ?? ''}[MCP] Connecting to ${enabledMcpServers.length} enabled MCP server(s)…\n`,
        }));
        const reports = await listMcpTools(enabledMcpServers, workspacePath);
        const allTools = reports.flatMap((r) => r.tools);
        knownMcpToolKeys = new Set(
          allTools.map((t) => `${t.serverId}::${t.name}`),
        );
        mcpPromptSuffix = buildMcpToolsPrompt(allTools);
        for (const r of reports) {
          const line = r.error
            ? `[MCP] ${r.serverName}: connection failed (${r.error})\n`
            : `[MCP] ${r.serverName}: ${r.tools.length} tool(s) ready\n`;
          updateAssistant((m) => ({
            ...m,
            thinking: (m.thinking ?? '') + line,
          }));
        }
        if (mcpPromptSuffix) {
          systemPrompt = `${systemPrompt}\n\n${mcpPromptSuffix}`;
        }
      }

      const baseModelConfig = {
        providerId,
        model: effectiveModel,
        apiKey: apiCfg?.apiKey ?? '',
        baseUrl: apiCfg?.baseUrl ?? '',
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
        systemPrompt,
        openAiApiStyle: activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle,
        cliBinaryPath: cliCfg?.binaryPath,
        cliArgsOverride: splitCustomArgs(cliCfg?.customArgs),
        mcpServers: enabledMcpServers,
        sessionId,
      };

      const maxRounds = !isCli && mcpPromptSuffix ? 4 : 1;
      for (let round = 0; round < maxRounds; round++) {
        if (controller.signal.aborted) break;
        let roundText = '';
        let roundHadError = false;

        await adapter.sendMessage(
          conversationMessages,
          baseModelConfig,
          workspaceContext,
          (chunk) => {
            if (chunk.type === 'text' && chunk.delta) {
              roundText += chunk.delta;
              updateAssistant((m) => ({
                ...m,
                content: m.content + chunk.delta,
              }));
            } else if (chunk.type === 'thinking' && chunk.delta) {
              updateAssistant((m) => ({
                ...m,
                thinking: (m.thinking ?? '') + chunk.delta,
              }));
            } else if (chunk.type === 'modified_files' && chunk.modifiedFiles) {
              updateAssistant((m) => ({
                ...m,
                detectedFiles: chunk.modifiedFiles,
              }));
              void get().refreshWorkspaceTree();
            } else if (chunk.type === 'error' && chunk.error) {
              roundHadError = true;
              updateAssistant((m) => ({
                ...m,
                error: chunk.error,
                isStreaming: false,
              }));
            }
          },
        );

        if (roundHadError || controller.signal.aborted) break;

        const parsedCalls = parseMcpToolCalls(roundText).slice(0, 4);
        if (parsedCalls.length === 0 || round + 1 >= maxRounds) break;

        const resultBlocks: string[] = [];
        for (const call of parsedCalls) {
          const key = `${call.serverId}::${call.toolName}`;
          let resultText = '';
          if (!knownMcpToolKeys.has(key)) {
            resultText = `Error: MCP tool "${call.toolName}" on server "${call.serverId}" was not found in connected tools.`;
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}[MCP] Rejected unknown tool ${call.serverId}/${call.toolName}\n`,
            }));
          } else {
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}\n[MCP] Calling ${call.serverId}/${call.toolName}…\n`,
            }));
            try {
              const raw = await callMcpTool(
                call.serverId,
                call.toolName,
                call.arguments,
              );
              resultText = formatMcpToolResult(raw).text;
            } catch (err) {
              resultText = `MCP tool call failed: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
          resultBlocks.push(
            `<mcp_tool_result server="${call.serverId}" tool="${call.toolName}">\n${resultText}\n</mcp_tool_result>`,
          );
        }

        conversationMessages = [
          ...conversationMessages,
          { role: 'assistant', content: roundText },
          {
            role: 'user',
            content: `Here are the MCP tool results:\n\n${resultBlocks.join('\n\n')}\n\nContinue solving the user's request. Use more <mcp_tool_call> blocks if needed; otherwise give your final answer.`,
          },
        ];

        updateAssistant((m) => ({
          ...m,
          content: `${m.content}\n\n`,
          thinking: `${m.thinking ?? ''}[MCP] Returned tool results to model (round ${round + 2}).\n`,
        }));
      }

      updateAssistant((m) => ({ ...m, isStreaming: false }));

      const finishedThread = get().threads.find((t) => t.id === activeThreadId);
      const finishedMsg = finishedThread?.messages.find(
        (m) => m.id === assistantMsgId,
      );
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
      if (err instanceof DOMException && err.name === 'AbortError') {
        updateAssistant((m) => ({ ...m, isStreaming: false }));
      } else {
        const message =
          err instanceof Error ? err.message : 'Request failed unexpectedly.';
        updateAssistant((m) => ({
          ...m,
          error: message,
          isStreaming: false,
        }));
      }
    } finally {
      activeAbortController = null;
      activeCliSessionId = null;
      set({ isStreaming: false });
      persistThreads(get().threads, get().activeThreadId);
    }
  },

  stopStreaming: () => {
    if (activeCliSessionId) {
      void cancelAgentCli(activeCliSessionId);
      activeCliSessionId = null;
    }
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    set({ isStreaming: false });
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
      if (cliFile?.isDeleted) {
        await revertWorkspaceFile(workspacePath, relativePath, '', true);
        setStatus('accepted', undefined, cliFile.originalContent);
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
      await get().refreshWorkspaceTree();
      get().pushToast(
        'success',
        cliFile ? `Kept changes in ${relativePath}` : `Wrote ${relativePath} to disk`,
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
        await revertWorkspaceFile(
          workspacePath,
          cliFile.relativePath,
          cliFile.originalContent,
          Boolean(cliFile.isNew),
        );
        setStatus('rejected');
        await get().refreshWorkspaceTree();
        get().pushToast(
          'info',
          cliFile.isNew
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
