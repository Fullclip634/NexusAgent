import { Activity, Blocks, GitPullRequest, Plus, QrCode, Terminal } from 'lucide-react';
import {
  getConnectionLabel,
  getConnectionPreset,
  getProvider,
  isConnectionConfigured,
} from '../../providers';
import type { ApiProviderId, ConnectionCheck, ProviderSettingsMap } from '../../types';
import { ProviderIcon } from '../ProviderIcon';

interface SettingsNavProps {
  selectedTab: string;
  onSelectTab: (tab: string) => void;
  /** Selects an API provider tab and clears the discovered-model list. */
  onSelectApi: (id: ApiProviderId) => void;
  cliInstalledCount: number;
  cliTotal: number;
  desktopRuntime: boolean;
  mcpEnabledCount: number;
  mcpTotal: number;
  apiTabIds: ApiProviderId[];
  providers: ProviderSettingsMap;
  apiKeyErrors: Partial<Record<ApiProviderId, string>>;
  connectionChecks: Record<string, ConnectionCheck>;
  newConnectionEntry: 'default' | 'openrouter';
  onAddOpenRouter: () => void;
  onAddOpenAiCompatible: () => void;
}

/**
 * Left-hand Settings navigation: Local AI apps, MCP servers, the API provider
 * list with per-connection status dots, the add-connection shortcuts, Agent &
 * Behavior and Diagnostics. Presentational — selection and data come from props.
 */
export function SettingsNav({
  selectedTab,
  onSelectTab,
  onSelectApi,
  cliInstalledCount,
  cliTotal,
  desktopRuntime,
  mcpEnabledCount,
  mcpTotal,
  apiTabIds,
  providers,
  apiKeyErrors,
  connectionChecks,
  newConnectionEntry,
  onAddOpenRouter,
  onAddOpenAiCompatible,
}: SettingsNavProps) {
  return (
          <nav
            aria-label="Settings sections"
            className="w-60 shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5 max-sm:h-36 max-sm:w-full max-sm:border-r-0 max-sm:border-b"
          >
            <button
              id="settings-tab-clis"
              type="button"
              aria-current={selectedTab === 'clis' ? 'page' : undefined}
              onClick={() => onSelectTab('clis')}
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
                {!desktopRuntime
                  ? 'Desktop'
                  : `${cliInstalledCount}/${cliTotal}`}
              </span>
            </button>

            <button
              id="settings-tab-mcp"
              type="button"
              aria-current={selectedTab === 'mcp' ? 'page' : undefined}
              onClick={() => onSelectTab('mcp')}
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
              {mcpTotal > 0 && (
                <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                  {mcpEnabledCount}/{mcpTotal}
                </span>
              )}
            </button>

            <div className="mb-1 flex items-center justify-between px-3 py-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                AI providers
              </span>
            </div>
            {apiTabIds.map((id) => {
              const configured = isConnectionConfigured(id, providers);
              const keyError = apiKeyErrors[id];
              const label =
                id === 'anthropic' || id === 'openai' || id === 'gemini'
                  ? getProvider(id).shortName
                  : getConnectionLabel(id, providers);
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
                      ? getConnectionPreset(id, providers[id])?.requiresKey === false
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
                  onClick={() => onSelectApi(id)}
                  className={`settings-nav-item mb-0.5 flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                    selectedTab === id
                      ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ProviderIcon
                      providerId={id}
                      preset={getConnectionPreset(id, providers[id])?.key}
                      model={providers[id]?.customModel}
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
              onClick={onAddOpenRouter}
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
              onClick={onAddOpenAiCompatible}
              className={`settings-nav-item mb-0.5 flex w-full items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-left text-[12px] font-medium transition-colors ${
                selectedTab === '__new__' && newConnectionEntry !== 'openrouter'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Add OpenAI-compatible…</span>
            </button>

            <button
              id="settings-tab-github"
              type="button"
              aria-current={selectedTab === 'github' ? 'page' : undefined}
              onClick={() => onSelectTab('github')}
              className={`settings-nav-item mb-0.5 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'github'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <GitPullRequest className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              GitHub
            </button>
            <div className="my-2 border-t border-[var(--border-subtle)]" />
            <button
              id="settings-tab-general"
              type="button"
              aria-current={selectedTab === 'general' ? 'page' : undefined}
              onClick={() => onSelectTab('general')}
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
              onClick={() => onSelectTab('diagnostics')}
              className={`settings-nav-item flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'diagnostics'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <Activity className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Diagnostics
            </button>
            <button
              id="settings-tab-automation"
              type="button"
              aria-current={selectedTab === 'automation' ? 'page' : undefined}
              onClick={() => onSelectTab('automation')}
              className={`settings-nav-item flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] font-medium transition-colors ${
                selectedTab === 'automation'
                  ? 'bg-[var(--bg-elevated)]/70 text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Automation
            </button>
          </nav>
  );
}
