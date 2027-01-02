import { ModalBackdrop } from './ModalBackdrop';
import {
  CheckCircle2,
  CircleHelp,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import {
  isTauriRuntime,
} from '../lib/tauriBridge';
import {
  CLI_TOOL_KEYS,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
} from '../providers';
import { AutomationSection } from './settings/AutomationSection';
import { DiagnosticsSection } from './settings/DiagnosticsSection';
import { SettingsNav } from './settings/SettingsNav';
import { LocalAppsSection } from './settings/LocalAppsSection';
import { useSettingsController } from './settings/useSettingsController';
import { McpSection } from './settings/McpSection';
import { GeneralSection } from './settings/GeneralSection';
import { GithubSection } from './settings/GithubSection';
import { NewConnectionSection } from './settings/NewConnectionSection';
import { ProviderSection } from './settings/ProviderSection';

export function SettingsModal({ initialTab }: { initialTab?: string } = {}) {
  const ctx = useSettingsController({ initialTab });
  if (!ctx.isOpen) return null;
  const {
    setSettingsOpen,
    setHelpOpen,
    settings,
    apiKeyErrors,
    cliStatuses,
    connectionChecks,
    selectedTab,
    newConnectionEntry,
    savedFlash,
    diagnosticsCopied,
    setDiscoveredModels,
    selectTab,
    cliPreviews,
    runtimeInfo,
    dialogRef,
    diagnosticsReport,
    copyDiagnostics,
    isApiTab,
    activeProviderId,
    showStartHere,
    activeProviderCfg,
    apiTabIds,
    handleBrowseBinary,
    handleOpenNewConnection,
  } = ctx;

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
          <SettingsNav
            selectedTab={selectedTab}
            onSelectTab={selectTab}
            onSelectApi={(id) => {
              selectTab(id);
              setDiscoveredModels([]);
            }}
            cliInstalledCount={cliStatuses.filter((s) => s.installed).length}
            cliTotal={CLI_TOOL_KEYS.length}
            desktopRuntime={isTauriRuntime()}
            mcpEnabledCount={settings.mcpServers.filter((s) => s.enabled).length}
            mcpTotal={settings.mcpServers.length}
            apiTabIds={apiTabIds}
            providers={settings.providers}
            apiKeyErrors={apiKeyErrors}
            connectionChecks={connectionChecks}
            newConnectionEntry={newConnectionEntry}
            onAddOpenRouter={() => handleOpenNewConnection('openrouter')}
            onAddOpenAiCompatible={() => handleOpenNewConnection()}
          />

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
              <LocalAppsSection
                cliPreviews={cliPreviews}
                onBrowseBinary={(key) => void handleBrowseBinary(key)}
              />
            ) : selectedTab === 'mcp' ? (
              <McpSection ctx={ctx} />
            ) : selectedTab === 'general' ? (
              <GeneralSection ctx={ctx} />
            ) : selectedTab === '__new__' ? (
              <NewConnectionSection ctx={ctx} />
            ) : selectedTab === 'github' ? (
              <GithubSection />
            ) : selectedTab === 'automation' ? (
              <AutomationSection />
            ) : selectedTab === 'diagnostics' ? (
              <DiagnosticsSection
                report={diagnosticsReport}
                copied={diagnosticsCopied}
                onCopy={() => void copyDiagnostics()}
              />
            ) : activeProviderCfg && isApiTab && activeProviderId ? (
              <ProviderSection ctx={ctx} />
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
