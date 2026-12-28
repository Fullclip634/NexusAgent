import { useCallback, useRef } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { describeToolAction } from '../lib/permissions';

export function ApprovalModal() {
  const pending = useAppStore((s) => s.pendingApproval);
  const resolveApproval = useAppStore((s) => s.resolveApproval);
  const dialogRef = useRef<HTMLDivElement>(null);
  const handleClose = useCallback(() => resolveApproval('deny'), [resolveApproval]);
  useDialogA11y(dialogRef, handleClose, Boolean(pending));

  if (!pending) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Approve agent tool call"
        tabIndex={-1}
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 text-[var(--accent)]" />
            <div>
              <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                {pending.title}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                Action: {pending.actionLabel ?? describeToolAction(pending.toolName)}
                {pending.threadLabel ? ` · Thread: ${pending.threadLabel}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Deny tool call"
            onClick={() => resolveApproval('deny')}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-5 space-y-3">
          {pending.filesSummary && pending.filesSummary.length > 0 && (
            <div className="rounded-lg bg-[var(--bg-canvas)] p-2.5 font-mono text-[12px] text-[var(--text-primary)] space-y-0.5">
              {pending.filesSummary.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}
          <pre className="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-relaxed text-[var(--text-secondary)]">
            {pending.detail}
          </pre>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            onClick={() => resolveApproval('deny')}
            className="order-2 shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--danger)] sm:order-1"
          >
            Deny (Esc)
          </button>
          {pending.allowSessionGrant !== false && (
            <button
              type="button"
              onClick={() => resolveApproval('always')}
              title={pending.grantScopeLabel ?? 'Allow for this session'}
              className="order-1 w-full min-w-0 truncate rounded-lg border border-[var(--accent)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] sm:order-2 sm:w-auto sm:flex-1 sm:max-w-[320px]"
            >
              {pending.grantScopeLabel
                ? `Allow: ${pending.grantScopeLabel}`
                : 'Allow for this session'}
            </button>
          )}
          <button
            type="button"
            data-autofocus
            onClick={() => resolveApproval('allow')}
            className="order-3 shrink-0 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[var(--accent-hover)]"
          >
            Allow once
          </button>
        </div>
      </div>
    </div>
  );
}
