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

describe('conversation message actions', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalSend = getProvider('claude-cli').sendMessage;
  const sentHistories: { role: string; content: string }[][] = [];

  beforeAll(() => {
    const storage = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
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

  function seedThread(messages: Thread['messages']): Thread {
    const thread: Thread = {
      id: 'actions-thread',
      title: 'Actions test',
      providerId: 'claude-cli',
      model: 'sonnet',
      messages,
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
      pendingDocuments: [],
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
    return thread;
  }

  it('editAndResendMessage replaces the user message, drops later turns and reruns once', async () => {
    sentHistories.length = 0;
    getProvider('claude-cli').sendMessage = async (messages, _cfg, _ws, onChunk) => {
      sentHistories.push(messages.map((m) => ({ role: m.role, content: m.content })));
      onChunk({ type: 'text', delta: 'edited answer' });
    };
    seedThread([
      { id: 'u1', role: 'user', content: 'old prompt', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'old answer', createdAt: 2 },
      { id: 'u2', role: 'user', content: 'follow-up', createdAt: 3 },
      { id: 'a2', role: 'assistant', content: 'follow-up answer', createdAt: 4 },
    ]);

    await useAppStore.getState().editAndResendMessage('u1', 'new prompt');
    const messages = useAppStore.getState().threads[0].messages;
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
      'new prompt',
    ]);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toBe('edited answer');
    expect(sentHistories).toEqual([[{ role: 'user', content: 'new prompt' }]]);
  });

  it('forkThreadFromMessage copies messages up to the target with fresh ids', async () => {
    seedThread([
      { id: 'u1', role: 'user', content: 'first', createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'answer',
        createdAt: 2,
        fileEditStatuses: { 'a1-edit-0': { status: 'pending' } },
      },
      { id: 'u2', role: 'user', content: 'after', createdAt: 3 },
    ]);
    await useAppStore.getState().forkThreadFromMessage('a1');
    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(2);
    expect(state.activeThreadId).toBe(state.threads[0].id);
    const fork = state.threads[0];
    expect(fork.title).toBe('Actions test (fork)');
    expect(fork.messages.map((m) => m.content)).toEqual(['first', 'answer']);
    expect(fork.messages.map((m) => m.id)).not.toContain('u1');
    expect(fork.messages.map((m) => m.id)).not.toContain('a1');
    const remappedKey = `${fork.messages[1].id}-edit-0`;
    expect(fork.messages[1].fileEditStatuses?.[remappedKey]).toEqual({ status: 'pending' });
    // Original thread remains intact.
    expect(state.threads[1].messages).toHaveLength(3);
  });

  it('deleteMessage removes one message and clears an artifact owned by it', async () => {
    seedThread([
      { id: 'u1', role: 'user', content: 'hello', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'world', createdAt: 2 },
    ]);
    useAppStore.setState({
      activeArtifact: {
        id: 'art1',
        messageId: 'a1',
        title: 'Preview',
        type: 'html',
        content: '<p>x</p>',
        createdAt: 2,
      },
    });
    await useAppStore.getState().deleteMessage('a1');
    const state = useAppStore.getState();
    expect(state.threads[0].messages.map((m) => m.id)).toEqual(['u1']);
    expect(state.activeArtifact).toBeNull();
  });
});
