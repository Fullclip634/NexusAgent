/**
 * Gaps in the undo / redo surface that the existing suites never reached:
 * a rollback that really reverts more than one file, redo of a file the reply
 * deleted, redo of a file the reply created, binary reverts (which must not
 * offer a redo), external-edit refusal, the 12-file preview overflow, and the
 * 10-entry redo-stack cap.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { memFiles } = vi.hoisted(() => ({
  memFiles: new Map<string, string>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn(async () => null) }));
vi.mock('../lib/storage', () => ({
  readPersistedValue: vi.fn(async () => null),
  writePersistedValue: vi.fn(async () => undefined),
}));

vi.mock('../lib/tauriBridge', () => {
  const normalize = (rel: string): string =>
    rel
      .replace(/\\/g, '/')
      .split('/')
      .filter((part) => part && part !== '.')
      .join('/');
  const b64 = (value: string): string => Buffer.from(value, 'utf8').toString('base64');
  return {
    listCustomAgents: async () => [],
    isTauriRuntime: () => true,
    resolveWorkspacePath: (root: string, rel: string) => `${root}/${normalize(rel)}`,
    readWorkspaceFileByRelative: async (_root: string, rel: string) =>
      memFiles.get(normalize(rel)) ?? null,
    readWorkspaceFileBytesBase64: async (_root: string, rel: string) => {
      const value = memFiles.get(normalize(rel));
      return value === undefined ? null : b64(value);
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
      originalBase64?: string,
    ) => {
      if (deleteFile) {
        memFiles.delete(normalize(rel));
        return;
      }
      memFiles.set(
        normalize(rel),
        originalBase64 ? Buffer.from(originalBase64, 'base64').toString('utf8') : originalContent,
      );
    },
    loadWorkspaceTree: async () => [],
    flattenTreePaths: () => [],
    listDirectoryChildren: async () => [],
  };
});

import { useAppStore } from '../store/useAppStore';
import type { ModifiedWorkspaceFile, Thread } from '../types';

function threadWith(files: ModifiedWorkspaceFile[], messageId = 'm1'): Thread {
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
        id: messageId,
        role: 'assistant',
        content: 'Done',
        createdAt: 0,
        detectedFiles: files,
      },
    ],
  };
}

function seed(
  files: ModifiedWorkspaceFile[],
  messageId = 'm1',
  keepRedoStack = false,
): void {
  useAppStore.setState({
    threads: [threadWith(files, messageId)],
    activeThreadId: 't1',
    workspacePath: '/ws',
    inspector: null,
    ...(keepRedoStack ? {} : { redoStack: [] }),
    toasts: [],
    requestConfirm: async () => true,
  } as never);
}

function lastToast(): { kind: string; message: string } | undefined {
  const list = useAppStore.getState().toasts;
  return list[list.length - 1];
}

describe('multi-file rollback', () => {
  beforeEach(() => {
    memFiles.clear();
  });

  it('reverts every file of a reply in one undo and redoes them together', async () => {
    memFiles.set('src/a.txt', 'new-a');
    memFiles.set('src/b.txt', 'new-b');
    seed([
      {
        relativePath: 'src/a.txt',
        status: 'modified',
        originalContent: 'old-a',
        currentContent: 'new-a',
      },
      {
        relativePath: 'src/b.txt',
        status: 'modified',
        originalContent: 'old-b',
        currentContent: 'new-b',
      },
    ]);

    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.get('src/a.txt')).toBe('old-a');
    expect(memFiles.get('src/b.txt')).toBe('old-b');

    const entry = useAppStore.getState().redoStack.at(-1);
    expect(entry?.label).toBe('2 files');
    expect(entry?.files.map((f) => f.relativePath).sort()).toEqual(['src/a.txt', 'src/b.txt']);
    expect(lastToast()?.message).toBe('Undid changes to 2 files from this reply.');

    const message = useAppStore.getState().threads[0].messages[0];
    expect(message.turnRolledBack).toBe(true);
    expect(message.rolledBackPaths?.sort()).toEqual(['src/a.txt', 'src/b.txt']);

    await useAppStore.getState().redoLastUndo();
    expect(memFiles.get('src/a.txt')).toBe('new-a');
    expect(memFiles.get('src/b.txt')).toBe('new-b');
    expect(lastToast()?.message).toBe('Redid changes to 2 files.');
    expect(useAppStore.getState().redoStack).toHaveLength(0);
  });

  it('lists the files in the confirmation and truncates past twelve', async () => {
    const files: ModifiedWorkspaceFile[] = [];
    for (let i = 0; i < 13; i++) {
      memFiles.set(`src/f${i}.txt`, `new-${i}`);
      files.push({
        relativePath: `src/f${i}.txt`,
        status: 'modified',
        originalContent: `old-${i}`,
        currentContent: `new-${i}`,
      });
    }
    seed(files);
    const requestConfirm = vi.fn(async (_request: { message: string }) => false);
    useAppStore.setState({ requestConfirm } as never);

    await useAppStore.getState().rollbackTurn('m1');
    const dialog = requestConfirm.mock.calls[0][0];
    expect(dialog.message).toContain('Revert 13 files to their content before this reply.');
    expect(dialog.message).toContain('• src/f0.txt');
    expect(dialog.message).toContain('• src/f11.txt');
    expect(dialog.message).not.toContain('• src/f12.txt');
    expect(dialog.message).toContain('• … and 1 more');
    // Declined: nothing on disk changes.
    expect(memFiles.get('src/f0.txt')).toBe('new-0');
  });
});

describe('created and deleted files', () => {
  beforeEach(() => {
    memFiles.clear();
  });

  it('deletes a file the reply created, and redo brings it back', async () => {
    memFiles.set('src/new.txt', 'created');
    seed([
      {
        relativePath: 'src/new.txt',
        status: 'added',
        originalContent: '',
        currentContent: 'created',
        isNew: true,
      },
    ]);

    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.has('src/new.txt')).toBe(false);

    await useAppStore.getState().redoLastUndo();
    expect(memFiles.get('src/new.txt')).toBe('created');
  });

  it('restores a file the reply deleted, and redo deletes it again', async () => {
    seed([
      {
        relativePath: 'src/gone.txt',
        status: 'deleted',
        originalContent: 'before delete',
        currentContent: '',
        isDeleted: true,
      },
    ]);

    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.get('src/gone.txt')).toBe('before delete');

    await useAppStore.getState().redoLastUndo();
    expect(memFiles.has('src/gone.txt')).toBe(false);
  });
});

describe('refusals', () => {
  beforeEach(() => {
    memFiles.clear();
  });

  it('refuses to overwrite a file edited outside the reply and offers no redo', async () => {
    memFiles.set('src/a.txt', 'edited by hand');
    seed([
      {
        relativePath: 'src/a.txt',
        status: 'modified',
        originalContent: 'old',
        currentContent: 'new',
      },
    ]);

    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.get('src/a.txt')).toBe('edited by hand');
    expect(useAppStore.getState().redoStack).toHaveLength(0);
    expect(lastToast()?.kind).toBe('error');
    expect(lastToast()?.message).toContain('changed outside this reply');
    const message = useAppStore.getState().threads[0].messages[0];
    expect(message.turnRolledBack).toBe(false);
  });

  it('skips only the externally edited file and still undoes the rest', async () => {
    memFiles.set('src/a.txt', 'edited by hand');
    memFiles.set('src/b.txt', 'new-b');
    seed([
      {
        relativePath: 'src/a.txt',
        status: 'modified',
        originalContent: 'old-a',
        currentContent: 'new-a',
      },
      {
        relativePath: 'src/b.txt',
        status: 'modified',
        originalContent: 'old-b',
        currentContent: 'new-b',
      },
    ]);

    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.get('src/a.txt')).toBe('edited by hand');
    expect(memFiles.get('src/b.txt')).toBe('old-b');
    expect(lastToast()?.kind).toBe('info');
    expect(lastToast()?.message).toContain('skipped 1 file');
    expect(useAppStore.getState().redoStack.at(-1)?.label).toBe('1 file');
  });

  it('never offers a redo after reverting a binary file', async () => {
    memFiles.set('assets/logo.png', 'binary-now');
    seed([
      {
        relativePath: 'assets/logo.png',
        status: 'modified',
        originalContent: '',
        currentContent: '',
        originalBase64: Buffer.from('binary-before', 'utf8').toString('base64'),
        currentBase64: Buffer.from('binary-now', 'utf8').toString('base64'),
      },
    ]);

    await useAppStore.getState().rollbackTurn('m1');
    expect(memFiles.get('assets/logo.png')).toBe('binary-before');
    expect(useAppStore.getState().redoStack).toHaveLength(0);
  });
});

describe('redo stack', () => {
  beforeEach(() => {
    memFiles.clear();
  });

  it('keeps at most ten undo entries', async () => {
    // Independent of whatever the previous tests left behind.
    useAppStore.setState({ redoStack: [] } as never);
    for (let i = 0; i < 12; i++) {
      memFiles.clear();
      memFiles.set(`src/f${i}.txt`, `new-${i}`);
      seed(
        [
          {
            relativePath: `src/f${i}.txt`,
            status: 'modified',
            originalContent: `old-${i}`,
            currentContent: `new-${i}`,
          },
        ],
        `m${i}`,
        true,
      );
      await useAppStore.getState().rollbackTurn(`m${i}`);
    }
    const stack = useAppStore.getState().redoStack;
    expect(stack).toHaveLength(10);
    expect(stack[0].messageId).toBe('m2');
    expect(stack.at(-1)?.messageId).toBe('m11');
  });
});
