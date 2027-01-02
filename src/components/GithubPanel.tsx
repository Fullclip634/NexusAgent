import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import { toErrorMessage } from '../lib/errors';
import {
  githubCommentOnIssue,
  githubCommentOnPullRequest,
  githubCreateIssue,
  githubCreatePullRequest,
  githubFetch,
  githubIdentity,
  githubListIssues,
  githubListPullRequests,
  githubMergePullRequest,
  githubPullRequestChecks,
  githubPullRequestComments,
  githubPullRequestConversation,
  githubPush,
  githubRepo,
  githubReviewPullRequest,
  pullRequestLabel,
  repoSlug,
  type GithubCheckRun,
  type GithubConversationComment,
  type GithubIdentity,
  type GithubIssue,
  type GithubMergeMethod,
  type GithubPullRequest,
  type GithubRepoInfo,
  type GithubReviewComment,
} from '../lib/github';
import { openExternalUrlSafe } from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';

const MERGE_METHODS: GithubMergeMethod[] = ['squash', 'merge', 'rebase'];

interface PullRequestDetails {
  checks: GithubCheckRun[];
  comments: GithubReviewComment[];
  conversation: GithubConversationComment[];
}

/** Tailwind-free status wording so a check row reads the same in every theme. */
function checkLabel(run: GithubCheckRun): string {
  if (run.status !== 'completed') return run.status.replace(/_/g, ' ');
  return run.conclusion;
}

