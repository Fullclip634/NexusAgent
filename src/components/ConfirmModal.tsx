import { useCallback, useRef } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
import { AlertTriangle, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useDialogA11y } from '../hooks/useDialogA11y';

export function ConfirmModal() {
  const pending = useAppStore((s) => s.pendingConfirm);
  const resolveConfirm = useAppStore((s) => s.resolveConfirm);
  const dialogRef = useRef<HTMLDivElement>(null);
  const handleClose = useCallback(() => resolveConfirm(false), [resolveConfirm]);
  useDialogA11y(dialogRef, handleClose, Boolean(pending));

  if (!pending) return null;

  return (
    <ModalBackdrop layer="confirm">
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={pending.title}
        tabIndex={-1}
        className="flex max-h-[80vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <AlertTriangle
              className={
                pending.danger
                  ? 'h-4.5 w-4.5 text-[var(--danger)]'
                  : 'h-4.5 w-4.5 text-[var(--accent)]'
              }
            />
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {pending.title}
            </h3>
          </div>
          <button
            type="button"
            aria-label="Cancel"
            onClick={() => resolveConfirm(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto whitespace-pre-line px-5 py-4 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {pending.message}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            onClick={() => resolveConfirm(false)}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {pending.cancelLabel ?? 'Cancel'}
          </button>
          <button
            type="button"
            data-autofocus
            onClick={() => resolveConfirm(true)}
            className={
              pending.danger
                ? 'rounded-lg bg-[var(--danger-solid)] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:opacity-90'
                : 'rounded-lg bg-[var(--primary-bg)] px-3.5 py-1.5 text-[13px] font-semibold text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]'
            }
          >
            {pending.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
