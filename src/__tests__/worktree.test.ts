import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  gitWorktreeAdd: vi.fn(),
  gitWorktreeRemove: vi.fn(),
  gitStatus: vi.fn(),
  pickWorkspaceFolder: vi.fn(),
  loadWorkspaceTree: vi.fn(async () => []),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn(async () => null) }));
vi.mock('../lib/storage', () => ({
  readPersistedValue: vi.fn(async () => null),
  writePersistedValue: vi.fn(async () => undefined),
}));
vi.mock('../lib/tauriBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tauriBridge')>();
  return {
    ...actual,
    isTauriRuntime: () => true,
    loadWorkspaceTree: mocks.loadWorkspaceTree,
    pickWorkspaceFolder: mocks.pickWorkspaceFolder,
    gitWorktreeAdd: mocks.gitWorktreeAdd,
    gitWorktreeRemove: mocks.gitWorktreeRemove,
    gitStatus: mocks.gitStatus,
  };
});

import { useAppStore } from '../store/useAppStore';
import type { AppSettings, GitWorktreeInfo, Thread } from '../types';

const settings = {
  theme: 'dark',
  promptMode: 'agentic',
  temperature: 0.2,
  maxTokens: 4096,
  customSystemPrompt: '',
  permissionMode: 'ask',
  mcpServers: [],
  providers: {
    'openai-compatible:or1': {
      preset: 'openrouter',
      apiKey: 'sk-or-test',
      baseUrl: 'https://openrouter.ai/api/v1',
      customModel: '',
    },
  },
  cliProviders: {},
} as unknown as AppSettings;

const WORKTREE: GitWorktreeInfo = {
  path: '/repo-feature-x',
  branch: 'feature/x',
  head: 'abc123',
  isMain: false,
  detached: false,
  prunable: false,
  bare: false,
  repoRoot: '/repo',
};

function baseThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 't1',
    title: 'Existing',
    providerId: 'openai-compatible:or1',
    model: 'openrouter/free',
    workspacePath: '/repo',
    createdAt: 0,
    updatedAt: 0,
    messages: [{ id: 'm1', role: 'assistant', content: 'hi', createdAt: 0 }],
    ...overrides,
  };
}

function worktreeThread(): Thread {
  return baseThread({
    id: 'wt1',
    title: 'Worktree thread',
    workspacePath: '/repo-feature-x',
    worktreePath: '/repo-feature-x',
    worktreeBranch: 'feature/x',
    worktreeRepoPath: '/repo',
  });
}

function resetStore(overrides: Partial<ReturnType<typeof useAppStore.getState>> = {}) {
  useAppStore.setState({
    threads: [baseThread()],
    activeThreadId: 't1',
    workspacePath: '/repo',
    settings,
    cliStatuses: [],
    inspector: null,
    toasts: [],
    isCompacting: false,
    runningThreadIds: [],
    ...overrides,
  });
}

