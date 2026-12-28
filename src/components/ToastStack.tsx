import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const TOAST_CONTAINER_CLASS =
  'pointer-events-none fixed top-24 right-4 left-4 z-[var(--z-toast)] flex flex-col items-end gap-2 sm:left-auto sm:w-96';

export function ToastStack() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      className={TOAST_CONTAINER_CLASS}
      role="region"
      aria-label="Notifications"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === 'error' ? 'alert' : 'status'}
          aria-atomic="true"
          className="pointer-events-auto flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] animate-fade-in"
        >
          {toast.kind === 'success' && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
          )}
          {toast.kind === 'error' && (
            <AlertCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" aria-hidden="true" />
          )}
          {toast.kind === 'info' && (
            <Info className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 break-words leading-snug [overflow-wrap:anywhere]">{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                dismissToast(toast.id);
              }}
              className="shrink-0 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[12px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--bg-elevated-hover)]"
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => dismissToast(toast.id)}
            aria-label="Dismiss notification"
            title="Dismiss notification"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
