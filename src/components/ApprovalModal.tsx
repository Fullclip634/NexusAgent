import { useCallback, useEffect, useRef, useState } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
import { ShieldAlert, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useDialogA11y } from '../hooks/useDialogA11y';
import type { ApprovalChoice } from '../lib/agentTools';
import { describeToolAction } from '../lib/permissions';
import { computeDiffStats, computeLineDiffPreview } from '../lib/diffUtils';

/**
 * A prompt that appears right after another one was answered stays disabled for
 * this long, so the second click of a double-click cannot approve a request
 * the user has not read yet.
 */
export const APPROVAL_REARM_MS = 450;

export function ApprovalModal() {
  const pending = useAppStore((s) => s.pendingApproval);
  const resolveApproval = useAppStore((s) => s.resolveApproval);
  const resolveApprovalById = useAppStore((s) => s.resolveApprovalById);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pendingId = pending?.id;
  // The request id this dialog's buttons are currently armed for. Only the
  // prompt that was already on screen when the modal mounted is armed
  // immediately; a follow-up prompt is armed after APPROVAL_REARM_MS.
  const [armedId, setArmedId] = useState<string | undefined>(pendingId);
  const lastSeenId = useRef<string | undefined>(pendingId);
  useEffect(() => {
    if (!pendingId || pendingId === lastSeenId.current) return;
    lastSeenId.current = pendingId;
    setArmedId(undefined);
    const timer = setTimeout(() => setArmedId(pendingId), APPROVAL_REARM_MS);
    return () => clearTimeout(timer);
  }, [pendingId]);

  const resolve = useCallback(
    (choice: ApprovalChoice) => {
      const current = useAppStore.getState().pendingApproval;
      if (!current) return;
      // Unarmed (a fresh prompt is still in its re-arm window) or stale
      // (the dialog moved on): never answer a request the user did not see.
      if (current.id && current.id !== armedId) return;
      if (current.id && typeof resolveApprovalById === 'function') {
        if (resolveApprovalById(current.id, choice)) return;
      }
      resolveApproval(choice);
    },
    [armedId, resolveApproval, resolveApprovalById],
  );
  const handleClose = useCallback(() => resolve('deny'), [resolve]);
  useDialogA11y(dialogRef, handleClose, Boolean(pending));

  if (!pending) return null;
  const armed = !pending.id || pending.id === armedId;

  const diff = pending.diffPreview;
  const diffStats = diff
    ? computeDiffStats(diff.original, diff.proposed)
    : null;
  const diffPreview = diff
    ? computeLineDiffPreview(diff.original, diff.proposed, 60)
    : null;

  return (
    <ModalBackdrop layer="modal">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Approve agent tool call"
        tabIndex={-1}
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 text-[var(--accent)]" />
            <div>
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                {pending.title}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                Action: {pending.actionLabel ?? describeToolAction(pending.toolName)}
                {pending.subagentLabel ? ` · Subagent: ${pending.subagentLabel}` : ''}
                {pending.threadLabel ? ` · Thread: ${pending.threadLabel}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Deny tool call"
            disabled={!armed}
            onClick={() => resolve('deny')}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-5 space-y-3">
          {pending.warning && (
            <div
              role="note"
              className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3 py-2 text-[12px] leading-relaxed text-[var(--danger)]"
            >
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{pending.warning}</span>
            </div>
          )}
          {diff && diffPreview && diffStats ? (
            <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                    {diff.path}
                  </span>
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold uppercase ${
                      diff.isNew
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    }`}
                  >
                    {diff.isNew ? 'New file' : 'Overwrite'}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                  <span className="text-[var(--success)]">+{diffStats.additions}</span>
                  <span className="text-[var(--danger)]">-{diffStats.deletions}</span>
                  <span className="text-[var(--text-muted)]">
                    {diff.proposed.length.toLocaleString()} chars
                  </span>
                </div>
              </div>
              <div className="max-h-72 overflow-auto p-3 font-mono text-[12px] leading-[1.55]">
                {diffPreview.lines.length === 0 ? (
                  <div className="text-[var(--text-muted)]">(empty file)</div>
                ) : (
                  diffPreview.lines.map((line, i) => (
                    <div
                      key={i}
                      className={
                        line.type === '+'
                          ? 'whitespace-pre-wrap break-words text-[var(--success)]'
                          : line.type === '-'
                            ? 'whitespace-pre-wrap break-words text-[var(--danger)]'
                            : 'whitespace-pre-wrap break-words text-[var(--text-muted)]'
                      }
                    >
                      {line.type} {line.text}
                    </div>
                  ))
                )}
              </div>
              {diffPreview.truncated && (
                <details className="border-t border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
                  <summary className="cursor-pointer select-none font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    Preview truncated — view full new content
                  </summary>
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg-elevated)] p-2 font-mono text-[11px] text-[var(--text-primary)]">
                    {diff.proposed}
                  </pre>
                </details>
              )}
            </div>
          ) : (
            <>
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
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            disabled={!armed}
            onClick={() => resolve('deny')}
            className="order-1 shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--danger)] sm:order-1"
          >
            Deny (Esc)
          </button>
          {pending.allowSessionGrant !== false && (
            <button
              type="button"
              disabled={!armed}
              onClick={() => resolve('always')}
              title={pending.grantScopeLabel ?? 'Allow for this session'}
              className="order-3 w-full min-w-0 truncate rounded-lg border border-[var(--accent)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] sm:order-2 sm:w-auto sm:flex-1 sm:max-w-[320px]"
            >
              {pending.grantScopeLabel
                ? `Allow: ${pending.grantScopeShort ?? pending.grantScopeLabel}`
                : 'Allow for this session'}
            </button>
          )}
          <button
            type="button"
            data-autofocus
            disabled={!armed}
            onClick={() => resolve('allow')}
            className="order-2 shrink-0 rounded-lg bg-[var(--primary-bg)] px-3.5 py-1.5 text-[13px] font-semibold text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] sm:order-3"
          >
            Allow once
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
