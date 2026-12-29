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
import type { Thread } from '../types';

describe('retryMessage', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalSend = getProvider('claude-cli').sendMessage;
  const sentHistories: { role: string; content: string }[][] = [];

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
    getProvider('claude-cli').sendMessage = originalSend;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('does not duplicate the preceding user message on repeated retries', async () => {
    sentHistories.length = 0;
    getProvider('claude-cli').sendMessage = async (messages, _cfg, _ws, onChunk) => {
      sentHistories.push(messages.map((m) => ({ role: m.role, content: m.content })));
      onChunk({ type: 'text', delta: 'retry answer' });
    };

    const thread: Thread = {
      id: 'retry-thread',
      title: 'Retry test',
      providerId: 'claude-cli',
      model: 'sonnet',
      messages: [
        { id: 'u1', role: 'user', content: 'hello', createdAt: 1 },
        { id: 'a1', role: 'assistant', content: '', error: 'boom', createdAt: 2 },
      ],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
    };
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
      cliStatuses: useAppStore.getState().cliStatuses.map((status) =>
        status.provider === 'claude'
          ? {
              ...status,
              installed: true,
              resolvedPath: '/usr/bin/claude',
              auth: 'signed_in' as const,
              checkedAt: Date.now(),
            }
          : status,
      ),
    });

    await useAppStore.getState().retryMessage('a1');
    let messages = useAppStore.getState().threads[0].messages;
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['hello']);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toBe('retry answer');

    // Simulate a second failure and retry again: still one user message.
    const failedId = messages[1].id;
    useAppStore.setState((state) => ({
      threads: state.threads.map((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === failedId ? { ...m, error: 'boom again', content: '' } : m,
        ),
      })),
    }));
    await useAppStore.getState().retryMessage(failedId);
    messages = useAppStore.getState().threads[0].messages;
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['hello']);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toBe('retry answer');
    expect(sentHistories).toEqual([
      [{ role: 'user', content: 'hello' }],
      [{ role: 'user', content: 'hello' }],
    ]);
  });
});
