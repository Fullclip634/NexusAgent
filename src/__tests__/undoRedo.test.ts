import { beforeEach, describe, expect, it, vi } from 'vitest';

const { memFiles } = vi.hoisted(() => ({
  memFiles: new Map<string, string>(),
}));

vi.mock('../lib/tauriBridge', () => {
  const normalize = (rel: string): string => {
    const parts = rel.replace(/\\/g, '/').split('/');
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (out.length === 0) throw new Error('Path escapes the workspace folder.');
        out.pop();
      } else {
        out.push(part);
      }
    }
    return out.join('/');
  };
  return {
    listCustomAgents: async () => [],
    isTauriRuntime: () => true,
    resolveWorkspacePath: (root: string, rel: string) => `${root}/${normalize(rel)}`,
    readWorkspaceFileByRelative: async (_root: string, rel: string) =>
      memFiles.get(normalize(rel)) ?? null,
    readWorkspaceFileBytesBase64: async (_root: string, rel: string) => {
      const value = memFiles.get(normalize(rel));
      return value === undefined ? null : Buffer.from(value, 'utf8').toString('base64');
    },
    writeWorkspaceFile: async (root: string, rel: string, content: string) => {
      memFiles.set(normalize(rel), content);
      return `${root}/${normalize(rel)}`;
    },
    deleteWorkspaceFile: async (_root: string, rel: string) => {
      memFiles.delete(normalize(rel));
    },
    revertWorkspaceFile: async (
      _root: string,
      rel: string,
      originalContent: string,
      deleteFile: boolean,
    ) => {
      if (deleteFile) memFiles.delete(normalize(rel));
      else memFiles.set(normalize(rel), originalContent);
    },
    loadWorkspaceTree: async () => [],
    flattenTreePaths: () => [],
    listDirectoryChildren: async () => [],
  };
});

import { API_CONNECTION_PRESETS } from '../providers/registry';
import { deriveThreadTitle, useAppStore } from '../store/useAppStore';
import type { AppSettings, Thread } from '../types';

const settings = {
  theme: 'dark',
  promptMode: 'agentic',
  temperature: 0.2,
  maxTokens: 4096,
  customSystemPrompt: '',
  permissionMode: 'auto_edit',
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

function assistantThread(): Thread {
  return {
    id: 't1',
    title: 'Thread',
    providerId: 'openai-compatible:or1',
    model: 'openrouter/free',
    workspacePath: '/ws',
    createdAt: 0,
    updatedAt: 0,
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Done',
        createdAt: 0,
        detectedFiles: [
          {
            relativePath: 'src/a.txt',
            status: 'modified',
            originalContent: 'old',
            currentContent: 'new',
            isNew: false,
          },
        ],
      },
    ],
  };
}

describe('undo / redo safety', () => {
  beforeEach(() => {
    memFiles.clear();
    memFiles.set('src/a.txt', 'new');
    useAppStore.setState({
      threads: [assistantThread()],
      activeThreadId: 't1',
      workspacePath: '/ws',
      inspector: null,
      redoStack: [],
      toasts: [],
    });
  });

  it('defaults OpenRouter to the free router', () => {
    const openrouter = API_CONNECTION_PRESETS.find((preset) => preset.key === 'openrouter');
    expect(openrouter?.model).toBe('openrouter/free');
  });

  it('does nothing when the undo confirmation is cancelled', async () => {
    useAppStore.setState({ requestConfirm: async () => false });
    await useAppStore.getState().rejectFileEdit('m1', 'm1-cli-file-0');
    expect(memFiles.get('src/a.txt')).toBe('new');
    expect(useAppStore.getState().redoStack).toHaveLength(0);
    const message = useAppStore.getState().threads[0].messages[0];
    expect(message.rolledBackPaths ?? []).not.toContain('src/a.txt');
  });

  it('asks before undoing and can redo the revert', async () => {
    useAppStore.setState({ requestConfirm: async () => true });
    await useAppStore.getState().rejectFileEdit('m1', 'm1-cli-file-0');
    expect(memFiles.get('src/a.txt')).toBe('old');
    expect(useAppStore.getState().redoStack).toHaveLength(1);
    const afterUndo = useAppStore.getState().threads[0].messages[0];
    expect(afterUndo.rolledBackPaths).toContain('src/a.txt');
    expect(afterUndo.turnRolledBack).toBe(true);

    await useAppStore.getState().redoLastUndo();
    expect(memFiles.get('src/a.txt')).toBe('new');
    const afterRedo = useAppStore.getState().threads[0].messages[0];
    expect(afterRedo.rolledBackPaths ?? []).not.toContain('src/a.txt');
    expect(afterRedo.turnRolledBack).toBe(false);
    expect(useAppStore.getState().redoStack).toHaveLength(0);
  });

  it('refuses to redo over a file that changed after the undo', async () => {
    useAppStore.setState({ requestConfirm: async () => true });
    await useAppStore.getState().rejectFileEdit('m1', 'm1-cli-file-0');
    expect(memFiles.get('src/a.txt')).toBe('old');
    memFiles.set('src/a.txt', 'user edit after undo');
    await useAppStore.getState().redoLastUndo();
    expect(memFiles.get('src/a.txt')).toBe('user edit after undo');
    expect(useAppStore.getState().redoStack).toHaveLength(1);
  });

  it('asks before rolling back a whole reply and can redo it', async () => {
    useAppStore.setState({ requestConfirm: async () => true });
    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.get('src/a.txt')).toBe('old');
    expect(useAppStore.getState().redoStack).toHaveLength(1);

    await useAppStore.getState().redoLastUndo();
    expect(memFiles.get('src/a.txt')).toBe('new');
    const message = useAppStore.getState().threads[0].messages[0];
    expect(message.turnRolledBack).toBe(false);
  });
});

