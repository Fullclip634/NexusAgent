import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
}));

import { getProvider } from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { ProviderMessage } from '../providers/types';
import type { Thread } from '../types';

describe('failed-turn history', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalSend = getProvider('anthropic').sendMessage;
  const sentHistories: ProviderMessage[][] = [];

  beforeAll(() => {
    const storage = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    };
  });

  afterAll(() => {
    getProvider('anthropic').sendMessage = originalSend;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  function setup(thread: Thread) {
    sentHistories.length = 0;
    const settings = useAppStore.getState().settings;
    useAppStore.setState({
      threads: [thread],
      activeThreadId: thread.id,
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
          anthropic: {
            apiKey: 'test-key',
            baseUrl: '',
            customModel: 'test-model',
          },
        },
      },
    });
  }

  it('does not merge a prompt whose turn failed with no output into the next prompt', async () => {
    let call = 0;
    getProvider('anthropic').sendMessage = async (messages, _cfg, _ws, onChunk) => {
      sentHistories.push(messages.map((m) => ({ role: m.role, content: m.content })));
      call += 1;
      if (call === 1) {
        // Mirror the provider retry path: retry notes land in `thinking`, but
        // the turn still ends with no answer.
        onChunk({ type: 'thinking', delta: '[Retry] HTTP 429 — retrying in 0.8s…\n' });
        throw new Error('429 Too Many Requests: rate limit exceeded');
      }
      onChunk({ type: 'text', delta: 'second answer' });
      onChunk({ type: 'done' });
    };

    const thread: Thread = {
      id: 'failed-turn-thread',
      title: 'Failed turn test',
      providerId: 'anthropic',
      model: 'test-model',
      messages: [],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
    };
    setup(thread);

    await useAppStore.getState().sendMessage('RATELIMIT');
    let messages = useAppStore.getState().threads[0].messages;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].error).toContain('429');

    await useAppStore.getState().sendMessage('ECHOARGS');
    messages = useAppStore.getState().threads[0].messages;
    // The transcript still shows both prompts and the failed reply.
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
      'RATELIMIT',
      'ECHOARGS',
    ]);
    // The model only sees the new prompt: the failed turn produced nothing.
    expect(sentHistories).toEqual([
      [{ role: 'user', content: 'RATELIMIT' }],
      [{ role: 'user', content: 'ECHOARGS' }],
    ]);
  });

  it('keeps a failed turn that produced text as its own assistant message', async () => {
    getProvider('anthropic').sendMessage = async (messages, _cfg, _ws, onChunk) => {
      sentHistories.push(messages.map((m) => ({ role: m.role, content: m.content })));
      onChunk({ type: 'text', delta: 'next answer' });
      onChunk({ type: 'done' });
    };

    const thread: Thread = {
      id: 'partial-failed-thread',
      title: 'Partial failed turn',
      providerId: 'anthropic',
      model: 'test-model',
      messages: [
        { id: 'u1', role: 'user', content: 'earlier question', createdAt: 1 },
        {
          id: 'a1',
          role: 'assistant',
          content: 'partial answer before the error',
          error: 'stream interrupted',
          createdAt: 2,
        },
      ],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
    };
    setup(thread);

    await useAppStore.getState().sendMessage('follow-up');
    expect(sentHistories).toEqual([
      [
        { role: 'user', content: 'earlier question' },
        { role: 'assistant', content: 'partial answer before the error' },
        { role: 'user', content: 'follow-up' },
      ],
    ]);
  });
});
