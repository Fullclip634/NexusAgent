import { useCallback, useEffect, useRef, useState } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  History,
  RotateCcw,
  RotateCw,
  X,
} from 'lucide-react';
import { formatRelativeTime } from '../lib/diffUtils';
import { useAppStore } from '../store/useAppStore';
import { useDialogA11y } from '../hooks/useDialogA11y';
import type { ChatMessage } from '../types';

function checkpointStatus(message: ChatMessage): {
  label: string;
  dot: string;
} {
  const total = message.detectedFiles?.length ?? 0;
  const rolled = message.rolledBackPaths?.length ?? 0;
  if (message.turnRolledBack || (total > 0 && rolled >= total)) {
    return { label: 'Restored', dot: 'bg-[var(--text-muted)]' };
  }
  if (rolled > 0) {
    return {
      label: `Partially restored (${rolled}/${total})`,
      dot: 'bg-[var(--warning)]',
    };
  }
  return { label: 'Applied', dot: 'bg-[var(--success)]' };
}

function fileBadge(file: { isNew?: boolean; isDeleted?: boolean }): string {
  if (file.isNew) return 'new';
  if (file.isDeleted) return 'deleted';
  return 'modified';
}

export function CheckpointsModal() {
  const isOpen = useAppStore((s) => s.isCheckpointsOpen);
  const setCheckpointsOpen = useAppStore((s) => s.setCheckpointsOpen);
  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const redoStack = useAppStore((s) => s.redoStack);
  const rollbackTurn = useAppStore((s) => s.rollbackTurn);
  const redoLastUndo = useAppStore((s) => s.redoLastUndo);
  const previewCheckpointDiff = useAppStore((s) => s.previewCheckpointDiff);
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setCheckpointsOpen(false), [setCheckpointsOpen]);
  useDialogA11y(dialogRef, close, isOpen);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) setExpandedId(null);
  }, [isOpen]);

  if (!isOpen) return null;

  const messages = activeThread?.messages ?? [];
  const checkpoints = messages
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => (message.detectedFiles?.length ?? 0) > 0)
    .reverse();
  const topRedo = redoStack[redoStack.length - 1];

  return (
    <ModalBackdrop
      layer="checkpoints"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Checkpoints and rewind"
        tabIndex={-1}
        data-autofocus
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <History className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Checkpoints &amp; rewind
              </h3>
              <p className="truncate text-[11px] text-[var(--text-muted)]">
                {activeThread?.title ?? 'No thread'} · every reply that changed files
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close checkpoints"
            onClick={close}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          role="region"
          aria-label="Checkpoints list"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable list must be keyboard-scrollable
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto px-3 py-3 focus-visible:outline-none"
        >
          {checkpoints.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                <History className="h-4 w-4" />
              </div>
              <p className="text-[13px] font-medium text-[var(--text-primary)]">
                No checkpoints in this thread yet
              </p>
              <p className="mt-1 max-w-[320px] text-[12px] leading-relaxed text-[var(--text-muted)]">
                Each reply that edits workspace files records a checkpoint here. You can
                preview the diff before restoring it, and redo a restore.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {checkpoints.map(({ message, index }) => {
                const status = checkpointStatus(message);
                const expanded = expandedId === message.id;
                const files = message.detectedFiles ?? [];
                const rolled = new Set(message.rolledBackPaths ?? []);
                const canRestore = !message.turnRolledBack && rolled.size < files.length;
                const isTopRedo = topRedo?.messageId === message.id;
                const snippet = message.content.replace(/\s+/g, ' ').trim();
                return (
                  <div
                    key={message.id}
                    className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                  >
                    <div className="flex items-start gap-2.5 px-3 py-2.5">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={expanded ? 'Hide files' : 'Show files'}
                        onClick={() => setExpandedId(expanded ? null : message.id)}
                        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                      >
                        {expanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                            Reply #{index + 1}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`}
                              aria-hidden="true"
                            />
                            {status.label}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            {formatRelativeTime(message.createdAt)}
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            · {files.length} file{files.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        {snippet && (
                          <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-[var(--text-secondary)]">
                            {snippet.slice(0, 160)}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {canRestore && (
                          <button
                            type="button"
                            onClick={() => void rollbackTurn(message.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--danger)]/40 hover:text-[var(--danger)]"
                            title="Revert the files changed by this reply to their state before it"
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden="true" />
                            Restore
                          </button>
                        )}
                        {isTopRedo && (
                          <button
                            type="button"
                            onClick={() => void redoLastUndo()}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                            title="Re-apply the changes from this reply"
                          >
                            <RotateCw className="h-3 w-3" aria-hidden="true" />
                            Redo
                          </button>
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                        {files.map((file) => {
                          const restored = rolled.has(file.relativePath);
                          return (
                            <div
                              key={file.relativePath}
                              className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-[var(--bg-elevated)]"
                            >
                              <span
                                className={`shrink-0 rounded-md px-1 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
                                  file.isNew
                                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                                    : file.isDeleted
                                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                      : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                                }`}
                              >
                                {fileBadge(file)}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--text-primary)]">
                                {file.relativePath}
                              </span>
                              {restored && (
                                <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                                  restored
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void previewCheckpointDiff(message.id, file.relativePath);
                                  close();
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                                title={`Preview the diff for ${file.relativePath}`}
                              >
                                <Eye className="h-3 w-3" aria-hidden="true" />
                                Preview diff
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-[11px] text-[var(--text-muted)]">
          <span>
            Restoring reverts only that reply&apos;s files; later external edits are skipped
            safely.
          </span>
          {redoStack.length > 0 && (
            <button
              type="button"
              onClick={() => void redoLastUndo()}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              Redo last restore
            </button>
          )}
        </div>
      </div>
    </ModalBackdrop>
  );
}
