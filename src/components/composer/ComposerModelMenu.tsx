import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronRight,
  KeyRound,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import {
  filterModelOptions,
  isExpiredModel,
  isFreeModel,
  isGroupCollapsed,
} from '../../lib/modelPicker';
import {
  CLI_PROVIDER_ORDER,
  getApiModelOptions,
  getCliModelOptions,
  getCliToolKey,
  getConnectionLabel,
  getConnectionPreset,
  getProvider,
  isConnectionConfigured,
  OPENAI_COMPATIBLE_PREFIX,
  resolveApiModelId,
  splitCliModelEffort,
} from '../../providers';
import {
  CLI_TOOL_LABELS,
  cliStatusDotClass,
  getCliConnectionState,
} from '../../lib/cliStatus';
import { formatPricePerMillion, } from '../../lib/cost';
import { isTauriRuntime, } from '../../lib/tauriBridge';
import { isRemoteClient } from '../../lib/remoteClient';
import { useAppStore } from '../../store/useAppStore';
import { ProviderBadge, ProviderIcon } from '../ProviderIcon';
import type { ComposerController } from './useComposerController';

export function ComposerModelMenu({ ctx }: { ctx: ComposerController }) {
  const {
    modelMenuOpen,
    setModelMenuOpen,
    modelQuery,
    setModelQuery,
    freeOnly,
    setFreeOnly,
    showUninstalledClis,
    setShowUninstalledClis,
    collapsedGroups,
    setCollapsedGroups,
    showAllModels,
    setShowAllModels,
    customModelInput,
    setCustomModelInput,
    modelMenuElRef,
    modelButtonRef,
    modelMenuBox,
    settings,
    cliStatuses,
    isRunning,
    isDetectingClis,
    setThreadModel,
    refreshProviderModels,
    currentProviderId,
    currentProvider,
    currentIsCli,
    handleMenuArrowNav,
    currentModel,
    currentConnectionLabel,
    modelForLabel,
    orderedApiProviderIds,
    modelSearchActive,
    uninstalledCliCount,
    pickerHasMatches,
    applyCustomModel,
  } = ctx;

  if (!(modelMenuOpen && modelMenuBox && typeof document !== 'undefined')) return null;
  return (
                  createPortal(
                    <div
                      id="model-switcher-menu"
                      ref={modelMenuElRef}
                      role="dialog"
                      aria-label="Select model"
                      tabIndex={-1}
                      onKeyDown={(e) => handleMenuArrowNav(e, '[data-model-option]')}
                      style={{
                        left: modelMenuBox.left,
                        bottom: modelMenuBox.bottom,
                        width: modelMenuBox.width,
                      }}
                      className="fixed z-[var(--z-popover)] flex max-h-[min(70vh,560px)] flex-col overflow-hidden rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in focus:outline-none"
                    >
                      <div className="border-b border-[var(--border-subtle)] p-2">
                        <div className="flex items-center gap-1.5 rounded-lg bg-[var(--bg-input)] px-2 ring-1 ring-[var(--border-subtle)] focus-within:ring-[var(--accent)]">
                          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          <input name="composerbar-field-1884"
                            data-model-search
                            data-no-focus-ring
                            type="text"
                            value={modelQuery}
                            onChange={(e) => setModelQuery(e.target.value)}
                            placeholder="Search models…"
                            aria-label="Search models"
                            className="h-8 min-w-0 flex-1 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                          />
                          {modelQuery && (
                            <button
                              type="button"
                              onClick={() => setModelQuery('')}
                              aria-label="Clear search"
                              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1.5 flex items-center justify-between px-0.5">
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {freeOnly ? 'Showing free models only' : 'All prices'}
                          </span>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                            <input name="composerbar-field-1910"
                              type="checkbox"
                              checked={freeOnly}
                              onChange={(e) => setFreeOnly(e.target.checked)}
                              className="h-3 w-3 accent-[var(--accent)]"
                            />
                            Free only
                          </label>
                        </div>
                        {freeOnly && (
                          <p className="mt-1 px-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                            Free tiers may be rate-limited (OpenRouter ≈20 RPM / 50 RPD without credits).
                          </p>
                        )}
                        {isRunning && (
                          <p className="mt-1.5 rounded-md bg-[var(--accent-soft)] px-2 py-1 text-[11px] leading-snug text-[var(--accent-text)]">
                            Applies to your next message — the running turn keeps its current model.
                          </p>
                        )}
                      </div>
                      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                        {modelSearchActive && !pickerHasMatches && (
                          <p
                            role="status"
                            aria-live="polite"
                            className="px-2.5 py-3 text-[12px] leading-snug text-[var(--text-muted)]"
                          >
                            No models match {modelQuery.trim() ? `“${modelQuery.trim()}”` : 'this filter'}.
                            {freeOnly ? ' Try turning off “Free only”.' : ''}
                          </p>
                        )}
                        {/* Local AI apps */}
                        <div className="mb-1.5">
                          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Terminal className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
                            <span>Local AI apps</span>
                          </div>
                          {!isTauriRuntime() ? (
                            <p className="px-2.5 py-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
                              Local AI apps are detected in the NexusAgent desktop app only.
                            </p>
                          ) : null}
                          {isTauriRuntime() && CLI_PROVIDER_ORDER.map((providerId) => {
                            const provider = getProvider(providerId);
                            const toolKey = getCliToolKey(providerId);
                            const status = cliStatuses.find(
                              (s) => s.provider === toolKey,
                            );
                            const connection = getCliConnectionState(
                              status,
                              isDetectingClis,
                            );
                            const selected = currentProviderId === providerId;
                            const allModels = getCliModelOptions(
                              providerId,
                              settings,
                              cliStatuses,
                            );
                            const models = filterModelOptions(
                              allModels,
                              modelQuery,
                              freeOnly,
                            );
                            const installed = Boolean(status?.installed);
                            // Installed CLIs and the active selection stay visible;
                            // the rest fold behind "Show not installed" unless searching.
                            if (
                              !installed &&
                              !selected &&
                              !showUninstalledClis &&
                              !modelSearchActive
                            ) {
                              return null;
                            }
                            if (modelSearchActive && models.length === 0) return null;
                            return (
                              <div key={providerId} className="mb-0.5">
                                <button
                                  type="button"
                                  data-model-option="true"
                                  aria-pressed={selected}
                                  onClick={() => {
                                    if (!selected) setThreadModel(providerId, '');
                                  }}
                                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                                    selected
                                      ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-2.5 font-medium">
                                    <ProviderBadge providerId={providerId} size={22} />
                                    <span className="truncate">
                                      {toolKey ? CLI_TOOL_LABELS[toolKey] : provider.displayName}
                                    </span>
                                  </span>
                                  <span className="ml-2 flex shrink-0 items-center gap-1.5">
                                    <span
                                      className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]"
                                      title={connection.detail}
                                    >
                                      <span
                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${cliStatusDotClass(connection.tone)}`}
                                        aria-hidden="true"
                                      />
                                      {connection.label}
                                    </span>
                                    {selected && (
                                      <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    )}
                                  </span>
                                </button>
                                {selected && (
                                  <div className="mb-1 ml-8 mr-1 mt-0.5 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
                                    {(showAllModels[providerId]
                                      ? models
                                      : models.slice(0, 40)
                                    ).map((option) => {
                                      const modelSelected =
                                        splitCliModelEffort(currentProviderId, currentModel).model ===
                                        option.id;
                                      return (
                                        <button
                                          key={option.id || 'default'}
                                          type="button"
                                          data-model-option="true"
                                          aria-current={modelSelected ? 'true' : undefined}
                                          onClick={() => {
                                            setThreadModel(providerId, option.id);
                                            setModelMenuOpen(false);
                                            modelButtonRef.current?.focus();
                                            if (isRunning) {
                                              useAppStore
                                                .getState()
                                                .pushToast(
                                                  'info',
                                                  'Model updated — applies to your next message.',
                                                );
                                            }
                                          }}
                                          className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[12px] transition-colors ${
                                            modelSelected
                                              ? 'bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]'
                                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                          }`}
                                        >
                                          <span className="truncate">{option.label}</span>
                                          <span className="ml-2 flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                                            {option.effortLevels?.length ? (
                                              <span
                                                title={`Reasoning effort: ${option.effortLevels.join(', ')}`}
                                              >
                                                {option.effortLevels.length} effort
                                                {option.effortLevels.length === 1 ? '' : 's'}
                                              </span>
                                            ) : null}
                                            {modelSelected && (
                                              <Check className="h-3 w-3 text-[var(--accent)]" />
                                            )}
                                          </span>
                                        </button>
                                      );
                                    })}
                                    {models.length > 40 && !showAllModels[providerId] && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setShowAllModels((s) => ({
                                            ...s,
                                            [providerId]: true,
                                          }))
                                        }
                                        className="px-2 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                                      >
                                        Show all {models.length} models
                                      </button>
                                    )}
                                    {connection.key === 'sign_in' && (
                                      <p className="px-2 py-1 text-[11px] leading-snug text-[var(--warning)]">
                                        Installed but not signed in — open Settings → Local AI apps to sign in.
                                      </p>
                                    )}
                                    {connection.key === 'not_installed' && (
                                      <p className="px-2 py-1 text-[11px] leading-snug text-[var(--text-muted)]">
                                        Not installed yet. Install it, then re-detect in Settings.
                                      </p>
                                    )}
                                    {status?.modelsError && (
                                      <p className="px-2 py-1 text-[11px] leading-snug text-[var(--text-muted)]">
                                        Model discovery: {status.modelsError}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          {isTauriRuntime() && uninstalledCliCount > 0 && !modelSearchActive && (
                            <button
                              type="button"
                              onClick={() => setShowUninstalledClis((v) => !v)}
                              aria-expanded={showUninstalledClis}
                              className="mt-1 flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                            >
                              <ChevronRight
                                className={`h-3 w-3 transition-transform ${
                                  showUninstalledClis ? 'rotate-90' : ''
                                }`}
                              />
                              <span>
                                {showUninstalledClis ? 'Hide' : 'Show'} not installed (
                                {uninstalledCliCount})
                              </span>
                            </button>
                          )}
                        </div>

                        <div className="my-1.5 border-t border-[var(--border-subtle)]" />

                        {/* Direct API / Local Ollama */}
                        <div>
                          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <KeyRound className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
                            <span>AI providers</span>
                          </div>
                          {orderedApiProviderIds.map((providerId) => {
                            const cfg = settings.providers[providerId];
                            if (!cfg) return null;
                            const allModels = getApiModelOptions(providerId, settings);
                            const models = filterModelOptions(
                              allModels,
                              modelQuery,
                              freeOnly,
                            );
                            const isConnection =
                              providerId === 'custom' ||
                              providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
                            const configured = isConnectionConfigured(
                              providerId,
                              settings.providers,
                            );
                            const groupLabel = isConnection
                              ? getConnectionLabel(providerId, settings.providers)
                              : getProvider(providerId).shortName;
                            const groupPresetKey = getConnectionPreset(providerId, cfg)?.key;
                            const groupKey = `api:${providerId}`;
                            const isActiveGroup = currentProviderId === providerId;
                            const collapsed =
                              !modelSearchActive &&
                              isGroupCollapsed(collapsedGroups, groupKey, isActiveGroup);
                            if (modelSearchActive && models.length === 0) return null;
                            // Providers without a key cannot be used: listing three
                            // "API key missing · 0" rows is noise, not information.
                            // The active group and search results stay visible.
                            if (!configured && !isActiveGroup && !modelSearchActive) {
                              return null;
                            }
                            const visibleModels = showAllModels[groupKey]
                              ? models
                              : models.slice(0, 40);
                            return (
                              <div key={providerId} className="mb-1 last:mb-0">
                                <div className="flex items-center justify-between px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCollapsedGroups((s) => ({
                                        ...s,
                                        [groupKey]: !collapsed,
                                      }))
                                    }
                                    aria-expanded={!collapsed}
                                    className="flex min-h-6 min-w-0 items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left hover:text-[var(--text-primary)]"
                                  >
                                    <ChevronRight
                                      className={`h-3 w-3 shrink-0 transition-transform ${
                                        collapsed ? '' : 'rotate-90'
                                      }`}
                                    />
                                    <ProviderIcon
                                      providerId={providerId}
                                      preset={groupPresetKey}
                                      model={cfg.customModel}
                                      size={14}
                                    />
                                    <span className="truncate">{groupLabel}</span>
                                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                                      {models.length}
                                    </span>
                                  </button>
                                  <span className="flex items-center gap-1.5">
                                    {!configured && <span>API key missing</span>}
                                    <button
                                      type="button"
                                      disabled={!configured}
                                      onClick={() => void refreshProviderModels(providerId)}
                                      className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                                      title={
                                        configured
                                          ? `Refresh models for ${groupLabel}`
                                          : 'Add an API key first to refresh models'
                                      }
                                      aria-label={`Refresh models for ${groupLabel}`}
                                    >
                                      <RefreshCw className="h-3 w-3" />
                                    </button>
                                  </span>
                                </div>
                                {!collapsed && models.length === 0 && (
                                  <p className="px-2.5 py-1 text-[11px] text-[var(--text-muted)]">
                                    No models yet — refresh or add one below.
                                  </p>
                                )}
                                {!collapsed &&
                                  visibleModels.map((option) => {
                                    const selected =
                                      currentProviderId === providerId &&
                                      resolveApiModelId(providerId, modelForLabel, settings) ===
                                        option.id;
                                    const meta: ReactNode[] = [];
                                    const freeOption = isFreeModel(option);
                                    if (freeOption) {
                                      meta.push(
                                        <span key="free" className="font-medium text-[var(--success)]">
                                          Free
                                        </span>,
                                      );
                                    } else {
                                      const inputPrice = formatPricePerMillion(
                                        option.promptPricePerToken,
                                      );
                                      const outputPrice = formatPricePerMillion(
                                        option.completionPricePerToken,
                                      );
                                      if (inputPrice) {
                                        meta.push(
                                          <span
                                            key="price"
                                            className="font-mono"
                                            title={`Input ${inputPrice}${outputPrice ? ` · Output ${outputPrice}` : ''} per 1M tokens`}
                                          >
                                            {inputPrice} in
                                          </span>,
                                        );
                                      }
                                    }
                                    if (isExpiredModel(option)) {
                                      meta.push(
                                        <span
                                          key="expired"
                                          className="font-medium text-[var(--warning)]"
                                          title={`Catalog expiration date: ${new Date(
                                            option.expiresAt ?? 0,
                                          ).toLocaleDateString()}`}
                                        >
                                          Expired
                                        </span>,
                                      );
                                    }
                                    if (option.contextWindow) {
                                      meta.push(
                                        <span
                                          key="context"
                                          title="Context window from the provider catalog"
                                        >
                                          {option.contextWindow}
                                        </span>,
                                      );
                                    }
                                    if (option.effortLevels?.length) {
                                      meta.push(
                                        <span
                                          key="efforts"
                                          title={`Reasoning effort: ${option.effortLevels.join(', ')}`}
                                        >
                                          {option.effortLevels.length} effort
                                          {option.effortLevels.length === 1 ? '' : 's'}
                                        </span>,
                                      );
                                    }
                                    return (
                                      <button
                                        key={`${providerId}-${option.id}`}
                                        type="button"
                                        data-model-option="true"
                                        aria-current={selected ? 'true' : undefined}
                                        onClick={() => {
                                          setThreadModel(
                                            providerId,
                                            option.id,
                                            option.defaultApiStyle ?? cfg.openAiApiStyle,
                                          );
                                          setModelMenuOpen(false);
                                          modelButtonRef.current?.focus();
                                        }}
                                        className={`flex w-full flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                                          selected
                                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                        }`}
                                      >
                                        <span className="flex w-full min-w-0 items-center gap-2">
                                          <ProviderIcon
                                            providerId={providerId}
                                            preset={groupPresetKey}
                                            model={option.id}
                                            size={14}
                                          />
                                          <span
                                            className="min-w-0 flex-1 overflow-hidden font-medium leading-snug [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]"
                                            title={option.label}
                                          >
                                            {option.label}
                                          </span>
                                          {selected && (
                                            <Check
                                              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                              aria-hidden="true"
                                            />
                                          )}
                                        </span>
                                        {meta.length > 0 && (
                                          <span className="ml-[22px] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                                            {meta.map((item, index) => (
                                              <span key={index} className="inline-flex items-center gap-1.5">
                                                {index > 0 && (
                                                  <span aria-hidden="true">·</span>
                                                )}
                                                {item}
                                              </span>
                                            ))}
                                          </span>
                                        )}
                                      </button>
                                    );
                                  })}
                                {!collapsed &&
                                  models.length > 40 &&
                                  !showAllModels[groupKey] && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setShowAllModels((s) => ({
                                          ...s,
                                          [groupKey]: true,
                                        }))
                                      }
                                      className="px-2.5 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                                    >
                                      Show all {models.length} models
                                    </button>
                                  )}
                              </div>
                            );
                          })}
                          {!modelSearchActive && !isRemoteClient() && (
                            <button
                              type="button"
                              onClick={() => {
                                setModelMenuOpen(false);
                                useAppStore.getState().setSettingsOpen(true, '__new__');
                              }}
                              className="mt-1 flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                            >
                              <KeyRound className="h-3 w-3" aria-hidden="true" />
                              <span>Add a provider…</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {isRemoteClient() ? (
                        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-2 text-[11px] text-[var(--text-muted)]">
                          Custom models and API keys are managed on the desktop app.
                        </div>
                      ) : (
                      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2">
                        <div className="mb-1 px-0.5 text-[11px] text-[var(--text-muted)]">
                          Add to{' '}
                          <span className="font-medium text-[var(--text-secondary)]">
                            {currentIsCli
                              ? currentProvider.shortName
                              : (currentConnectionLabel ?? currentProvider.shortName)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input name="composerbar-field-2372"
                            value={customModelInput}
                            onChange={(e) => setCustomModelInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') applyCustomModel();
                            }}
                            placeholder="Add a custom model ID…"
                            aria-label={
                              currentIsCli
                                ? `Add a custom model ID for ${currentProvider.shortName}`
                                : `Add a custom model ID for ${currentConnectionLabel ?? currentProvider.shortName}`
                            }
                            title={
                              currentIsCli
                                ? `Add a custom model ID for ${currentProvider.shortName}`
                                : `Add a custom model ID for ${currentConnectionLabel ?? currentProvider.shortName}`
                            }
                            className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                          />
                          <button
                            type="button"
                            onClick={applyCustomModel}
                            className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] hover:bg-[var(--bg-elevated-hover)]"
                          >
                            Use
                          </button>
                        </div>
                      </div>
                      )}
                    </div>,
                    document.body,
                  )
    );
}
