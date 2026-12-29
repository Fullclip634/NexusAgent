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
import { flushPersistedWritesForTests } from '../lib/storage';
import { useAppStore } from '../store/useAppStore';
import type { Thread } from '../types';

describe('in-flight turns are persisted and marked interrupted', () => {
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
      id: 't-persist',
      title: 'Persist test',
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
      settings: {
        ...settings,
        providers: {
          ...settings.providers,
          anthropic: { apiKey: 'test-key', baseUrl: '', customModel: 'test-model' },
        },
      },
    });
  }

  it('persists the user prompt and assistant placeholder while the turn is still running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    getProvider('anthropic').sendMessage = async (_messages, _cfg, _ws, onChunk) => {
      await gate;
      onChunk({ type: 'text', delta: 'finished' });
      onChunk({ type: 'done' });
    };

    setup(thread());
    const run = useAppStore.getState().sendMessage('hello persisted');
    // Let startThreadRun reach the provider call (which awaits the gate).
    await new Promise((resolve) => setTimeout(resolve, 10));
    await flushPersistedWritesForTests();

    const raw = store.get('nexus-agent:threads_v1');
    expect(raw).toBeTruthy();
    const persisted = JSON.parse(raw!) as { threads: Thread[] };
    const msgs = persisted.threads[0].messages;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[0].content).toBe('hello persisted');
    expect(msgs[1].isStreaming).toBe(false);
    expect(msgs[1].interrupted).toBe(true);

    release();
    await run;
    await flushPersistedWritesForTests();
    const rawAfter = store.get('nexus-agent:threads_v1');
    const persistedAfter = JSON.parse(rawAfter!) as { threads: Thread[] };
    expect(persistedAfter.threads[0].messages[1].interrupted).toBeUndefined();
    expect(persistedAfter.threads[0].messages[1].content).toBe('finished');
  });

  it('hydrate marks a persisted unfinished turn as interrupted and keeps its diff cards', async () => {
    const interruptedThread: Thread = {
      ...thread(),
      messages: [
        { id: 'u1', role: 'user', content: 'fix it', createdAt: 1 },
        {
          id: 'a1',
          role: 'assistant',
          content: 'working',
          isStreaming: false,
          interrupted: true,
          createdAt: 2,
          detectedFiles: [
            {
              relativePath: 'src/a.ts',
              status: 'M',
              originalContent: 'old',
              currentContent: 'new',
              isNew: false,
            },
          ],
        },
      ],
    };
    store.set(
      'nexus-agent:threads_v1',
      JSON.stringify({ threads: [interruptedThread], activeThreadId: interruptedThread.id }),
    );
    // Stub browser fetch used by any background provider refresh.
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;

    await useAppStore.getState().hydrate();

    const state = useAppStore.getState();
    const msgs = state.threads.find((t) => t.id === 't-persist')?.messages ?? [];
    expect(msgs).toHaveLength(2);
    expect(msgs[1].interrupted).toBe(true);
    expect(msgs[1].stopped).toBeUndefined();
    expect(msgs[1].detectedFiles?.[0].relativePath).toBe('src/a.ts');
  });
});
