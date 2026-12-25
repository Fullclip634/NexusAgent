import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  Eye,
  EyeOff,
  FolderOpen,
  LogIn,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import { isTauriRuntime } from '../lib/tauriBridge';
import {
  API_PROVIDER_ORDER,
  CLI_TOOL_KEYS,
  getProvider,
} from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { ApiProviderId, CliToolKey, OpenAIApiStyle } from '../types';

const CUSTOM_ENDPOINT_PRESETS = [
  { label: 'Ollama (Local)', url: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b' },
  { label: 'LM Studio', url: 'http://localhost:1234/v1', model: 'local-model' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
];

const CLI_META: Record<
  CliToolKey,
  { title: string; defaultCmd: string; argsHint: string }
> = {
  claude: {
    title: 'Claude Code CLI',
    defaultCmd: 'claude -p "{{prompt}}" --output-format stream-json --verbose',
    argsHint: '-p {{prompt}} --output-format stream-json --verbose',
  },
  codex: {
    title: 'OpenAI Codex CLI',
    defaultCmd: 'codex exec "{{prompt}}"',
    argsHint: 'exec {{prompt}}',
  },
  antigravity: {
    title: 'Google Antigravity CLI',
    defaultCmd: 'antigravity -p "{{prompt}}"',
    argsHint: '-p {{prompt}}',
  },
};

export function SettingsModal() {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const settings = useAppStore((s) => s.settings);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const updateProviderSettings = useAppStore((s) => s.updateProviderSettings);
  const updateCliSettings = useAppStore((s) => s.updateCliSettings);
  const setThreadModel = useAppStore((s) => s.setThreadModel);
  const detectClis = useAppStore((s) => s.detectClis);
  const launchLogin = useAppStore((s) => s.launchLogin);
  const pushToast = useAppStore((s) => s.pushToast);

  const [selectedTab, setSelectedTab] = useState<'clis' | ApiProviderId | 'general'>('clis');
  const [showKey, setShowKey] = useState<Record<string, boolean>>({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setSettingsOpen]);

  if (!isOpen) return null;

  const isApiTab = selectedTab !== 'clis' && selectedTab !== 'general';
  const activeProviderCfg = isApiTab ? settings.providers[selectedTab] : null;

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
    setLoadingModels(true);
    try {
      const ids = await adapter.listModels(cfg.baseUrl, cfg.apiKey);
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
        className="flex h-[600px] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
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
              Configure local subscription CLI paths or optional direct API keys (stored locally).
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
                {cliStatuses.filter((s) => s.installed).length}/3
              </span>
            </button>

            <div className="mb-1 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Direct API (Optional)
            </div>
            {API_PROVIDER_ORDER.map((id) => {
              const p = getProvider(id);
              const hasKey =
                id === 'custom' || Boolean(settings.providers[id].apiKey.trim());
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setSelectedTab(id);
                    setDiscoveredModels([]);
                  }}
                  className={`mb-0.5 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
                    selectedTab === id
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="truncate">{p.shortName}</span>
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      hasKey ? 'bg-[var(--success)]' : 'bg-[var(--border-strong)]'
                    }`}
                    title={hasKey ? 'Configured' : 'API key missing'}
                  />
                </button>
              );
            })}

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
            ) : selectedTab === 'general' ? (
              <div className="space-y-5">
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
                      max={32768}
                      step={256}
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
            ) : activeProviderCfg && isApiTab ? (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    {getProvider(selectedTab).displayName}
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    {selectedTab === 'custom'
                      ? 'Connect Ollama, LM Studio, OpenRouter, Groq, or any OpenAI-compatible server.'
                      : 'Optional direct API mode. Requests stream via Tauri HTTP plugin without CORS issues.'}
                  </p>
                </div>

                {selectedTab === 'custom' && (
                  <div className="flex flex-wrap gap-1.5">
                    {CUSTOM_ENDPOINT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          updateProviderSettings('custom', {
                            baseUrl: preset.url,
                            customModel: preset.model,
                          });
                          setThreadModel('custom', preset.model);
                        }}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                    API Key {selectedTab === 'custom' && '(optional for local servers)'}
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type={showKey[selectedTab] ? 'text' : 'password'}
                      value={activeProviderCfg.apiKey}
                      onChange={(e) =>
                        updateProviderSettings(selectedTab, { apiKey: e.target.value })
                      }
                      placeholder={
                        selectedTab === 'anthropic'
                          ? 'sk-ant-...'
                          : selectedTab === 'openai'
                            ? 'sk-...'
                            : selectedTab === 'gemini'
                              ? 'AIza...'
                              : 'Bearer token (leave blank for Ollama)'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setShowKey((s) => ({ ...s, [selectedTab]: !s[selectedTab] }))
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
                      updateProviderSettings(selectedTab, { baseUrl: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                {(selectedTab === 'openai' || selectedTab === 'custom') && (
                  <div>
                    <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Protocol
                    </label>
                    <select
                      value={activeProviderCfg.openAiApiStyle ?? 'chat_completions'}
                      onChange={(e) =>
                        updateProviderSettings(selectedTab, {
                          openAiApiStyle: e.target.value as OpenAIApiStyle,
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="chat_completions">
                        Chat Completions API (/chat/completions)
                      </option>
                      <option value="responses">Responses API (/responses)</option>
                    </select>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-[12px] font-medium text-[var(--text-primary)]">
                      Default Custom Model Override
                    </label>
                    {(selectedTab === 'openai' || selectedTab === 'custom') && (
                      <button
                        type="button"
                        disabled={loadingModels}
                        onClick={() => void handleFetchModels(selectedTab)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`}
                        />
                        Fetch Models
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={activeProviderCfg.customModel}
                    onChange={(e) =>
                      updateProviderSettings(selectedTab, {
                        customModel: e.target.value,
                      })
                    }
                    placeholder="Optional fallback model ID"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                  {discoveredModels.length > 0 && (
                    <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                      {discoveredModels.slice(0, 30).map((modelId) => (
                        <button
                          key={modelId}
                          type="button"
                          onClick={() => {
                            updateProviderSettings(selectedTab, { customModel: modelId });
                            setThreadModel(selectedTab, modelId);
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
