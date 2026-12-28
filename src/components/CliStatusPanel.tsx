import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  LogIn,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { CLI_TOOL_LABELS, cliStatusToneClass, getCliConnectionState } from '../lib/cliStatus';
import { useAppStore } from '../store/useAppStore';
import { ProviderBadge } from './ProviderIcon';

export function CliStatusPanel() {
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const detectClis = useAppStore((s) => s.detectClis);
  const launchLogin = useAppStore((s) => s.launchLogin);
  const [expanded, setExpanded] = useState(false);

  const installedCount = cliStatuses.filter((item) => item.installed).length;
  const connectedCount = cliStatuses.filter(
    (item) => getCliConnectionState(item, isDetectingClis).key === 'connected',
  ).length;

  return (
    <section
      id="cli-status-panel"
      className="mx-2.5 mb-2 shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
    >
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="cli-status-list"
          className="flex min-w-0 flex-1 items-center gap-1 rounded text-left text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          title={
            expanded
              ? 'Collapse CLI status'
              : `Show local CLI status (${connectedCount} connected, ${installedCount} installed)`
          }
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <Terminal className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="truncate whitespace-nowrap">Local CLIs</span>
          <span
            className={`ml-auto hidden shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold normal-case tracking-normal @[240px]:inline-flex ${
              connectedCount > 0
                ? 'bg-[var(--success)]/10 text-[var(--success)]'
                : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
            }`}
          >
            {connectedCount} connected
          </span>
        </button>
        <button
          id="refresh-cli-status-btn"
          type="button"
          onClick={() => void detectClis()}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title="Re-detect local CLIs and verify sign-in"
          aria-label="Re-detect local CLIs and verify sign-in"
        >
          <RefreshCw
            className={`h-3 w-3 ${isDetectingClis ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {expanded && (
        <div id="cli-status-list" className="mt-2 max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
          <div className="px-1 pb-1 text-[10px] font-medium text-[var(--text-muted)]">
            {connectedCount} connected · {installedCount} of {cliStatuses.length} installed
          </div>
          {cliStatuses.map((item) => {
            const connection = getCliConnectionState(item, isDetectingClis);
            return (
              <div
                key={item.provider}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 px-2 py-1.5"
                title={
                  item.installed
                    ? `${item.resolvedPath ?? item.binaryName}${item.version ? ` · ${item.version}` : ''}\n${connection.detail}`
                    : item.authHint
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <ProviderBadge providerId={item.provider} size={22} />
                    <div className="min-w-0">
                      <div className="truncate text-[11.5px] font-medium leading-tight text-[var(--text-primary)]">
                        {CLI_TOOL_LABELS[item.provider] ?? item.provider}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span
                          className={`rounded border px-1 py-0.5 text-[9.5px] font-semibold leading-none ${cliStatusToneClass(connection.tone)}`}
                        >
                          {connection.label}
                        </span>
                        {item.version && (
                          <span className="truncate font-mono text-[9.5px] text-[var(--text-muted)]">
                            {item.version}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {connection.canSignIn && (
                    <button
                      type="button"
                      disabled={isDetectingClis}
                      onClick={() => void launchLogin(item.provider)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                      title={`Launch \`${item.loginCommand}\` in an external terminal`}
                    >
                      <LogIn className="h-2.5 w-2.5" aria-hidden="true" />
                      Sign in
                    </button>
                  )}
                </div>
                {connection.key !== 'connected' && (
                  <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-[var(--text-muted)]">
                    {connection.detail}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