describe('Git worktree threads', () => {
  beforeEach(() => {
    mocks.gitWorktreeAdd.mockReset();
    mocks.gitWorktreeRemove.mockReset();
    mocks.gitStatus.mockReset();
    mocks.loadWorkspaceTree.mockClear();
    mocks.gitWorktreeAdd.mockResolvedValue(WORKTREE);
    mocks.gitStatus.mockResolvedValue({
      isRepo: true,
      branch: 'feature/x',
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [],
    });
    resetStore();
  });

  it('creates a worktree thread, switches the workspace, and records branch metadata', async () => {
    const ok = await useAppStore.getState().createThreadInWorktree('feature/x');
    expect(ok).toBe(true);
    expect(mocks.gitWorktreeAdd).toHaveBeenCalledWith('/repo', 'feature/x');

    const state = useAppStore.getState();
    expect(state.workspacePath).toBe('/repo-feature-x');
    expect(state.threads).toHaveLength(2);
    const created = state.threads.find((t) => t.id === state.activeThreadId);
    expect(created?.workspacePath).toBe('/repo-feature-x');
    expect(created?.worktreePath).toBe('/repo-feature-x');
    expect(created?.worktreeBranch).toBe('feature/x');
    expect(created?.worktreeRepoPath).toBe('/repo');
    expect(state.toasts.at(-1)?.message).toContain('Created worktree');
  });

  it('moves an untouched starter thread into the worktree instead of duplicating it', async () => {
    resetStore({ threads: [baseThread({ messages: [] })] });
    const ok = await useAppStore.getState().createThreadInWorktree('feature/x');
    expect(ok).toBe(true);
    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(1);
    expect(state.activeThreadId).toBe('t1');
    expect(state.threads[0].worktreePath).toBe('/repo-feature-x');
    expect(state.threads[0].workspacePath).toBe('/repo-feature-x');
  });

  it('does not repurpose an existing worktree thread for a second worktree', async () => {
    resetStore({
      threads: [
        baseThread({
          messages: [],
          worktreePath: '/repo-old',
          worktreeBranch: 'feature/old',
          worktreeRepoPath: '/repo',
        }),
      ],
    });
    const ok = await useAppStore.getState().createThreadInWorktree('feature/x');
    expect(ok).toBe(true);
    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(2);
    expect(state.threads.some((t) => t.worktreePath === '/repo-old')).toBe(true);
  });

  it('refuses without an open workspace', async () => {
    resetStore({ workspacePath: null });
    const ok = await useAppStore.getState().createThreadInWorktree('feature/x');
    expect(ok).toBe(false);
    expect(mocks.gitWorktreeAdd).not.toHaveBeenCalled();
    expect(useAppStore.getState().toasts.at(-1)?.message).toContain(
      'Open a project folder first',
    );
  });

  it('surfaces git errors and leaves the current thread untouched', async () => {
    mocks.gitWorktreeAdd.mockRejectedValueOnce(
      new Error(
        'Commit something first — Git worktrees need at least one commit in the repository.',
      ),
    );
    const ok = await useAppStore.getState().createThreadInWorktree('feature/x');
    expect(ok).toBe(false);
    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(1);
    expect(state.workspacePath).toBe('/repo');
    expect(state.toasts.at(-1)?.kind).toBe('error');
    expect(state.toasts.at(-1)?.message).toContain('Commit something first');
  });

  it('removes a clean worktree on thread delete and falls back to the main repo', async () => {
    resetStore({
      threads: [worktreeThread()],
      activeThreadId: 'wt1',
      workspacePath: '/repo-feature-x',
    });
    await useAppStore.getState().deleteThread('wt1');
    await vi.waitFor(() =>
      expect(mocks.gitWorktreeRemove).toHaveBeenCalledWith(
        '/repo',
        '/repo-feature-x',
        false,
      ),
    );
    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(1);
    expect(state.threads[0].worktreePath).toBeUndefined();
    expect(state.threads[0].workspacePath).toBe('/repo');
    expect(state.workspacePath).toBe('/repo');
  });

  it('keeps a dirty worktree on thread delete and tells the user', async () => {
    resetStore({
      threads: [worktreeThread()],
      activeThreadId: 'wt1',
      workspacePath: '/repo-feature-x',
    });
    mocks.gitStatus.mockResolvedValueOnce({
      isRepo: true,
      branch: 'feature/x',
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [{ path: 'src/a.ts', status: 'M', staged: false, unstaged: true }],
    });
    await useAppStore.getState().deleteThread('wt1');
    await vi.waitFor(() =>
      expect(
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message.includes('uncommitted changes')),
      ).toBe(true),
    );
    expect(mocks.gitWorktreeRemove).not.toHaveBeenCalled();
    const kept = useAppStore.getState().toasts.at(-1)?.message ?? '';
    expect(kept).toContain('feature/x');
    expect(kept).toContain('kept');
  });

  it('switches to the remaining thread workspace when deleting an active worktree thread', async () => {
    resetStore({
      threads: [worktreeThread(), baseThread({ id: 't2', title: 'Other' })],
      activeThreadId: 'wt1',
      workspacePath: '/repo-feature-x',
    });
    await useAppStore.getState().deleteThread('wt1');
    await vi.waitFor(() => expect(mocks.gitWorktreeRemove).toHaveBeenCalled());
    const state = useAppStore.getState();
    expect(state.activeThreadId).toBe('t2');
    expect(state.workspacePath).toBe('/repo');
  });

  it('prunes a worktree whose folder was already deleted', async () => {
    resetStore({
      threads: [worktreeThread()],
      activeThreadId: 'wt1',
      workspacePath: '/repo-feature-x',
    });
    mocks.gitStatus.mockRejectedValueOnce(
      new Error('Workspace directory does not exist or is not a folder.'),
    );
    await useAppStore.getState().deleteThread('wt1');
    await vi.waitFor(() =>
      expect(mocks.gitWorktreeRemove).toHaveBeenCalledWith(
        '/repo',
        '/repo-feature-x',
        false,
      ),
    );
  });

  it('keeps a worktree that another thread still points at', async () => {
    resetStore({
      threads: [
        worktreeThread(),
        baseThread({ id: 't2', workspacePath: '/repo-feature-x' }),
      ],
      activeThreadId: 'wt1',
      workspacePath: '/repo-feature-x',
    });
    await useAppStore.getState().deleteThread('wt1');
    await vi.waitFor(() =>
      expect(
        useAppStore
          .getState()
          .toasts.some((toast) => toast.message.includes('another thread')),
      ).toBe(true),
    );
    expect(mocks.gitWorktreeRemove).not.toHaveBeenCalled();
  });

  it('detaches worktree metadata when the user picks another folder', async () => {
    resetStore({
      threads: [worktreeThread()],
      activeThreadId: 'wt1',
      workspacePath: '/repo-feature-x',
    });
    mocks.pickWorkspaceFolder.mockResolvedValueOnce('/elsewhere');
    await useAppStore.getState().selectWorkspaceFolder();
    const thread = useAppStore.getState().threads[0];
    expect(thread.workspacePath).toBe('/elsewhere');
    expect(thread.worktreePath).toBeUndefined();
    expect(thread.worktreeBranch).toBeUndefined();
    expect(thread.worktreeRepoPath).toBeUndefined();
  });
});
