import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { toErrorMessage } from '../lib/errors';
import {
  gitBranches,
  gitCheckoutBranch,
  gitCommit,
  gitStage,
  gitStatus,
  gitUnstage,
} from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';
import type { GitBranch as GitBranchInfo, GitFileStatus, GitStatus } from '../types';

const EMPTY_STATUS: GitStatus = {
  isRepo: false,
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: [],
};

function statusTone(status: string): string {
  if (status === '?') return 'bg-[var(--accent-soft)] text-[var(--accent-text)]';
  if (status === 'D') return 'bg-[var(--danger-soft)] text-[var(--danger)]';
  if (status === 'A') return 'bg-[var(--success-soft)] text-[var(--success)]';
  if (status === 'U') return 'bg-[var(--warning-soft)] text-[var(--warning)]';
  return 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]';
}

function statusLabel(status: string): string {
  switch (status) {
    case '?':
      return 'U';
    case 'M':
      return 'M';
    case 'A':
      return 'A';
    case 'D':
      return 'D';
    case 'R':
      return 'R';
    case 'C':
      return 'C';
    case 'U':
      return '!';
    default:
      return status.toUpperCase();
  }
}

export function unstagedStatusLabel(status: string): string {
  switch (status) {
    case 'D':
      return 'deleted';
    case 'A':
    case '?':
      return 'new';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    default:
      return 'modified';
  }
}

