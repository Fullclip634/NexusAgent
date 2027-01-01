import { friendlyErrorMessage, toErrorMessage } from '../../lib/errors';
import { getKeychainBackend,
  loadMcpServerEnvSecrets,
  loadMcpServerHeaderSecrets,
  loadStoredApiKey,
  persistApiKey,
  resolveInitialApiKey } from '../../lib/keychain';
import { readPersistedValue, writePersistedValue } from '../../lib/storage';
import { normalizeScheduledTasks } from '../../lib/scheduledTasks';
import { CURRENT_SCHEMA_VERSION,
  migratePersistedState,
  normalizeStoredSchemaVersion,
  SCHEMA_VERSION_KEY,
  PRE_MIGRATION_BACKUP_KEY,
  createPreMigrationBackup,
  shouldBackUpBeforeMigration } from '../../lib/persistenceMigrations';
import type { } from '../../lib/diagnostics';
import { CLI_TOOL_BY_PROVIDER,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
  isOpenAiCompatibleProviderId,
  PROVIDER_REGISTRY,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  DEFAULT_PROVIDER_SETTINGS,
  getConnectionPreset,
  getProvider,
  isConnectionConfigured,
  verifyProviderConnection } from '../../providers';
import type {
  ApiProviderId,
  AppSettings,
  CliProviderSettings,
  CliUsageSnapshot,
  ConnectionCheck,
  CliToolKey,
  OpenAIApiStyle,
  ProviderSettings,
  ProviderSettingsMap,
  Thread,
  ThreadGoal,
} from '../../types';
import { createDefaultCliProviders,
  createDefaultProviders,
  mergeProviders,
  DEFAULT_SETTINGS,
  STORAGE_KEY_SETTINGS,
  STORAGE_KEY_THREADS,
  STORAGE_KEY_WORKSPACE,
  STORAGE_KEY_CLI_USAGE,
  STORAGE_KEY_CLI_CONTEXT_WINDOWS,
  STORAGE_KEY_SCHEDULED_TASKS,
  sessionGrants,
  apiKeySaveTimers,
  apiKeyErrorNotifiedAt,
  defaultThreadTarget,
  persistSettings,
  scheduleApiKeyPersist,
  syncProviderOrigins,
  retargetUntouchedThread,
  applyThemeClass,
  collectInitialArtifact,
  type PersistedThreadsPayload,
  type AppState,
  initialStarter,
  persistThreads } from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';

import { storeMutable } from '../storeMutable';

import type { StoreGet, StoreSet, } from '../storeRuntime';

const GOAL_STATUSES = new Set<ThreadGoal['status']>(['active', 'paused', 'done', 'blocked']);

/**
 * Validates a persisted `Thread.goal`. A malformed goal (wrong types, unknown
 * status, empty objective) is dropped instead of being trusted on hydrate.
 */
export function normalizeThreadGoal(raw: unknown): ThreadGoal | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const g = raw as Partial<Record<keyof ThreadGoal, unknown>>;
  const objective = typeof g.objective === 'string' ? g.objective.trim() : '';
  if (!objective) return undefined;
  if (typeof g.status !== 'string' || !GOAL_STATUSES.has(g.status as ThreadGoal['status'])) {
    return undefined;
  }
  const toNumber = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  const now = Date.now();
  const steps = toNumber(g.steps, 0);
  return {
    objective,
    status: g.status as ThreadGoal['status'],
    steps: Math.floor(steps),
    createdAt: toNumber(g.createdAt, now),
    updatedAt: toNumber(g.updatedAt, now),
    ...(typeof g.note === 'string' && g.note.trim() ? { note: g.note } : {}),
  };
}

/** True when a persisted thread's provider can still be resolved by the app. */
function providerIdIsResolvable(providerId: unknown, providers: ProviderSettingsMap): boolean {
  if (typeof providerId !== 'string' || !providerId) return false;
  // Own properties only — `in` would treat "constructor"/"toString" as valid.
  if (Object.hasOwn(PROVIDER_REGISTRY, providerId)) return true;
  if (Object.hasOwn(CLI_TOOL_BY_PROVIDER, providerId)) return true;
  if (isOpenAiCompatibleProviderId(providerId)) return Boolean(providers[providerId]);
  return false;
}

