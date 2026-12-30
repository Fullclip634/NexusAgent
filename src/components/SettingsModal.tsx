import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  Activity,
  AlertCircle,
  ArrowLeftRight,
  Blocks,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { getRegisteredSubagents } from '../lib/subagents';
import { isSkillDisabled, skillSourceLabel } from '../lib/projectContext';
import {
  apiFetch,
  getRuntimeInfo,
  isTauriRuntime,
  openExternalUrlSafe,
} from '../lib/tauriBridge';
import { createId } from '../lib/diffUtils';
import { toErrorMessage } from '../lib/errors';
import { formatPricePerMillion } from '../lib/cost';
import { effortLevelLabel, sortEffortLevels } from '../lib/effort';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { disconnectMcpServer, testMcpServer } from '../lib/mcpBridge';
import {
  BROWSER_MCP_PRESETS,
  buildBrowserMcpPresetServer,
  isBrowserMcpPresetInstalled,
  type BrowserMcpPreset,
} from '../lib/mcpPresets';
import { mcpServerHealth } from '../lib/mcpStatus';
import {
  deleteMcpServerEnvSecrets,
  deleteMcpServerHeaderSecrets,
  loadSecretAccountStrict,
  mcpEnvAccount,
  mcpHeaderAccount,
  persistApiKey,
  persistMcpServerEnvSecrets,
  persistMcpServerHeaderSecrets,
} from '../lib/keychain';
import { checkForAppUpdate, type AppUpdateHandle, type UpdateInstallEvent } from '../lib/appUpdater';
import { checkLatestRelease, describeUpdateError } from '../lib/updateCheck';
import {
  getPermissionModeDescription,
  getPermissionModeLabel,
  getPermissionModeSummary,
  PERMISSION_MODE_LABELS,
} from '../lib/permissions';
import { isProviderUsable } from '../lib/providerReadiness';
import { filterModelOptions, isFreeModel } from '../lib/modelPicker';
import {
  cliStatusDotClass,
  CLI_TOOL_LABELS,
  getCliConnectionState,
} from '../lib/cliStatus';
import {
  API_CONNECTION_PRESETS,
  API_PROVIDER_ORDER,
  CLI_PROVIDER_ORDER,
  CLI_TOOL_KEYS,
  createConnectionSettings,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  formatContextWindowSize,
  getApiConnectionPreset,
  getApiModelOptions,
  getCliToolKey,
  getConnectionLabel,
  getConnectionPreset,
  getEffortOptions,
  getProvider,
  isConnectionConfigured,
  isOpenAiCompatibleProviderId,
  OPENAI_COMPATIBLE_PREFIX,
  parseCustomList,
  resolveApiModelId,
  splitCustomArgs,
  supportsNativeWebSearch,
} from '../providers';
import { verifyOpenAiCompatibleConnection } from '../providers/openai';
import { useAppStore } from '../store/useAppStore';
import {
  buildDiagnosticsReport,
  type DiagnosticsCliRow,
  type DiagnosticsProviderRow,
} from '../lib/diagnostics';
import { McpBadge, McpIcon } from './McpIcon';
import { ProviderBadge, ProviderIcon } from './ProviderIcon';
import { CliInstallBox } from './CliInstallBox';
import type {
  ApiProviderId,
  CliToolKey,
  McpServerConfig,
  McpTransport,
  OpenAIApiStyle,
  PermissionMode,
  ProviderSettingsMap,
} from '../types';

/** Provider config fields a person edits; cached model catalogs are refreshed in the background. */
function providerEditSignature(providers: ProviderSettingsMap): string {
  return JSON.stringify(providers, (key, value) =>
    key === 'models' || key === 'modelCatalog' || key === 'modelsFetchedAt'
      ? undefined
      : value,
  );
}

const CLI_META: Record<
  CliToolKey,
  { title: string; defaultCmd: string; argsHint: string }
> = {
  claude: {
    title: 'Claude Code CLI',
    defaultCmd: 'claude -p --output-format stream-json --verbose --include-partial-messages --permission-mode <mode> (prompt via stdin)',
    argsHint: '-p --output-format stream-json --verbose (prompt via stdin unless {{prompt}} is set; permission flags are still enforced)',
  },
  codex: {
    title: 'OpenAI Codex CLI',
    defaultCmd: 'codex exec -s <read-only|workspace-write|danger-full-access> -c approval_policy="never" --json [--skip-git-repo-check] - (prompt via stdin)',
    argsHint: 'exec --json - (omit {{prompt}} for stdin; -s sandbox is managed from permission mode)',
  },
  antigravity: {
    title: 'Antigravity CLI',
    defaultCmd: 'agy --input-format stream-json --output-format stream-json --mode <accept-edits|auto|plan> (prompt via stdin NDJSON)',
    argsHint: '--input-format stream-json --output-format stream-json (omit {{prompt}} for stdin; verified against agy 1.6.4)',
  },
  opencode: {
    title: 'OpenCode CLI',
    defaultCmd: 'opencode run --format json [--auto] (prompt via stdin)',
    argsHint: 'run --format json (omit {{prompt}} for stdin; --auto is added for Full auto; -m provider/model optional)',
  },
  copilot: {
    title: 'GitHub Copilot CLI',
    defaultCmd: 'copilot --output-format json --no-ask-user <permission flags> (prompt via stdin)',
    argsHint: '--output-format json (omit {{prompt}} for stdin; --allow-tool/--deny-tool managed from mode; --yes is never used)',
  },
  codebuddy: {
    title: 'CodeBuddy / WorkBuddy CLI',
    defaultCmd: 'codebuddy -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose <permission flags> (prompt via stdin NDJSON)',
    argsHint: '-p --output-format stream-json (omit {{prompt}} for stdin; binary aliases codebuddy / cbc)',
  },
  cline: {
    title: 'Cline CLI',
    defaultCmd: 'cline --json <permission flags> "{{prompt}}" (prompt appended as the final positional argument)',
    argsHint: '--json (prompt is always appended as the final positional argument or placed at {{prompt}}; Cline does not read prompts from stdin; --plan / --auto-approve managed from mode)',
  },
  gemini: {
    title: 'Gemini CLI',
    defaultCmd: 'gemini --output-format stream-json --approval-mode <plan|default|auto_edit|yolo> --skip-trust -p "{{prompt}}"',
    argsHint: '--output-format stream-json -p {{prompt}} (omit {{prompt}} for stdin; --approval-mode is managed from mode)',
  },
  kilo: {
    title: 'Kilo Code CLI',
    defaultCmd: 'kilo run --format json [--auto | --agent plan|ask] (prompt via stdin)',
    argsHint: 'run --format json (omit {{prompt}} for stdin; --agent plan/ask or --auto is managed from mode; -m provider/model optional)',
  },
  pi: {
    title: 'Pi CLI',
    defaultCmd: 'pi -p --mode json -- "{{prompt}}" (prompt via stdin for large messages)',
    argsHint: '-p --mode json -- (prompt is appended after -- or sent via stdin; --thinking is managed from the effort picker)',
  },
  hermes: {
    title: 'Hermes Agent CLI',
    defaultCmd: 'hermes chat --format stream-json -q "{{prompt}}" (older builds fall back to -Q plain output)',
    argsHint: 'chat --format stream-json -q {{prompt}} (omit {{prompt}} for stdin via --query-file -; --yolo is managed from mode)',
  },
};

interface CliPreview {
  binary: string;
  args: string[];
  stdinPrompt?: string | null;
  promptTransport: string;
}

type UpdateUiState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  | { kind: 'available'; version: string; notes?: string; url?: string }
  | { kind: 'downloading'; version: string; percent: number | null }
  | { kind: 'installing'; version: string }
  | { kind: 'restarting'; version: string }
  | { kind: 'error'; phase: 'check' | 'install'; message: string };

function getUpdateSummary(state: UpdateUiState, tauri: boolean): string {
  switch (state.kind) {
    case 'checking':
      return 'Checking for updates…';
    case 'up-to-date':
      return `You are up to date (v${__APP_VERSION__}).`;
    case 'available':
      return `Update available: v${state.version}`;
    case 'downloading':
      return state.percent === null
        ? 'Downloading update…'
        : `Downloading update… ${state.percent}%`;
    case 'installing':
      return 'Installing update… NexusAgent will restart when it finishes.';
    case 'restarting':
      return 'Update installed. Restarting…';
    case 'error':
      return state.message;
    default:
      return tauri
        ? 'Check for a new version; updates download, install, and restart in-app.'
        : 'Check GitHub Releases for updates';
  }
}

function getUpdateButtonLabel(state: UpdateUiState): string {
  switch (state.kind) {
    case 'checking':
      return 'Checking…';
    case 'downloading':
      return 'Downloading…';
    case 'installing':
      return 'Installing…';
    case 'restarting':
      return 'Restarting…';
    case 'error':
      return 'Try again';
    default:
      return 'Check for updates';
  }
}

