import { beforeEach, describe, expect, it, vi } from 'vitest';

const { memFiles } = vi.hoisted(() => ({
  memFiles: new Map<string, string>(),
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
    isTauriRuntime: () => true,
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
    revertWorkspaceFile: async () => {},
    loadWorkspaceTree: async () => [],
    flattenTreePaths: () => [],
    listDirectoryChildren: async () => [],
    gitFileDiff: async (_root: string, rel: string, staged: boolean) => ({
      original: staged ? 'staged old' : 'old',
      modified: staged ? 'staged new' : memFiles.get(normalize(rel)) ?? '',
      isBinary: false,
      originalExists: true,
      modifiedExists: true,
    }),
  };
});

import { useAppStore } from '../store/useAppStore';
import type { Thread, WorkspaceNode } from '../types';

function node(relativePath: string): WorkspaceNode {
  return {
    name: relativePath.split('/').pop() ?? relativePath,
    path: `/ws/${relativePath}`,
    relativePath,
    isDir: false,
  };
}

describe('multi-tab editor', () => {
  beforeEach(() => {
    memFiles.clear();
    memFiles.set('src/a.txt', 'alpha');
    memFiles.set('src/b.txt', 'beta');
    memFiles.set('src/c.txt', 'gamma');
    useAppStore.setState({
      workspacePath: '/ws',
      inspector: null,
      editorTabs: [],
      drawerTab: 'preview',
      isDrawerOpen: false,
      toasts: [],
      requestConfirm: async () => true,
    });
  });

  it('keeps the previous file as a tab when opening another', async () => {
    const store = useAppStore.getState();
    await store.openFileInInspector(node('src/a.txt'));
    await store.openFileInInspector(node('src/b.txt'));
    const state = useAppStore.getState();
    expect(state.inspector?.relativePath).toBe('src/b.txt');
    expect(state.editorTabs.map((tab) => tab.relativePath)).toEqual(['src/a.txt']);
    expect(state.drawerTab).toBe('inspector');
    expect(state.isDrawerOpen).toBe(true);
  });

  it('re-opening an already open file does not duplicate its tab', async () => {
    const store = useAppStore.getState();
    await store.openFileInInspector(node('src/a.txt'));
    await store.openFileInInspector(node('src/b.txt'));
    await store.openFileInInspector(node('src/a.txt'));
    const state = useAppStore.getState();
    expect(state.inspector?.relativePath).toBe('src/a.txt');
    expect(state.editorTabs.map((tab) => tab.relativePath)).toEqual(['src/b.txt']);
  });

  it('switches between tabs without losing either file', async () => {
    const store = useAppStore.getState();
    await store.openFileInInspector(node('src/a.txt'));
    await store.openFileInInspector(node('src/b.txt'));
    useAppStore.getState().switchEditorTab('src/a.txt');
    let state = useAppStore.getState();
    expect(state.inspector?.relativePath).toBe('src/a.txt');
    expect(state.inspector?.modifiedContent).toBe('alpha');
    expect(state.editorTabs.map((tab) => tab.relativePath)).toEqual(['src/b.txt']);
    useAppStore.getState().switchEditorTab('src/b.txt');
    state = useAppStore.getState();
    expect(state.inspector?.relativePath).toBe('src/b.txt');
    expect(state.editorTabs.map((tab) => tab.relativePath)).toEqual(['src/a.txt']);
  });

  it('closes an inactive tab immediately and promotes the previous tab when the active one closes', async () => {
    const store = useAppStore.getState();
    await store.openFileInInspector(node('src/a.txt'));
    await store.openFileInInspector(node('src/b.txt'));
    await store.openFileInInspector(node('src/c.txt'));
    // Tabs: a, b — active: c
    useAppStore.getState().closeEditorTab('src/a.txt');
    let state = useAppStore.getState();
    expect(state.editorTabs.map((tab) => tab.relativePath)).toEqual(['src/b.txt']);
    expect(state.inspector?.relativePath).toBe('src/c.txt');

    await useAppStore.getState().closeEditorTab('src/c.txt');
    state = useAppStore.getState();
    expect(state.inspector?.relativePath).toBe('src/b.txt');
    expect(state.editorTabs).toEqual([]);

    await useAppStore.getState().closeEditorTab('src/b.txt');
    state = useAppStore.getState();
    expect(state.inspector).toBeNull();
  });

  it('asks before discarding unsaved edits when closing the active tab', async () => {
    const store = useAppStore.getState();
    await store.openFileInInspector(node('src/a.txt'));
    await store.openFileInInspector(node('src/b.txt'));
    const active = useAppStore.getState().inspector;
    expect(active).not.toBeNull();
    useAppStore.setState({
      inspector: { ...active!, isDirty: true, modifiedContent: 'unsaved edits' },
      requestConfirm: async () => false,
    });
    await useAppStore.getState().closeEditorTab('src/b.txt');
    expect(useAppStore.getState().inspector?.relativePath).toBe('src/b.txt');
    expect(useAppStore.getState().editorTabs.map((tab) => tab.relativePath)).toEqual([
      'src/a.txt',
    ]);

    useAppStore.setState({ requestConfirm: async () => true });
    await useAppStore.getState().closeEditorTab('src/b.txt');
    expect(useAppStore.getState().inspector?.relativePath).toBe('src/a.txt');
  });

  it('opens a file at a search hit line and flags it for reveal', async () => {
    await useAppStore.getState().openFileAtLine('src/b.txt', 7);
    const state = useAppStore.getState();
    expect(state.inspector?.relativePath).toBe('src/b.txt');
    expect(state.inspector?.revealLine).toBe(7);
    expect(state.inspector?.modifiedContent).toBe('beta');
  });

  it('previews a checkpoint diff from current disk content to the restore target', async () => {
    const checkpointThread: Thread = {
      id: 't1',
      title: 'Checkpoint thread',
      providerId: 'openai-compatible:or1',
      model: 'test-model',
      workspacePath: '/ws',
      createdAt: 0,
      updatedAt: 0,
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          content: 'Edited the file.',
          createdAt: 10,
          detectedFiles: [
            {
              relativePath: 'src/b.txt',
              status: 'modified',
              originalContent: 'before',
              currentContent: 'beta',
              isNew: false,
            },
          ],
        },
      ],
    };
    useAppStore.setState({
      threads: [checkpointThread],
      activeThreadId: 't1',
      inspector: null,
      editorTabs: [],
    });
    await useAppStore.getState().previewCheckpointDiff('m1', 'src/b.txt');
    const inspector = useAppStore.getState().inspector;
    expect(inspector?.mode).toBe('diff');
    expect(inspector?.relativePath).toBe('src/b.txt');
    expect(inspector?.originalContent).toBe('beta');
    expect(inspector?.modifiedContent).toBe('before');
    expect(inspector?.diffLabel).toContain('Checkpoint preview');
  });

  it('toggles desktop notification mute per thread', () => {
    const mutedThread: Thread = {
      id: 't1',
      title: 'Muted thread',
      providerId: 'openai-compatible:or1',
      model: 'test-model',
      workspacePath: '/ws',
      createdAt: 0,
      updatedAt: 0,
      messages: [],
    };
    useAppStore.setState({ threads: [mutedThread], activeThreadId: 't1', toasts: [] });
    useAppStore.getState().toggleThreadMuted('t1');
    expect(useAppStore.getState().threads[0].muted).toBe(true);
    useAppStore.getState().toggleThreadMuted('t1');
    expect(useAppStore.getState().threads[0].muted).toBe(false);
  });

  it('opens a Git diff in the inspector without replacing the previous tab', async () => {
    const store = useAppStore.getState();
    await store.openFileInInspector(node('src/a.txt'));
    await useAppStore.getState().openGitDiff('src/b.txt');
    const state = useAppStore.getState();
    expect(state.inspector?.mode).toBe('diff');
    expect(state.inspector?.relativePath).toBe('src/b.txt');
    expect(state.inspector?.originalContent).toBe('old');
    expect(state.inspector?.modifiedContent).toBe('beta');
    expect(state.editorTabs.map((tab) => tab.relativePath)).toEqual(['src/a.txt']);
  });
});
