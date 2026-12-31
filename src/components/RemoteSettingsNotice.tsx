import { useCallback, useRef } from 'react';
import { Lock, X } from 'lucide-react';
import { ModalBackdrop } from './ModalBackdrop';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { useAppStore } from '../store/useAppStore';

/**
 * Shown instead of the Settings dialog on the LAN-mirrored phone UI. Settings
 * live in the desktop's local state and keychain, so on the phone they are
 * read-only: no API key fields, no editable connections, no unsaved changes.
 */
export function RemoteSettingsNotice() {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const dialogRef = useRef<HTMLDivElement>(null);
  const handleClose = useCallback(() => setSettingsOpen(false), [setSettingsOpen]);
  useDialogA11y(dialogRef, handleClose, isOpen);
  if (!isOpen) return null;
  return (
    <ModalBackdrop layer="modal">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
        data-testid="remote-settings-notice"
        className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Lock className="h-4 w-4 text-[var(--text-muted)]" aria-hidden="true" />
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Settings are managed on the desktop
            </h3>
          </div>
          <button
            type="button"
            aria-label="Close settings"
            onClick={handleClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="px-5 py-4 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          <p>
            This phone is viewing a live mirror of the desktop app. To change models, API keys,
            connections, permissions, or other settings, open Settings in NexusAgent on the
            computer — API keys are never accepted or shown from remote control.
          </p>
          <p className="mt-2 text-[12px] text-[var(--text-muted)]">
            Model, permission mode, effort, and the Agent/Chat switch in the chat screen are sent
            to the desktop for the active thread.
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            data-autofocus
            onClick={handleClose}
            className="rounded-lg bg-[var(--primary-bg)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--primary-fg)] transition-opacity hover:opacity-90"
          >
            Close
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