describe('new thread target', () => {
  it('uses the configured API connection instead of inheriting an unusable CLI', async () => {
    const cliThread: Thread = {
      id: 't2',
      title: 'Old',
      providerId: 'claude-cli',
      model: '',
      workspacePath: '/ws',
      createdAt: 0,
      updatedAt: 0,
      messages: [{ id: 'u1', role: 'user', content: 'old message', createdAt: 0 }],
    };
    useAppStore.setState({
      threads: [cliThread],
      activeThreadId: 't2',
      workspacePath: '/ws',
      settings,
      cliStatuses: [],
      inspector: null,
    });
    await useAppStore.getState().createThread();
    const state = useAppStore.getState();
    const created = state.threads.find((t) => t.id === state.activeThreadId);
    expect(created?.providerId).toBe('openai-compatible:or1');
    expect(created?.model).toBe('openrouter/free');
  });

  it('reuses an already-empty active thread instead of creating another', async () => {
    const emptyThread: Thread = {
      id: 'empty',
      title: 'New Thread',
      providerId: 'openai-compatible:or1',
      model: 'openrouter/free',
      workspacePath: '/ws',
      createdAt: 0,
      updatedAt: 0,
      messages: [],
    };
    useAppStore.setState({
      threads: [emptyThread],
      activeThreadId: emptyThread.id,
      workspacePath: '/ws',
      settings,
      cliStatuses: [],
      inspector: null,
    });
    await useAppStore.getState().createThread();
    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(1);
    expect(state.activeThreadId).toBe(emptyThread.id);
  });
});


describe('thread titles', () => {
  it('titles /plan threads by the task, never leaving "New Thread"', () => {
    expect(deriveThreadTitle('/plan refactor the auth flow')).toBe('refactor the auth flow');
    expect(deriveThreadTitle('/plan')).toBe('Plan mode');
    expect(deriveThreadTitle('/help')).toBe('Commands & help');
    expect(deriveThreadTitle('  hello   world ')).toBe('hello world');
    expect(deriveThreadTitle('')).toBe('New Thread');
  });

  it('preserves a pre-renamed or scheduled task title on the first message', async () => {
    const thread: Thread = {
      id: 'scheduled-1',
      title: '⏱ Morning summary',
      providerId: 'openai-compatible:or1',
      model: 'openrouter/free',
      workspacePath: '/ws',
      createdAt: 0,
      updatedAt: 0,
      messages: [],
    };
    useAppStore.setState({
      threads: [thread],
      activeThreadId: thread.id,
      workspacePath: '/ws',
      settings,
      cliStatuses: [],
      inspector: null,
    });
    const sendPromise = useAppStore.getState().sendMessage('Summarize every open PR');
    // Wait a tick for the optimistic state update; stop immediately so no HTTP call lingers.
    await Promise.resolve();
    useAppStore.getState().stopStreaming();
    await sendPromise.catch(() => undefined);
    const updated = useAppStore.getState().threads.find((t) => t.id === thread.id);
    expect(updated?.title).toBe('⏱ Morning summary');
  });
});
