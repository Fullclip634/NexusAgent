import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { store } = vi.hoisted(() => ({
  store: new Map<string, string>(),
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
  flattenTreePaths: () => [],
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

describe('goal loop runs from the turn pipeline (BUG-01)', () => {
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

  function goalThread(): Thread {
    return {
      id: 't-goal',
      title: 'Goal loop',
      providerId: 'anthropic',
      model: 'test-model',
      messages: [],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
      goal: {
        objective: 'Ship the fix',
        status: 'active',
        steps: 0,
        createdAt: 1,
        updatedAt: 1,
      },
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

  it('honours GOAL_COMPLETE at the end of a normal turn and marks the goal done', async () => {
    getProvider('anthropic').sendMessage = async (_messages, _cfg, _ws, onChunk) => {
      onChunk({ type: 'text', delta: 'Everything verified.\n\nGOAL_COMPLETE' });
      onChunk({ type: 'done' });
    };
    setup(goalThread());
    await useAppStore.getState().sendMessage('start on the goal');
    await waitFor(
      () => useAppStore.getState().threads[0]?.goal?.status === 'done',
      'goal to become done',
    );
    expect(useAppStore.getState().threads[0].goal?.steps).toBe(0);
  });

  it('continues automatically after a checkpoint that has no marker, then finishes', async () => {
    let calls = 0;
    getProvider('anthropic').sendMessage = async (_messages, _cfg, _ws, onChunk) => {
      calls += 1;
      onChunk({
        type: 'text',
        delta:
          calls === 1
            ? 'Checkpoint 1 done, more to verify.'
            : 'All checks pass now.\n\nGOAL_COMPLETE',
      });
      onChunk({ type: 'done' });
    };
    setup(goalThread());
    await useAppStore.getState().sendMessage('start on the goal');
    await waitFor(
      () => useAppStore.getState().threads[0]?.goal?.status === 'done',
      'goal to finish after two checkpoints',
    );
    const thread = useAppStore.getState().threads[0];
    expect(calls).toBe(2);
    expect(thread.goal?.steps).toBe(1);
    // The checkpoint notice is recorded so the user can see the automatic step.
    expect(thread.messages.some((m) => m.content.includes('Goal checkpoint 1/'))).toBe(true);
    // And nothing else is still running in this thread.
    expect(useAppStore.getState().runningThreadIds).not.toContain(thread.id);
  });

  it('pauses the goal when the model reports GOAL_BLOCKED', async () => {
    getProvider('anthropic').sendMessage = async (_messages, _cfg, _ws, onChunk) => {
      onChunk({ type: 'text', delta: 'Need credentials.\nGOAL_BLOCKED: missing API key' });
      onChunk({ type: 'done' });
    };
    setup(goalThread());
    await useAppStore.getState().sendMessage('start on the goal');
    await waitFor(
      () => useAppStore.getState().threads[0]?.goal?.status === 'blocked',
      'goal to become blocked',
    );
    expect(useAppStore.getState().threads[0].goal?.note).toContain('missing API key');
  });
});
