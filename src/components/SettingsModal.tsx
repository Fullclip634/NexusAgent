import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { open as openExternalUrl } from '@tauri-apps/plugin-shell';
import {
  Blocks,
  Eye,
  EyeOff,
  FolderOpen,
  LogIn,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { isTauriRuntime } from '../lib/tauriBridge';
import { createId } from '../lib/diffUtils';
import { disconnectMcpServer, testMcpServer } from '../lib/mcpBridge';
import {
  persistApiKey,
  persistMcpServerEnvSecrets,
} from '../lib/keychain';
import { apiFetch } from '../lib/tauriBridge';
import { checkLatestRelease, type UpdateCheckResult } from '../lib/updateCheck';
import { PERMISSION_MODE_LABELS } from '../lib/permissions';
import {
  API_CONNECTION_PRESETS,
  API_PROVIDER_ORDER,
  CLI_TOOL_KEYS,
  createConnectionSettings,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  getApiConnectionPreset,
  getConnectionLabel,
  getConnectionPreset,
  getProvider,
  isConnectionConfigured,
  isOpenAiCompatibleProviderId,
  OPENAI_COMPATIBLE_PREFIX,
  splitCustomArgs,
} from '../providers';
import { useAppStore } from '../store/useAppStore';
import type {
  ApiProviderId,
  CliToolKey,
  OpenAIApiStyle,
} from '../types';

const CLI_META: Record<
  CliToolKey,
  { title: string; defaultCmd: string; argsHint: string }
> = {
  claude: {
    title: 'Claude Code CLI',
    defaultCmd: 'claude -p --output-format stream-json --verbose --include-partial-messages --permission-mode <mode> (prompt via stdin)',
    argsHint: '-p --output-format stream-json --verbose (omit {{prompt}} for safe stdin; permission flags are still enforced)',
  },
  codex: {
    title: 'OpenAI Codex CLI',
    defaultCmd: 'codex exec --json -s <sandbox> -a <approval> --skip-git-repo-check - (prompt via stdin)',
    argsHint: 'exec --json -s workspace-write - (omit {{prompt}} for safe stdin; -s/-a are managed from permission mode)',
  },
  antigravity: {
    title: 'Google Antigravity CLI (agy)',
    defaultCmd: 'agy --input-format stream-json --output-format stream-json --mode <mode> (prompt via stdin NDJSON)',
    argsHint: '--input-format stream-json --output-format stream-json (omit {{prompt}} for safe stdin)',
  },
  opencode: {
    title: 'OpenCode CLI',
    defaultCmd: 'opencode run --format json --auto <prompt> (prompt arg or stdin)',
    argsHint: 'run --format json (omit {{prompt}} for safe stdin; -m provider/model optional)',
  },
  copilot: {
    title: 'GitHub Copilot CLI',
    defaultCmd: 'copilot -p "<prompt>" --output-format json -s <permission flags>',
    argsHint: '-p "{{prompt}}" --output-format json -s',
  },
  codebuddy: {
    title: 'CodeBuddy / WorkBuddy CLI',
    defaultCmd: 'codebuddy -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose <permission flags> (prompt via stdin NDJSON)',
    argsHint: '-p --output-format stream-json (omit {{prompt}} for stdin; binary aliases codebuddy / cbc)',
  },
  cline: {
    title: 'Cline CLI',
    defaultCmd: 'cline --json --auto-approve <true|false> <prompt via stdin>',
    argsHint: '--json (prompt via stdin; plan/ask/full-auto modes map to --plan / --auto-approve)',
  },
};

export function SettingsModal() {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const settings = useAppStore((s) => s.settings);
  const keychainBackend = useAppStore((s) => s.keychainBackend);
  const keychainAvailable = useAppStore((s) => s.keychainAvailable);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const updateProviderSettings = useAppStore((s) => s.updateProviderSettings);
  const removeApiConnection = useAppStore((s) => s.removeApiConnection);
  const updateCliSettings = useAppStore((s) => s.updateCliSettings);
  const setThreadModel = useAppStore((s) => s.setThreadModel);
  const detectClis = useAppStore((s) => s.detectClis);
  const launchLogin = useAppStore((s) => s.launchLogin);
  const pushToast = useAppStore((s) => s.pushToast);
  const activeThreadProviderId = useAppStore(
    (s) => s.threads.find((t) => t.id === s.activeThreadId)?.providerId,
  );

  const [selectedTab, setSelectedTab] = useState<string>('clis');
  const [showKey, setShowKey] = useState<Record<string, boolean>>({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);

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

  const [mcpName, setMcpName] = useState('');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [mcpResults, setMcpResults] = useState<
    Record<string, { toolNames: string[]; error?: string }>
  >({});

  useEffect(() => {
    setDiscoveredModels([]);
  }, [selectedTab]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (useAppStore.getState().pendingApproval) return;
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setSettingsOpen]);

  if (!isOpen) return null;

  const isApiTab =
    selectedTab !== 'clis' &&
    selectedTab !== 'mcp' &&
    selectedTab !== 'general' &&
    selectedTab !== '__new__';
  const activeProviderId = isApiTab ? (selectedTab as ApiProviderId) : null;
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

  const handleAddMcpServer = async () => {
    const name = mcpName.trim();
    const command = mcpCommand.trim();
    if (!name || !command) {
      pushToast('error', 'MCP server name and command are both required.');
      return;
    }
    const existing = editingMcpId
      ? settings.mcpServers.find((s) => s.id === editingMcpId)
      : undefined;
    const draft = {
      id: existing?.id ?? createId('mcp'),
      name,
      command,
      args: splitCustomArgs(mcpArgs) ?? [],
      env: parseEnvText(mcpEnvText),
      envKeys: existing?.envKeys,
      enabled: existing?.enabled ?? true,
    };
    try {
      const persistedMeta = await persistMcpServerEnvSecrets(draft, existing?.env);
      const mergedServer = { ...draft, ...persistedMeta };
      void disconnectMcpServer(draft.id);
      if (existing) {
        updateSettings({
          mcpServers: settings.mcpServers.map((s) =>
            s.id === existing.id ? mergedServer : s,
          ),
        });
      } else {
        updateSettings({ mcpServers: [...settings.mcpServers, mergedServer] });
      }
      setEditingMcpId(null);
      setMcpName('');
      setMcpCommand('');
      setMcpArgs('');
      setMcpEnvText('');
      pushToast(
        existing ? 'success' : 'info',
        existing
          ? `Updated MCP server "${name}".`
          : `Added MCP server "${name}". Secrets saved in OS keychain.`,
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save MCP secrets.');
    }
  };

  const handleStartEditMcp = (serverId: string) => {
    const server = settings.mcpServers.find((s) => s.id === serverId);
    if (!server) return;
    setEditingMcpId(server.id);
    setMcpName(server.name);
    setMcpCommand(server.command);
    setMcpArgs(server.args.join(' '));
    const entries = Object.entries(server.env ?? {});
    setMcpEnvText(entries.map(([k, v]) => `${k}=${v}`).join('\n'));
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    try {
      const info = await checkLatestRelease(apiFetch);
      setUpdateInfo(info);
      if (!info) {
        pushToast('error', 'Could not reach GitHub Releases to check for updates.');
      } else if (info.hasUpdate) {
        pushToast('success', `Version ${info.version} is available!`);
      } else {
        pushToast('success', `You are up to date (v${__APP_VERSION__}).`);
      }
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleOpenReleasePage = async (url: string) => {
    try {
      if (isTauriRuntime()) await openExternalUrl(url);
      else window.open(url, '_blank', 'noopener,noreferrer');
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
          error: err instanceof Error ? err.message : 'MCP connection failed.',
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
        err instanceof Error ? err.message : 'Unable to pick executable path.',
      );
    }
  };

  const handleFetchModels = async (providerId: ApiProviderId) => {
    const adapter = getProvider(providerId);
    if (!adapter.listModels) return;
    const cfg = settings.providers[providerId];
    if (!cfg) {
      pushToast('error', 'Configure this connection before fetching models.');
      return;
    }
    const preset = getConnectionPreset(providerId, cfg);
    const baseUrl = cfg.baseUrl.trim() || preset?.baseUrl || '';
    if (!baseUrl) {
      pushToast('error', 'Enter a base URL before fetching models.');
      return;
    }
    setLoadingModels(true);
    try {
      const ids = await adapter.listModels(baseUrl, cfg.apiKey);
      setDiscoveredModels(ids);
      pushToast('success', `Found ${ids.length} model(s) from endpoint.`);
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to list models.',
      );
    } finally {
      setLoadingModels(false);
    }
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

  const handleOpenNewConnection = () => {
    const preset = getApiConnectionPreset('deepseek');
    setNewPresetKey('deepseek');
    setNewConnName('');
    setNewConnBaseUrl(preset?.baseUrl ?? '');
    setNewConnModel(preset?.model ?? '');
    setNewConnStyle(preset?.apiStyle ?? 'chat_completions');
    setNewConnKey('');
    setDiscoveredModels([]);
    setSelectedTab('__new__');
  };

  const handleNewPresetChange = (presetKey: string) => {
    const preset = getApiConnectionPreset(presetKey);
    if (!preset) return;
    setNewPresetKey(presetKey);
    setNewConnBaseUrl(preset.baseUrl);
    setNewConnModel(preset.model);
    setNewConnStyle(preset.apiStyle);
  };

  const handleCreateConnection = () => {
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
    updateProviderSettings(id, {
      ...draft,
      apiKey: newConnKey.trim(),
      baseUrl,
      customModel: model,
      openAiApiStyle: newConnStyle,
    });
    setSelectedTab(id);
    setDiscoveredModels([]);
    pushToast('success', `Added API connection "${name}".`);
  };

  const handleApplyPreset = (providerId: ApiProviderId, presetKey: string) => {
    const preset = getApiConnectionPreset(presetKey);
    if (!preset) return;
    updateProviderSettings(providerId, {
      baseUrl: preset.baseUrl,
      customModel: preset.model,
      openAiApiStyle: preset.apiStyle,
      preset: preset.key,
      ...(providerId === 'custom' ? { name: preset.name } : {}),
    });
    applyModelToActiveThread(providerId, preset.model, preset.apiStyle);
  };

  const handleDeleteConnection = async (providerId: ApiProviderId) => {
    const label = getConnectionLabel(providerId, settings.providers);
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        `Remove API connection "${label}"? Its stored API key will be deleted from the OS keychain.`,
      )
    ) {
      return;
    }
    await removeApiConnection(providerId);
    if (selectedTab === providerId) {
      setSelectedTab(DEFAULT_DEEPSEEK_CONNECTION_ID);
    }
  };

  return (
    <div
      id="settings-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        id="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="flex h-[calc(100vh-2rem)] max-h-[680px] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <h2
              id="settings-modal-title"
              className="text-[15px] font-semibold text-[var(--text-primary)]"
            >
              CLIs, Providers &amp; Settings
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Configure subscription CLIs, MCP servers, and API credentials stored in your OS keychain.
            </p>
          </div>
          <button
            id="close-settings-btn"
            type="button"
            aria-label="Close settings"
            onClick={() => setSettingsOpen(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1">
          {/* Nav */}
          <nav className="w-52 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5">
            <div className="mb-1 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Subscriptions
            </div>
            <button
              id="settings-tab-clis"
              type="button"
              onClick={() => setSelectedTab('clis')}
              className={`mb-2 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
                selectedTab === 'clis'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                Local CLIs
              </span>
              <span className="text-[10.5px] text-[var(--text-muted)]">
                {cliStatuses.filter((s) => s.installed).length}/
                {CLI_TOOL_KEYS.length}
              </span>
            </button>

            <button
              id="settings-tab-mcp"
              type="button"
              onClick={() => setSelectedTab('mcp')}
              className={`mb-2 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
                selectedTab === 'mcp'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Blocks className="h-3.5 w-3.5 text-[var(--accent)]" />
                MCP Servers
              </span>
              <span className="text-[10.5px] text-[var(--text-muted)]">
                {settings.mcpServers.filter((s) => s.enabled).length}/
                {settings.mcpServers.length}
              </span>
            </button>

            <div className="mb-1 flex items-center justify-between px-2.5 py-1">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Direct API (Optional)
              </span>
              <button
                type="button"
                onClick={handleOpenNewConnection}
                title="Add an OpenAI-compatible connection"
                aria-label="Add OpenAI-compatible connection"
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            {apiTabIds.map((id) => {
              const configured = isConnectionConfigured(id, settings.providers);
              const label =
                id === 'anthropic' || id === 'openai' || id === 'gemini'
                  ? getProvider(id).shortName
                  : getConnectionLabel(id, settings.providers);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setSelectedTab(id);
                    setDiscoveredModels([]);
                  }}
                  className={`mb-0.5 flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
                    selectedTab === id
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="truncate">{label}</span>
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      configured ? 'bg-[var(--success)]' : 'bg-[var(--border-strong)]'
                    }`}
                    title={configured ? 'Configured' : 'API key missing'}
                  />
                </button>
              );
            })}
            <button
              type="button"
              onClick={handleOpenNewConnection}
              className={`mb-0.5 flex w-full items-center gap-1.5 rounded-lg px-2.5 py-2 text-left text-[12px] font-medium transition-colors ${
                selectedTab === '__new__'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add connection…</span>
            </button>

            <div className="my-2 border-t border-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={() => setSelectedTab('general')}
              className={`flex w-full items-center rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
                selectedTab === 'general'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
              }`}
            >
              Agent &amp; General
            </button>
          </nav>

          {/* Content */}
          <div className="min-w-0 flex-1 overflow-y-auto p-5">
            {selectedTab === 'clis' ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Local Subscription CLI Wrappers
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      Use existing CLI subscriptions directly inside your workspace without API keys.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isDetectingClis}
                    onClick={() => void detectClis()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated-hover)] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isDetectingClis ? 'animate-spin' : ''}`}
                    />
                    Re-detect
                  </button>
                </div>

                {CLI_TOOL_KEYS.map((key) => {
                  const status = cliStatuses.find((s) => s.provider === key);
                  const cfg = settings.cliProviders[key];
                  const meta = CLI_META[key];

                  return (
                    <div
                      key={key}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              status?.installed
                                ? 'bg-[var(--success)]'
                                : 'bg-[var(--text-muted)]/60'
                            }`}
                          />
                          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                            {meta.title}
                          </span>
                          <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                            {status?.installed ? 'Installed' : 'Not Found'}
                          </span>
                          {status?.version && (
                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                              {status.version}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void launchLogin(key)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)]"
                        >
                          <LogIn className="h-3 w-3 text-[var(--accent)]" />
                          Login / Authenticate
                        </button>
                      </div>

                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                            Custom Binary Path (optional)
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={cfg.binaryPath}
                              onChange={(e) =>
                                updateCliSettings(key, { binaryPath: e.target.value })
                              }
                              onBlur={() => void detectClis()}
                              placeholder={status?.resolvedPath ?? `Auto-detect (${key})`}
                              className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                            <button
                              type="button"
                              onClick={() => void handleBrowseBinary(key)}
                              title="Browse for executable"
                              aria-label={`Browse for ${meta.title} executable`}
                              className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                            Custom Args Override (use {'{{prompt}}'} or omit for stdin)
                          </label>
                          <input
                            type="text"
                            value={cfg.customArgs}
                            onChange={(e) =>
                              updateCliSettings(key, { customArgs: e.target.value })
                            }
                            placeholder={meta.argsHint}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                          />
                        </div>
                      </div>

                      <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                        Default: {meta.defaultCmd}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : selectedTab === 'mcp' ? (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Model Context Protocol (MCP) Servers
                  </h3>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    MCP stdio servers run locally over JSON-RPC. Claude CLI receives them
                    natively via <code>--mcp-config</code>; Direct API providers (Anthropic,
                    OpenAI, Gemini, DeepSeek and other OpenAI-compatible connections) can
                    call them through NexusAgent’s MCP tool bridge.
                  </p>
                </div>

                {settings.mcpServers.length === 0 && (
                  <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-5 text-center text-[12px] text-[var(--text-muted)]">
                    No MCP servers configured yet. Example: name <code>filesystem</code>,
                    command <code>npx</code>, args <code>-y @modelcontextprotocol/server-filesystem .</code>
                  </div>
                )}

                {settings.mcpServers.map((server) => {
                  const result = mcpResults[server.id];
                  const isTesting = testingMcpId === server.id;
                  return (
                    <div
                      key={server.id}
                      className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              server.enabled ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]/50'
                            }`}
                          />
                          <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {server.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (server.enabled) {
                                void disconnectMcpServer(server.id);
                              }
                              updateSettings({
                                mcpServers: settings.mcpServers.map((s) =>
                                  s.id === server.id
                                    ? { ...s, enabled: !s.enabled }
                                    : s,
                                ),
                              });
                            }}
                            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            {server.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            disabled={isTesting}
                            onClick={() => void handleTestMcpServer(server.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${isTesting ? 'animate-spin' : ''}`}
                            />
                            {isTesting ? 'Starting…' : 'Test & List Tools'}
                          </button>
                          <button
                            type="button"
                            aria-label={`Edit ${server.name}`}
                            title="Edit server"
                            onClick={() => handleStartEditMcp(server.id)}
                            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${server.name}`}
                            title="Remove server"
                            onClick={() => {
                              void disconnectMcpServer(server.id);
                              updateSettings({
                                mcpServers: settings.mcpServers.filter(
                                  (s) => s.id !== server.id,
                                ),
                              });
                            }}
                            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {server.command} {server.args.join(' ')}
                      </div>
                      {result && (
                        <div className="rounded-lg bg-[var(--bg-elevated)] p-2.5 text-[11.5px]">
                          {result.error ? (
                            <div className="text-[var(--danger)]">{result.error}</div>
                          ) : (
                            <>
                              <div className="mb-1.5 font-medium text-[var(--success)]">
                                Connected · {result.toolNames.length} tool(s)
                              </div>
                              {result.toolNames.length > 0 && (
                                <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                                  {result.toolNames.slice(0, 50).map((name) => (
                                    <span
                                      key={name}
                                      className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                                    >
                                      {name}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                <div className="space-y-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5">
                  <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                    {editingMcpId ? 'Edit MCP Server' : 'Add MCP Server (stdio)'}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder="Server name (e.g. filesystem)"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      value={mcpCommand}
                      onChange={(e) => setMcpCommand(e.target.value)}
                      placeholder="Command (e.g. npx, node, uvx, python)"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <input
                    type="text"
                    value={mcpArgs}
                    onChange={(e) => setMcpArgs(e.target.value)}
                    placeholder="Arguments (e.g. -y @modelcontextprotocol/server-memory)"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  <textarea
                    value={mcpEnvText}
                    onChange={(e) => setMcpEnvText(e.target.value)}
                    rows={2}
                    placeholder="Environment secrets (KEY=VALUE per line, stored in OS keychain)"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleAddMcpServer()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {editingMcpId ? 'Save Changes' : 'Add Server'}
                    </button>
                    {editingMcpId && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMcpId(null);
                          setMcpName('');
                          setMcpCommand('');
                          setMcpArgs('');
                          setMcpEnvText('');
                        }}
                        className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                {!isTauriRuntime() && (
                  <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                    <Zap className="h-3.5 w-3.5" />
                    MCP processes start inside the Tauri desktop runtime.
                  </div>
                )}
              </div>
            ) : selectedTab === 'general' ? (
              <div className="space-y-5">
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                    Default Permission Mode (built-in tools, MCP bridge &amp; local CLIs)
                  </label>
                  <p className="mb-2 text-[11px] text-[var(--text-muted)]">
                    Local CLI wrappers also receive this permission mode and map it to each provider’s native flags (Plan, Ask, Auto-edit, Full auto); custom args keep those flags enforced.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        ['plan', 'Read-only exploration; agent cannot edit files or run write commands.'],
                        ['ask', 'Prompts before file writes and non-readonly shell commands.'],
                        ['auto_edit', 'Auto-applies file patches; still asks before non-readonly shell commands.'],
                        ['full_auto', 'Runs tools and shell commands without confirmation prompts.'],
                      ] as Array<[import('../types').PermissionMode, string]>
                    ).map(([mode, desc]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => updateSettings({ permissionMode: mode })}
                        className={`rounded-xl border p-3 text-left transition-colors ${
                          settings.permissionMode === mode
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                          {PERMISSION_MODE_LABELS[mode]}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                          {desc}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                  <div>
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      NexusAgent v{__APP_VERSION__}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                      {updateInfo?.hasUpdate
                        ? `Update available: v${updateInfo.version}`
                        : 'Check GitHub Releases for updates'}
                    </div>
                  </div>
                  {updateInfo?.hasUpdate ? (
                    <button
                      type="button"
                      onClick={() => void handleOpenReleasePage(updateInfo.url)}
                      className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                    >
                      Download v{updateInfo.version}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={checkingUpdates}
                      onClick={() => void handleCheckUpdates()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${checkingUpdates ? 'animate-spin' : ''}`} />
                      Check for updates
                    </button>
                  )}
                </div>

                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                    System Prompt Mode (CLIs &amp; Direct API)
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => updateSettings({ promptMode: 'agentic' })}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        settings.promptMode === 'agentic'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Agentic Coding Mode
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                        Emits structured &lt;file_edit&gt; diff cards and live
                        &lt;artifact&gt; previews.
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSettings({ promptMode: 'chat' })}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        settings.promptMode === 'chat'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Chat Mode
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                        Conversational assistant with clean Markdown and optional
                        artifacts.
                      </div>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                      Temperature ({settings.temperature.toFixed(1)})
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={settings.temperature}
                      onChange={(e) =>
                        updateSettings({ temperature: parseFloat(e.target.value) })
                      }
                      className="w-full accent-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                      Max Output Tokens
                    </label>
                    <input
                      type="number"
                      min={256}
                      max={131072}
                      step={1024}
                      value={settings.maxTokens}
                      onChange={(e) =>
                        updateSettings({
                          maxTokens: Math.max(256, Number(e.target.value) || 4096),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                    Additional System Instructions
                  </label>
                  <textarea
                    rows={3}
                    value={settings.customSystemPrompt}
                    onChange={(e) =>
                      updateSettings({ customSystemPrompt: e.target.value })
                    }
                    placeholder="Optional coding conventions, preferred frameworks, or response style…"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>
            ) : selectedTab === '__new__' ? (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Add OpenAI-Compatible Connection
                  </h3>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Connect DeepSeek, OpenRouter, Groq, Ollama, LM Studio, or any
                    OpenAI-compatible endpoint. Each connection keeps its own base URL,
                    model, and API key stored in the OS keychain.
                  </p>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                    Preset
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {API_CONNECTION_PRESETS.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        onClick={() => handleNewPresetChange(preset.key)}
                        className={`rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                          newPresetKey === preset.key
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Connection Name
                    </label>
                    <input
                      type="text"
                      value={newConnName}
                      onChange={(e) => setNewConnName(e.target.value)}
                      placeholder={
                        getApiConnectionPreset(newPresetKey)?.name ?? 'DeepSeek Work'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Key
                    </label>
                    <input
                      type="password"
                      value={newConnKey}
                      onChange={(e) => setNewConnKey(e.target.value)}
                      placeholder={
                        getApiConnectionPreset(newPresetKey)?.keyPlaceholder ??
                        'Bearer token'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                    Base URL
                  </label>
                  <input
                    type="text"
                    value={newConnBaseUrl}
                    onChange={(e) => setNewConnBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Default Model
                    </label>
                    <input
                      type="text"
                      value={newConnModel}
                      onChange={(e) => setNewConnModel(e.target.value)}
                      placeholder="deepseek-chat"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Protocol
                    </label>
                    <select
                      value={newConnStyle}
                      onChange={(e) =>
                        setNewConnStyle(e.target.value as OpenAIApiStyle)
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="chat_completions">
                        Chat Completions API (/chat/completions)
                      </option>
                      <option value="responses">Responses API (/responses)</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCreateConnection}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Connection
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedTab(DEFAULT_DEEPSEEK_CONNECTION_ID)}
                    className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : activeProviderCfg && isApiTab && activeProviderId ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      {activeIsConnection
                        ? getConnectionLabel(activeProviderId, settings.providers)
                        : getProvider(activeProviderId).displayName}
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      {activeIsConnection
                        ? 'OpenAI-compatible connection. Requests stream via the Tauri HTTP plugin without CORS issues.'
                        : 'Optional direct API mode. Requests stream via Tauri HTTP plugin without CORS issues.'}
                    </p>
                  </div>
                  {activeIsConnection &&
                    activeProviderId !== DEFAULT_DEEPSEEK_CONNECTION_ID && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteConnection(activeProviderId)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11.5px] font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    )}
                </div>

                {activeIsConnection && (
                  <>
                    <div>
                      <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                        Connection Name
                      </label>
                      <input
                        type="text"
                        value={activeProviderCfg.name ?? ''}
                        onChange={(e) =>
                          updateProviderSettings(activeProviderId, {
                            name: e.target.value,
                          })
                        }
                        placeholder={activePreset?.name ?? 'OpenAI-Compatible'}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                        Preset
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {API_CONNECTION_PRESETS.map((preset) => {
                          const active = activePreset?.key === preset.key;
                          return (
                            <button
                              key={preset.key}
                              type="button"
                              onClick={() =>
                                handleApplyPreset(activeProviderId, preset.key)
                              }
                              className={`rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[12px] font-medium text-[var(--text-primary)]">
                      API Key{' '}
                      {activePreset && !activePreset.requiresKey
                        ? '(optional for local servers)'
                        : ''}
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 text-[10.5px] font-medium ${
                        keychainAvailable
                          ? 'text-[var(--success)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                      title="API keys are saved separately in the OS credential vault, never inside nexus-agent-state.json"
                    >
                      <ShieldCheck className="h-3 w-3" />
                      {isTauriRuntime()
                        ? keychainBackend
                        : 'Browser preview storage'}
                    </span>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      type={showKey[selectedTab] ? 'text' : 'password'}
                      value={activeProviderCfg.apiKey}
                      onChange={(e) =>
                        updateProviderSettings(activeProviderId, {
                          apiKey: e.target.value,
                        })
                      }
                      onBlur={() => {
                        void persistApiKey(
                          activeProviderId,
                          activeProviderCfg.apiKey,
                        ).catch(() => {
                          pushToast(
                            'error',
                            'Failed to write API key to OS keychain.',
                          );
                        });
                      }}
                      placeholder={
                        activeProviderId === 'anthropic'
                          ? 'sk-ant-...'
                          : activeProviderId === 'openai'
                            ? 'sk-...'
                            : activeProviderId === 'gemini'
                              ? 'AIza...'
                              : activePreset?.keyPlaceholder ??
                                'Bearer token (leave blank for local servers)'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setShowKey((s) => ({
                          ...s,
                          [selectedTab]: !s[selectedTab],
                        }))
                      }
                      className="absolute right-2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      title={showKey[selectedTab] ? 'Hide key' : 'Show key'}
                    >
                      {showKey[selectedTab] ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                    Base URL
                  </label>
                  <input
                    type="text"
                    value={activeProviderCfg.baseUrl}
                    onChange={(e) =>
                      updateProviderSettings(activeProviderId, {
                        baseUrl: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                {(activeProviderId === 'openai' ||
                  activeProviderId === 'custom' ||
                  isOpenAiCompatibleProviderId(activeProviderId)) && (
                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Protocol
                    </label>
                    <select
                      value={
                        activeProviderCfg.openAiApiStyle ?? 'chat_completions'
                      }
                      onChange={(e) =>
                        updateProviderSettings(activeProviderId, {
                          openAiApiStyle: e.target.value as OpenAIApiStyle,
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="chat_completions">
                        Chat Completions API (/chat/completions)
                      </option>
                      <option value="responses">
                        Responses API (/responses)
                      </option>
                    </select>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-[12px] font-medium text-[var(--text-primary)]">
                      Default Model
                    </label>
                    <button
                      type="button"
                      disabled={loadingModels}
                      onClick={() => void handleFetchModels(activeProviderId)}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`}
                      />
                      {loadingModels ? 'Fetching…' : 'Fetch Models'}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={activeProviderCfg.customModel}
                    onChange={(e) =>
                      updateProviderSettings(activeProviderId, {
                        customModel: e.target.value,
                      })
                    }
                    onBlur={(e) => {
                      const clean = e.target.value.trim();
                      if (clean && activeThreadProviderId === activeProviderId) {
                        applyModelToActiveThread(activeProviderId, clean);
                      }
                    }}
                    placeholder="Model ID (applied to active thread when it uses this provider)"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                  {discoveredModels.length > 0 && (
                    <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                      {discoveredModels.slice(0, 30).map((modelId) => (
                        <button
                          key={modelId}
                          type="button"
                          onClick={() => {
                            updateProviderSettings(activeProviderId, {
                              customModel: modelId,
                            });
                            applyModelToActiveThread(activeProviderId, modelId);
                          }}
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                        >
                          {modelId}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