export function createSettingsActions(set: StoreSet, get: StoreGet): Pick<AppState, 'hydrate' | 'setTheme' | 'toggleTheme' | 'updateSettings' | 'updateProviderSettings' | 'persistApiKeyNow' | 'removeApiConnection' | 'updateCliSettings' | 'probeProviderModels' | 'refreshProviderModels' | 'recordConnectionCheck' | 'testConnection'> {
  return {
  hydrate: async () => {
    const [
      rawSettings,
      rawThreadsPayload,
      rawWorkspace,
      rawCliUsage,
      rawCliContextWindows,
      rawSchemaVersion,
      rawScheduledTasks,
    ] = await Promise.all([
      readPersistedValue<Partial<AppSettings>>(STORAGE_KEY_SETTINGS),
      readPersistedValue<PersistedThreadsPayload>(STORAGE_KEY_THREADS),
      readPersistedValue<string>(STORAGE_KEY_WORKSPACE),
      readPersistedValue<Partial<Record<CliToolKey, CliUsageSnapshot>>>(STORAGE_KEY_CLI_USAGE),
      readPersistedValue<Record<string, string>>(STORAGE_KEY_CLI_CONTEXT_WINDOWS),
      readPersistedValue<number>(SCHEMA_VERSION_KEY),
      readPersistedValue<unknown>(STORAGE_KEY_SCHEDULED_TASKS),
    ]);
    // Run the schema migrations before any persisted value is interpreted, then
    // stamp the version so older builds (which have no label) are upgraded once.
    const beforeMigration = {
      settings: rawSettings,
      threads: rawThreadsPayload,
      workspace: rawWorkspace,
      cliUsage: rawCliUsage,
      cliContextWindows: rawCliContextWindows,
      scheduledTasks: Array.isArray(rawScheduledTasks) ? normalizeScheduledTasks(rawScheduledTasks) : null,
    };
    const persistedVersion = normalizeStoredSchemaVersion(rawSchemaVersion);
    const migration = migratePersistedState(beforeMigration, persistedVersion);
    const {
      settings: savedSettings,
      threads: savedThreadsPayload,
      workspace: savedWorkspace,
      cliUsage: savedCliUsage,
      cliContextWindows: savedCliContextWindows,
    } = migration.bundle;
    if (!migration.newerThanSupported && persistedVersion !== CURRENT_SCHEMA_VERSION) {
      // Snapshot the untouched old data before the upgrade overwrites anything,
      // so a future schema change can never lose chats or settings. Provider
      // keys are blanked: they live in the OS keychain, not in this store.
      if (shouldBackUpBeforeMigration(beforeMigration, persistedVersion)) {
        const stripProviderKeys = (
          settings: Partial<AppSettings> | null,
        ): Partial<AppSettings> | null => {
          if (!settings || !settings.providers) return settings;
          const providers = Object.fromEntries(
            Object.entries(settings.providers).map(([id, cfg]) => [
              id,
              cfg ? { ...cfg, apiKey: '' } : cfg,
            ]),
          );
          return { ...settings, providers } as Partial<AppSettings>;
        };
        // Await the backup before stamping the new version: a fire-and-forget
        // write could be overtaken (or lost on quit), leaving migrated data
        // with no snapshot of the original.
        await writePersistedValue(
          PRE_MIGRATION_BACKUP_KEY,
          createPreMigrationBackup(
            { ...beforeMigration, settings: stripProviderKeys(rawSettings) },
            persistedVersion,
            __APP_VERSION__,
          ),
        );
      }
      await writePersistedValue(SCHEMA_VERSION_KEY, CURRENT_SCHEMA_VERSION);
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
    // Persisted goals are validated (a corrupt goal is dropped) and a thread
    // whose provider no longer resolves is reset to the app default instead of
    // breaking every later turn with "Unknown provider".
    const fallback = defaultThreadTarget(mergedSettings, get().cliStatuses);
    const threads = loadedThreads.map((t) => {
      const goal = normalizeThreadGoal(t.goal);
      const providerOk = providerIdIsResolvable(t.providerId, mergedSettings.providers);
      const base = {
        ...t,
        messages: t.messages.map((m) =>
          m.interrupted || m.isStreaming
            ? { ...m, isStreaming: false, interrupted: true }
            : m,
        ),
      };
      if (goal) base.goal = goal;
      else if ('goal' in base) delete (base as Partial<Thread>).goal;
      if (providerOk) return base;
      const { providerUnset: _unset, ...rest } = base;
      return {
        ...rest,
        providerId: fallback.providerId,
        model: fallback.model,
        ...(fallback.unset ? { providerUnset: true } : {}),
      };
    });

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
      scheduledTasks: normalizeScheduledTasks(rawScheduledTasks),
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
      storeMutable.mcpToolsCache = null;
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
  };
}