/** Renders inline `code` spans in permission descriptions as styled <code>. */
function renderInlineCode(text: string) {
  return text.split(/(`[^`]+`)/g).map((part, index) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
      <code
        key={index}
        className="rounded-md bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
      >
        {part.slice(1, -1)}
      </code>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

export function SettingsModal({ initialTab }: { initialTab?: string } = {}) {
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
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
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
  const launchLogin = useAppStore((s) => s.launchLogin);
  const launchLogout = useAppStore((s) => s.launchLogout);
  const switchCliAccount = useAppStore((s) => s.switchCliAccount);
  const cliAuthBusy = useAppStore((s) => s.cliAuthBusy) ?? {};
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
  const [newConnTest, setNewConnTest] = useState<{ state: 'testing' | 'ok' | 'error'; detail?: string } | null>(null);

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
    runtimeInfo,
    keychainBackend,
    keychainAvailable,
    workspacePath,
    activeThread,
    recentErrors,
  ]);

  const copyDiagnostics = useCallback(async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(diagnosticsReport);
      } else {
        const ta = document.createElement('textarea');
        ta.value = diagnosticsReport;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setDiagnosticsCopied(true);
      window.setTimeout(() => setDiagnosticsCopied(false), 1600);
    } catch {
      pushToast('error', 'Could not copy diagnostics — select the report text and copy it manually.');
    }
  }, [diagnosticsReport, pushToast]);

  if (!isOpen) return null;

  const isApiTab =
    selectedTab !== 'clis' &&
    selectedTab !== 'mcp' &&
    selectedTab !== 'general' &&
    selectedTab !== '__new__' &&
    selectedTab !== 'diagnostics';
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
    try {
      const res = await verifyOpenAiCompatibleConnection(baseUrl, newConnKey.trim(), model);
      setNewConnTest(
        res.ok
          ? { state: 'ok', detail: res.detail ?? 'Key accepted.' }
          : { state: 'error', detail: res.detail ?? 'Connection failed.' },
      );
    } catch (err) {
      setNewConnTest({
        state: 'error',
        detail: toErrorMessage(err, 'Could not reach the provider.'),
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
      });
    }
    pushToast('success', `Added API connection "${name}".`);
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

  return (
    <ModalBackdrop
      id="settings-modal-backdrop"
      layer="modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) setSettingsOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        id="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        tabIndex={-1}
        data-autofocus
        className="flex h-[calc(100vh-2rem)] max-h-[min(840px,calc(100vh-2rem))] w-full max-w-[1120px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <h2
              id="settings-modal-title"
              className="text-[15px] font-semibold text-[var(--text-primary)]"
            >
              Settings
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Pick an AI provider, connect local apps, and tune behavior.{' '}
              {isTauriRuntime()
                ? 'Keys stay in your OS keychain.'
                : 'Browser preview stores keys in local storage.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {savedFlash && (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--success)]"
              >
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                Saved
              </span>
            )}
            <button
              type="button"
              aria-label="Open help"
              title="Help"
              onClick={() => {
                setSettingsOpen(false);
                setHelpOpen(true);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
            >
              <CircleHelp className="h-4 w-4" />
            </button>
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
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 max-sm:flex-col">
          {/* Nav */}
          <nav
            aria-label="Settings sections"
            className="w-60 shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5 max-sm:h-36 max-sm:w-full max-sm:border-r-0 max-sm:border-b"
          >
            <button
              id="settings-tab-clis"
              type="button"
              aria-current={selectedTab === 'clis' ? 'page' : undefined}
              onClick={() => selectTab('clis')}
              className={`settings-nav-item mb-0.5 flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'clis'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                <span className="whitespace-nowrap">Local AI apps</span>
              </span>
              <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                {!isTauriRuntime()
                  ? 'Desktop'
                  : `${cliStatuses.filter((s) => s.installed).length}/${CLI_TOOL_KEYS.length}`}
              </span>
            </button>

            <button
              id="settings-tab-mcp"
              type="button"
              aria-current={selectedTab === 'mcp' ? 'page' : undefined}
              onClick={() => selectTab('mcp')}
              className={`settings-nav-item mb-2 flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'mcp'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <Blocks className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                <span className="whitespace-nowrap">MCP Servers</span>
              </span>
              {settings.mcpServers.length > 0 && (
                <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                  {settings.mcpServers.filter((s) => s.enabled).length}/{settings.mcpServers.length}
                </span>
              )}
            </button>

            <div className="mb-1 flex items-center justify-between px-3 py-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                AI providers
              </span>
            </div>
            {apiTabIds.map((id) => {
              const configured = isConnectionConfigured(id, settings.providers);
              const keyError = apiKeyErrors[id];
              const label =
                id === 'anthropic' || id === 'openai' || id === 'gemini'
                  ? getProvider(id).shortName
                  : getConnectionLabel(id, settings.providers);
              const check = connectionChecks[id];
              const state = keyError
                ? 'error'
                : !configured
                  ? 'missing'
                  : check?.state === 'ok'
                    ? 'verified'
                    : check?.state === 'error'
                      ? 'error'
                      : 'unverified';
              const statusId = `api-tab-status-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
              const statusLabel = keyError
                ? `Key not saved to the OS keychain: ${keyError}`
                : state === 'verified'
                  ? `Verified at ${new Date(check!.checkedAt).toLocaleTimeString()}`
                  : state === 'error'
                    ? `Last check failed: ${check?.detail ?? 'unknown error'}`
                    : state === 'unverified'
                      ? getConnectionPreset(id, settings.providers[id])?.requiresKey === false
                        ? 'Local server — no key required. Use Test connection.'
                        : 'Key saved — not verified yet. Use Test connection.'
                      : 'API key missing';
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={selectedTab === id ? 'page' : undefined}
                  aria-label={label}
                  aria-describedby={statusLabel ? statusId : undefined}
                  onClick={() => {
                    selectTab(id);
                    setDiscoveredModels([]);
                  }}
                  className={`settings-nav-item mb-0.5 flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                    selectedTab === id
                      ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ProviderIcon
                      providerId={id}
                      preset={getConnectionPreset(id, settings.providers[id])?.key}
                      model={settings.providers[id]?.customModel}
                      size={14}
                    />
                    <span className="truncate">{label}</span>
                  </span>
                  <span
                    id={statusId}
                    className="sr-only"
                  >
                    {statusLabel}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      state === 'verified'
                        ? 'bg-[var(--success)]'
                        : state === 'error'
                          ? 'bg-[var(--danger)]'
                          : state === 'unverified'
                            ? 'bg-[var(--warning)]'
                            : 'bg-[var(--border-strong)]'
                    }`}
                    title={statusLabel}
                  />
                </button>
              );
            })}
            <button
              type="button"
              id="settings-add-openrouter"
              aria-current={
                selectedTab === '__new__' && newConnectionEntry === 'openrouter'
                  ? 'page'
                  : undefined
              }
              onClick={() => handleOpenNewConnection('openrouter')}
              className={`settings-nav-item mb-0.5 flex w-full items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-[12px] font-medium transition-colors ${
                selectedTab === '__new__' && newConnectionEntry === 'openrouter'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Add OpenRouter…</span>
            </button>
            <button
              type="button"
              aria-current={
                selectedTab === '__new__' && newConnectionEntry !== 'openrouter'
                  ? 'page'
                  : undefined
              }
              onClick={() => handleOpenNewConnection()}
              className={`settings-nav-item mb-0.5 flex w-full items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-[12px] font-medium transition-colors ${
                selectedTab === '__new__' && newConnectionEntry !== 'openrouter'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Add OpenAI-compatible…</span>
            </button>

            <div className="my-2 border-t border-[var(--border-subtle)]" />
            <button
              id="settings-tab-general"
              type="button"
              aria-current={selectedTab === 'general' ? 'page' : undefined}
              onClick={() => selectTab('general')}
              className={`settings-nav-item flex w-full items-center rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'general'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              Agent &amp; Behavior
            </button>
            <button
              id="settings-tab-diagnostics"
              type="button"
              aria-current={selectedTab === 'diagnostics' ? 'page' : undefined}
              onClick={() => selectTab('diagnostics')}
              className={`settings-nav-item flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'diagnostics'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <Activity className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Diagnostics
            </button>
          </nav>

          {/* Content */}
          <div className="min-w-0 flex-1 overflow-y-auto p-5">
            {showStartHere && (
              <div
                id="settings-start-here"
                className="mb-4 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3.5 py-3"
              >
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  No model connected yet — choose one way to start
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  You only need one. You can add others later and switch models per
                  thread.
                </p>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => selectTab('clis')}
                    className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)]"
                  >
                    <Terminal
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold text-[var(--text-primary)]">
                        Use a local AI app
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
                        Already signed in to Claude Code, Codex, CodeBuddy, or another
                        CLI? Nothing to paste.
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectTab(DEFAULT_DEEPSEEK_CONNECTION_ID)}
                    className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)]"
                  >
                    <Zap
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold text-[var(--text-primary)]">
                        Use an API key
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
                        DeepSeek, OpenRouter, Groq, Anthropic, OpenAI, or a local server.
                        Paste the key on the next screen.
                      </span>
                    </span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    setHelpOpen(true);
                  }}
                  className="mt-2 inline-flex min-h-6 items-center text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                >
                  Not sure which to pick? Open the setup guide
                </button>
              </div>
            )}
            {selectedTab === 'clis' ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Local AI apps
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      Use the AI CLI tools you already have — no API key needed.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isDetectingClis || !isTauriRuntime()}
                    title={
                      !isTauriRuntime()
                        ? 'Local AI apps are detected in the NexusAgent desktop app only'
                        : undefined
                    }
                    onClick={() => {
                      void detectClis();
                      void loadCliInstallPlans();
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isDetectingClis ? 'animate-spin' : ''}`}
                    />
                    Re-detect
                  </button>
                </div>

                {!isTauriRuntime() && (
                  <div
                    role="note"
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
                  >
                    Local AI apps are detected in the NexusAgent desktop app only. In browser
                    preview, connect an AI provider (for example OpenRouter) instead.
                  </div>
                )}

                {isTauriRuntime() && CLI_TOOL_KEYS.map((key) => {
                  const status = cliStatuses.find((s) => s.provider === key);
                  const cfg = settings.cliProviders[key];
                  const meta = CLI_META[key];
                  const connection = !isTauriRuntime()
                    ? {
                        key: 'not_installed' as const,
                        label: 'Desktop app only',
                        detail:
                          'Local AI app detection runs in the NexusAgent desktop app.',
                        tone: 'muted' as const,
                        canSignIn: false,
                      }
                    : getCliConnectionState(status, isDetectingClis);

                  return (
                    <div
                      key={key}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <ProviderBadge providerId={key} size={26} />
                          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                            {meta.title}
                          </span>
                          <span
                            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]"
                            title={connection.detail}
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${cliStatusDotClass(connection.tone)}`}
                              aria-hidden="true"
                            />
                            {connection.label}
                          </span>
                          {status?.version && (
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {status.version}
                            </span>
                          )}
                        </div>

                        {(() => {
                          const busy = cliAuthBusy[key];
                          if (busy) {
                            return (
                              <span
                                role="status"
                                aria-live="polite"
                                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)]"
                              >
                                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                {busy === 'signing_in' ? 'Signing in…' : 'Signing out…'}
                              </span>
                            );
                          }
                          if (connection.canSignIn) {
                            return (
                              <button
                                type="button"
                                disabled={!isTauriRuntime() || !status?.installed}
                                title={
                                  !isTauriRuntime()
                                    ? 'Signing in opens an external terminal and requires the Tauri desktop app'
                                    : !status?.installed
                                      ? 'CLI not detected — install it or set the binary path first'
                                      : `Run ${status?.loginCommand ?? 'login'} in a terminal`
                                }
                                onClick={() => void launchLogin(key)}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <LogIn className="h-3 w-3 text-[var(--accent)]" />
                                Sign in
                              </button>
                            );
                          }
                          if (connection.key === 'connected') {
                            return (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={!isTauriRuntime() || !status?.installed}
                                  title="Sign out of this CLI and clear its stored credentials"
                                  onClick={() => void launchLogout(key)}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <LogOut className="h-3 w-3 text-[var(--text-muted)]" />
                                  Sign out
                                </button>
                                <button
                                  type="button"
                                  disabled={!isTauriRuntime() || !status?.installed}
                                  title="Sign out, then sign in with another account"
                                  onClick={() => void switchCliAccount(key)}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <ArrowLeftRight className="h-3 w-3" />
                                  Switch account
                                </button>
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </div>

                      {!status?.installed && (
                        <CliInstallBox tool={key} title={meta.title} />
                      )}

                      {connection.key !== 'connected' && status?.installed && (
                        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                          {connection.detail}
                        </p>
                      )}

                      <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-2.5 py-2">
                        <summary className="flex min-h-7 cursor-pointer select-none items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          <ChevronRight className="h-3 w-3" />
                          Advanced
                          <span className="font-normal text-[var(--text-muted)]">
                            · program path, launch flags, overrides
                          </span>
                        </summary>
                        <div className="mt-2 space-y-2.5">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                            Program path (optional)
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input name="settingsmodal-program-path-optional"
                              aria-label="Program path (optional)"
                              type="text"
                              value={cfg.binaryPath}
                              onChange={(e) =>
                                updateCliSettings(key, { binaryPath: e.target.value })
                              }
                              onBlur={() => void detectClis()}
                              placeholder="Detected automatically"
                              className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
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
                          <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                            Extra launch options (optional)
                          </div>
                          <input name="settingsmodal-extra-launch-options-optional"
                            aria-label="Extra launch options (optional)"
                            type="text"
                            value={cfg.customArgs}
                            onChange={(e) =>
                              updateCliSettings(key, { customArgs: e.target.value })
                            }
                            placeholder="Optional — leave empty for defaults"
                            title={meta.argsHint}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                          />
                        </div>
                      </div>

                      <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/50 px-2.5 py-2 text-[11px] text-[var(--text-muted)]">
                        <summary className="flex min-h-7 cursor-pointer select-none items-center font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          Model &amp; runtime overrides (optional)
                        </summary>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Custom models (comma separated)
                            </div>
                            <input name="settingsmodal-custom-models-comma-separated"
                              aria-label="Custom models (comma separated)"
                              type="text"
                              value={cfg.customModels ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { customModels: e.target.value })
                              }
                              placeholder="Added to the model picker"
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Effort levels override
                            </div>
                            <input name="settingsmodal-effort-levels-override"
                              aria-label="Effort levels override"
                              type="text"
                              value={cfg.effortValues ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { effortValues: e.target.value })
                              }
                              placeholder={
                                status?.capabilities?.effortValues?.length
                                  ? `Detected: ${status.capabilities.effortValues.join(', ')}`
                                  : 'Auto-detected from the CLI'
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Run timeout (minutes, 0 = no limit)
                            </div>
                            <input name="settingsmodal-run-timeout-in-minutes"
                              aria-label="Run timeout in minutes"
                              type="number"
                              min={0}
                              value={cfg.timeoutMinutes ?? 0}
                              onChange={(e) =>
                                updateCliSettings(key, {
                                  timeoutMinutes: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Model flag override
                            </div>
                            <input name="settingsmodal-model-flag-override"
                              aria-label="Model flag override"
                              type="text"
                              value={cfg.modelFlag ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { modelFlag: e.target.value })
                              }
                              placeholder={
                                status?.capabilities?.modelFlag
                                  ? `Detected: ${status.capabilities.modelFlag} (type "none" to disable)`
                                  : 'Auto-detected from --help'
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Effort flag override
                            </div>
                            <input name="settingsmodal-effort-flag-override"
                              aria-label="Effort flag override"
                              type="text"
                              title="Flag used to pass the effort level. Use {value} where the level goes, for example -c model_reasoning_effort={value}."
                              value={cfg.effortFlag ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { effortFlag: e.target.value })
                              }
                              placeholder={
                                status?.capabilities?.effortFlag
                                  ? `Detected: ${status.capabilities.effortFlag} (type "none" to disable)`
                                  : 'Auto-detected from --help'
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Context window hint
                            </div>
                            <input name="settingsmodal-context-window-hint"
                              aria-label="Context window hint"
                              type="text"
                              value={cfg.contextWindow ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { contextWindow: e.target.value })
                              }
                              placeholder="e.g. 200k (optional)"
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                        </div>
                        <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                          Detected from this CLI: model flag{' '}
                          <code className="font-mono">
                            {status?.capabilities?.modelFlag ?? 'none'}
                          </code>{' '}
                          · effort flag{' '}
                          <code className="font-mono">
                            {status?.capabilities?.effortFlag ?? 'none'}
                          </code>{' '}
                          · {status?.models?.length ?? 0} model
                          {(status?.models?.length ?? 0) === 1 ? '' : 's'} discovered
                          {status?.modelsError ? ` · ${status.modelsError}` : ''}
                        </p>
                      </details>

                      <details className="text-[11px] text-[var(--text-muted)]">
                        <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                          Technical details
                        </summary>
                        <div className="mt-1 break-all font-mono">
                          {cliPreviews[key] ? (
                            <>
                              Resolved: {cliPreviews[key]!.binary}{' '}
                              {cliPreviews[key]!.args.join(' ')}
                              {' · '}
                              {cliPreviews[key]!.promptTransport === 'stdin'
                                ? 'Prompt via stdin'
                                : cliPreviews[key]!.promptTransport === 'argv-positional'
                                  ? 'Prompt as final positional argument'
                                  : 'Prompt as CLI argument'}
                            </>
                          ) : (
                            <>Default: {meta.defaultCmd}</>
                          )}
                        </div>
                      </details>
                        </div>
                      </details>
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
                    MCP servers give the assistant extra tools, such as file access or API
                    lookups. Use a local process (stdio) or a remote endpoint (Streamable HTTP
                    or legacy SSE). Direct API chats and the Claude Code, CodeBuddy, GitHub
                    Copilot, Codex, and OpenCode CLIs receive these servers automatically;
                    Antigravity, Cline, Gemini, Kilo, Pi, and Hermes keep their own MCP settings.
                  </p>
                  {!isTauriRuntime() && (
                    <div
                      role="note"
                      className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
                    >
                      MCP servers are managed by the NexusAgent desktop app. Browser preview is
                      view-only; adding, editing and testing servers requires the desktop app.
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Browser automation
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Give the assistant a real browser to open pages, click, type, and read
                    console errors. Requires Node.js (<code>npx</code>) on this computer;
                    Playwright downloads its own browser on first run. Browser tools use the
                    same approval prompt as other MCP tools.
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {BROWSER_MCP_PRESETS.map((preset) => {
                      const installed = isBrowserMcpPresetInstalled(
                        settings.mcpServers,
                        preset,
                      );
                      return (
                        <button
                          key={preset.key}
                          id={`mcp-preset-${preset.key}`}
                          type="button"
                          disabled={installed || !isTauriRuntime()}
                          title={
                            !isTauriRuntime()
                              ? 'MCP servers require the NexusAgent desktop app'
                              : installed
                                ? `${preset.name} is already configured`
                                : preset.description
                          }
                          onClick={() => handleAddBrowserMcpPreset(preset)}
                          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-55"
                        >
                          <Plus className="h-3 w-3" />
                          {installed ? `${preset.name} added` : `Add ${preset.name}`}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {settings.mcpServers.length === 0 && (
                  <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-5 text-center text-[12px] text-[var(--text-muted)]">
                    No MCP servers configured yet. Local example: name <code>filesystem</code>,
                    command <code>npx</code>, args <code>-y @modelcontextprotocol/server-filesystem .</code>
                    — or choose a remote transport and enter its endpoint URL.
                  </div>
                )}

                {settings.mcpServers.map((server) => {
                  const result = mcpResults[server.id];
                  const isTesting = testingMcpId === server.id;
                  const health = mcpServerHealth({
                    name: server.name,
                    enabled: server.enabled,
                    testResult: result,
                    statusErrors: mcpStatus?.errors ?? [],
                  });
                  return (
                    <div
                      key={server.id}
                      className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <McpBadge server={server} size={26} />
                          <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {server.name}
                          </span>
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${health.dotClass}`}
                            role="img"
                            aria-label={health.title}
                            title={health.title}
                          />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (server.enabled) {
                                void disconnectMcpServer(server.id);
                              }
                              setMcpResults((prev) => {
                                const next = { ...prev };
                                delete next[server.id];
                                return next;
                              });
                              updateSettings({
                                mcpServers: settings.mcpServers.map((s) =>
                                  s.id === server.id
                                    ? { ...s, enabled: !s.enabled }
                                    : s,
                                ),
                              });
                            }}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
                          >
                            {server.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            disabled={isTesting}
                            onClick={() => void handleTestMcpServer(server.id)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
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
                            onClick={() => void handleStartEditMcp(server.id)}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${server.name}`}
                            title="Remove server"
                            onClick={() => {
                              void disconnectMcpServer(server.id);
                              void deleteMcpServerEnvSecrets(server).catch(() => undefined);
                              void deleteMcpServerHeaderSecrets(server).catch(() => undefined);
                              setMcpResults((prev) => {
                                const next = { ...prev };
                                delete next[server.id];
                                return next;
                              });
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
                        {server.transport === 'http' || server.transport === 'sse'
                          ? `${server.transport.toUpperCase()} ${server.url ?? ''}`
                          : `${server.command} ${server.args.join(' ')}`}
                      </div>
                      {result && (
                        <div className="rounded-lg bg-[var(--bg-elevated)] p-2.5 text-[12px]">
                          {result.error ? (
                            <div className="text-[var(--danger)]">{result.error}</div>
                          ) : (
                            <>
                              <div className="mb-1.5 font-medium text-[var(--success)]">
                                Connected · {result.toolNames.length} tool(s)
                              </div>
                              {result.toolNames.length > 0 && (
                                <div className="flex max-h-24 flex-wrap gap-x-2.5 gap-y-0.5 overflow-y-auto font-mono text-[11px] text-[var(--text-secondary)]">
                                  {result.toolNames.slice(0, 50).map((name) => (
                                    <span key={name}>{name}</span>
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
                  <div className="flex items-center gap-2">
                    <McpIcon
                      server={{
                        name: mcpName,
                        command: mcpCommand,
                        args: mcpArgs.split(/\s+/).filter(Boolean),
                        url: mcpUrl,
                      }}
                      size={15}
                      className="text-[var(--text-secondary)]"
                    />
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {editingMcpId ? 'Edit MCP Server' : 'Add MCP Server'}
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input name="settingsmodal-server-name"
                      aria-label="Server name"
                      type="text"
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder="Server name (e.g. filesystem)"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <select name="settingsmodal-field-2018"
                      value={mcpTransport}
                      onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                      aria-label="MCP transport"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="stdio">Local process (stdio)</option>
                      <option value="http">Remote · Streamable HTTP</option>
                      <option value="sse">Remote · SSE (legacy)</option>
                    </select>
                  </div>
                  {mcpTransport === 'stdio' ? (
                    <>
                      <input name="settingsmodal-command"
                        aria-label="Command"
                        type="text"
                        value={mcpCommand}
                        onChange={(e) => setMcpCommand(e.target.value)}
                        placeholder="Command (e.g. npx, node, uvx, python)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <input name="settingsmodal-arguments"
                        aria-label="Arguments"
                        type="text"
                        value={mcpArgs}
                        onChange={(e) => setMcpArgs(e.target.value)}
                        placeholder="Arguments (e.g. -y @modelcontextprotocol/server-memory)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <textarea name="settingsmodal-environment-secrets"
                        aria-label="Environment secrets"
                        value={mcpEnvText}
                        onChange={(e) => setMcpEnvText(e.target.value)}
                        rows={2}
                        placeholder="Environment secrets (KEY=VALUE per line, stored in OS keychain)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      {editingMcpId && mcpUnloadedKeys.length > 0 && (
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Stored secrets that could not be read ({mcpUnloadedKeys.join(', ')}) are
                          kept unchanged if left empty.
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <input name="settingsmodal-server-url"
                        aria-label="Server URL"
                        type="text"
                        value={mcpUrl}
                        onChange={(e) => setMcpUrl(e.target.value)}
                        placeholder={
                          mcpTransport === 'http'
                            ? 'Server URL (e.g. https://example.com/mcp)'
                            : 'SSE URL (e.g. https://example.com/sse)'
                        }
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <textarea name="settingsmodal-http-headers"
                        aria-label="HTTP headers"
                        value={mcpHeadersText}
                        onChange={(e) => setMcpHeadersText(e.target.value)}
                        rows={2}
                        placeholder="HTTP headers (Authorization: Bearer … per line, stored in OS keychain)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      {editingMcpId && mcpUnloadedHeaderKeys.length > 0 && (
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Stored headers that could not be read (
                          {mcpUnloadedHeaderKeys.join(', ')}) are kept unchanged if left empty.
                        </div>
                      )}
                    </>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!isTauriRuntime()}
                      title={
                        !isTauriRuntime()
                          ? 'MCP servers require the NexusAgent desktop app'
                          : undefined
                      }
                      onClick={() => void handleAddMcpServer()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {editingMcpId ? 'Save Changes' : 'Add Server'}
                    </button>
                    {editingMcpId && (
                      <button
                        type="button"
                        onClick={resetMcpForm}
                        className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                {!isTauriRuntime() && (
                  <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <Zap className="h-3.5 w-3.5" />
                    MCP connections run inside the Tauri desktop runtime.
                  </div>
                )}
              </div>
            ) : selectedTab === 'general' ? (
              <div className="space-y-5">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Agent &amp; Behavior
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    Permissions, approvals, response style, notifications, and updates.
                    Changes apply immediately.
                  </p>
                </div>
                <div>
                  <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Permissions — how much the assistant can do without asking
                  </div>
                  <p className="mb-2 text-[11px] text-[var(--text-muted)]">
                    Applies to all threads by default; you can change it for the current
                    thread from the composer. Changing it here resets per-thread overrides.
                  </p>
                  <details className="mb-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                      How this maps to each local app
                    </summary>
                    <p className="mt-1">
                      Local AI app wrappers also receive this permission mode and map it to each provider’s native flags. With the approval bridge on (below), Claude Code, CodeBuddy, and Codex route their Ask and Auto-edit permission prompts to NexusAgent’s approval dialog through a loopback bridge; other CLIs still run headless (unapproved actions are denied). Custom args keep those flags enforced.
                    </p>
                  </details>
                  <div className="grid grid-cols-2 gap-2">
                    {(Object.keys(PERMISSION_MODE_LABELS) as import('../types').PermissionMode[]).map(
                      (mode) => {
                        const toolKey = activeThreadProviderId
                          ? getCliToolKey(activeThreadProviderId) ?? undefined
                          : undefined;
                        const claudeBridge = settings.cliApprovalBridge !== false;
                        return (
                          <div
                            key={mode}
                            className={`rounded-xl border p-3 transition-colors ${
                              settings.permissionMode === mode
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            <button
                              type="button"
                              aria-pressed={settings.permissionMode === mode}
                              onClick={() => void handlePermissionModeSelect(mode)}
                              className="w-full text-left"
                            >
                              <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                {getPermissionModeLabel(mode)}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                                {getPermissionModeSummary(mode)}
                              </div>
                            </button>
                            <details className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                              <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                                Details
                              </summary>
                              <div className="mt-1">
                                {renderInlineCode(getPermissionModeDescription(mode))}
                              </div>
                              {toolKey ? (
                                <div className="mt-1.5">
                                  <span className="font-medium text-[var(--text-secondary)]">
                                    In {CLI_TOOL_LABELS[toolKey]}:
                                  </span>{' '}
                                  {renderInlineCode(
                                    getPermissionModeDescription(mode, toolKey, claudeBridge),
                                  )}
                                </div>
                              ) : null}
                            </details>
                          </div>
                        );
                      },
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Let local apps ask NexusAgent before running tools
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        Claude Code, CodeBuddy and Codex show NexusAgent&apos;s approval
                        dialog instead of being blocked when they need permission.
                      </div>
                      <details className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                          Technical details
                        </summary>
                        <p className="mt-1">
                          In Ask and Auto-edit modes, Claude Code (MCP permission tool),
                          CodeBuddy (PreToolUse hook), and Codex (PermissionRequest hook)
                          route their permission prompts through a loopback bridge. Takes
                          effect on the next run. Plan is read-only and Full auto skips
                          prompts.
                        </p>
                      </details>
                    </div>
                    <button
                      type="button"
                      id="settings-cli-approval-bridge"
                      role="switch"
                      aria-checked={settings.cliApprovalBridge !== false}
                      aria-label="Route CLI permission prompts to NexusAgent"
                      onClick={() =>
                        updateSettings({ cliApprovalBridge: settings.cliApprovalBridge === false })
                      }
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        settings.cliApprovalBridge !== false
                          ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                          : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                          settings.cliApprovalBridge !== false
                            ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                            : 'translate-x-0 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div
                  id="settings-subagents-card"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Subagents (direct API chats)
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        Let the model spawn subagents on its own. Off by default: you
                        can still enable subagents for one message by mentioning{' '}
                        <code className="font-mono">@explore</code>,{' '}
                        <code className="font-mono">@plan</code>,{' '}
                        <code className="font-mono">@general</code> or a custom{' '}
                        <code className="font-mono">@agent</code>, or with{' '}
                        <code className="font-mono">/subagent &lt;agent&gt; &lt;task&gt;</code>.
                        Local AI apps manage their own subagents.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-subagents-auto"
                      role="switch"
                      aria-checked={Boolean(settings.subagentsAuto)}
                      aria-label="Let the model spawn subagents automatically"
                      onClick={() =>
                        updateSettings({ subagentsAuto: !settings.subagentsAuto })
                      }
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        settings.subagentsAuto
                          ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                          : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                          settings.subagentsAuto
                            ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                            : 'translate-x-0 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      Available agents
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                      Built-in agents plus custom Markdown agents from{' '}
                      <code className="font-mono">.agents/agents/</code> in the workspace
                      and <code className="font-mono">~/.nexus/agents/</code>. Project
                      agents override user agents and built-ins with the same name.
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {registeredSubagents.map((agent) => (
                        <li
                          key={agent.name}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-2.5 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Bot
                              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                              aria-hidden="true"
                            />
                            <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                              @{agent.name}
                            </span>
                            <span className="rounded-md bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                              {agent.source === 'builtin'
                                ? 'Built-in'
                                : agent.source === 'project'
                                  ? 'Project'
                                  : 'User'}
                            </span>
                            {agent.model && (
                              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                model: {agent.model}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                            {agent.description}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                            <span className="break-all">
                              {agent.tools && agent.tools.length > 0
                                ? `tools: ${agent.tools.join(', ')}`
                                : 'tools: all workspace tools allowed by the permission mode'}
                            </span>
                            {agent.isolation === 'worktree' && (
                              <span className="break-all">isolation: worktree</span>
                            )}
                            {agent.mcpServers && agent.mcpServers.length > 0 && (
                              <span className="break-all">
                                mcp: {agent.mcpServers.join(', ')}
                              </span>
                            )}
                            {agent.skills && agent.skills.length > 0 && (
                              <span className="break-all">
                                skills: {agent.skills.join(', ')}
                              </span>
                            )}
                            {agent.path && (
                              <span className="break-all">
                                {agent.relativePath ?? agent.path}
                              </span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {(customAgentErrors ?? []).length > 0 && (
                      <div className="mt-2 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
                        <div className="font-medium">Some agent files were skipped:</div>
                        {(customAgentErrors ?? []).map((issue) => (
                          <div key={issue.path} className="break-all font-mono">
                            {issue.path}: {issue.error}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  id="settings-skills-card"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Skills{skills.length > 0 ? ` (${skills.length})` : ''}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        <code className="font-mono">SKILL.md</code> workflows loaded from{' '}
                        <code className="font-mono">.agents/skills</code>,{' '}
                        <code className="font-mono">.codex/skills</code>,{' '}
                        <code className="font-mono">.claude/skills</code>,{' '}
                        <code className="font-mono">.nexus/skills</code> and{' '}
                        <code className="font-mono">.gemini/skills</code> in the workspace and
                        your home folder. Type <code className="font-mono">/skill-name</code> in
                        the composer to run one. A skill that is turned off is hidden from the
                        model and from the <code className="font-mono">/</code> menu.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-skills-reload"
                      disabled={skillsReloading}
                      onClick={() => {
                        setSkillsReloading(true);
                        void refreshSkills().finally(() => setSkillsReloading(false));
                      }}
                      className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${skillsReloading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      Reload
                    </button>
                  </div>
                  <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                    {skills.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-4 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        No skills found yet. Add a folder with a{' '}
                        <code className="font-mono">SKILL.md</code> file (YAML frontmatter with{' '}
                        <code className="font-mono">name</code> and{' '}
                        <code className="font-mono">description</code>, then Markdown
                        instructions) under{' '}
                        <code className="font-mono">.agents/skills/&lt;name&gt;/SKILL.md</code> in
                        your workspace or{' '}
                        <code className="font-mono">~/.agents/skills/&lt;name&gt;/SKILL.md</code>{' '}
                        for every project — the other supported folders are{' '}
                        <code className="font-mono">.codex/skills</code>,{' '}
                        <code className="font-mono">.claude/skills</code>,{' '}
                        <code className="font-mono">.nexus/skills</code> and{' '}
                        <code className="font-mono">.gemini/skills</code>. Press Reload after
                        adding one.
                      </div>
                    ) : (
                      <ul className="space-y-1.5">
                        {skills.map((skill) => {
                          const disabled = isSkillDisabled(skill, settings.disabledSkills);
                          const relativePath = skill.relativePath;
                          return (
                            <li
                              key={skill.path}
                              className={`rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-2.5 py-2 transition-opacity ${
                                disabled ? 'opacity-60' : ''
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                                      /{skill.name}
                                    </span>
                                    <span className="rounded-md bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                      {relativePath ? 'Project' : 'User'}
                                    </span>
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                      {skillSourceLabel(skill)}
                                    </span>
                                  </div>
                                  <div className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                                    {skill.description || 'No description in SKILL.md'}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span className="min-w-0 break-all font-mono text-[11px] text-[var(--text-muted)]">
                                      {relativePath ?? skill.path}
                                    </span>
                                    {relativePath && (
                                      <button
                                        type="button"
                                        onClick={() => void revealWorkspaceEntry(relativePath)}
                                        className="inline-flex min-h-7 items-center rounded-md px-1.5 text-[11px] font-medium text-[var(--text-secondary)] underline decoration-[var(--border-strong)] underline-offset-2 transition-colors hover:text-[var(--text-primary)]"
                                      >
                                        Reveal folder
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void navigator.clipboard
                                          ?.writeText(skill.path)
                                          .then(() =>
                                            useAppStore
                                              .getState()
                                              .pushToast('success', 'Copied skill path.'),
                                          )
                                          .catch(() =>
                                            useAppStore.getState().pushToast('info', skill.path),
                                          );
                                      }}
                                      className="inline-flex min-h-7 items-center rounded-md px-1.5 text-[11px] font-medium text-[var(--text-secondary)] underline decoration-[var(--border-strong)] underline-offset-2 transition-colors hover:text-[var(--text-primary)]"
                                    >
                                      Copy path
                                    </button>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={!disabled}
                                  aria-label={`Skill ${skill.name}`}
                                  title={
                                    disabled
                                      ? 'Turned off — hidden from the model and the / menu'
                                      : 'Enabled'
                                  }
                                  onClick={() => toggleSkillDisabled(skill.path, !disabled)}
                                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                                    !disabled
                                      ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                                      : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                                  }`}
                                >
                                  <span
                                    className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                                      !disabled
                                        ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                                        : 'translate-x-0 bg-[var(--text-muted)]'
                                    }`}
                                  />
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Desktop notifications when a reply finishes
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        Get a system notification when a reply ends or fails while
                        NexusAgent is in the background. Clicking it returns to that
                        thread. Mute individual threads from the sidebar.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-notify-turn-end"
                      role="switch"
                      aria-checked={settings.notifyOnTurnEnd !== false}
                      aria-label="Notify when a reply finishes"
                      onClick={() =>
                        updateSettings({
                          notifyOnTurnEnd: settings.notifyOnTurnEnd === false,
                        })
                      }
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        settings.notifyOnTurnEnd !== false
                          ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                          : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                          settings.notifyOnTurnEnd !== false
                            ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                            : 'translate-x-0 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                    <label
                      htmlFor="settings-monthly-budget"
                      className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]"
                    >
                      Monthly budget warning (USD)
                    </label>
                    <input name="settingsmodal-settings-monthly-budget"
                      id="settings-monthly-budget"
                      type="number"
                      min={0}
                      step={1}
                      value={settings.monthlyBudgetUsd || ''}
                      placeholder="Off"
                      onChange={(e) =>
                        updateSettings({
                          monthlyBudgetUsd: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-40 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Estimated from provider catalog prices × reported tokens. NexusAgent
                      warns at 80% and 100% of this month&apos;s spend; it never blocks a
                      request. Leave empty to turn warnings off.
                    </p>
                  </div>
                </div>

                <div
                  id="settings-update-card"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        NexusAgent v{__APP_VERSION__}
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)]" aria-live="polite">
                        {getUpdateSummary(updateState, isTauriRuntime())}
                      </div>
                    </div>
                    {updateState.kind === 'available' ? (
                      updateState.url && !isTauriRuntime() ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (updateState.url) void handleOpenReleasePage(updateState.url);
                          }}
                          className="shrink-0 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                        >
                          Download v{updateState.version}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleInstallUpdate()}
                          className="shrink-0 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                        >
                          Download &amp; install v{updateState.version}
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        disabled={
                          updateState.kind !== 'idle' &&
                          updateState.kind !== 'up-to-date' &&
                          updateState.kind !== 'error'
                        }
                        onClick={() => void handleCheckUpdates()}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium disabled:opacity-50 ${
                          updateState.kind === 'error'
                            ? 'border-[var(--primary-bg)] bg-[var(--primary-bg)] text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]'
                            : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent)]'
                        }`}
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${updateState.kind === 'checking' ? 'animate-spin' : ''}`}
                        />
                        {getUpdateButtonLabel(updateState)}
                      </button>
                    )}
                  </div>
                  {updateState.kind === 'error' && (
                    <div
                      role="alert"
                      className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] leading-snug text-[var(--danger)]"
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">{updateState.message}</span>
                    </div>
                  )}
                  {updateState.kind === 'downloading' && (
                    <div
                      className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]"
                      role="progressbar"
                      tabIndex={0}
                      aria-label="Update download progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={updateState.percent ?? undefined}
                    >
                      <div
                        className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
                        style={{ width: `${updateState.percent ?? 10}%` }}
                      />
                    </div>
                  )}
                  {updateState.kind === 'available' && updateState.notes && (
                    <details className="mt-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      <summary className="inline-flex min-h-7 cursor-pointer select-none items-center text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                        What&apos;s new
                      </summary>
                      <div className="mt-1 whitespace-pre-wrap">{updateState.notes}</div>
                    </details>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Mode (CLIs &amp; Direct API)
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={settings.promptMode === 'agentic'}
                      onClick={() => updateSettings({ promptMode: 'agentic' })}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        settings.promptMode === 'agentic'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Agent Mode
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                        The model reads files, edits the workspace, and runs
                        commands according to your permission mode. Every edit
                        shows up as a reviewable diff and previews update live.
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.promptMode === 'chat'}
                      onClick={() => updateSettings({ promptMode: 'chat' })}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        settings.promptMode === 'chat'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Chat Mode
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                        Conversational assistant with clean Markdown and optional
                        artifacts.
                      </div>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Temperature ({settings.temperature.toFixed(1)})
                    </div>
                    <input name="settingsmodal-temperature"
                      aria-label="Temperature"
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={settings.temperature}
                      onChange={(e) =>
                        updateSettings({ temperature: Number.parseFloat(e.target.value) })
                      }
                      className="h-7 w-full accent-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      0 = focused and repeatable, 1 = more varied. 0.2–0.7 works well for
                      coding.
                    </p>
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Max Output Tokens
                    </div>
                    <input
                      id="settings-max-output-tokens"
                      name="maxOutputTokens"
                      aria-label="Max output tokens"
                      type="number"
                      min={256}
                      max={131072}
                      step={256}
                      value={settings.maxTokens}
                      onChange={(e) =>
                        updateSettings({
                          maxTokens: Math.max(256, Number(e.target.value) || 4096),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Longest reply the model may return, in tokens. Default is 16384;
                      4096 is a safe lower setting.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Default Reasoning Effort (threads can override per model)
                    </div>
                    <select name="settingsmodal-default-reasoning-effort"
                      aria-label="Default reasoning effort"
                      value={settings.reasoningEffort ?? ''}
                      onChange={(e) =>
                        updateSettings({
                          reasoningEffort: e.target.value || undefined,
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="">Default (provider decides)</option>
                      {sortEffortLevels(globalEffortOptions).map((level) => (
                        <option key={level} value={level}>
                          {effortLevelLabel(level)}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      How long a reasoning model may think before answering. Higher is
                      slower and usually better on hard tasks.
                    </p>
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Max Tool Rounds per Turn
                    </div>
                    <input name="settingsmodal-max-tool-rounds-per-turn"
                      aria-label="Max tool rounds per turn"
                      type="number"
                      min={1}
                      max={60}
                      value={settings.maxToolRounds ?? 20}
                      onChange={(e) =>
                        updateSettings({
                          maxToolRounds: Math.min(
                            60,
                            Math.max(1, Number(e.target.value) || 20),
                          ),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Safety cap on tool steps per reply (read → edit → test). 20 is
                      enough for most tasks.
                    </p>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Additional System Instructions
                  </div>
                  <textarea name="settingsmodal-additional-system-instructions"
                    aria-label="Additional system instructions"
                    rows={3}
                    value={settings.customSystemPrompt}
                    onChange={(e) =>
                      updateSettings({ customSystemPrompt: e.target.value })
                    }
                    placeholder="Optional coding conventions, preferred frameworks, or response style…"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                  <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                    Added to every conversation. Good for house rules, frameworks, or a
                    preferred response style.
                  </p>
                </div>
              </div>
            ) : selectedTab === '__new__' ? (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Add OpenAI-compatible connection
                  </h3>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Connect DeepSeek, OpenRouter, Groq, Ollama, LM Studio, or any
                    OpenAI-compatible endpoint. Each connection keeps its own base URL,
                    model, and API key — {isTauriRuntime()
                      ? 'stored in your OS keychain.'
                      : 'kept in browser storage in preview (the desktop app uses the OS keychain).'}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="new-connection-preset"
                    className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]"
                  >
                    Preset
                  </label>
                  <select name="settingsmodal-new-connection-preset"
                    id="new-connection-preset"
                    value={newPresetKey}
                    onChange={(e) => handleNewPresetChange(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  >
                    {API_CONNECTION_PRESETS.map((preset) => (
                      <option key={preset.key} value={preset.key}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                    Presets fill in the base URL and a typical model — you can change both
                    below.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Connection Name
                    </div>
                    <input name="settingsmodal-connection-name"
                      aria-label="Connection name"
                      type="text"
                      value={newConnName}
                      onChange={(e) => setNewConnName(e.target.value)}
                      placeholder={
                        getApiConnectionPreset(newPresetKey)?.name ?? 'DeepSeek Work'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Key
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="new-connection-api-key"
                        name="newConnectionApiKey"
                        aria-label="API key"
                        autoComplete="off"
                        spellCheck={false}
                        type={showKey.__new__ ? 'text' : 'password'}
                        value={newConnKey}
                        onChange={(e) => {
                          setNewConnKey(e.target.value);
                          setNewConnTest(null);
                        }}
                        placeholder={
                          getApiConnectionPreset(newPresetKey)?.keyPlaceholder ??
                          'Bearer token'
                        }
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pl-3 pr-9 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setShowKey((state) => ({
                            ...state,
                            __new__: !state.__new__,
                          }))
                        }
                        className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        title={showKey.__new__ ? 'Hide key' : 'Show key'}
                        aria-label={showKey.__new__ ? 'Hide API key' : 'Show API key'}
                      >
                        {showKey.__new__ ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                    Base URL
                  </div>
                  <input name="settingsmodal-base-url"
                    aria-label="Base URL"
                    type="text"
                    value={newConnBaseUrl}
                    onChange={(e) => {
                      setNewConnBaseUrl(e.target.value);
                      setNewConnTest(null);
                    }}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Default Model
                    </div>
                    <input name="settingsmodal-default-model"
                      aria-label="Default model"
                      type="text"
                      value={newConnModel}
                      onChange={(e) => {
                        setNewConnModel(e.target.value);
                        setNewConnTest(null);
                      }}
                      placeholder="deepseek-chat"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Protocol
                    </div>
                    <select name="settingsmodal-api-protocol"
                      aria-label="API protocol"
                      value={newConnStyle}
                      onChange={(e) => {
                        setNewConnStyle(e.target.value as OpenAIApiStyle);
                        setNewConnTest(null);
                      }}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="chat_completions">Chat Completions API</option>
                      <option value="responses">Responses API</option>
                    </select>
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Chat Completions uses <code>/chat/completions</code>; Responses uses{' '}
                      <code>/responses</code>.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCreateConnection()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Connection
                  </button>
                  <button
                    type="button"
                    disabled={newConnTest?.state === 'testing'}
                    onClick={() => void handleTestNewConnection()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-soft)] disabled:cursor-wait disabled:opacity-60"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {newConnTest?.state === 'testing' ? 'Testing…' : 'Test connection'}
                  </button>
                  <button
                    type="button"
                    onClick={() => selectTab(DEFAULT_DEEPSEEK_CONNECTION_ID)}
                    className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                  {newConnTest && newConnTest.state !== 'testing' && (
                    <span
                      role={newConnTest.state === 'error' ? 'alert' : 'status'}
                      className={`text-[12px] ${
                        newConnTest.state === 'ok'
                          ? 'text-[var(--success)]'
                          : 'text-[var(--danger)]'
                      }`}
                    >
                      {newConnTest.state === 'ok' ? 'Connection works — ' : ''}
                      {newConnTest.detail}
                    </span>
                  )}
                </div>
              </div>
            ) : selectedTab === 'diagnostics' ? (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Diagnostics
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    App version, runtime, connections, local AI apps and recent errors.
                    API keys are never included — copy this when reporting a problem.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    id="diagnostics-copy-btn"
                    onClick={() => void copyDiagnostics()}
                    className="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {diagnosticsCopied ? 'Copied' : 'Copy diagnostics'}
                  </button>
                  <span
                    role="status"
                    aria-live="polite"
                    className="text-[11px] text-[var(--text-muted)]"
                  >
                    {diagnosticsCopied ? 'Copied to clipboard.' : ''}
                  </span>
                </div>
                <pre
                  id="diagnostics-report"
                  aria-label="Diagnostics report"
                  className="max-h-[440px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]"
                >
                  {diagnosticsReport}
                </pre>
              </div>
            ) : activeProviderCfg && isApiTab && activeProviderId ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <ProviderBadge
                      providerId={activeProviderId}
                      preset={activePreset?.key}
                      model={activeProviderCfg.customModel}
                      size={36}
                      className="mt-0.5"
                    />
                    <div>
                      <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                        {activeIsConnection
                          ? getConnectionLabel(activeProviderId, settings.providers)
                          : getProvider(activeProviderId).displayName}
                      </h3>
                      <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                        {activeIsConnection
                          ? 'Direct API connection — requests go straight to this endpoint with the key below.'
                          : 'Built-in provider — add an API key to use it directly.'}
                      </p>
                    </div>
                  </div>
                  {activeIsConnection &&
                    activeProviderId !== DEFAULT_DEEPSEEK_CONNECTION_ID && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteConnection(activeProviderId)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    )}
                </div>

                {activeIsConnection && (
                  <>
                    <div>
                      <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                        Connection Name
                      </div>
                      <input name="settingsmodal-connection-name-2"
                        aria-label="Connection name"
                        type="text"
                        value={activeProviderCfg.name ?? ''}
                        onChange={(e) =>
                          updateProviderSettings(activeProviderId, {
                            name: e.target.value,
                          })
                        }
                        placeholder={activePreset?.name ?? 'OpenAI-Compatible'}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="active-connection-preset"
                        className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]"
                      >
                        Preset
                      </label>
                      <select name="settingsmodal-active-connection-preset"
                        id="active-connection-preset"
                        value={activePreset?.key ?? ''}
                        onChange={(e) => {
                          if (e.target.value) {
                            handleApplyPreset(activeProviderId, e.target.value);
                          }
                        }}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      >
                        {!activePreset && <option value="">Choose a preset…</option>}
                        {API_CONNECTION_PRESETS.map((preset) => (
                          <option key={preset.key} value={preset.key}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="settings-api-key-input"
                      className="text-[12px] font-medium text-[var(--text-primary)]"
                    >
                      API Key{' '}
                      {activePreset && !activePreset.requiresKey
                        ? '(optional for local servers)'
                        : ''}
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={testingConnection}
                        onClick={() => void handleTestConnection(activeProviderId)}
                        className="inline-flex min-h-7 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                      >
                        {testingConnection ? (
                          <RefreshCw className="h-3 w-3 animate-spin" />
                        ) : (
                          <Zap className="h-3 w-3" />
                        )}
                        {testingConnection ? 'Testing…' : 'Test connection'}
                      </button>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                          keychainAvailable
                            ? 'text-[var(--success)]'
                            : 'text-[var(--text-muted)]'
                        }`}
                        title={
                          isTauriRuntime()
                            ? "API keys are stored in your OS credential vault, never in the app's settings file"
                            : 'Browser preview keeps keys in localStorage; the desktop app uses the OS keychain'
                        }
                      >
                        <ShieldCheck className="h-3 w-3" />
                        {isTauriRuntime()
                          ? keychainBackend
                          : 'Browser preview storage'}
                      </span>
                    </div>
                  </div>
                  {isTauriRuntime() && !keychainAvailable && (
                    <p className="mb-1.5 text-[11px] leading-snug text-[var(--warning)]">
                      {keychainBackend?.includes('libsecret')
                        ? 'No OS keychain detected — install libsecret-tools (e.g. sudo apt install libsecret-tools) and restart NexusAgent. '
                        : 'No OS keychain detected. '}
                      Keys saved now stay in memory for this session only and are lost when the app closes.
                    </p>
                  )}
                  <div className="relative flex items-center">
                    <input name="settingsmodal-settings-api-key-input"
                      id="settings-api-key-input"
                      aria-label="API key"
                      autoComplete="off"
                      spellCheck={false}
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
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pl-3 pr-9 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setShowKey((s) => ({
                          ...s,
                          [selectedTab]: !s[selectedTab],
                        }))
                      }
                      className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      title={showKey[selectedTab] ? 'Hide key' : 'Show key'}
                      aria-label={showKey[selectedTab] ? 'Hide API key' : 'Show API key'}
                    >
                      {showKey[selectedTab] ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  {(() => {
                    if (apiKeyErrors[activeProviderId]) return null;
                    const check = connectionChecks[activeProviderId];
                    if (!check) {
                      const keylessServer = Boolean(activePreset && !activePreset.requiresKey);
                      return isConnectionConfigured(
                        activeProviderId,
                        settings.providers,
                      ) ? (
                        <p className="mt-1.5 text-[11px] text-[var(--warning)]">
                          {keylessServer
                            ? 'Local server — no key required. Use Test connection to verify.'
                            : 'Key saved — not verified yet. Use Test connection to check it.'}
                        </p>
                      ) : null;
                    }
                    if (check.state === 'ok') {
                      return (
                        <p className="mt-1.5 flex items-center gap-1 text-[11px] text-[var(--success)]">
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          Verified {new Date(check.checkedAt).toLocaleTimeString()} ·{' '}
                          {check.modelCount ?? 0} model
                          {(check.modelCount ?? 0) === 1 ? '' : 's'} ·{' '}
                          {check.latencyMs ?? 0} ms
                        </p>
                      );
                    }
                    return (
                      <p className="mt-1.5 flex items-start gap-1 text-[11px] text-[var(--danger)]">
                        <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                        <span className="break-words">
                          Last check failed: {check.detail ?? 'unknown error'}
                        </span>
                      </p>
                    );
                  })()}
                </div>

                <div>
                  <label
                    htmlFor="settings-base-url-input"
                    className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]"
                  >
                    Base URL
                  </label>
                  <input name="settingsmodal-settings-base-url-input"
                    id="settings-base-url-input"
                    aria-label="Base URL"
                    autoComplete="off"
                    spellCheck={false}
                    type="text"
                    value={activeProviderCfg.baseUrl}
                    onChange={(e) =>
                      updateProviderSettings(activeProviderId, {
                        baseUrl: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="settings-default-model-input"
                      className="text-[12px] font-medium text-[var(--text-primary)]"
                    >
                      Default Model
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={loadingModels}
                        onClick={() => void handleFetchModels(activeProviderId)}
                        className="inline-flex min-h-7 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`}
                        />
                        {loadingModels ? 'Fetching…' : 'Fetch Models'}
                      </button>
                    </div>
                  </div>
                  <input name="settingsmodal-settings-default-model-input"
                    id="settings-default-model-input"
                    aria-label="Default model ID"
                    autoComplete="off"
                    spellCheck={false}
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
                        applyModelToActiveThread(
                          activeProviderId,
                          resolveApiModelId(activeProviderId, clean, settings),
                        );
                      }
                    }}
                    placeholder="Model ID (applied to active thread when it uses this provider)"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                  {activeDiscoveredModels.length > 0 && (() => {
                    const catalog = activeProviderCfg.modelCatalog ?? {};
                    const allOptions = activeDiscoveredModels.map((id) => {
                      const meta = catalog[id];
                      const fallback = getApiModelOptions(activeProviderId, settings).find(
                        (option) => option.id === id,
                      );
                      return {
                        id,
                        label: meta?.displayName?.trim() || fallback?.label || id,
                        free: meta?.free ?? fallback?.free,
                        contextLength: meta?.contextLength ?? fallback?.contextLength,
                        contextWindow:
                          fallback?.contextWindow ??
                          (meta?.contextLength
                            ? formatContextWindowSize(meta.contextLength)
                            : undefined),
                        promptPricePerToken: meta?.promptPricePerToken,
                        completionPricePerToken: meta?.completionPricePerToken,
                      };
                    });
                    const filtered = filterModelOptions(
                      allOptions,
                      modelFilter,
                      modelFreeOnly,
                    );
                    const visible = showAllModels ? filtered : filtered.slice(0, 40);
                    return (
                      <div className="mt-2 space-y-1.5">
                        <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 ring-1 ring-transparent focus-within:ring-[var(--accent)]">
                          <Search
                            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                            aria-hidden="true"
                          />
                          <input name="settingsmodal-field-3372"
                            type="text"
                            value={modelFilter}
                            onChange={(e) => {
                              setModelFilter(e.target.value);
                              setShowAllModels(false);
                            }}
                            placeholder={`Filter ${activeDiscoveredModels.length} models…`}
                            aria-label="Filter available models"
                            className="min-w-0 flex-1 bg-transparent py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                          />
                          {modelFilter && (
                            <button
                              type="button"
                              onClick={() => setModelFilter('')}
                              aria-label="Clear model filter"
                              className="rounded-md p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="flex items-center justify-between px-0.5 text-[11px]">
                          <span className="text-[var(--text-muted)]">
                            {modelFreeOnly ? 'Showing free models only' : 'All prices'}
                          </span>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                            <input name="settingsmodal-field-3399"
                              type="checkbox"
                              checked={modelFreeOnly}
                              onChange={(e) => {
                                setModelFreeOnly(e.target.checked);
                                setShowAllModels(false);
                              }}
                              className="h-3 w-3 accent-[var(--accent)]"
                            />
                            Free only
                          </label>
                        </div>
                        {filtered.length === 0 ? (
                          <p className="px-1 py-2 text-[11px] text-[var(--text-muted)]">
                            No models match {modelFilter.trim() ? `“${modelFilter.trim()}”` : 'this filter'}.
                            {modelFreeOnly ? ' Try turning off “Free only”.' : ''}
                          </p>
                        ) : (
                          <div className="relative">
                          <div className="max-h-64 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
                            {visible.map((option) => {
                              const active = activeProviderCfg.customModel === option.id;
                              const free = isFreeModel(option);
                              return (
                                <button
                                  key={option.id}
                                  type="button"
                                  aria-current={active ? 'true' : undefined}
                                  onClick={() => {
                                    updateProviderSettings(activeProviderId, {
                                      customModel: option.id,
                                    });
                                    applyModelToActiveThread(activeProviderId, option.id);
                                  }}
                                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left text-[12px] transition-colors ${
                                    active
                                      ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  <span className="truncate font-mono">{option.id}</span>
                                  <span className="ml-2 flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                    {free ? (
                                      <span className="font-medium text-[var(--success)]">Free</span>
                                    ) : formatPricePerMillion(option.promptPricePerToken) ? (
                                      <span
                                        title={`Input ${formatPricePerMillion(option.promptPricePerToken)}${formatPricePerMillion(option.completionPricePerToken) ? ` · Output ${formatPricePerMillion(option.completionPricePerToken)}` : ''} per 1M tokens`}
                                        className="font-mono"
                                      >
                                        {formatPricePerMillion(option.promptPricePerToken)} in
                                      </span>
                                    ) : null}
                                    {(free || formatPricePerMillion(option.promptPricePerToken)) &&
                                    option.contextWindow ? (
                                      <span aria-hidden="true">·</span>
                                    ) : null}
                                    {option.contextWindow ? (
                                      <span title="Context window from the provider catalog">
                                        {option.contextWindow}
                                      </span>
                                    ) : null}
                                    {active && (
                                      <Check
                                        className="h-3 w-3 shrink-0 text-[var(--accent)]"
                                        aria-hidden="true"
                                      />
                                    )}
                                  </span>
                                </button>
                              );
                            })}
                            {visible.length < filtered.length && (
                              <button
                                type="button"
                                onClick={() => setShowAllModels(true)}
                                className="flex w-full items-center rounded-md px-2.5 py-1 text-left text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                              >
                                Show all {filtered.length}
                              </button>
                            )}
                          </div>
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 bottom-0 h-6 rounded-b-lg bg-gradient-to-t from-[var(--bg-canvas)] to-transparent"
                          />
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                    {activeDiscoveredModels.length} model
                    {activeDiscoveredModels.length === 1 ? '' : 's'} available · last
                    refreshed{' '}
                    {activeProviderCfg.modelsFetchedAt
                      ? new Date(activeProviderCfg.modelsFetchedAt).toLocaleString()
                      : 'never'}
                  </p>
                  {(activePreset?.key === 'openrouter' || modelFreeOnly) && (
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Free models can be rate-limited by the provider (OpenRouter’s free
                      tier is about 20 requests/min and 50/day without credits).
                    </p>
                  )}
                  {modelsError && (
                    <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] text-[var(--danger)]">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 break-words leading-snug [overflow-wrap:anywhere]">
                        {modelsError}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleFetchModels(activeProviderId)}
                        className="shrink-0 font-medium underline hover:no-underline"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {apiKeyErrors[activeProviderId] && (
                    <div className="mt-1.5 flex items-start gap-1.5 text-[11px] text-[var(--danger)]">
                      <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                      <span className="min-w-0 flex-1 break-words leading-snug">
                        API key not saved to the OS keychain — it will be lost when the app
                        closes.{' '}
                        <button
                          type="button"
                          onClick={() => {
                            void persistApiKeyNow(
                              activeProviderId,
                              activeProviderCfg.apiKey,
                            ).then((res) => {
                              pushToast(
                                res.ok ? 'success' : 'error',
                                res.ok
                                  ? 'API key saved to the OS keychain.'
                                  : `Could not save API key: ${res.error ?? 'unknown error'}`,
                              );
                            });
                          }}
                          className="font-medium underline hover:no-underline"
                        >
                          Retry save
                        </button>
                      </span>
                    </div>
                  )}
                </div>

                <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-3 py-2">
                  <summary className="flex min-h-7 cursor-pointer select-none items-center gap-1.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    <ChevronRight className="h-3 w-3" />
                    Advanced settings
                    <span className="font-normal text-[var(--text-muted)]">
                      · protocol, reasoning, custom models, context window
                    </span>
                  </summary>
                  <div className="mt-3 space-y-3">
                    {(activeProviderId === 'openai' ||
                      activeProviderId === 'custom' ||
                      isOpenAiCompatibleProviderId(activeProviderId)) && (
                      <div>
                        <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                          API Protocol
                        </div>
                        <select name="settingsmodal-api-protocol-2"
                          aria-label="API protocol"
                          value={activeProviderCfg.openAiApiStyle ?? 'chat_completions'}
                          onChange={(e) =>
                            updateProviderSettings(activeProviderId, {
                              openAiApiStyle: e.target.value as OpenAIApiStyle,
                            })
                          }
                          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                          <option value="chat_completions">
                            Chat Completions API (/chat/completions)
                          </option>
                          <option value="responses">Responses API (/responses)</option>
                        </select>
                      </div>
                    )}

                    {supportsNativeWebSearch(
                      activeProviderId,
                      activeProviderCfg.openAiApiStyle,
                    ) && (
                      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                        <input name="settingsmodal-use-provider-native-web-search"
                          type="checkbox"
                          aria-label="Use provider-native web search"
                          className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
                          checked={Boolean(activeProviderCfg.nativeWebSearch)}
                          onChange={(e) =>
                            updateProviderSettings(activeProviderId, {
                              nativeWebSearch: e.target.checked,
                            })
                          }
                        />
                        <span className="min-w-0">
                          <span className="block text-[12px] font-medium text-[var(--text-primary)]">
                            Use provider-native web search
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
                            {activeProviderId === 'anthropic'
                              ? 'Lets Claude use Anthropic’s server-side web_search tool instead of NexusAgent’s built-in web_search / web_fetch tools.'
                              : activeProviderId === 'openai'
                                ? 'Lets GPT use the Responses API’s built-in web_search tool instead of NexusAgent’s built-in tools.'
                                : 'Lets Gemini use Google Search grounding instead of NexusAgent’s built-in web tools.'}
                          </span>
                        </span>
                      </label>
                    )}

                    <div>
                      <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                        Thinking / reasoning parameters
                      </div>
                      <select name="settingsmodal-thinking-and-reasoning-parameters"
                        aria-label="Thinking and reasoning parameters"
                        value={activeProviderCfg.reasoningMode ?? 'auto'}
                        onChange={(e) =>
                          updateProviderSettings(activeProviderId, {
                            reasoningMode: e.target.value as 'auto' | 'on' | 'off',
                          })
                        }
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      >
                        <option value="auto">Auto — use catalog metadata or model name</option>
                        <option value="on">On — force reasoning/thinking parameters</option>
                        <option value="off">Off — plain completion parameters</option>
                      </select>
                      <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        Auto reads a provider catalog’s reasoning flags when available and
                        falls back to the model name. Set On/Off for a newly released model —
                        no code update needed.
                      </p>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Custom models (comma separated)
                    </div>
                    <input name="settingsmodal-custom-models-comma-separated-2"
                      aria-label="Custom models (comma separated)"
                      type="text"
                      value={customModelsText}
                      onChange={(e) => setCustomModelsText(e.target.value)}
                      onBlur={() =>
                        updateProviderSettings(activeProviderId, {
                          customModels: parseCustomList(customModelsText),
                        })
                      }
                      placeholder="Extra model IDs kept even if the endpoint does not list them"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Effort levels override (comma separated)
                    </div>
                    <input name="settingsmodal-effort-levels-override-comma-separated"
                      aria-label="Effort levels override (comma separated)"
                      type="text"
                      value={effortLevelsText}
                      onChange={(e) => setEffortLevelsText(e.target.value)}
                      onBlur={() =>
                        updateProviderSettings(activeProviderId, {
                          effortLevels: parseCustomList(effortLevelsText),
                        })
                      }
                      placeholder={
                        effortDefaults.length > 0
                          ? `Empty = ${sortEffortLevels(effortDefaults).join(', ')}`
                          : 'Empty = provider defaults'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
                      Connection-wide override for every model on this provider (a model
                      catalog can still narrow its own list). Include every level you want to
                      keep; leave empty to use the provider defaults shown in the placeholder.
                    </p>
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Context window (optional)
                    </div>
                    <input name="settingsmodal-context-window"
                      aria-label="Context window"
                      type="text"
                      value={activeProviderCfg.contextWindow ?? ''}
                      onChange={(e) =>
                        updateProviderSettings(activeProviderId, {
                          contextWindow: e.target.value,
                        })
                      }
                      placeholder="e.g. 200k, 1M, 128000"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {isTauriRuntime()
                        ? 'Network: requests use your system’s certificate store and honour HTTPS_PROXY / HTTP_PROXY / NO_PROXY and SSL_CERT_FILE, so corporate proxies and private certificate authorities work without extra setup.'
                        : 'Network: browser preview sends requests directly from this tab and is subject to browser CORS rules. The desktop app adds system certificates and HTTPS_PROXY / SSL_CERT_FILE support.'}
                    </p>
                  </div>
                </details>
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-5 py-2 text-[11px] text-[var(--text-muted)]">
          <span>
            {selectedTab === '__new__'
              ? 'New connections are added after you click Add Connection.'
              : 'Changes are saved automatically to this device.'}
          </span>
          <details className="text-[11px] text-[var(--text-muted)]">
            <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
              Technical details
            </summary>
            <span className="mt-1 block">
              Runtime: v{runtimeInfo?.version ?? __APP_VERSION__}
              {runtimeInfo
                ? ` · ${runtimeInfo.os}/${runtimeInfo.arch} · CLI wrappers ${
                    runtimeInfo.cliWrappersSupported ? 'supported' : 'unavailable'
                  }`
                : ''}
              {' · '}MCP tool bridge:{' '}
              {runtimeInfo?.mcpSupported === false
                ? 'unavailable in this runtime'
                : 'supported'}
            </span>
          </details>
        </div>
      </div>
    </ModalBackdrop>
  );
}
