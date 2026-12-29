import { renderToStaticMarkup } from 'react-dom/server';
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

import { friendlyErrorMessage } from '../lib/errors';
import { EMPTY_REPLY_MESSAGE, isBlankAssistantReply } from '../lib/replyStatus';
import { MessageItem } from '../components/MessageItem';
import { getProvider } from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { ChatMessage, Thread } from '../types';

const base: ChatMessage = {
  id: 'a1',
  role: 'assistant',
  content: '',
  createdAt: 1,
};

describe('empty assistant replies', () => {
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

  it('flags only genuinely blank completed assistant turns', () => {
    expect(isBlankAssistantReply(base)).toBe(true);
    expect(isBlankAssistantReply({ ...base, content: '   ' })).toBe(true);
    expect(isBlankAssistantReply({ ...base, isStreaming: true })).toBe(false);
    expect(isBlankAssistantReply({ ...base, stopped: true })).toBe(false);
    expect(isBlankAssistantReply({ ...base, interrupted: true })).toBe(false);
    expect(isBlankAssistantReply({ ...base, error: 'oops' })).toBe(false);
    expect(isBlankAssistantReply({ ...base, localOnly: true })).toBe(false);
    expect(isBlankAssistantReply({ ...base, content: 'hi' })).toBe(false);
    expect(isBlankAssistantReply({ ...base, thinking: 'reasoning' })).toBe(false);
    expect(
      isBlankAssistantReply({
        ...base,
        activities: [
          { id: 't1', kind: 'tool', label: 'read_file', status: 'done', startedAt: 1 },
        ],
      }),
    ).toBe(false);
  });

  it('keeps the empty-reply guidance readable in the friendly error formatter', () => {
    expect(friendlyErrorMessage(EMPTY_REPLY_MESSAGE)).toBe(EMPTY_REPLY_MESSAGE);
  });

  it('shows an actionable error when the model returns no content', async () => {
    getProvider('claude-cli').sendMessage = async () => {
      // Deliberately emit no text, thinking, or tool activity.
    };
    const thread: Thread = {
      id: 'empty-reply-thread',
      title: 'Empty reply test',
      providerId: 'claude-cli',
      model: 'sonnet',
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

    await useAppStore.getState().sendMessage('hello');
    const messages = useAppStore.getState().threads[0].messages;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].isStreaming).toBe(false);
    expect(messages[1].error).toBe(EMPTY_REPLY_MESSAGE);
  });

  it('renders the empty-reply notice with Try again and Choose another model actions', () => {
    // Legacy blank replies saved before this fix get the same guidance.
    const html = renderToStaticMarkup(<MessageItem message={base} />);
    expect(html).toContain(EMPTY_REPLY_MESSAGE);
    expect(html).toContain('Try again');
    expect(html).toContain('Choose another model');
  });
});
