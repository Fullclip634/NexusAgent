import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { store, tree } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  // Lets a test make the workspace-tree helper throw at the pre-flight stage.
  tree: { flatten: null as null | (() => never) },
}));

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  isTauriRuntime: () => false,
  resolveWorkspacePath: (root: string, rel: string) => `${root}/${rel}`,
  readWorkspaceFileByRelative: async () => null,
  readWorkspaceFileBytesBase64: async () => null,
  writeWorkspaceFile: async () => '',
  deleteWorkspaceFile: async () => {},
  revertWorkspaceFile: async () => {},
  loadWorkspaceTree: async () => [],
  flattenTreePaths: () => (tree.flatten ? tree.flatten() : []),
  listDirectoryChildren: async () => [],
  syncAllowedApiOrigins: async () => {},
}));

import { getProvider } from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { Thread } from '../types';

/** Waits until `check` is true (or fails the test after a timeout). */
async function waitFor(check: () => boolean, label: string, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('a turn start failure can never be silent', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalSend = getProvider('anthropic').sendMessage;
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    };
  });

  afterAll(() => {
    getProvider('anthropic').sendMessage = originalSend;
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  beforeEach(() => {
    store.clear();
  });

  function thread(): Thread {
    return {
      id: 't-send',
      title: 'Send recovery',
      providerId: 'anthropic',
      model: 'test-model',
      messages: [],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
    };
  }

  function setup(t: Thread) {
    const settings = useAppStore.getState().settings;
    useAppStore.setState({
      threads: [t],
      activeThreadId: t.id,
      runningThreadIds: [],
      runStates: {},
      threadQueues: {},
      pendingApproval: null,
      toasts: [],
      isCompacting: false,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      settings: {
        ...settings,
        providers: {
          ...settings.providers,
          anthropic: { apiKey: 'test-key', baseUrl: '', customModel: 'test-model' },
        },
      },
    });
  }

  it('turns an exception in the pre-flight phase into a visible error and keeps the thread usable', async () => {
    getProvider('anthropic').sendMessage = async (_messages, _cfg, _ws, onChunk) => {
      onChunk({ type: 'text', delta: 'reply after recovery' });
      onChunk({ type: 'done' });
    };
    setup(thread());
    tree.flatten = () => {
      throw new Error('workspace tree helper failed');
    };
    await useAppStore.getState().sendMessage('hello');
    tree.flatten = null;
    const afterFailure = useAppStore.getState();
    const failedThread = afterFailure.threads[0];
    // The failure is visible in the transcript (retryable error bubble), a toast
    // was raised, and the thread is no longer marked as running.
    expect(failedThread.messages.at(-1)?.error).toContain('workspace tree helper failed');
    expect(afterFailure.toasts.some((toast) => toast.kind === 'error')).toBe(true);
    expect(afterFailure.runningThreadIds).not.toContain('t-send');

    // The thread recovers: the next send goes through normally.
    await useAppStore.getState().sendMessage('hello again');
    await waitFor(
      () =>
        useAppStore
          .getState()
          .threads[0].messages.some((m) => m.content.includes('reply after recovery')),
      'the retry reply',
    );
    expect(useAppStore.getState().runningThreadIds).not.toContain('t-send');
  });

  it('bounds a hung pre-flight step instead of blocking the turn forever', async () => {
    getProvider('anthropic').sendMessage = async (_messages, _cfg, _ws, onChunk) => {
      onChunk({ type: 'text', delta: 'reply despite hang' });
      onChunk({ type: 'done' });
    };
    setup(thread());
    const originalSkills = useAppStore.getState().refreshSkills;
    useAppStore.setState({
      // A skill scan IPC that never settles.
      refreshSkills: () => new Promise<void>(() => {}),
    });
    const started = Date.now();
    await useAppStore.getState().sendMessage('hello hung');
    const elapsed = Date.now() - started;
    // The pre-flight bound is 5 s; the turn must start rather than hang.
    expect(elapsed).toBeLessThan(8_000);
    await waitFor(
      () =>
        useAppStore
          .getState()
          .threads[0].messages.some((m) => m.content.includes('reply despite hang')),
      'the reply after a hung pre-flight step',
    );
    useAppStore.setState({ refreshSkills: originalSkills });
  }, 15_000);
});