export function GitPanel() {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const openGitDiff = useAppStore((s) => s.openGitDiff);
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshWorkspaceTree = useAppStore((s) => s.refreshWorkspaceTree);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);

  const [status, setStatus] = useState<GitStatus>(EMPTY_STATUS);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!workspacePath) {
      setStatus(EMPTY_STATUS);
      setBranches([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [nextStatus, nextBranches] = await Promise.all([
        gitStatus(workspacePath),
        gitBranches(workspacePath).catch(() => [] as GitBranchInfo[]),
      ]);
      const safeStatus: GitStatus =
        nextStatus && typeof nextStatus === 'object' && Array.isArray(nextStatus.files)
          ? nextStatus
          : {
              ...EMPTY_STATUS,
              isRepo: false,
              error: 'Git status returned an unexpected response.',
            };
      setStatus(safeStatus);
      setBranches(Array.isArray(nextBranches) ? nextBranches : []);
      if (safeStatus.error && !safeStatus.isRepo) setError(safeStatus.error);
    } catch (err) {
      setError(toErrorMessage(err, 'Could not read Git status.'));
    } finally {
      setLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runFileAction = async (file: GitFileStatus, action: 'stage' | 'unstage') => {
    if (!workspacePath) return;
    setBusyPath(file.path);
    try {
      if (action === 'stage') await gitStage(workspacePath, [file.path]);
      else await gitUnstage(workspacePath, [file.path]);
      await refresh();
      void refreshWorkspaceTree();
    } catch (err) {
      pushToast('error', toErrorMessage(err, `Could not ${action} ${file.path}.`));
    } finally {
      setBusyPath(null);
    }
  };

  const stageAll = async () => {
    if (!workspacePath) return;
    const unstaged = status.files.filter((f) => f.unstaged).map((f) => f.path);
    if (unstaged.length === 0) return;
    setBusyPath('*');
    try {
      await gitStage(workspacePath, unstaged);
      await refresh();
      void refreshWorkspaceTree();
    } catch (err) {
      pushToast('error', toErrorMessage(err, 'Could not stage changes.'));
    } finally {
      setBusyPath(null);
    }
  };

  const unstageAll = async () => {
    if (!workspacePath) return;
    const staged = status.files.filter((f) => f.staged).map((f) => f.path);
    if (staged.length === 0) return;
    setBusyPath('*');
    try {
      await gitUnstage(workspacePath, staged);
      await refresh();
    } catch (err) {
      pushToast('error', toErrorMessage(err, 'Could not unstage changes.'));
    } finally {
      setBusyPath(null);
    }
  };

  const handleCommit = async () => {
    if (!workspacePath || !commitMessage.trim()) return;
    setCommitting(true);
    try {
      const summary = await gitCommit(workspacePath, commitMessage.trim());
      setCommitMessage('');
      pushToast('success', summary || 'Committed staged changes.');
      await refresh();
      void refreshWorkspaceTree();
    } catch (err) {
      pushToast('error', toErrorMessage(err, 'Commit failed.'));
    } finally {
      setCommitting(false);
    }
  };

  const handleCheckout = async (name: string) => {
    if (!workspacePath || !name || name === status.branch) return;
    try {
      await gitCheckoutBranch(workspacePath, name);
      pushToast('success', `Switched to ${name}.`);
      await refresh();
      void refreshWorkspaceTree();
    } catch (err) {
      pushToast('error', toErrorMessage(err, `Could not switch to ${name}.`));
    }
  };

  if (!workspacePath) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <GitBranch className="h-4 w-4" />
        </div>
        <h3 className="text-[14px] font-medium text-[var(--text-primary)]">Git</h3>
        <p className="mt-1.5 max-w-[240px] text-[12px] leading-relaxed text-[var(--text-muted)]">
          Open a workspace folder to see its branch, changes and commits.
        </p>
        <button
          type="button"
          onClick={() => void selectWorkspaceFolder()}
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          Open project folder
        </button>
      </div>
    );
  }

  const stagedFiles = status.files.filter((f) => f.staged);
  const unstagedFiles = status.files.filter((f) => f.unstaged);
  const changes = status.files;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          {branches.length > 0 ? (
            <select name="gitpanel-current-branch"
              aria-label="Current branch"
              value={status.branch ?? ''}
              onChange={(e) => void handleCheckout(e.target.value)}
              className="h-7 min-w-0 max-w-[170px] cursor-pointer truncate rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              {status.branch && !branches.some((b) => b.name === status.branch) && (
                <option value={status.branch}>{status.branch}</option>
              )}
              {branches.map((branch) => (
                <option key={branch.name} value={branch.name}>
                  {branch.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
              {status.branch ?? (status.isRepo ? 'No branch' : 'Not a repository')}
            </span>
          )}
          {(status.ahead > 0 || status.behind > 0) && (
            <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
              {status.ahead > 0 ? `↑${status.ahead}` : ''}
              {status.ahead > 0 && status.behind > 0 ? ' ' : ''}
              {status.behind > 0 ? `↓${status.behind}` : ''}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          title="Refresh Git status"
          aria-label="Refresh Git status"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <div className="border-b border-[var(--border-subtle)] px-3 py-2 text-[12px] leading-snug text-[var(--text-muted)]">
          {error}
        </div>
      )}

      {status.isRepo && (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
            <span>
              {changes.length === 0
                ? 'Working tree clean'
                : `${changes.length} change${changes.length === 1 ? '' : 's'}`}
            </span>
            <span className="flex items-center gap-1">
              {unstagedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => void stageAll()}
                  disabled={busyPath !== null}
                  className="inline-flex min-h-7 items-center rounded-md px-2 py-0.5 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  Stage all
                </button>
              )}
              {stagedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => void unstageAll()}
                  disabled={busyPath !== null}
                  className="inline-flex min-h-7 items-center rounded-md px-2 py-0.5 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  Unstage all
                </button>
              )}
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {changes.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center text-[12px] leading-relaxed text-[var(--text-muted)]">
                <Check className="mb-1.5 h-4 w-4 text-[var(--success)]" />
                No uncommitted changes.
              </div>
            ) : (
              changes.map((file) => {
                const staged = file.staged;
                const unstaged = file.unstaged;
                return (
                  <div
                    key={`${file.path}:${file.oldPath ?? ''}`}
                    className="group flex min-h-7 items-center gap-1.5 rounded-lg px-1.5 py-1 hover:bg-[var(--bg-elevated)]"
                  >
                    <button
                      type="button"
                      onClick={() => void openGitDiff(file.path, false)}
                      className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      title={`View diff for ${file.path}`}
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-bold ${statusTone(file.status)}`}
                      >
                        {statusLabel(file.status)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[12px] text-[var(--text-primary)]">
                          {file.path}
                        </span>
                        {file.oldPath && (
                          <span className="block truncate font-mono text-[11px] text-[var(--text-muted)]">
                            from {file.oldPath}
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 gap-1 text-[11px] font-medium uppercase tracking-wide">
                        {staged && (
                          <span className="rounded-md bg-[var(--success-soft)] px-1 py-0.5 text-[var(--success)]">
                            staged
                          </span>
                        )}
                        {unstaged && (
                          <span className="rounded-md bg-[var(--bg-canvas)] px-1 py-0.5 text-[var(--text-muted)]">
                            {unstagedStatusLabel(file.status)}
                          </span>
                        )}
                      </span>
                    </button>
                    {unstaged && (
                      <button
                        type="button"
                        disabled={busyPath === file.path}
                        onClick={() => void runFileAction(file, 'stage')}
                        title={`Stage ${file.path}`}
                        aria-label={`Stage ${file.path}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--success)] disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {staged && (
                      <button
                        type="button"
                        disabled={busyPath === file.path}
                        onClick={() => void runFileAction(file, 'unstage')}
                        title={`Unstage ${file.path}`}
                        aria-label={`Unstage ${file.path}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--warning)] disabled:opacity-50"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="shrink-0 border-t border-[var(--border-subtle)] p-2.5">
            <textarea name="gitpanel-commit-message"
              aria-label="Commit message"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder="Commit message"
              rows={2}
              className="w-full resize-none rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">
                {stagedFiles.length === 0
                  ? 'Stage changes to commit'
                  : `${stagedFiles.length} file${stagedFiles.length === 1 ? '' : 's'} staged`}
              </span>
              <button
                type="button"
                disabled={committing || stagedFiles.length === 0 || !commitMessage.trim()}
                onClick={() => void handleCommit()}
                className="inline-flex min-h-7 items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <GitCommitHorizontal className="h-3.5 w-3.5" />
                {committing ? 'Committing…' : 'Commit'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