export function GithubPanel() {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const pushToast = useAppStore((s) => s.pushToast);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);

  const [identity, setIdentity] = useState<GithubIdentity | null>(null);
  const [repo, setRepo] = useState<GithubRepoInfo | null>(null);
  const [pulls, setPulls] = useState<GithubPullRequest[]>([]);
  const [issues, setIssues] = useState<GithubIssue[]>([]);
  const [issuesError, setIssuesError] = useState<string | null>(null);
  const [view, setView] = useState<'pulls' | 'issues'>('pulls');
  const [expandedPr, setExpandedPr] = useState<number | null>(null);
  const [details, setDetails] = useState<Record<number, PullRequestDetails>>({});
  const [detailsError, setDetailsError] = useState<Record<number, string>>({});
  const [detailsLoading, setDetailsLoading] = useState<number | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [anchorPath, setAnchorPath] = useState('');
  const [anchorLine, setAnchorLine] = useState('');
  const [showIssueForm, setShowIssueForm] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueBody, setIssueBody] = useState('');
  const [issueCommentFor, setIssueCommentFor] = useState<number | null>(null);
  const [issueComment, setIssueComment] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState('');
  const [draft, setDraft] = useState(false);
  const [mergeMethod, setMergeMethod] = useState<GithubMergeMethod>('squash');

  // Details, drafts and open forms belong to one repository: a pull request with
  // the same number in the next folder must not render the previous repository's
  // checks and comments, and a draft must never be posted to the wrong one.
  const detailsWorkspaceRef = useRef<string | null>(null);

  const resetRepositoryScopedState = useCallback(() => {
    setDetails({});
    setDetailsError({});
    setDetailsLoading(null);
    setExpandedPr(null);
    setCommentBody('');
    setAnchorPath('');
    setAnchorLine('');
    setIssueComment('');
    setIssueCommentFor(null);
    setShowIssueForm(false);
    setView('pulls');
  }, []);

  const refresh = useCallback(async () => {
    if (detailsWorkspaceRef.current !== workspacePath) {
      detailsWorkspaceRef.current = workspacePath;
      resetRepositoryScopedState();
    }
    if (!workspacePath) {
      setRepo(null);
      setPulls([]);
      setIssues([]);
      setDetails({});
      setExpandedPr(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [nextIdentity, nextRepo] = await Promise.all([
        githubIdentity(),
        githubRepo(workspacePath),
      ]);
      setIdentity(nextIdentity);
      setRepo(nextRepo);
      if (nextRepo.isGithub && nextIdentity.hasToken) {
        // Pull requests and issues are independent: a token without issue
        // access (or a repository with issues disabled) must not hide the
        // pull-request list or turn into a panel-wide error.
        const [pullsResult, issuesResult] = await Promise.allSettled([
          githubListPullRequests(workspacePath, 'open'),
          githubListIssues(workspacePath, 'open'),
        ]);
        if (pullsResult.status === 'rejected') throw pullsResult.reason;
        setPulls(pullsResult.value);
        if (issuesResult.status === 'fulfilled') {
          setIssues(issuesResult.value);
          setIssuesError(null);
        } else {
          setIssues([]);
          setIssuesError(
            toErrorMessage(issuesResult.reason, 'Could not read the repository issues.'),
          );
        }
      } else {
        setPulls([]);
        setIssues([]);
        setIssuesError(null);
      }
    } catch (err) {
      setError(toErrorMessage(err, 'Could not read the GitHub state for this workspace.'));
    } finally {
      setLoading(false);
    }
  }, [workspacePath, resetRepositoryScopedState]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadDetails = async (number: number) => {
    if (!workspacePath) return;
    setDetailsLoading(number);
    setDetailsError((current) => {
      const next = { ...current };
      delete next[number];
      return next;
    });
    try {
      const [checks, comments, conversation] = await Promise.all([
        githubPullRequestChecks(workspacePath, number),
        githubPullRequestComments(workspacePath, number),
        githubPullRequestConversation(workspacePath, number),
      ]);
      setDetails((current) => ({ ...current, [number]: { checks, comments, conversation } }));
    } catch (err) {
      setDetailsError((current) => ({
        ...current,
        [number]: toErrorMessage(err, 'Could not read the pull request details.'),
      }));
    } finally {
      setDetailsLoading((current) => (current === number ? null : current));
    }
  };

  const toggleDetails = async (number: number) => {
    if (!workspacePath) return;
    if (expandedPr === number) {
      setExpandedPr(null);
      return;
    }
    setExpandedPr(number);
    // A draft typed for another pull request must not follow the user here.
    setCommentBody('');
    setAnchorPath('');
    setAnchorLine('');
    await loadDetails(number);
  };

  const run = async (key: string, action: () => Promise<string>) => {
    setBusy(key);
    try {
      const summary = await action();
      if (summary) pushToast('success', summary);
      await refresh();
    } catch (err) {
      pushToast('error', toErrorMessage(err, 'The GitHub action failed.'));
    } finally {
      setBusy(null);
    }
  };

  if (!workspacePath) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <GitPullRequest className="h-4 w-4" />
        </div>
        <h3 className="text-[14px] font-medium text-[var(--text-primary)]">GitHub</h3>
        <p className="mt-1.5 max-w-[240px] text-[12px] leading-relaxed text-[var(--text-muted)]">
          Open a workspace folder to fetch, push and manage its pull requests.
        </p>
      </div>
    );
  }

  const slug = repo ? repoSlug(repo) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
            {slug ?? 'No GitHub remote'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          title="Refresh GitHub state"
          aria-label="Refresh GitHub state"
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

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {repo && !repo.isGithub && (
          <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
            {repo.error ??
              'This repository has no github.com remote, so NexusAgent cannot authenticate its push or pull requests.'}
          </p>
        )}

        {repo?.isGithub && identity && !identity.hasToken && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              Add a GitHub token to fetch, push and manage pull requests. The token stays in your OS
              keychain and is never written into the repository.
            </p>
            <button
              type="button"
              onClick={() => setSettingsOpen(true, 'github')}
              className="mt-2 inline-flex min-h-7 items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              Add token in Settings
            </button>
          </div>
        )}

        {repo?.isGithub && identity?.hasToken && (
          <>
            <div className="mb-3">
              <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                Remote
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void run('fetch', async () => githubFetch(workspacePath))
                  }
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                  {busy === 'fetch' ? 'Fetching…' : 'Fetch'}
                </button>
                <button
                  type="button"
                  disabled={busy !== null || !repo.branch}
                  onClick={() =>
                    void run('push', async () => {
                      const result = await githubPush(workspacePath, !repo.upstream);
                      return `Pushed ${result.branch} to ${result.remote}.`;
                    })
                  }
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <ArrowUpFromLine className="h-3.5 w-3.5" />
                  {busy === 'push'
                    ? 'Pushing…'
                    : repo.upstream
                      ? `Push ${repo.branch ?? ''}`.trim()
                      : `Push ${repo.branch ?? ''} & set upstream`.trim()}
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
                {repo.branch ? `On ${repo.branch}` : 'No branch checked out'}
                {repo.upstream ? ` · tracking ${repo.upstream}` : ' · no upstream yet'}
              </p>
            </div>

            <div className="mb-3 flex items-center gap-1" role="tablist" aria-label="GitHub views">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'pulls'}
                onClick={() => setView('pulls')}
                className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium ${
                  view === 'pulls'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <GitPullRequest className="h-3.5 w-3.5" />
                Pull requests ({pulls.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'issues'}
                onClick={() => setView('issues')}
                className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium ${
                  view === 'issues'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <CircleDot className="h-3.5 w-3.5" />
                Issues ({issues.length})
              </button>
            </div>

            {view === 'pulls' && (
            <div className="mb-3">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                  Pull requests
                </span>
                <button
                  type="button"
                  onClick={() => setShowCreate((value) => !value)}
                  aria-expanded={showCreate}
                  className="inline-flex min-h-7 items-center rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  {showCreate ? 'Cancel' : 'New pull request'}
                </button>
              </div>

              {showCreate && (
                <div className="mb-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                  <input
                    type="text"
                    aria-label="Pull request title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Title"
                    className="w-full rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                  />
                  <textarea
                    aria-label="Pull request description"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="Description (optional)"
                    rows={3}
                    className="mt-1.5 w-full resize-none rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                  />
                  <input
                    type="text"
                    aria-label="Base branch"
                    value={base}
                    onChange={(e) => setBase(e.target.value)}
                    placeholder="Base branch (defaults to the repository default)"
                    className="mt-1.5 w-full rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                  />
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <label className="flex min-h-7 items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={draft}
                        onChange={(e) => setDraft(e.target.checked)}
                        className="h-4 w-4"
                      />
                      Draft
                    </label>
                    <button
                      type="button"
                      disabled={busy !== null || !title.trim() || !repo.branch}
                      onClick={() =>
                        void run('create', async () => {
                          const created = await githubCreatePullRequest(workspacePath, {
                            title,
                            body,
                            base: base.trim() || undefined,
                            draft,
                          });
                          setTitle('');
                          setBody('');
                          setBase('');
                          setDraft(false);
                          setShowCreate(false);
                          return `Opened pull request #${created.number}.`;
                        })
                      }
                      className="inline-flex min-h-7 items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {busy === 'create' ? 'Opening…' : 'Create pull request'}
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
                    Opens a pull request from {repo.branch ?? 'the current branch'}. Push the branch
                    first if GitHub cannot see it yet.
                  </p>
                </div>
              )}

              {pulls.length === 0 ? (
                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                  No open pull requests.
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {pulls.map((pr) => (
                    <li
                      key={pr.number}
                      className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 text-[12px] font-medium text-[var(--text-primary)]">
                          {pr.title}
                        </span>
                        {pr.htmlUrl && (
                          <button
                            type="button"
                            onClick={() => void openExternalUrlSafe(pr.htmlUrl)}
                            title={`Open pull request #${pr.number} on GitHub`}
                            aria-label={`Open pull request #${pr.number} on GitHub`}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {pullRequestLabel(pr)} · {pr.headRef} → {pr.baseRef} · {pr.author}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-expanded={expandedPr === pr.number}
                          onClick={() => void toggleDetails(pr.number)}
                          className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                        >
                          {expandedPr === pr.number ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                          Details
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void run(`approve-${pr.number}`, async () =>
                              githubReviewPullRequest(workspacePath, pr.number, 'APPROVE', ''),
                            )
                          }
                          className="inline-flex min-h-7 items-center rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                          {busy === `approve-${pr.number}` ? 'Approving…' : 'Approve'}
                        </button>
                        <select
                          aria-label={`Merge method for pull request #${pr.number}`}
                          value={mergeMethod}
                          onChange={(e) => setMergeMethod(e.target.value as GithubMergeMethod)}
                          className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 text-[11px] text-[var(--text-primary)]"
                        >
                          {MERGE_METHODS.map((method) => (
                            <option key={method} value={method}>
                              {method}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busy !== null || pr.draft}
                          onClick={() =>
                            void run(`merge-${pr.number}`, async () =>
                              githubMergePullRequest(workspacePath, pr.number, mergeMethod),
                            )
                          }
                          className="inline-flex min-h-7 items-center rounded-md bg-[var(--primary-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {busy === `merge-${pr.number}` ? 'Merging…' : 'Merge'}
                        </button>
                      </div>

                      {expandedPr === pr.number && (
                        <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
                          {detailsError[pr.number] && (
                            <p className="mb-2 text-[11px] leading-snug text-[var(--text-muted)]">
                              {detailsError[pr.number]}
                            </p>
                          )}
                          {detailsLoading === pr.number && (
                            <p className="mb-2 text-[11px] leading-snug text-[var(--text-muted)]">
                              Loading pull request details…
                            </p>
                          )}
                          <div className="mb-2">
                            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                              Checks
                            </div>
                            {details[pr.number]?.checks.length ? (
                              <ul className="flex flex-col gap-1">
                                {details[pr.number].checks.map((check, index) => (
                                  <li
                                    key={`${check.htmlUrl || check.name}-${index}`}
                                    className="flex items-center justify-between gap-2 text-[11px]"
                                  >
                                    <span className="min-w-0 truncate text-[var(--text-secondary)]">
                                      {check.name}
                                    </span>
                                    <span className="shrink-0 text-[var(--text-muted)]">
                                      {checkLabel(check)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              detailsLoading !== pr.number &&
                              !detailsError[pr.number] && (
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  No checks reported for this pull request.
                                </p>
                              )
                            )}
                          </div>

                          <div className="mb-2">
                            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                              Review comments
                            </div>
                            {details[pr.number]?.comments.length ? (
                              <ul className="flex flex-col gap-1.5">
                                {details[pr.number].comments.map((comment) => (
                                  <li
                                    key={comment.id}
                                    className="rounded-md bg-[var(--bg-elevated)] px-2 py-1.5"
                                  >
                                    <p className="font-mono text-[11px] text-[var(--text-muted)]">
                                      {comment.path}:{comment.line} · {comment.author}
                                    </p>
                                    <p className="mt-0.5 whitespace-pre-line text-[11px] leading-snug text-[var(--text-secondary)]">
                                      {comment.body}
                                    </p>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              detailsLoading !== pr.number &&
                              !detailsError[pr.number] && (
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  No inline review comments yet.
                                </p>
                              )
                            )}
                          </div>

                          <div className="mb-2">
                            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                              Conversation
                            </div>
                            {details[pr.number]?.conversation.length ? (
                              <ul className="flex flex-col gap-1.5">
                                {details[pr.number].conversation.map((comment) => (
                                  <li
                                    key={comment.id}
                                    className="rounded-md bg-[var(--bg-elevated)] px-2 py-1.5"
                                  >
                                    <p className="text-[11px] text-[var(--text-muted)]">
                                      {comment.author}
                                    </p>
                                    <p className="mt-0.5 whitespace-pre-line text-[11px] leading-snug text-[var(--text-secondary)]">
                                      {comment.body}
                                    </p>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              detailsLoading !== pr.number &&
                              !detailsError[pr.number] && (
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  No conversation comments yet.
                                </p>
                              )
                            )}
                          </div>

                          <textarea
                            aria-label={`Comment on pull request #${pr.number}`}
                            value={commentBody}
                            onChange={(e) => setCommentBody(e.target.value)}
                            placeholder="Leave a comment"
                            rows={2}
                            className="w-full resize-none rounded-lg bg-[var(--bg-input)] px-2 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                          />
                          <div className="mt-1 flex items-center gap-1.5">
                            <input
                              type="text"
                              aria-label={`File path for an inline comment on pull request #${pr.number}`}
                              value={anchorPath}
                              onChange={(e) => setAnchorPath(e.target.value)}
                              placeholder="File (optional)"
                              className="min-h-7 min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                            />
                            <input
                              type="number"
                              min={1}
                              aria-label={`Line number for an inline comment on pull request #${pr.number}`}
                              value={anchorLine}
                              onChange={(e) => setAnchorLine(e.target.value)}
                              placeholder="Line"
                              className="min-h-7 w-20 rounded-lg bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                            />
                            <button
                              type="button"
                              disabled={busy !== null || !commentBody.trim()}
                              onClick={() =>
                                void run(`comment-${pr.number}`, async () => {
                                  const path = anchorPath.trim();
                                  const lineText = anchorLine.trim();
                                  const line = Number(lineText);
                                  // A file without a usable line is a mistake,
                                  // not a request for a conversation comment.
                                  if (path && (!lineText || !Number.isInteger(line) || line < 1)) {
                                    pushToast(
                                      'error',
                                      'Give a line number for an inline comment, or clear the file field.',
                                    );
                                    return '';
                                  }
                                  const anchor = path ? { path, line } : undefined;
                                  const summary = await githubCommentOnPullRequest(
                                    workspacePath,
                                    pr.number,
                                    commentBody,
                                    anchor,
                                  );
                                  setCommentBody('');
                                  setAnchorPath('');
                                  setAnchorLine('');
                                  // Reload the details in place — toggling here
                                  // would collapse the view the user is reading.
                                  await loadDetails(pr.number);
                                  return summary;
                                })
                              }
                              className="inline-flex min-h-7 shrink-0 items-center rounded-lg bg-[var(--primary-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {busy === `comment-${pr.number}` ? 'Sending…' : 'Comment'}
                            </button>
                          </div>
                          <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                            With a file and a line the comment is anchored to that line of the
                            diff; with both fields empty it is a conversation comment.
                          </p>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            )}

            {view === 'issues' && (
              <div className="mb-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                    Issues
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowIssueForm((value) => !value)}
                    aria-expanded={showIssueForm}
                    className="inline-flex min-h-7 items-center rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  >
                    {showIssueForm ? 'Cancel' : 'New issue'}
                  </button>
                </div>

                {showIssueForm && (
                  <div className="mb-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                    <input
                      type="text"
                      aria-label="Issue title"
                      value={issueTitle}
                      onChange={(e) => setIssueTitle(e.target.value)}
                      placeholder="Title"
                      className="w-full rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                    />
                    <textarea
                      aria-label="Issue description"
                      value={issueBody}
                      onChange={(e) => setIssueBody(e.target.value)}
                      placeholder="Description (optional)"
                      rows={3}
                      className="mt-1.5 w-full resize-none rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                    />
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        disabled={busy !== null || !issueTitle.trim()}
                        onClick={() =>
                          void run('issue-create', async () => {
                            const created = await githubCreateIssue(workspacePath, {
                              title: issueTitle,
                              body: issueBody,
                            });
                            setIssueTitle('');
                            setIssueBody('');
                            setShowIssueForm(false);
                            return `Opened issue #${created.number}.`;
                          })
                        }
                        className="inline-flex min-h-7 items-center rounded-lg bg-[var(--primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {busy === 'issue-create' ? 'Opening…' : 'Create issue'}
                      </button>
                    </div>
                  </div>
                )}

                {issuesError && (
                  <p className="mb-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    {issuesError}
                  </p>
                )}
                {issues.length === 0 ? (
                  !issuesError && (
                    <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                      No open issues.
                    </p>
                  )
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {issues.map((issue) => (
                      <li
                        key={issue.number}
                        className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 text-[12px] font-medium text-[var(--text-primary)]">
                            {issue.title}
                          </span>
                          {issue.htmlUrl && (
                            <button
                              type="button"
                              onClick={() => void openExternalUrlSafe(issue.htmlUrl)}
                              title={`Open issue #${issue.number} on GitHub`}
                              aria-label={`Open issue #${issue.number} on GitHub`}
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          #{issue.number} · {issue.state} · {issue.author} · {issue.commentCount}{' '}
                          comment{issue.commentCount === 1 ? '' : 's'}
                        </p>
                        {issue.labels.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {issue.labels.map((label) => (
                              <span
                                key={label}
                                className="rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="mt-1.5">
                          <button
                            type="button"
                            aria-expanded={issueCommentFor === issue.number}
                            onClick={() =>
                              setIssueCommentFor((current) => {
                                const next = current === issue.number ? null : issue.number;
                                // A draft typed for one issue must never be
                                // posted to another.
                                setIssueComment('');
                                return next;
                              })
                            }
                            className="inline-flex min-h-7 items-center rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                          >
                            Comment
                          </button>
                        </div>
                        {issueCommentFor === issue.number && (
                          <div className="mt-1.5">
                            <textarea
                              aria-label={`Comment on issue #${issue.number}`}
                              value={issueComment}
                              onChange={(e) => setIssueComment(e.target.value)}
                              placeholder="Leave a comment"
                              rows={2}
                              className="w-full resize-none rounded-lg bg-[var(--bg-input)] px-2 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                            />
                            <div className="mt-1 flex justify-end">
                              <button
                                type="button"
                                disabled={busy !== null || !issueComment.trim()}
                                onClick={() =>
                                  void run(`issue-comment-${issue.number}`, async () => {
                                    const summary = await githubCommentOnIssue(
                                      workspacePath,
                                      issue.number,
                                      issueComment,
                                    );
                                    setIssueComment('');
                                    setIssueCommentFor(null);
                                    return summary;
                                  })
                                }
                                className="inline-flex min-h-7 items-center rounded-lg bg-[var(--primary-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {busy === `issue-comment-${issue.number}`
                                  ? 'Sending…'
                                  : 'Send comment'}
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
