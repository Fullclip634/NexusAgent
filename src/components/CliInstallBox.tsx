import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  X,
} from 'lucide-react';
import { CLI_INSTALL_INFO } from '../lib/cliStatus';
import { openExternalUrlSafe } from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';
import type { CliInstallState, CliToolKey } from '../types';

const NODE_DOWNLOAD_URL = 'https://nodejs.org/en/download';

const PHASE_LABELS: Record<CliInstallState['phase'], string> = {
  running: 'Installing with npm…',
  done: 'npm finished',
  failed: 'Install failed',
  cancelled: 'Install cancelled',
};

interface CliInstallBoxProps {
  tool: CliToolKey;
  title: string;
}

/**
 * "How to install" card for a CLI that is not installed yet: shows the official
 * command, offers one-click installation when npm is available, and streams the
 * npm output while it runs.
 */
export function CliInstallBox({ tool, title }: CliInstallBoxProps) {
  const plan = useAppStore((s) => s.cliInstallPlans[tool]);
  const install = useAppStore((s) => s.cliInstall);
  const startCliInstall = useAppStore((s) => s.startCliInstall);
  const cancelCliInstall = useAppStore((s) => s.cancelCliInstall);
  const clearCliInstall = useAppStore((s) => s.clearCliInstall);
  const requestConfirm = useAppStore((s) => s.requestConfirm);
  const pushToast = useAppStore((s) => s.pushToast);
  const logRef = useRef<HTMLPreElement>(null);

  const active = install && install.provider === tool ? install : null;
  const running = active?.phase === 'running';
  const command = plan?.command ?? CLI_INSTALL_INFO[tool].command;
  const lineCount = active?.lines.length ?? 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: new output lines are the trigger to follow the log
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lineCount, active?.phase]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      pushToast('success', 'Install command copied.');
    } catch {
      pushToast('info', `Copy failed — run: ${command}`);
    }
  };

  const handleInstall = async () => {
    const ok = await requestConfirm({
      title: `Install ${title}?`,
      message: `NexusAgent will run "${command}" in the background. It downloads the official package from npm and can take a few minutes.`,
      confirmLabel: 'Install',
    });
    if (ok) await startCliInstall(tool);
  };

  const showNpmMissing = plan && !plan.available && plan.method === 'npm';
  const showManualNote = plan?.method === 'manual';

  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-medium text-[var(--text-primary)]">How to install</div>
        {plan?.available && (
          <button
            type="button"
            disabled={running}
            onClick={() => void handleInstall()}
            title={`Run "${command}" for me`}
            className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-md border border-[var(--accent)]/50 bg-[var(--accent)]/10 px-2 py-1 text-[11px] font-semibold text-[var(--accent-text)] transition-colors hover:bg-[var(--accent)]/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3 w-3" aria-hidden="true" />
            )}
            {running ? 'Installing…' : 'Install automatically'}
          </button>
        )}
      </div>

      <div className="mt-1.5 flex items-center gap-1.5">
        <code className="min-w-0 flex-1 truncate rounded-md bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
          {command}
        </code>
        <button
          type="button"
          onClick={() => void handleCopy()}
          title="Copy install command"
          aria-label={`Copy install command for ${title}`}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
        >
          <Copy className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      {showNpmMissing && (
        <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-[var(--warning)]">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            {plan.reason ?? 'npm was not found on this computer.'}{' '}
            <button
              type="button"
              onClick={() => void openExternalUrlSafe(NODE_DOWNLOAD_URL)}
              className="font-medium text-[var(--accent-text)] underline-offset-2 hover:underline"
            >
              Get Node.js
            </button>
          </span>
        </p>
      )}

      {showManualNote && (
        <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
          {plan.reason ??
            'This CLI installs from a vendor script. Copy the command and run it in a terminal.'}
        </p>
      )}

      {active && (
        <div className="mt-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              {active.phase === 'running' && (
                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" aria-hidden="true" />
              )}
              {active.phase === 'done' && (
                <CheckCircle2 className="h-3 w-3 text-[var(--success)]" aria-hidden="true" />
              )}
              {active.phase === 'failed' && (
                <AlertCircle className="h-3 w-3 text-[var(--danger)]" aria-hidden="true" />
              )}
              {active.phase === 'cancelled' && (
                <X className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
              )}
              {PHASE_LABELS[active.phase]}
            </span>
            {active.phase === 'running' ? (
              <button
                type="button"
                onClick={() => void cancelCliInstall()}
                className="rounded-md border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--danger)]/60 hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={() => clearCliInstall()}
                aria-label={`Dismiss install log for ${title}`}
                className="rounded-md border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
              >
                Dismiss
              </button>
            )}
          </div>

          {(lineCount > 0 || running) && (
            <pre
              ref={logRef}
              aria-label={`npm output for ${title}`}
              className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-muted)]"
            >
              {lineCount > 0 ? active.lines.slice(-24).join('\n') : 'Starting npm…'}
            </pre>
          )}

          {active.message && (
            <p
              className={`mt-1.5 text-[11px] leading-snug ${
                active.phase === 'failed' ? 'text-[var(--danger)]' : 'text-[var(--text-secondary)]'
              }`}
            >
              {active.message}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => void openExternalUrlSafe(CLI_INSTALL_INFO[tool].url)}
        className="mt-1.5 inline-flex min-h-7 items-center gap-1 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
      >
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
        Installation docs
      </button>
    </div>
  );
}
