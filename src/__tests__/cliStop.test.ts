import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { cancelMock } = vi.hoisted(() => ({
  cancelMock: vi.fn(async (_sessionId: string) => true),
}));

vi.mock('../providers/cliBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../providers/cliBridge')>();
  return { ...actual, cancelAgentCli: cancelMock };
});

import { getProvider } from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { Thread } from '../types';

describe('stopping a running CLI turn', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalSend = getProvider('claude-cli').sendMessage;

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

  it('cancels the CLI, clears the queue, and marks the reply stopped', async () => {
    cancelMock.mockClear();
    const provider = getProvider('claude-cli');
    let calls = 0;
    provider.sendMessage = async (_messages, _cfg, ws, onChunk) => {
      calls += 1;
      onChunk({ type: 'text', delta: 'partial answer' });
      await new Promise<void>((resolve) => {
        if (ws.signal?.aborted) resolve();
        else ws.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new DOMException('Aborted', 'AbortError');
    };

    const thread: Thread = {
      id: 'stop-thread',
      title: 'Stop test',
      providerId: 'claude-cli',
      model: '',
      messages: [],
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

    const first = useAppStore.getState().sendMessage('first message');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);

    await useAppStore.getState().sendMessage('queued follow-up');
    expect(useAppStore.getState().threadQueues[thread.id]).toHaveLength(1);

    useAppStore.getState().stopStreaming(thread.id);
    expect(useAppStore.getState().runStates[thread.id]?.status).toBe('stopping');
    expect(useAppStore.getState().threadQueues[thread.id]).toBeUndefined();
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(String(cancelMock.mock.calls[0][0])).toMatch(/^cli-claude-/);

    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const state = useAppStore.getState();
    expect(state.runningThreadIds).toEqual([]);
    expect(state.runStates[thread.id]).toBeUndefined();
    expect(calls).toBe(1);
    const assistant = state.threads[0].messages.find((m) => m.role === 'assistant');
    expect(assistant?.stopped).toBe(true);
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.content).toContain('partial answer');
  });
});
