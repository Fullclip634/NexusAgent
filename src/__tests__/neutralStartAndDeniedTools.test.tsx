import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { memFiles } = vi.hoisted(() => ({
  memFiles: new Map<string, string>(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Resource: class Resource {},
  convertFileSrc: (path: string) => path,
}));

vi.mock('../lib/tauriBridge', () => {
  const normalize = (rel: string): string =>
    rel
      .replace(/\\/g, '/')
      .split('/')
      .filter((part) => part && part !== '.')
      .join('/');
  return {
    listCustomAgents: async () => [],
    isTauriRuntime: () => false,
    resolveWorkspacePath: (root: string, rel: string) => `${root}/${normalize(rel)}`,
    readWorkspaceFileByRelative: async (_root: string, rel: string) =>
      memFiles.get(normalize(rel)) ?? null,
    readWorkspaceFileBytesBase64: async () => null,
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
    openExternalUrlSafe: async () => undefined,
    readThemeToken: () => '',
  };
});

import { ActivityTimeline } from '../components/ActivityTimeline';
import { ArtifactPreview } from '../components/ArtifactPreview';
import { TitleBar } from '../components/TitleBar';
import { pluralize } from '../lib/grammar';
import { createStarterThread } from '../lib/starter';
import { useAppStore } from '../store/useAppStore';
import type { AppSettings, Thread } from '../types';

const configuredSettings = {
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

const neutralSettings = {
  ...configuredSettings,
  providers: {},
} as unknown as AppSettings;

describe('pluralization and undo counts', () => {
  it('uses singular and plural file labels instead of "file(s)"', () => {
    expect(pluralize(1, 'file')).toBe('1 file');
    expect(pluralize(2, 'file')).toBe('2 files');
    expect(pluralize(0, 'file')).toBe('0 files');
  });

  it('confirms and reports the number of files actually reverted', async () => {
    memFiles.clear();
    memFiles.set('src/a.txt', 'new-a');
    memFiles.set('src/b.txt', 'new-b');
    const thread: Thread = {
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
              originalContent: 'old-a',
              currentContent: 'new-a',
              isNew: false,
            },
            {
              relativePath: 'src/b.txt',
              status: 'modified',
              originalContent: 'old-b',
              currentContent: 'new-b',
              isNew: false,
            },
          ],
          // The first file was already reverted by an earlier partial undo.
          rolledBackPaths: ['src/a.txt'],
        },
      ],
    };
    let confirmMessage = '';
    useAppStore.setState({
      threads: [thread],
      activeThreadId: 't1',
      workspacePath: '/ws',
      inspector: null,
      redoStack: [],
      toasts: [],
      requestConfirm: async (request) => {
        confirmMessage = request.message;
        return true;
      },
    });

    await useAppStore.getState().rollbackTurn('m1');
    // The dialog names the files it will revert, not just a count.
    expect(confirmMessage).toBe(
      'Revert 1 file to its content before this reply. You can redo right after.\n\n• src/b.txt',
    );
    expect(confirmMessage).not.toContain('file(s)');
    expect(confirmMessage).not.toContain('src/a.txt');
    expect(memFiles.get('src/b.txt')).toBe('old-b');
    const undoToast = useAppStore.getState().toasts.at(-1);
    expect(undoToast?.message).toBe('Undid changes to 1 file from this reply.');
    expect(undoToast?.message).not.toContain('2 files');
    expect(useAppStore.getState().redoStack[0]?.label).toBe('1 file');

    await useAppStore.getState().redoLastUndo();
    expect(memFiles.get('src/b.txt')).toBe('new-b');
    expect(useAppStore.getState().toasts.at(-1)?.message).toBe(
      'Redid changes to 1 file.',
    );
  });
});

describe('neutral fresh install', () => {
  it('starts the first-run thread without a model choice', () => {
    const starter = createStarterThread();
    expect(starter.providerUnset).toBe(true);
  });

  it('creates new threads in the neutral state when nothing is usable', async () => {
    const existing: Thread = {
      id: 't1',
      title: 'Old',
      providerId: 'openai-compatible:or1',
      model: 'openrouter/free',
      workspacePath: null,
      createdAt: 0,
      updatedAt: 0,
      messages: [{ id: 'u1', role: 'user', content: 'hello', createdAt: 0 }],
    };
    useAppStore.setState({
      threads: [existing],
      activeThreadId: 't1',
      workspacePath: null,
      settings: neutralSettings,
      cliStatuses: [],
      inspector: null,
    });
    await useAppStore.getState().createThread();
    const state = useAppStore.getState();
    const created = state.threads.find((t) => t.id === state.activeThreadId);
    expect(created?.providerUnset).toBe(true);
    expect(created?.model).toBe('');
  });

  it('clears the neutral flag as soon as the user picks a model', async () => {
    const starter = createStarterThread();
    useAppStore.setState({
      threads: [starter],
      activeThreadId: starter.id,
      settings: configuredSettings,
      cliStatuses: [],
      inspector: null,
    });
    useAppStore.getState().setThreadModel('openai-compatible:or1', 'openrouter/free');
    const thread = useAppStore.getState().threads[0];
    expect(thread.providerUnset).toBeUndefined();
    expect(thread.providerId).toBe('openai-compatible:or1');
    expect(thread.model).toBe('openrouter/free');
  });

  it('shows "Choose a model" instead of an uninstalled Claude CLI in the title bar', () => {
    const starter = createStarterThread();
    useAppStore.setState({
      threads: [starter],
      activeThreadId: starter.id,
      settings: neutralSettings,
      cliStatuses: [],
      isDetectingClis: false,
      workspacePath: null,
    });
    const html = renderToStaticMarkup(<TitleBar />);
    expect(html).toContain('Choose a model');
    expect(html).not.toContain('Claude CLI');
  });
});

describe('denied tool calls are neutral, not failed', () => {
  it('labels a user-denied step "Denied by you" without the red failure summary', () => {
    const html = renderToStaticMarkup(
      <ActivityTimeline
        isStreaming={false}
        activities={[
          {
            id: 'a1',
            kind: 'file',
            label: 'write_file',
            detail: 'User denied this write_file call.',
            status: 'denied',
            startedAt: 0,
            finishedAt: 12,
          },
        ]}
      />,
    );
    expect(html).toContain('Denied by you');
    expect(html).toContain('1 denied');
    expect(html).not.toContain('failed');
    expect(html).not.toContain('Failed');
  });

  it('labels a plan-mode refusal as blocked by permission mode', () => {
    const html = renderToStaticMarkup(
      <ActivityTimeline
        isStreaming={false}
        activities={[
          {
            id: 'a2',
            kind: 'command',
            label: 'run_command',
            detail: 'Blocked: Plan mode is read-only.',
            status: 'blocked',
            startedAt: 0,
            finishedAt: 8,
          },
        ]}
      />,
    );
    expect(html).toContain('Blocked by permission mode');
    expect(html).toContain('1 blocked');
    expect(html).not.toContain('Failed');
  });
});

describe('artifacts empty state is not a dead end', () => {
  it('offers a way to open the Code panel when no artifact exists', () => {
    useAppStore.setState({
      activeArtifact: null,
      inspector: null,
      workspacePath: null,
    });
    const html = renderToStaticMarkup(<ArtifactPreview />);
    expect(html).toContain('No artifacts yet');
    expect(html).toContain('Open the Code panel');
    expect(html).not.toContain('No active artifact');
  });
});
