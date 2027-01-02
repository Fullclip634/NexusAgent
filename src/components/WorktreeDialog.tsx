import { useEffect, useRef, useState } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
import { GitBranchPlus, X } from 'lucide-react';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface WorktreeDialogProps {
  open: boolean;
  onClose: () => void;
  /** Resolves true when the worktree and thread were created. */
  onCreate: (branch: string) => Promise<boolean>;
}

/**
 * Asks for a branch name and creates a linked Git worktree plus a thread that
 * runs inside it. Errors are toasted by the store, so the dialog stays open
 * with the entered name intact when creation fails.
 */
export function WorktreeDialog({ open, onClose, onCreate }: WorktreeDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Start empty: a pre-filled value silently concatenates with whatever the
  // user types (autofocus selects it, but any click collapses the selection),
  // and pressing Create without typing would create a branch literally named
  // after the placeholder.
  const [branch, setBranch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleClose = () => {
    if (!busy) onClose();
  };

  useDialogA11y(dialogRef, handleClose, open);

  useEffect(() => {
    if (!open) return;
    setBranch('');
    setError(null);
    setBusy(false);
  }, [open]);

  if (!open) return null;

  const submit = async () => {
    const name = branch.trim();
    if (!name) {
      setError('Enter a branch name for the worktree.');
      return;
    }
    setBusy(true);
    setError(null);
    const created = await onCreate(name);
    setBusy(false);
    if (created) onClose();
  };

  return (
    <ModalBackdrop layer="confirm">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="worktree-dialog-title"
        tabIndex={-1}
        className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <GitBranchPlus className="h-4.5 w-4.5 text-[var(--accent)]" />
            <h3
              id="worktree-dialog-title"
              className="text-[14px] font-semibold text-[var(--text-primary)]"
            >
              New thread in Git worktree
            </h3>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={handleClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-2.5 px-5 py-4">
          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
            Creates a separate working copy of this repository next to it, so this
            thread can edit files and run commands without touching your main
            checkout. A new branch starts from the current commit; an existing
            branch with this name is checked out as-is.
          </p>
          <label
            htmlFor="worktree-branch-input"
            className="block text-[12px] font-medium text-[var(--text-secondary)]"
          >
            Branch name
          </label>
          <input name="worktreedialog-worktree-branch-input"
            id="worktree-branch-input"
            data-autofocus
            type="text"
            value={branch}
            disabled={busy}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setBranch(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="nexus/task"
            spellCheck={false}
            autoComplete="off"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
          {error && (
            <p role="alert" className="text-[12px] text-[var(--danger)]">
              {error}
            </p>
          )}
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            Deleting the thread removes the worktree only when it has no
            uncommitted changes; the branch is always kept.
          </p>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3.5 py-1.5 text-[13px] font-semibold text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:opacity-60"
          >
            {busy ? 'Creating…' : 'Create worktree'}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
