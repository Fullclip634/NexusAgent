/**
 * Switching the project folder goes through the native OS dialog, so it can
 * only be driven end-to-end on a desktop session. What *can* be verified
 * without a window server is everything around the dialog: the guards that run
 * before it, the state that must be cleared after it, and the two cancel /
 * not-desktop paths. Those were previously untested.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  pickWorkspaceFolder: vi.fn(),
  loadWorkspaceTree: vi.fn(async () => []),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn(async () => null) }));
vi.mock('../lib/storage', () => ({
  readPersistedValue: vi.fn(async () => null),
  writePersistedValue: vi.fn(async () => undefined),
}));
vi.mock('../lib/tauriBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tauriBridge')>();
  return {
    ...actual,
    isTauriRuntime: () => true,
    loadWorkspaceTree: mocks.loadWorkspaceTree,
    pickWorkspaceFolder: mocks.pickWorkspaceFolder,
  };
});

import { useAppStore } from '../store/useAppStore';
import type { Thread } from '../types';

function thread(): Thread {
  return {
    id: 't1',
    title: 'Thread',
    providerId: 'openai-compatible:or1',
    model: 'openrouter/free',
    workspacePath: '/old',
    createdAt: 0,
    updatedAt: 0,
    messages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: 0 }],
  };
}

function resetStore(): void {
  useAppStore.setState({
    threads: [thread()],
    activeThreadId: 't1',
    workspacePath: '/old',
    attachedFiles: [{ relativePath: 'src/a.txt', content: 'x', source: 'tree' }],
    pendingImages: [
      { id: 'img1', name: 'pixel.png', mimeType: 'image/png', base64: 'AAAA', size: 4 },
    ],
    pendingDocuments: [{ id: 'doc1', name: 'r.pdf', mimeType: 'application/pdf', base64: 'BBBB' }],
    inspector: null,
    toasts: [],
    redoStack: [],
    // A confirm mock installed by one test must not leak into the next.
    requestConfirm: async () => true,
  } as never);
}

function toasts(): string[] {
  return useAppStore.getState().toasts.map((t) => `${t.kind}: ${t.message}`);
}

describe('switching the workspace folder', () => {
  beforeEach(() => {
    mocks.pickWorkspaceFolder.mockReset();
    mocks.loadWorkspaceTree.mockClear();
    resetStore();
  });

  it('leaves everything untouched when the dialog is cancelled', async () => {
    mocks.pickWorkspaceFolder.mockResolvedValueOnce(null);
    await useAppStore.getState().selectWorkspaceFolder();
    const state = useAppStore.getState();
    expect(state.workspacePath).toBe('/old');
    expect(state.attachedFiles).toHaveLength(1);
    expect(state.pendingImages).toHaveLength(1);
    expect(state.toasts).toHaveLength(0);
    expect(mocks.loadWorkspaceTree).not.toHaveBeenCalled();
  });

  it('clears attachments, pending images, pending documents and the inspector on success', async () => {
    mocks.pickWorkspaceFolder.mockResolvedValueOnce('/home/jo/projects/nexus');
    useAppStore.setState({
      inspector: {
        mode: 'edit',
        path: '/old/src/a.txt',
        relativePath: 'src/a.txt',
        language: 'plaintext',
        originalContent: 'x',
        modifiedContent: 'y',
        isDirty: false,
      },
    } as never);
    await useAppStore.getState().selectWorkspaceFolder();
    const state = useAppStore.getState();
    expect(state.workspacePath).toBe('/home/jo/projects/nexus');
    expect(state.threads[0].workspacePath).toBe('/home/jo/projects/nexus');
    expect(state.attachedFiles).toEqual([]);
    expect(state.pendingImages).toEqual([]);
    expect(state.pendingDocuments).toEqual([]);
    expect(state.inspector).toBeNull();
    expect(mocks.loadWorkspaceTree).toHaveBeenCalled();
    expect(toasts().some((t) => t.includes('Opened workspace: nexus'))).toBe(true);
  });

  it('asks before discarding unsaved inspector edits and aborts when declined', async () => {
    const requestConfirm = vi.fn(async (_request: unknown) => false);
    useAppStore.setState({
      requestConfirm,
      inspector: {
        mode: 'edit',
        path: '/old/src/a.txt',
        relativePath: 'src/a.txt',
        language: 'plaintext',
        originalContent: 'x',
        modifiedContent: 'y',
        isDirty: true,
      },
    } as never);
    await useAppStore.getState().selectWorkspaceFolder();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(requestConfirm.mock.calls[0][0] as Record<string, unknown>).toMatchObject({
      confirmLabel: 'Discard & Switch',
      danger: true,
    });
    expect(mocks.pickWorkspaceFolder).not.toHaveBeenCalled();
    expect(useAppStore.getState().workspacePath).toBe('/old');
  });

  it('shows an info toast (not an error) when the app is not the desktop build', async () => {
    mocks.pickWorkspaceFolder.mockRejectedValueOnce(
      new Error('Choosing a folder requires the NexusAgent desktop app.'),
    );
    await useAppStore.getState().selectWorkspaceFolder();
    expect(toasts().some((t) => t.startsWith('info:') && t.includes('desktop app'))).toBe(true);
    expect(useAppStore.getState().workspacePath).toBe('/old');
  });

  it('shows an error toast when the picker fails for any other reason', async () => {
    mocks.pickWorkspaceFolder.mockRejectedValueOnce(new Error('dialog backend unavailable'));
    await useAppStore.getState().selectWorkspaceFolder();
    expect(toasts().some((t) => t.startsWith('error:'))).toBe(true);
  });
});
