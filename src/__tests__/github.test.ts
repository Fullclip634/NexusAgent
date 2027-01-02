import { describe, expect, it } from 'vitest';
import {
  githubClearToken,
  githubCreatePullRequest,
  githubFetch,
  githubIdentity,
  githubListPullRequests,
  githubMergePullRequest,
  githubPush,
  githubRepo,
  githubReviewPullRequest,
  githubSetToken,
  pullRequestLabel,
  repoSlug,
  type GithubPullRequest,
  type GithubRepoInfo,
} from '../lib/github';

const pr: GithubPullRequest = {
  number: 12,
  title: 'Add GitHub control',
  state: 'open',
  draft: false,
  htmlUrl: 'https://github.com/owner/repo/pull/12',
  headRef: 'feature',
  baseRef: 'main',
  author: 'owner',
  createdAt: '2027-01-02T00:00:00Z',
  updatedAt: '2027-01-02T00:00:00Z',
};

const repo: GithubRepoInfo = {
  isRepo: true,
  remote: 'origin',
  url: 'https://github.com/owner/repo.git',
  host: 'github.com',
  owner: 'owner',
  repo: 'repo',
  isGithub: true,
  branch: 'feature',
  upstream: 'origin/feature',
  error: null,
};

describe('repoSlug', () => {
  it('joins owner and repo', () => {
    expect(repoSlug(repo)).toBe('owner/repo');
  });

  it('returns null without a GitHub remote', () => {
    expect(repoSlug({ ...repo, owner: null, repo: null, isGithub: false })).toBeNull();
  });
});

describe('pullRequestLabel', () => {
  it('shows number and state', () => {
    expect(pullRequestLabel(pr)).toBe('#12 · open');
  });

  it('marks drafts', () => {
    expect(pullRequestLabel({ ...pr, draft: true })).toBe('#12 · open · draft');
  });
});

describe('browser-preview fallbacks', () => {
  it('never throws and reports no token / no repo', async () => {
    await expect(githubIdentity()).resolves.toMatchObject({ hasToken: false });
    await expect(githubRepo('/tmp')).resolves.toMatchObject({ isRepo: false });
    await expect(githubListPullRequests('/tmp')).resolves.toEqual([]);
    await expect(githubClearToken()).resolves.toMatchObject({ hasToken: false });
  });

  it('rejects actions that need the desktop runtime', async () => {
    await expect(githubSetToken('ghp_x')).rejects.toThrow(/desktop app/);
    await expect(githubFetch('/tmp')).rejects.toThrow(/desktop app/);
    await expect(githubPush('/tmp', true)).rejects.toThrow(/desktop app/);
    await expect(
      githubCreatePullRequest('/tmp', { title: 'x', body: '' }),
    ).rejects.toThrow(/desktop app/);
    await expect(githubMergePullRequest('/tmp', 1, 'squash')).rejects.toThrow(/desktop app/);
    await expect(githubReviewPullRequest('/tmp', 1, 'APPROVE', '')).rejects.toThrow(
      /desktop app/,
    );
  });
});
