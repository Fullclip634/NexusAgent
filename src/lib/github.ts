import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './tauriBridge';

export interface GithubIdentity {
  hasToken: boolean;
  login: string | null;
  scopes: string[];
  error: string | null;
}

export interface GithubRepoInfo {
  isRepo: boolean;
  remote: string | null;
  url: string | null;
  host: string | null;
  owner: string | null;
  repo: string | null;
  isGithub: boolean;
  branch: string | null;
  upstream: string | null;
  error: string | null;
}

export interface GithubPullRequest {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  htmlUrl: string;
  headRef: string;
  baseRef: string;
  author: string;
  createdAt: string;
  updatedAt: string;
}

export interface GithubCheckRun {
  name: string;
  status: string;
  conclusion: string;
  htmlUrl: string;
}

export interface GithubReviewComment {
  id: number;
  path: string;
  line: number;
  body: string;
  author: string;
  createdAt: string;
  htmlUrl: string;
  inReplyToId: number | null;
}

export interface GithubConversationComment {
  id: number;
  body: string;
  author: string;
  createdAt: string;
  htmlUrl: string;
}

export interface GithubIssue {
  number: number;
  title: string;
  state: string;
  htmlUrl: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
  labels: string[];
}

export interface GithubPushResult {
  remote: string;
  branch: string;
  summary: string;
}

export type GithubPrState = 'open' | 'closed' | 'all';
export type GithubMergeMethod = 'squash' | 'merge' | 'rebase';
export type GithubReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

const NO_IDENTITY: GithubIdentity = {
  hasToken: false,
  login: null,
  scopes: [],
  error: null,
};

const NO_REPO: GithubRepoInfo = {
  isRepo: false,
  remote: null,
  url: null,
  host: null,
  owner: null,
  repo: null,
  isGithub: false,
  branch: null,
  upstream: null,
  error: 'GitHub runs in the NexusAgent desktop app.',
};

/** `owner/repo`, or null when the workspace has no GitHub remote. */
export function repoSlug(info: GithubRepoInfo): string | null {
  if (!info.owner || !info.repo) return null;
  return `${info.owner}/${info.repo}`;
}

/** Short label for a PR row: `#12 · open · draft`. */
export function pullRequestLabel(pr: GithubPullRequest): string {
  const parts = [`#${pr.number}`, pr.state];
  if (pr.draft) parts.push('draft');
  return parts.join(' · ');
}

export async function githubIdentity(): Promise<GithubIdentity> {
  if (!isTauriRuntime()) return NO_IDENTITY;
  return invoke<GithubIdentity>('github_identity');
}

export async function githubSetToken(token: string): Promise<GithubIdentity> {
  if (!isTauriRuntime()) {
    throw new Error('GitHub tokens are stored by the NexusAgent desktop app.');
  }
  return invoke<GithubIdentity>('github_set_token', { token });
}

export async function githubClearToken(): Promise<GithubIdentity> {
  if (!isTauriRuntime()) return NO_IDENTITY;
  return invoke<GithubIdentity>('github_clear_token');
}

export async function githubRepo(workspacePath: string): Promise<GithubRepoInfo> {
  if (!isTauriRuntime()) return NO_REPO;
  return invoke<GithubRepoInfo>('github_repo', { workspacePath });
}

export async function githubFetch(workspacePath: string): Promise<string> {
  if (!isTauriRuntime()) throw new Error('Git runs in the NexusAgent desktop app.');
  return invoke<string>('github_fetch', { workspacePath });
}

export async function githubPush(
  workspacePath: string,
  setUpstream: boolean,
): Promise<GithubPushResult> {
  if (!isTauriRuntime()) throw new Error('Git runs in the NexusAgent desktop app.');
  return invoke<GithubPushResult>('github_push', { workspacePath, setUpstream });
}

export async function githubListPullRequests(
  workspacePath: string,
  state: GithubPrState = 'open',
): Promise<GithubPullRequest[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GithubPullRequest[]>('github_pr_list', { workspacePath, state });
}

export async function githubCreatePullRequest(
  workspacePath: string,
  input: { title: string; body: string; base?: string; draft?: boolean },
): Promise<GithubPullRequest> {
  if (!isTauriRuntime()) throw new Error('GitHub runs in the NexusAgent desktop app.');
  return invoke<GithubPullRequest>('github_pr_create', {
    workspacePath,
    title: input.title,
    body: input.body,
    base: input.base ?? null,
    draft: input.draft ?? false,
  });
}

export async function githubMergePullRequest(
  workspacePath: string,
  number: number,
  method: GithubMergeMethod,
): Promise<string> {
  if (!isTauriRuntime()) throw new Error('GitHub runs in the NexusAgent desktop app.');
  return invoke<string>('github_pr_merge', { workspacePath, number, method });
}

export async function githubReviewPullRequest(
  workspacePath: string,
  number: number,
  event: GithubReviewEvent,
  body: string,
): Promise<string> {
  if (!isTauriRuntime()) throw new Error('GitHub runs in the NexusAgent desktop app.');
  return invoke<string>('github_pr_review', { workspacePath, number, event, body });
}

export async function githubPullRequestChecks(
  workspacePath: string,
  number: number,
): Promise<GithubCheckRun[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GithubCheckRun[]>('github_pr_checks', { workspacePath, number });
}

export async function githubPullRequestComments(
  workspacePath: string,
  number: number,
): Promise<GithubReviewComment[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GithubReviewComment[]>('github_pr_comments', { workspacePath, number });
}

/**
 * Comments on a pull request. Pass `path` and `line` to anchor the comment to a
 * line of the diff; omit both for a general conversation comment.
 */
export async function githubCommentOnPullRequest(
  workspacePath: string,
  number: number,
  body: string,
  anchor?: { path: string; line: number },
): Promise<string> {
  if (!isTauriRuntime()) throw new Error('GitHub runs in the NexusAgent desktop app.');
  return invoke<string>('github_pr_comment', {
    workspacePath,
    number,
    body,
    path: anchor?.path ?? null,
    line: anchor?.line ?? null,
  });
}

export async function githubListIssues(
  workspacePath: string,
  state: GithubPrState = 'open',
): Promise<GithubIssue[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GithubIssue[]>('github_issue_list', { workspacePath, state });
}

export async function githubCreateIssue(
  workspacePath: string,
  input: { title: string; body: string },
): Promise<GithubIssue> {
  if (!isTauriRuntime()) throw new Error('GitHub runs in the NexusAgent desktop app.');
  return invoke<GithubIssue>('github_issue_create', {
    workspacePath,
    title: input.title,
    body: input.body,
  });
}

export async function githubCommentOnIssue(
  workspacePath: string,
  number: number,
  body: string,
): Promise<string> {
  if (!isTauriRuntime()) throw new Error('GitHub runs in the NexusAgent desktop app.');
  return invoke<string>('github_issue_comment', { workspacePath, number, body });
}

/**
 * Comments on a pull request's conversation timeline. These are *not* the
 * inline diff comments returned by `githubPullRequestComments`.
 */
export async function githubPullRequestConversation(
  workspacePath: string,
  number: number,
): Promise<GithubConversationComment[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GithubConversationComment[]>('github_pr_conversation_comments', {
    workspacePath,
    number,
  });
}
