import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { getRegisteredSubagents } from '../../lib/subagents';
import {
  apiFetch,
  getRuntimeInfo,
  isTauriRuntime,
  openExternalUrlSafe,
} from '../../lib/tauriBridge';
import { createId } from '../../lib/diffUtils';
import { toErrorMessage } from '../../lib/errors';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { disconnectMcpServer, testMcpServer } from '../../lib/mcpBridge';
import {
  buildBrowserMcpPresetServer,
  isBrowserMcpPresetInstalled,
  type BrowserMcpPreset,
} from '../../lib/mcpPresets';
import {
  loadSecretAccountStrict,
  mcpEnvAccount,
  mcpHeaderAccount,
  persistMcpServerEnvSecrets,
  persistMcpServerHeaderSecrets,
} from '../../lib/keychain';
import { checkForAppUpdate, type AppUpdateHandle, type UpdateInstallEvent } from '../../lib/appUpdater';
import { checkLatestRelease, describeUpdateError } from '../../lib/updateCheck';
import { isProviderUsable } from '../../lib/providerReadiness';
import {
  CLI_TOOL_LABELS,
} from '../../lib/cliStatus';
import {
  API_CONNECTION_PRESETS,
  API_PROVIDER_ORDER,
  CLI_PROVIDER_ORDER,
  CLI_TOOL_KEYS,
  createConnectionSettings,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  getApiConnectionPreset,
  getConnectionLabel,
  getConnectionPreset,
  getEffortOptions,
  isOpenAiCompatibleProviderId,
  OPENAI_COMPATIBLE_PREFIX,
  splitCustomArgs,
} from '../../providers';
import { verifyOpenAiCompatibleConnection } from '../../providers/openai';
import { useAppStore } from '../../store/useAppStore';
import { copyTextToClipboard } from '../../lib/clipboard';
import {
  buildDiagnosticsReport,
  type DiagnosticsCliRow,
  type DiagnosticsProviderRow,
} from '../../lib/diagnostics';
import { CLI_META, type CliPreview } from './cliMeta';
import type {
  ApiProviderId,
  CliToolKey,
  McpServerConfig,
  McpTransport,
  OpenAIApiStyle,
  PermissionMode,
} from '../../types';
import { providerEditSignature, type UpdateUiState } from './settingsHelpers';

