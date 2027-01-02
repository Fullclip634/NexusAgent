import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  isTauriRuntime,
} from '../../lib/tauriBridge';
import { formatPricePerMillion } from '../../lib/cost';
import { sortEffortLevels } from '../../lib/effort';
import {
  persistApiKey,
} from '../../lib/keychain';
import { filterModelOptions, isFreeModel } from '../../lib/modelPicker';
import {
  API_CONNECTION_PRESETS,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  formatContextWindowSize,
  getApiModelOptions,
  getConnectionLabel,
  getProvider,
  isConnectionConfigured,
  isOpenAiCompatibleProviderId,
  parseCustomList,
  resolveApiModelId,
  supportsNativeWebSearch,
} from '../../providers';
import { ProviderBadge } from '../ProviderIcon';
import type {
  OpenAIApiStyle,
} from '../../types';
import type { SettingsController } from './useSettingsController';

export function ProviderSection({ ctx }: { ctx: SettingsController }) {
  const {
    settings,
    keychainBackend,
    keychainAvailable,
    apiKeyErrors,
    updateProviderSettings,
    persistApiKeyNow,
    connectionChecks,
    pushToast,
    activeThreadProviderId,
    selectedTab,
    showKey,
    setShowKey,
    loadingModels,
    modelsError,
    testingConnection,
    modelFilter,
    setModelFilter,
    modelFreeOnly,
    setModelFreeOnly,
    showAllModels,
    setShowAllModels,
    customModelsText,
    setCustomModelsText,
    effortLevelsText,
    setEffortLevelsText,
    activeProviderId,
    activeProviderCfg,
    activeIsConnection,
    activePreset,
    activeDiscoveredModels,
    effortDefaults,
    handleFetchModels,
    handleTestConnection,
    applyModelToActiveThread,
    handleApplyPreset,
    handleDeleteConnection,
  } = ctx;

  // Mirrors the branch guard in SettingsModal: this section only renders for an
  // active API provider tab, so narrow the nullable controller fields here.
  if (!activeProviderCfg || !activeProviderId) return null;

  return (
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
                          <label className="inline-flex min-h-6 cursor-pointer items-center gap-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                            <input name="settingsmodal-field-3399"
                              type="checkbox"
                              checked={modelFreeOnly}
                              onChange={(e) => {
                                setModelFreeOnly(e.target.checked);
                                setShowAllModels(false);
                              }}
                              className="h-4 w-4 accent-[var(--accent)]"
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
  );
}
