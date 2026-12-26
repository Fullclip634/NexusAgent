import { useState } from 'react';
import { ChevronDown, ChevronRight, LogIn, RefreshCw, Terminal } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { CliToolKey } from '../types';

const LABELS: Record<CliToolKey, string> = {
  claude: 'Claude CLI',
  codex: 'Codex CLI',
  antigravity: 'Antigravity',
  opencode: 'OpenCode CLI',
  copilot: 'GitHub Copilot CLI',
  codebuddy: 'CodeBuddy / WorkBuddy',
  cline: 'Cline CLI',
};

export function CliStatusPanel() {
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const detectClis = useAppStore((s) => s.detectClis);
  const launchLogin = useAppStore((s) => s.launchLogin);
  const [expanded, setExpanded] = useState(false);

  const installedCount = cliStatuses.filter((item) => item.installed).length;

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
              : `Show local CLI status (${installedCount}/${cliStatuses.length} installed)`
          }
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <Terminal className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="whitespace-nowrap">Local CLIs</span>
        </button>
        <button
          id="refresh-cli-status-btn"
          type="button"
          onClick={() => void detectClis()}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title="Re-detect local CLIs"
          aria-label="Re-detect local CLIs"
        >
          <RefreshCw
            className={`h-3 w-3 ${isDetectingClis ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {expanded && (
        <div id="cli-status-list" className="mt-2 max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
          <div className="px-1 pb-1 text-[10px] font-medium text-[var(--text-muted)]">
            {installedCount} of {cliStatuses.length} installed
          </div>
          {cliStatuses.map((item) => (
            <div
              key={item.provider}
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 px-2 py-1.5"
              title={
                item.installed
                  ? `${item.resolvedPath ?? item.binaryName}${item.version ? ` · ${item.version}` : ''}`
                  : item.authHint
              }
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    item.installed ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]/60'
                  }`}
                />
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-medium leading-tight text-[var(--text-primary)]">
                    {LABELS[item.provider] ?? item.provider}
                  </div>
                  <div className="truncate text-[10px] text-[var(--text-muted)]">
                    {item.installed
                      ? 'Installed'
                      : isDetectingClis
                        ? 'Checking…'
                        : 'Not Found'}
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={!item.installed || isDetectingClis}
                onClick={() => void launchLogin(item.provider)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[var(--border-subtle)] disabled:hover:text-[var(--text-secondary)]"
                title={
                  item.installed
                    ? `Launch \`${item.loginCommand}\` in an external terminal`
                    : 'CLI not detected on PATH — install it, then re-detect to sign in.'
                }
              >
                <LogIn className="h-2.5 w-2.5" aria-hidden="true" />
                Sign in
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