export function useSettingsController({ initialTab }: { initialTab?: string } = {}) {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const settingsTab = useAppStore((s) => s.settingsTab);
  const hydrated = useAppStore((s) => s.hydrated);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const settings = useAppStore((s) => s.settings);
  const customAgents = useAppStore((s) => s.customAgents);
  const customAgentErrors = useAppStore((s) => s.customAgentErrors);
  const registeredSubagents = getRegisteredSubagents(customAgents);
  const skills = useAppStore((s) => s.skills);
  const refreshSkills = useAppStore((s) => s.refreshSkills);
  const toggleSkillDisabled = useAppStore((s) => s.toggleSkillDisabled);
  const revealWorkspaceEntry = useAppStore((s) => s.revealWorkspaceEntry);
  const [skillsReloading, setSkillsReloading] = useState(false);
  const keychainBackend = useAppStore((s) => s.keychainBackend);
  const keychainAvailable = useAppStore((s) => s.keychainAvailable);
  const apiKeyErrors = useAppStore((s) => s.apiKeyErrors);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const cliDetectError = useAppStore((s) => s.cliDetectError);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const updateProviderSettings = useAppStore((s) => s.updateProviderSettings);
  const persistApiKeyNow = useAppStore((s) => s.persistApiKeyNow);
  const removeApiConnection = useAppStore((s) => s.removeApiConnection);
  const requestConfirm = useAppStore((s) => s.requestConfirm);
  const updateCliSettings = useAppStore((s) => s.updateCliSettings);
  const setThreadModel = useAppStore((s) => s.setThreadModel);
  const probeProviderModels = useAppStore((s) => s.probeProviderModels);
  const testConnection = useAppStore((s) => s.testConnection);
  const recordConnectionCheck = useAppStore((s) => s.recordConnectionCheck);
  const connectionChecks = useAppStore((s) => s.connectionChecks) ?? {};
  const recentErrors = useAppStore((s) => s.recentErrors);
  const activeThread = useAppStore(
    (s) => s.threads.find((t) => t.id === s.activeThreadId) ?? null,
  );
  const detectClis = useAppStore((s) => s.detectClis);
  const loadCliInstallPlans = useAppStore((s) => s.loadCliInstallPlans);
  const pushToast = useAppStore((s) => s.pushToast);
  const mcpStatus = useAppStore((s) => s.mcpStatus);
  const activeThreadProviderId = useAppStore((s) => {
    const thread = s.threads.find((t) => t.id === s.activeThreadId);
    return thread && !thread.providerUnset ? thread.providerId : null;
  });

  const [selectedTab, setSelectedTab] = useState<string>(() => {
    if (initialTab) return initialTab;
    if (isTauriRuntime()) return 'clis';
    // Browser preview cannot detect or run local AI apps, so open on an AI
    // provider connection form instead of the desktop-only Local AI apps tab.
    if (settings.providers[DEFAULT_DEEPSEEK_CONNECTION_ID]) {
      return DEFAULT_DEEPSEEK_CONNECTION_ID;
    }
    return API_PROVIDER_ORDER.find((id) => settings.providers[id]) ?? 'clis';
  });
  const [newConnectionEntry, setNewConnectionEntry] = useState<'default' | 'openrouter'>('default');
  const [showKey, setShowKey] = useState<Record<string, boolean>>({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);
  const prevProvidersRef = useRef(providerEditSignature(settings.providers));
  const prevHydratedRef = useRef(hydrated);
  const [updateState, setUpdateState] = useState<UpdateUiState>({ kind: 'idle' });
  const appUpdateRef = useRef<AppUpdateHandle | null>(null);
  const recentTestFetchRef = useRef<{ providerId: string; at: number } | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [modelFilter, setModelFilter] = useState('');
  const [modelFreeOnly, setModelFreeOnly] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const [customModelsText, setCustomModelsText] = useState('');
  const selectTab = useCallback((tab: string) => {
    setSelectedTab(tab);
    setModelFilter('');
    setModelFreeOnly(false);
    setShowAllModels(false);
  }, []);
  // Deep link: callers (the composer's "Set up in Settings" banner, send/retry
  // redirects) can request a specific provider or special tab. Applied whenever
  // the dialog opens with a requested tab, so the user lands on the connection
  // that actually needs attention instead of the default landing tab.
  useEffect(() => {
    if (!isOpen || !settingsTab) return;
    // Only honour known targets (a connection may have been removed since the
    // deep link was queued); an unknown tab would render an empty pane.
    const providers = useAppStore.getState().settings.providers;
    const valid =
      settingsTab === 'clis' ||
      settingsTab === 'mcp' ||
      settingsTab === 'general' ||
      settingsTab === '__new__' ||
      settingsTab === 'automation' ||
      settingsTab === 'github' ||
      API_PROVIDER_ORDER.includes(settingsTab as (typeof API_PROVIDER_ORDER)[number]) ||
      Boolean(providers[settingsTab as ApiProviderId]);
    if (valid) selectTab(settingsTab);
  }, [isOpen, settingsTab, selectTab]);
  const [effortLevelsText, setEffortLevelsText] = useState('');
  const [cliPreviews, setCliPreviews] = useState<Partial<Record<CliToolKey, CliPreview>>>({});
  const [runtimeInfo, setRuntimeInfo] = useState<{
    os: string;
    arch: string;
    version: string;
    cliWrappersSupported: boolean;
    mcpSupported: boolean;
  } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeSettings = useCallback(() => {
    const state = useAppStore.getState();
    if (state.pendingApproval || state.pendingConfirm) return;
    setSettingsOpen(false);
  }, [setSettingsOpen]);
  useDialogA11y(dialogRef, closeSettings, isOpen);
  // Settings persist on every keystroke; flash a short "Saved" confirmation so
  // the user knows the edit was written instead of guessing.
  useEffect(() => {
    const wasHydrated = prevHydratedRef.current;
    prevHydratedRef.current = hydrated;
    // Hydration replaces the provider map with what was on disk; that is not a
    // user edit, so never flash "Saved" just because the modal opened early.
    if (!hydrated || !wasHydrated) {
      prevProvidersRef.current = providerEditSignature(settings.providers);
      return;
    }
    const signature = providerEditSignature(settings.providers);
    if (prevProvidersRef.current === signature) return;
    prevProvidersRef.current = signature;
    setSavedFlash(true);
    const timer = window.setTimeout(() => setSavedFlash(false), 1500);
    return () => window.clearTimeout(timer);
  }, [settings.providers, hydrated]);

  const [newPresetKey, setNewPresetKey] = useState('deepseek');
  const [newConnName, setNewConnName] = useState('');
  const [newConnBaseUrl, setNewConnBaseUrl] = useState(
    getApiConnectionPreset('deepseek')?.baseUrl ?? '',
  );
  const [newConnModel, setNewConnModel] = useState(
    getApiConnectionPreset('deepseek')?.model ?? '',
  );
  const [newConnStyle, setNewConnStyle] = useState<OpenAIApiStyle>(
    getApiConnectionPreset('deepseek')?.apiStyle ?? 'chat_completions',
  );
  const [newConnKey, setNewConnKey] = useState('');
  const [newConnTest, setNewConnTest] = useState<{ state: 'testing' | 'ok' | 'error'; detail?: string; latencyMs?: number } | null>(null);

  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpHeadersText, setMcpHeadersText] = useState('');
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [mcpUnloadedKeys, setMcpUnloadedKeys] = useState<string[]>([]);
  const [mcpUnloadedHeaderKeys, setMcpUnloadedHeaderKeys] = useState<string[]>([]);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [mcpResults, setMcpResults] = useState<
    Record<string, { toolNames: string[]; error?: string }>
  >({});

  // biome-ignore lint/correctness/useExhaustiveDependencies: selectedTab intentionally resets discovered models when switching tabs
  useEffect(() => {
    setDiscoveredModels([]);
  }, [selectedTab]);

  useEffect(() => {
    if (!isOpen) return;
    const cfg = settings.providers[selectedTab as ApiProviderId];
    setCustomModelsText((cfg?.customModels ?? []).join(', '));
    setEffortLevelsText((cfg?.effortLevels ?? []).join(', '));
  }, [isOpen, selectedTab, settings.providers]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void getRuntimeInfo()
      .then((info) => {
        if (!cancelled) setRuntimeInfo(info);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  // Which CLIs can be installed with one click depends on npm, which may have
  // been installed since the last time Settings was open.
  useEffect(() => {
    if (!isOpen || !isTauriRuntime()) return;
    void loadCliInstallPlans();
  }, [isOpen, loadCliInstallPlans]);

  useEffect(() => {
    if (!isOpen || !isTauriRuntime()) return;
    let cancelled = false;
    void (async () => {
      const next: Partial<Record<CliToolKey, CliPreview>> = {};
      for (const key of CLI_TOOL_KEYS) {
        try {
          const variants = await invoke<CliPreview[]>('preview_cli_invocations', {
            provider: key,
            permissionMode: settings.permissionMode,
            customPath: settings.cliProviders[key]?.binaryPath?.trim() || null,
            argsOverride: splitCustomArgs(settings.cliProviders[key]?.customArgs) ?? null,
          });
          if (variants.length > 0) next[key] = variants[0];
        } catch {
          // Preview is best-effort; fall back to the static description.
        }
      }
      if (!cancelled) setCliPreviews(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, settings.permissionMode, settings.cliProviders]);

  useEffect(() => {
    return () => {
      const pending = appUpdateRef.current;
      appUpdateRef.current = null;
      if (pending) void pending.close().catch(() => undefined);
    };
  }, []);

  // Diagnostics report is built only while its tab is open: no keys ever enter
  // it (providers pass a `configured` boolean), and free text is redacted by
  // buildDiagnosticsReport before it reaches the clipboard.
  const diagnosticsReport = useMemo(() => {
    if (!isOpen || selectedTab !== 'diagnostics') return '';
    const providers: DiagnosticsProviderRow[] = [];
    const apiIds: string[] = [...API_PROVIDER_ORDER];
    for (const id of Object.keys(settings.providers)) {
      if (!apiIds.includes(id)) apiIds.push(id);
    }
    for (const id of apiIds) {
      const providerId = id as ApiProviderId;
      const cfg = settings.providers[providerId];
      providers.push({
        id,
        label: getConnectionLabel(providerId, settings.providers),
        kind: 'api',
        configured: Boolean(cfg?.apiKey?.trim()),
        check: connectionChecks[providerId] ?? null,
        model: cfg?.customModel?.trim() || null,
      });
    }
    const clis: DiagnosticsCliRow[] = cliStatuses.map((status) => ({
      label: CLI_TOOL_LABELS[status.provider] ?? status.provider,
      installed: status.installed,
      auth: status.auth ?? 'unknown',
      version: status.version,
      pending: status.checkedAt === 0,
    }));
    return buildDiagnosticsReport({
      appVersion: runtimeInfo?.version ?? __APP_VERSION__,
      runtime: {
        desktop: isTauriRuntime(),
        os: runtimeInfo?.os ?? null,
        arch: runtimeInfo?.arch ?? null,
        runtimeVersion: runtimeInfo?.version ?? null,
        mcpSupported: runtimeInfo?.mcpSupported ?? null,
      },
      keychain: {
        available: keychainAvailable,
        backend: isTauriRuntime() ? keychainBackend : null,
      },
      workspacePath,
      providers,
      clis,
      cliDetectionError: cliDetectError,
      activeModel:
        activeThread && !activeThread.providerUnset
          ? { provider: activeThread.providerId, model: activeThread.model }
          : null,
      recentErrors,
    });
  }, [
    isOpen,
    selectedTab,
    settings.providers,
    connectionChecks,
    cliStatuses,
    cliDetectError,
    runtimeInfo,
    keychainBackend,
    keychainAvailable,
    workspacePath,
    activeThread,
    recentErrors,
  ]);

  const copyDiagnostics = useCallback(async () => {
    const ok = await copyTextToClipboard(diagnosticsReport);
    if (!ok) {
      pushToast('error', 'Could not copy diagnostics — select the report text and copy it manually.');
      return;
    }
    setDiagnosticsCopied(true);
    window.setTimeout(() => setDiagnosticsCopied(false), 1600);
  }, [diagnosticsReport, pushToast]);


  const isApiTab =
    selectedTab !== 'clis' &&
    selectedTab !== 'mcp' &&
    selectedTab !== 'general' &&
    selectedTab !== '__new__' &&
    selectedTab !== 'diagnostics' &&
    selectedTab !== 'automation' &&
    selectedTab !== 'github';
  const activeProviderId = isApiTab ? (selectedTab as ApiProviderId) : null;
  // True once at least one local CLI or API connection can actually run a turn;
  // until then the content pane shows a short "pick one way to start" primer.
  const hasUsableModel =
    CLI_PROVIDER_ORDER.some((id) => isProviderUsable(id, settings, cliStatuses)) ||
    (Object.keys(settings.providers) as ApiProviderId[]).some((id) =>
      isProviderUsable(id, settings, cliStatuses),
    );
  // The primer is the chooser on the landing tab; once the user is looking at a
  // concrete provider form the form itself is the next step, so the primer must
  // not sit above the API key field again.
  const showStartHere = !hasUsableModel && selectedTab === 'clis';
  const activeProviderCfg = activeProviderId
    ? settings.providers[activeProviderId] ?? null
    : null;
  const activeIsConnection =
    activeProviderId !== null &&
    (isOpenAiCompatibleProviderId(activeProviderId) ||
      activeProviderId === 'custom');
  const activePreset = activeProviderId
    ? getConnectionPreset(activeProviderId, activeProviderCfg ?? undefined)
    : undefined;
  const dynamicConnectionIds = Object.keys(settings.providers).filter(
    (id): id is ApiProviderId =>
      isOpenAiCompatibleProviderId(id) && Boolean(settings.providers[id]),
  );
  const legacyCustomIds: ApiProviderId[] = settings.providers.custom
    ? ['custom']
    : [];
  const apiTabIds: ApiProviderId[] = [
    ...API_PROVIDER_ORDER,
    ...dynamicConnectionIds,
    ...legacyCustomIds,
  ];
  const activeDiscoveredModels = activeProviderId
    ? [
        ...new Set([
          ...discoveredModels,
          ...(settings.providers[activeProviderId]?.models ?? []),
        ]),
      ]
    : [];
  // Levels the provider would offer with no override, so the empty input can
  // show exactly what "provider defaults" means for this connection.
  const effortDefaults = (() => {
    if (!activeProviderId) return [];
    const cfg = settings.providers[activeProviderId];
    if (!cfg) return [];
    return getEffortOptions(
      activeProviderId,
      cfg?.customModel ?? '',
      {
        ...settings,
        providers: {
          ...settings.providers,
          [activeProviderId]: { ...cfg, effortLevels: [] },
        },
      },
      cliStatuses,
    );
  })();
  const globalEffortOptions = (() => {
    const levels = new Set<string>();
    for (const providerId of [...CLI_PROVIDER_ORDER, ...apiTabIds]) {
      for (const level of getEffortOptions(providerId, '', settings, cliStatuses)) {
        levels.add(level);
      }
    }
    if (settings.reasoningEffort) levels.add(settings.reasoningEffort);
    return [...levels];
  })();

  const parseEnvText = (raw: string): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (key) env[key] = value;
    }
    return env;
  };

  const parseHeadersText = (raw: string): Record<string, string> => {
    const headers: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const colon = trimmed.indexOf(':');
      if (colon <= 0) continue;
      const key = trimmed.slice(0, colon).trim();
      const value = trimmed.slice(colon + 1).trim();
      if (key) headers[key] = value;
    }
    return headers;
  };

  const resetMcpForm = () => {
    setEditingMcpId(null);
    setMcpUnloadedKeys([]);
    setMcpUnloadedHeaderKeys([]);
    setMcpName('');
    setMcpTransport('stdio');
    setMcpCommand('');
    setMcpArgs('');
    setMcpEnvText('');
    setMcpUrl('');
    setMcpHeadersText('');
  };

  const handleAddMcpServer = async () => {
    if (!isTauriRuntime()) {
      pushToast('info', 'MCP servers are managed in the NexusAgent desktop app.');
      return;
    }
    const name = mcpName.trim();
    const isRemote = mcpTransport === 'http' || mcpTransport === 'sse';
    const command = mcpCommand.trim();
    const url = mcpUrl.trim();
    if (!name || (isRemote ? !url : !command)) {
      pushToast(
        'error',
        isRemote
          ? 'MCP server name and URL are both required.'
          : 'MCP server name and command are both required.',
      );
      return;
    }
    const existing = editingMcpId
      ? settings.mcpServers.find((s) => s.id === editingMcpId)
      : undefined;
    const draft: McpServerConfig = {
      id: existing?.id ?? createId('mcp'),
      name,
      transport: mcpTransport,
      command: isRemote ? '' : command,
      args: isRemote ? [] : (splitCustomArgs(mcpArgs) ?? []),
      ...(isRemote ? { url, headers: parseHeadersText(mcpHeadersText) } : {}),
      ...(!isRemote ? { env: parseEnvText(mcpEnvText) } : {}),
      enabled: existing?.enabled ?? true,
    };
    try {
      const persistedEnv = await persistMcpServerEnvSecrets(
        {
          ...draft,
          env: isRemote ? undefined : draft.env,
          envKeys: existing?.envKeys,
        },
        existing?.env,
        {
          // Keys whose stored secret could not be read while editing are preserved
          // when their line is left empty instead of being silently deleted.
          preserveEmptyKeys: isRemote ? undefined : existing ? mcpUnloadedKeys : undefined,
        },
      );
      const persistedHeaders = await persistMcpServerHeaderSecrets(
        {
          ...draft,
          headers: isRemote ? draft.headers : undefined,
          headerKeys: existing?.headerKeys,
        },
        existing?.headers,
        {
          preserveEmptyKeys:
            isRemote && existing ? mcpUnloadedHeaderKeys : undefined,
        },
      );
      const mergedServer: McpServerConfig = {
        ...draft,
        ...persistedEnv,
        ...persistedHeaders,
      };
      void disconnectMcpServer(draft.id);
      setMcpResults((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      if (existing) {
        updateSettings({
          mcpServers: settings.mcpServers.map((s) =>
            s.id === existing.id ? mergedServer : s,
          ),
        });
      } else {
        updateSettings({ mcpServers: [...settings.mcpServers, mergedServer] });
      }
      resetMcpForm();
      const secretCount =
        (persistedEnv.envKeys?.length ?? 0) + (persistedHeaders.headerKeys?.length ?? 0);
      const secretNote =
        secretCount > 0 ? ` Secrets saved in OS keychain (${secretCount}).` : '';
      pushToast(
        existing ? 'success' : 'info',
        existing
          ? `Updated MCP server "${name}".${secretNote}`
          : `Added MCP server "${name}".${secretNote}`,
      );
    } catch (err) {
      pushToast('error', toErrorMessage(err, 'Failed to save MCP secrets.'));
    }
  };

  const handleAddBrowserMcpPreset = (preset: BrowserMcpPreset) => {
    if (!isTauriRuntime()) {
      pushToast('info', 'MCP servers are managed in the NexusAgent desktop app.');
      return;
    }
    if (isBrowserMcpPresetInstalled(settings.mcpServers, preset)) return;
    const server = buildBrowserMcpPresetServer(preset, createId('mcp'));
    updateSettings({ mcpServers: [...settings.mcpServers, server] });
    pushToast(
      'info',
      `Added ${preset.name} MCP server. Click “Test & List Tools” to start it.`,
    );
  };

  const handleStartEditMcp = async (serverId: string) => {
    const server = settings.mcpServers.find((s) => s.id === serverId);
    if (!server) return;
    setEditingMcpId(server.id);
    setMcpName(server.name);
    setMcpTransport(
      server.transport === 'http' || server.transport === 'sse'
        ? server.transport
        : 'stdio',
    );
    setMcpCommand(server.command);
    setMcpArgs(server.args.join(' '));
    setMcpUrl(server.url ?? '');
    const env: Record<string, string> = { ...(server.env ?? {}) };
    const unloaded: string[] = [];
    for (const key of server.envKeys ?? []) {
      if (env[key] !== undefined && env[key] !== '') continue;
      try {
        const value = await loadSecretAccountStrict(mcpEnvAccount(server.id, key));
        if (value !== null) env[key] = value;
        else unloaded.push(key);
      } catch {
        // Keychain locked/denied: keep the stored secret intact rather than wiping it.
        unloaded.push(key);
      }
    }
    const keys = [...new Set([...Object.keys(env), ...unloaded])];
    setMcpUnloadedKeys(unloaded);
    setMcpEnvText(keys.map((k) => `${k}=${env[k] ?? ''}`).join('\n'));

    const headers: Record<string, string> = { ...(server.headers ?? {}) };
    const unloadedHeaders: string[] = [];
    for (const key of server.headerKeys ?? []) {
      if (headers[key] !== undefined && headers[key] !== '') continue;
      try {
        const value = await loadSecretAccountStrict(mcpHeaderAccount(server.id, key));
        if (value !== null) headers[key] = value;
        else unloadedHeaders.push(key);
      } catch {
        unloadedHeaders.push(key);
      }
    }
    const headerKeys = [...new Set([...Object.keys(headers), ...unloadedHeaders])];
    setMcpUnloadedHeaderKeys(unloadedHeaders);
    setMcpHeadersText(headerKeys.map((k) => `${k}: ${headers[k] ?? ''}`).join('\n'));

    const unloadedCount = unloaded.length + unloadedHeaders.length;
    if (unloadedCount > 0) {
      pushToast(
        'info',
        `Could not read ${unloadedCount} stored secret(s) from the OS keychain; leaving those lines empty preserves them.`,
      );
    }
  };

  const handleCheckUpdates = async () => {
    if (
      updateState.kind === 'checking' ||
      updateState.kind === 'downloading' ||
      updateState.kind === 'installing' ||
      updateState.kind === 'restarting'
    ) {
      return;
    }
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    if (!online) {
      setUpdateState({
        kind: 'error',
        phase: 'check',
        message: describeUpdateError(new Error('offline'), 'check', false),
      });
      return;
    }
    setUpdateState({ kind: 'checking' });
    try {
      if (isTauriRuntime()) {
        const previous = appUpdateRef.current;
        appUpdateRef.current = null;
        if (previous) void previous.close().catch(() => undefined);
        const handle = await checkForAppUpdate();
        if (handle) {
          appUpdateRef.current = handle;
          setUpdateState({
            kind: 'available',
            version: handle.info.version,
            notes: handle.info.body,
          });
          pushToast('success', `Version ${handle.info.version} is available.`);
        } else {
          setUpdateState({ kind: 'up-to-date' });
          pushToast('success', `You are up to date (v${__APP_VERSION__}).`);
        }
        return;
      }
      const info = await checkLatestRelease(apiFetch);
      if (info.hasUpdate) {
        setUpdateState({ kind: 'available', version: info.version, url: info.url });
        pushToast('success', `Version ${info.version} is available!`);
      } else {
        setUpdateState({ kind: 'up-to-date' });
        pushToast('success', `You are up to date (v${__APP_VERSION__}).`);
      }
    } catch (err) {
      const message = describeUpdateError(err, 'check', online);
      setUpdateState({ kind: 'error', phase: 'check', message });
      pushToast('error', message);
    }
  };

  const handleInstallUpdate = async () => {
    const handle = appUpdateRef.current;
    if (!handle || updateState.kind !== 'available') return;
    const version = handle.info.version;
    setUpdateState({ kind: 'downloading', version, percent: 0 });
    try {
      await handle.downloadAndInstall((event: UpdateInstallEvent) => {
        if (event.stage === 'downloading') {
          setUpdateState({ kind: 'downloading', version, percent: event.percent });
        } else if (event.stage === 'installing') {
          setUpdateState({ kind: 'installing', version });
        } else {
          setUpdateState({ kind: 'restarting', version });
        }
      });
    } catch (err) {
      if (appUpdateRef.current) {
        void appUpdateRef.current.close().catch(() => undefined);
      }
      appUpdateRef.current = null;
      const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      const message = describeUpdateError(err, 'install', online);
      setUpdateState({ kind: 'error', phase: 'install', message });
      pushToast('error', message);
    }
  };

  const handleOpenReleasePage = async (url: string) => {
    try {
      await openExternalUrlSafe(url);
    } catch {
      pushToast('info', `Download at ${url}`);
    }
  };

  const handleTestMcpServer = async (serverId: string) => {
    const server = settings.mcpServers.find((s) => s.id === serverId);
    if (!server) return;
    setTestingMcpId(serverId);
    try {
      const tools = await testMcpServer(server, workspacePath);
      setMcpResults((prev) => ({
        ...prev,
        [serverId]: { toolNames: tools.map((t) => t.name) },
      }));
      pushToast('success', `${server.name}: ${tools.length} MCP tool(s) discovered.`);
    } catch (err) {
      setMcpResults((prev) => ({
        ...prev,
        [serverId]: {
          toolNames: [],
          error: toErrorMessage(err, 'MCP connection failed.'),
        },
      }));
    } finally {
      setTestingMcpId(null);
    }
  };

  const handleBrowseBinary = async (key: CliToolKey) => {
    if (!isTauriRuntime()) {
      pushToast('info', 'File picker requires the Tauri desktop app.');
      return;
    }
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: `Select ${CLI_META[key].title} Executable`,
      });
      if (typeof picked === 'string') {
        updateCliSettings(key, { binaryPath: picked });
        await detectClis();
      }
    } catch (err) {
      pushToast(
        'error',
        toErrorMessage(err, 'Unable to pick executable path.'),
      );
    }
  };

  const handleFetchModels = async (providerId: ApiProviderId) => {
    const cfg = settings.providers[providerId];
    if (!cfg) {
      setModelsError('Configure this connection before fetching models.');
      return;
    }
    const preset = getConnectionPreset(providerId, cfg);
    const baseUrl = cfg.baseUrl.trim() || preset?.baseUrl || '';
    if (!baseUrl) {
      setModelsError('Enter a base URL before fetching models.');
      return;
    }
    // Test connection already refreshed the catalog moments ago — reuse it
    // instead of firing a duplicate /models request and toast.
    if (
      recentTestFetchRef.current?.providerId === providerId &&
      Date.now() - recentTestFetchRef.current.at < 10_000 &&
      (cfg.models?.length ?? 0) > 0
    ) {
      setDiscoveredModels(cfg.models ?? []);
      pushToast(
        'info',
        `Models were refreshed a moment ago (${cfg.models?.length ?? 0}).`,
      );
      return;
    }
    setLoadingModels(true);
    setModelsError(null);
    try {
      const result = await probeProviderModels(providerId);
      if (result.ok) {
        setDiscoveredModels(result.ids);
        pushToast(
          'success',
          `Found ${result.ids.length} model${result.ids.length === 1 ? '' : 's'} from the provider.`,
        );
      } else {
        setModelsError(result.error ?? 'Could not fetch models from the provider.');
      }
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTestConnection = async (providerId: ApiProviderId) => {
    setTestingConnection(true);
    setModelsError(null);
    try {
      const check = await testConnection(providerId);
      if (check.state === 'ok') {
        recentTestFetchRef.current = { providerId, at: Date.now() };
        pushToast(
          'success',
          `Connection works — ${check.modelCount ?? 0} model${check.modelCount === 1 ? '' : 's'} in ${check.latencyMs ?? 0} ms.`,
        );
      } else {
        pushToast('error', check.detail ?? 'Connection failed.');
      }
    } finally {
      setTestingConnection(false);
    }
  };

  const handlePermissionModeSelect = async (mode: PermissionMode) => {
    if (mode === 'full_auto' && settings.permissionMode !== 'full_auto') {
      const ok = await requestConfirm({
        title: 'Make Full auto the default?',
        message:
          'Full auto runs file edits and shell commands without asking for approval in every thread that uses the default mode. Secret/credential files still require explicit consent. Only use it in projects you trust.',
        confirmLabel: 'Enable Full auto',
        danger: true,
      });
      if (!ok) return;
    }
    updateSettings({ permissionMode: mode });
  };

  const applyModelToActiveThread = (
    providerId: ApiProviderId,
    model: string,
    apiStyle?: OpenAIApiStyle,
  ) => {
    if (activeThreadProviderId !== providerId) return;
    const style =
      apiStyle ??
      (providerId === 'openai' ||
      providerId === 'custom' ||
      isOpenAiCompatibleProviderId(providerId)
        ? settings.providers[providerId]?.openAiApiStyle
        : undefined);
    setThreadModel(providerId, model, style);
  };

  const handleOpenNewConnection = (presetKey = 'deepseek') => {
    const preset =
      getApiConnectionPreset(presetKey) ?? getApiConnectionPreset('deepseek');
    setNewConnectionEntry(preset?.key === 'openrouter' ? 'openrouter' : 'default');
    setNewPresetKey(preset?.key ?? 'deepseek');
    setNewConnName(preset?.name ?? '');
    setNewConnBaseUrl(preset?.baseUrl ?? '');
    setNewConnModel(preset?.model ?? '');
    setNewConnStyle(preset?.apiStyle ?? 'chat_completions');
    setNewConnKey('');
    setNewConnTest(null);
    setDiscoveredModels([]);
    selectTab('__new__');
  };

  const handleNewPresetChange = (presetKey: string) => {
    const preset = getApiConnectionPreset(presetKey);
    if (!preset) return;
    const previousName = getApiConnectionPreset(newPresetKey)?.name;
    setNewConnName((current) =>
      !current.trim() || current.trim() === previousName ? preset.name : current,
    );
    setNewPresetKey(presetKey);
    setNewConnBaseUrl(preset.baseUrl);
    setNewConnModel(preset.model);
    setNewConnStyle(preset.apiStyle);
    setNewConnTest(null);
  };

  const handleTestNewConnection = async () => {
    const preset = getApiConnectionPreset(newPresetKey);
    const baseUrl = newConnBaseUrl.trim() || preset?.baseUrl || '';
    const model = newConnModel.trim() || preset?.model || '';
    if (!baseUrl) {
      setNewConnTest({ state: 'error', detail: 'Base URL is required.' });
      return;
    }
    if (preset?.requiresKey && !newConnKey.trim()) {
      setNewConnTest({ state: 'error', detail: 'Enter an API key first.' });
      return;
    }
    setNewConnTest({ state: 'testing' });
    const startedAt = Date.now();
    try {
      const res = await verifyOpenAiCompatibleConnection(baseUrl, newConnKey.trim(), model);
      const latencyMs = Date.now() - startedAt;
      setNewConnTest(
        res.ok
          ? { state: 'ok', detail: res.detail ?? 'Key accepted.', latencyMs }
          : { state: 'error', detail: res.detail ?? 'Connection failed.', latencyMs },
      );
    } catch (err) {
      setNewConnTest({
        state: 'error',
        detail: toErrorMessage(err, 'Could not reach the provider.'),
        latencyMs: Date.now() - startedAt,
      });
    }
  };

  const handleCreateConnection = async () => {
    const preset =
      getApiConnectionPreset(newPresetKey) ??
      API_CONNECTION_PRESETS[API_CONNECTION_PRESETS.length - 1];
    const baseUrl = newConnBaseUrl.trim() || preset.baseUrl;
    const model = newConnModel.trim() || preset.model;
    const name = newConnName.trim() || preset.name;
    if (!baseUrl) {
      pushToast('error', 'Base URL is required for a new API connection.');
      return;
    }
    const id = `${OPENAI_COMPATIBLE_PREFIX}${createId('connection')}` as ApiProviderId;
    const draft = createConnectionSettings(preset, name);
    const apiKey = newConnKey.trim();
    updateProviderSettings(id, {
      ...draft,
      apiKey,
      baseUrl,
      customModel: model,
      openAiApiStyle: newConnStyle,
    });
    selectTab(id);
    setDiscoveredModels([]);
    if (apiKey) {
      const saved = await persistApiKeyNow(id, apiKey);
      if (!saved.ok) {
        pushToast(
          'error',
          `Connection "${name}" was added, but its API key could not be saved to the OS keychain: ${saved.error ?? 'unknown error'}`,
        );
        return;
      }
    }
    // Carry a passing "Test connection" from the add form onto the saved
    // connection so it opens as Verified rather than "not verified yet".
    if (newConnTest?.state === 'ok') {
      recordConnectionCheck(id, {
        state: 'ok',
        checkedAt: Date.now(),
        detail: newConnTest.detail,
        latencyMs: newConnTest.latencyMs,
      });
    }
    pushToast('success', `Added API connection "${name}".`);
    // A connection that just verified should be usable immediately: load its
    // catalog now instead of leaving the picker empty until the user finds
    // "Fetch Models". probeProviderModels reads fresh store state, so the
    // connection created above is already visible to it.
    try {
      const result = await probeProviderModels(id);
      if (result.ok) {
        setDiscoveredModels(result.ids);
        if (newConnTest?.state === 'ok') {
          recordConnectionCheck(id, {
            state: 'ok',
            checkedAt: Date.now(),
            detail: newConnTest.detail,
            latencyMs: newConnTest.latencyMs,
            modelCount: result.ids.length,
          });
        }
      }
    } catch {
      // Catalog fetch is best-effort; the user can still press "Fetch Models".
    }
  };

  const handleApplyPreset = (providerId: ApiProviderId, presetKey: string) => {
    const preset = getApiConnectionPreset(presetKey);
    if (!preset) return;
    const currentCfg = settings.providers[providerId];
    const currentName = currentCfg?.name?.trim() ?? '';
    const previousPreset = currentCfg
      ? getConnectionPreset(providerId, currentCfg)
      : undefined;
    // Rename the connection when its name is empty or still the previous
    // preset's default name, so switching DeepSeek → OpenRouter does not leave
    // the connection labelled "DeepSeek". Custom user names are kept.
    const shouldRename =
      providerId === 'custom' || !currentName || currentName === previousPreset?.name;
    updateProviderSettings(providerId, {
      baseUrl: preset.baseUrl,
      customModel: preset.model,
      openAiApiStyle: preset.apiStyle,
      preset: preset.key,
      ...(shouldRename ? { name: preset.name } : {}),
    });
    // Changing the connection preset must not silently change the active
    // thread's model/style; the user picks a model explicitly in the composer
    // or in the Default Model field.
  };

  const handleDeleteConnection = async (providerId: ApiProviderId) => {
    const label = getConnectionLabel(providerId, settings.providers);
    const ok = await requestConfirm({
      title: 'Remove API connection?',
      message: `Remove API connection "${label}"? Its stored API key will be deleted from the OS keychain.`,
      confirmLabel: 'Remove connection',
      danger: true,
    });
    if (!ok) return;
    await removeApiConnection(providerId);
    if (selectedTab === providerId) {
      selectTab(DEFAULT_DEEPSEEK_CONNECTION_ID);
    }
  };


  return {
    isOpen,
    settingsTab,
    hydrated,
    setSettingsOpen,
    setHelpOpen,
    settings,
    customAgents,
    customAgentErrors,
    registeredSubagents,
    skills,
    refreshSkills,
    toggleSkillDisabled,
    revealWorkspaceEntry,
    skillsReloading,
    setSkillsReloading,
    keychainBackend,
    keychainAvailable,
    apiKeyErrors,
    workspacePath,
    cliStatuses,
    updateSettings,
    updateProviderSettings,
    persistApiKeyNow,
    removeApiConnection,
    requestConfirm,
    updateCliSettings,
    setThreadModel,
    probeProviderModels,
    testConnection,
    recordConnectionCheck,
    connectionChecks,
    recentErrors,
    activeThread,
    detectClis,
    loadCliInstallPlans,
    pushToast,
    mcpStatus,
    activeThreadProviderId,
    selectedTab,
    setSelectedTab,
    newConnectionEntry,
    setNewConnectionEntry,
    showKey,
    setShowKey,
    loadingModels,
    setLoadingModels,
    modelsError,
    setModelsError,
    testingConnection,
    setTestingConnection,
    savedFlash,
    setSavedFlash,
    diagnosticsCopied,
    setDiagnosticsCopied,
    prevProvidersRef,
    prevHydratedRef,
    updateState,
    setUpdateState,
    appUpdateRef,
    recentTestFetchRef,
    discoveredModels,
    setDiscoveredModels,
    modelFilter,
    setModelFilter,
    modelFreeOnly,
    setModelFreeOnly,
    showAllModels,
    setShowAllModels,
    customModelsText,
    setCustomModelsText,
    selectTab,
    effortLevelsText,
    setEffortLevelsText,
    cliPreviews,
    setCliPreviews,
    runtimeInfo,
    setRuntimeInfo,
    dialogRef,
    closeSettings,
    newPresetKey,
    setNewPresetKey,
    newConnName,
    setNewConnName,
    newConnBaseUrl,
    setNewConnBaseUrl,
    newConnModel,
    setNewConnModel,
    newConnStyle,
    setNewConnStyle,
    newConnKey,
    setNewConnKey,
    newConnTest,
    setNewConnTest,
    mcpName,
    setMcpName,
    mcpTransport,
    setMcpTransport,
    mcpCommand,
    setMcpCommand,
    mcpArgs,
    setMcpArgs,
    mcpEnvText,
    setMcpEnvText,
    mcpUrl,
    setMcpUrl,
    mcpHeadersText,
    setMcpHeadersText,
    editingMcpId,
    setEditingMcpId,
    mcpUnloadedKeys,
    setMcpUnloadedKeys,
    mcpUnloadedHeaderKeys,
    setMcpUnloadedHeaderKeys,
    testingMcpId,
    setTestingMcpId,
    mcpResults,
    setMcpResults,
    diagnosticsReport,
    copyDiagnostics,
    isApiTab,
    activeProviderId,
    hasUsableModel,
    showStartHere,
    activeProviderCfg,
    activeIsConnection,
    activePreset,
    dynamicConnectionIds,
    legacyCustomIds,
    apiTabIds,
    activeDiscoveredModels,
    effortDefaults,
    globalEffortOptions,
    parseEnvText,
    parseHeadersText,
    resetMcpForm,
    handleAddMcpServer,
    handleAddBrowserMcpPreset,
    handleStartEditMcp,
    handleCheckUpdates,
    handleInstallUpdate,
    handleOpenReleasePage,
    handleTestMcpServer,
    handleBrowseBinary,
    handleFetchModels,
    handleTestConnection,
    handlePermissionModeSelect,
    applyModelToActiveThread,
    handleOpenNewConnection,
    handleNewPresetChange,
    handleTestNewConnection,
    handleCreateConnection,
    handleApplyPreset,
    handleDeleteConnection,
  };
}

export type SettingsController = ReturnType<typeof useSettingsController>;
