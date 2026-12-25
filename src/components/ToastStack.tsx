import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export function ToastStack() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] animate-fade-in"
        >
          {toast.kind === 'success' && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
          )}
          {toast.kind === 'error' && (
            <AlertCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" />
          )}
          {toast.kind === 'info' && (
            <Info className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          )}
          <span className="flex-1 leading-snug">{toast.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(toast.id)}
            className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
