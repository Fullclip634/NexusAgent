import { createId, detectLanguageFromPath } from '../../lib/diffUtils';
import { toErrorMessage } from '../../lib/errors';
import { pluralize } from '../../lib/grammar';
import { extractFileEdits } from '../../lib/parser';
import type { } from '../../lib/diagnostics';
import { readWorkspaceFileByRelative,
  readWorkspaceFileBytesBase64,
  revertWorkspaceFile,
  writeWorkspaceFile } from '../../lib/tauriBridge';
import type {
  ChatMessage,
  FileEditStatus,
  RedoEntry,
  Thread,
} from '../../types';
import { type AppState,
  pushEditorTab,
  removeEditorTab,
  persistThreads } from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';


import type { StoreGet, StoreSet, } from '../storeRuntime';

export function createCheckpointsActions(set: StoreSet, get: StoreGet): Pick<AppState, 'previewCheckpointDiff' | 'rollbackTurn' | 'acceptAllFileEdits' | 'rejectAllFileEdits' | 'acceptFileEdit' | 'rejectFileEdit' | 'redoLastUndo'> {
  return {
  previewCheckpointDiff: async (messageId, relativePath) => {
    const ownerThread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    const message = ownerThread?.messages.find((m) => m.id === messageId);
    const file = message?.detectedFiles?.find((f) => f.relativePath === relativePath);
    if (!ownerThread || !file) return;
    if (file.originalBase64 || file.currentBase64) {
      get().pushToast(
        'info',
        `${relativePath} is a binary file — no text diff to preview.`,
      );
      return;
    }
    const workspaceRoot = ownerThread.workspacePath ?? get().workspacePath;
    if (!workspaceRoot) {
      get().pushToast('info', 'Open a workspace folder to preview checkpoint files.');
      return;
    }
    let current = '';
    if (!file.isDeleted) {
      const disk = await readWorkspaceFileByRelative(workspaceRoot, relativePath).catch(
        () => null,
      );
      current = disk ?? '';
    }
    const target = file.isNew ? '' : (file.originalContent ?? '');
    const state = get();
    set({
      inspector: {
        mode: 'diff',
        path: `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`,
        relativePath,
        language: detectLanguageFromPath(relativePath),
        originalContent: current,
        modifiedContent: target,
        isDirty: false,
        diffLabel: file.isNew
          ? 'Checkpoint preview — restore deletes this new file'
          : 'Checkpoint preview — left is now, right is after restore',
      },
      editorTabs: removeEditorTab(
        pushEditorTab(state.editorTabs, state.inspector),
        relativePath,
      ),
      drawerTab: 'inspector',
      isDrawerOpen: true,
    });
  },
  rollbackTurn: async (messageId) => {
    const ownerThread = get().threads.find((t) => t.messages.some((m) => m.id === messageId));
    const message = ownerThread?.messages.find((m) => m.id === messageId);
    if (!message || message.turnRolledBack) return;
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;
    if (!workspacePath) {
      get().pushToast('error', 'Workspace folder is required to undo file changes.');
      return;
    }
    const alreadyRolled = new Set(message.rolledBackPaths ?? []);
    const targets = (message.detectedFiles ?? []).filter(
      (f) => !alreadyRolled.has(f.relativePath),
    );
    if (targets.length === 0) {
      get().pushToast('info', 'All changes from this reply are already undone.');
      return;
    }
    // Show exactly what will be reverted: a multi-file undo is destructive
    // enough that the file list belongs in the dialog, not just a count.
    const previewPaths = targets.slice(0, 12).map((f) => `• ${f.relativePath}`);
    const previewMore =
      targets.length > previewPaths.length
        ? `\n• … and ${targets.length - previewPaths.length} more`
        : '';
    const confirmed = await get().requestConfirm({
      title: 'Undo all changes from this reply?',
      message: `Revert ${pluralize(targets.length, 'file')} to ${
        targets.length === 1 ? 'its' : 'their'
      } content before this reply. You can redo right after.\n\n${previewPaths.join(
        '\n',
      )}${previewMore}`,
      confirmLabel: 'Undo all',
      danger: true,
    });
    if (!confirmed) return;

    let reverted = 0;
    let hasBinaryReverted = false;
    const revertedFiles: RedoEntry['files'] = [];
    const newlyRolledPaths = new Set<string>(message.rolledBackPaths ?? []);
    const statusPatch: ChatMessage['fileEditStatuses'] = { ...message.fileEditStatuses };
    const allTargets = message.detectedFiles ?? [];
    const restoredByPath = new Map<string, string>();

    for (let i = targets.length - 1; i >= 0; i--) {
      const f = targets[i];
      const isBinary = Boolean(f.originalBase64 || f.currentBase64);
      try {
        if (isBinary) {
          const diskB64 = await readWorkspaceFileBytesBase64(
            workspacePath,
            f.relativePath,
          ).catch(() => null);
          const alreadyClean = f.isNew
            ? diskB64 === null
            : diskB64 === (f.originalBase64 ?? null);
          if (!alreadyClean) {
            if (f.isDeleted) {
              if (diskB64 !== null) continue;
            } else if (f.currentBase64 !== undefined) {
              if (diskB64 !== f.currentBase64) continue;
            } else {
              continue;
            }
          }
          await revertWorkspaceFile(
            workspacePath,
            f.relativePath,
            f.originalContent ?? '',
            Boolean(f.isNew),
            f.originalBase64,
          );
        } else {
          const currentDisk = await readWorkspaceFileByRelative(
            workspacePath,
            f.relativePath,
          ).catch(() => null);
          const alreadyClean = f.isNew
            ? currentDisk === null
            : currentDisk === (f.originalContent ?? '');
          if (!alreadyClean) {
            const expectedNow = f.isDeleted ? null : (f.currentContent ?? '');
            if (currentDisk !== expectedNow) {
              // File changed externally since this agent turn; refuse blind overwrite.
              continue;
            }
          }
          await revertWorkspaceFile(
            workspacePath,
            f.relativePath,
            f.originalContent ?? '',
            Boolean(f.isNew),
            undefined,
          );
        }
        reverted++;
        if (isBinary) hasBinaryReverted = true;
        revertedFiles.push({
          relativePath: f.relativePath,
          content: f.isDeleted ? null : (f.currentContent ?? ''),
          expected: f.isNew ? null : (f.originalContent ?? ''),
        });
        newlyRolledPaths.add(f.relativePath);
        restoredByPath.set(
          f.relativePath,
          f.isNew || f.isDeleted ? '' : (f.originalContent ?? ''),
        );
        for (const t of allTargets) {
          if (t.relativePath === f.relativePath) {
            const idx = allTargets.indexOf(t);
            statusPatch[`${messageId}-cli-file-${idx}`] = { status: 'rejected' };
          }
        }
      } catch {
        // Leave failed files unmarked so user can retry or revert manually.
      }
    }

    const allComplete = allTargets.every((t) => newlyRolledPaths.has(t.relativePath));
    const nextThreads = get().threads.map((t) =>
      t.id === (ownerThread?.id ?? get().activeThreadId)
        ? {
            ...t,
            messages: t.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    fileEditStatuses: statusPatch,
                    rolledBackPaths: [...newlyRolledPaths],
                    turnRolledBack: allComplete,
                  }
                : m,
            ),
          }
        : t,
    );
    const currentInspector = get().inspector;
    const restoredForInspector =
      currentInspector && currentInspector.messageId === messageId
        ? restoredByPath.get(currentInspector.relativePath)
        : undefined;
    set({
      threads: nextThreads,
      ...(currentInspector && restoredForInspector !== undefined
        ? {
            inspector: {
              ...currentInspector,
              originalContent: restoredForInspector,
              modifiedContent: restoredForInspector,
              proposedBaseline: restoredForInspector,
              isDirty: false,
              editStatus: 'rejected' as FileEditStatus,
            },
          }
        : {}),
    });
    persistThreads(nextThreads, get().activeThreadId);
    await get().refreshWorkspaceTree();
    const canRedo = reverted > 0 && !hasBinaryReverted;
    if (canRedo) {
      set({
        redoStack: [
          ...get().redoStack.slice(-9),
          {
            id: createId('redo'),
            threadId: ownerThread?.id ?? get().activeThreadId,
            messageId,
            editId: null,
            label: pluralize(reverted, 'file'),
            files: revertedFiles,
            previousStatuses: message.fileEditStatuses,
            previousRolledBackPaths: message.rolledBackPaths,
            previousTurnRolledBack: message.turnRolledBack,
          },
        ],
      });
    }
    const skipped = targets.length - reverted;
    get().pushToast(
      reverted > 0 && allComplete ? 'success' : reverted > 0 ? 'info' : 'error',
      reverted === 0
        ? `Could not undo: ${pluralize(skipped, 'file')} ${
            skipped === 1 ? 'was' : 'were'
          } changed outside this reply. Check the files and try again.`
        : allComplete
          ? `Undid changes to ${pluralize(reverted, 'file')} from this reply.`
          : `Undid changes to ${pluralize(reverted, 'file')}; skipped ${pluralize(
              skipped,
              'file',
            )} with external edits since this reply (you can retry the undo).`,
      canRedo
        ? { label: 'Redo', run: () => void get().redoLastUndo() }
        : undefined,
    );
  },
  acceptAllFileEdits: async (messageId) => {
    const msg = get().threads.flatMap((t) => t.messages).find((m) => m.id === messageId);
    if (!msg) return;
    const edits = extractFileEdits(msg.content, messageId).filter((e) => {
      const st = msg.fileEditStatuses?.[e.id]?.status;
      return !st || st === 'pending';
    });
    for (const e of edits) {
      await get().acceptFileEdit(messageId, e.id, e.path, e.content);
    }
    const cliTargets = (msg.detectedFiles ?? [])
      .map((_, idx) => ({ editId: `${messageId}-cli-file-${idx}`, file: msg.detectedFiles![idx] }))
      .filter(({ editId }) => {
        const st = msg.fileEditStatuses?.[editId]?.status;
        return !st || st === 'pending';
      });
    for (const { editId, file } of cliTargets) {
      await get().acceptFileEdit(messageId, editId, file.relativePath, file.currentContent);
    }
  },
  rejectAllFileEdits: async (messageId) => {
    const msg = get().threads.flatMap((t) => t.messages).find((m) => m.id === messageId);
    if (!msg) return;
    const edits = extractFileEdits(msg.content, messageId).filter((e) => {
      const st = msg.fileEditStatuses?.[e.id]?.status;
      return !st || st === 'pending';
    });
    for (const e of edits) {
      await get().rejectFileEdit(messageId, e.id);
    }
    const cliIds = (msg.detectedFiles ?? [])
      .map((_, idx) => `${messageId}-cli-file-${idx}`)
      .filter((id) => {
        const st = msg.fileEditStatuses?.[id]?.status;
        return !st || st === 'pending';
      })
      .reverse();
    for (const id of cliIds) {
      await get().rejectFileEdit(messageId, id);
    }
  },
  acceptFileEdit: async (messageId, editId, relativePath, content) => {
    const ownerThread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    const ownerThreadId = ownerThread?.id ?? get().activeThreadId;
    const ownerMessage = ownerThread?.messages.find((m) => m.id === messageId);
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;

    if (!workspacePath) {
      get().pushToast(
        'error',
        'Select a workspace folder in the left sidebar first to write edits to disk.',
      );
      return;
    }

    const cliPrefix = `${messageId}-cli-file-`;
    const cliFile = editId.startsWith(cliPrefix)
      ? ownerMessage?.detectedFiles?.[Number(editId.slice(cliPrefix.length))]
      : undefined;

    const setStatus = (
      status: FileEditStatus,
      errorMessage?: string,
      originalContent?: string,
      wasNew?: boolean,
    ) => {
      const nextThreads: Thread[] = get().threads.map((t) =>
        t.id === ownerThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId) return m;
                const prevEntry = m.fileEditStatuses?.[editId];
                return {
                  ...m,
                  fileEditStatuses: {
                    ...m.fileEditStatuses,
                    [editId]: {
                      status,
                      errorMessage,
                      originalContent:
                        originalContent ?? prevEntry?.originalContent,
                      wasNew: wasNew ?? prevEntry?.wasNew,
                    },
                  },
                };
              }),
            }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
    };

    const patchInspectorAccepted = (savedContent: string) => {
      set({
        inspector:
          get().inspector?.editId === editId && get().inspector?.messageId === messageId
            ? {
                ...get().inspector!,
                ...(get().inspector!.mode === 'diff'
                  ? {}
                  : { originalContent: savedContent }),
                modifiedContent: savedContent,
                proposedBaseline: savedContent,
                isDirty: false,
                editStatus: 'accepted',
              }
            : get().inspector,
      });
    };

    try {
      if (cliFile && !cliFile.isDeleted && content === cliFile.currentContent) {
        // Change is already written to disk by the tool/CLI. Keep is a review decision only;
        // never overwrite newer user edits on disk with a stale snapshot.
        setStatus('accepted', undefined, cliFile.originalContent, cliFile.isNew);
        patchInspectorAccepted(content);
        await get().refreshWorkspaceTree();
        get().pushToast('success', `Kept changes in ${relativePath}`);
        return;
      }

      if (cliFile?.isDeleted) {
        const stillThere = await readWorkspaceFileBytesBase64(
          workspacePath,
          relativePath,
        ).catch(() => null);
        if (stillThere !== null) {
          await revertWorkspaceFile(workspacePath, relativePath, '', true);
        }
        setStatus('accepted', undefined, cliFile.originalContent, cliFile.isNew);
        patchInspectorAccepted('');
        await get().refreshWorkspaceTree();
        get().pushToast('success', `Kept deletion of ${relativePath}`);
        return;
      }

      if (cliFile && !cliFile.isDeleted && content !== cliFile.currentContent) {
        const diskNow = await readWorkspaceFileByRelative(
          workspacePath,
          relativePath,
        ).catch(() => null);
        if (diskNow !== null && diskNow !== cliFile.currentContent) {
          const msg = `File ${relativePath} has external edits since this turn; refusing to overwrite your changes automatically.`;
          setStatus('error', msg);
          get().pushToast('error', msg);
          return;
        }
      }

      const prevDisk = await readWorkspaceFileByRelative(
        workspacePath,
        relativePath,
      ).catch(() => null);
      await writeWorkspaceFile(workspacePath, relativePath, content);
      setStatus(
        'accepted',
        undefined,
        cliFile ? cliFile.originalContent : (prevDisk ?? ''),
        cliFile ? cliFile.isNew : prevDisk === null,
      );
      patchInspectorAccepted(content);
      await get().refreshWorkspaceTree();
      get().pushToast(
        'success',
        cliFile ? `Updated ${relativePath} with your inspector edits` : `Wrote ${relativePath} to disk`,
      );
    } catch (err) {
      const msg = toErrorMessage(err, 'Failed to write file.');
      setStatus('error', msg);
      get().pushToast('error', msg);
    }
  },
  rejectFileEdit: async (messageId, editId) => {
    const ownerThread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    const ownerThreadId = ownerThread?.id ?? get().activeThreadId;
    const ownerMessage = ownerThread?.messages.find((m) => m.id === messageId);
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;

    const cliPrefix = `${messageId}-cli-file-`;
    const cliFile = editId.startsWith(cliPrefix)
      ? ownerMessage?.detectedFiles?.[Number(editId.slice(cliPrefix.length))]
      : undefined;

    const setStatus = (status: FileEditStatus, errorMessage?: string) => {
      const nextThreads: Thread[] = get().threads.map((t) =>
        t.id === ownerThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId) return m;
                const prevEntry = m.fileEditStatuses?.[editId];
                return {
                  ...m,
                  fileEditStatuses: {
                    ...m.fileEditStatuses,
                    [editId]: {
                      status,
                      errorMessage,
                      originalContent: prevEntry?.originalContent,
                    },
                  },
                };
              }),
            }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
    };

    const patchInspectorRejected = (restored?: string) => {
      set({
        inspector:
          get().inspector?.editId === editId && get().inspector?.messageId === messageId
            ? {
                ...get().inspector!,
                editStatus: 'rejected',
                isDirty: false,
                ...(restored !== undefined
                  ? {
                      originalContent: restored,
                      modifiedContent: restored,
                      proposedBaseline: restored,
                    }
                  : {}),
              }
            : get().inspector,
      });
    };

    const markPathRolledBack = (relativePath: string) => {
      const nextThreads: Thread[] = get().threads.map((t) =>
        t.id === ownerThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId) return m;
                const rolled = new Set(m.rolledBackPaths ?? []);
                rolled.add(relativePath);
                const detected = m.detectedFiles ?? [];
                return {
                  ...m,
                  rolledBackPaths: [...rolled],
                  turnRolledBack:
                    detected.length > 0 &&
                    detected.every((f) => rolled.has(f.relativePath)),
                };
              }),
            }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
    };

    if (cliFile && workspacePath) {
      try {
        const isBinary = Boolean(cliFile.originalBase64 || cliFile.currentBase64);
        let alreadyClean = false;
        if (isBinary) {
          const diskB64 = await readWorkspaceFileBytesBase64(
            workspacePath,
            cliFile.relativePath,
          ).catch(() => null);
          alreadyClean = cliFile.isNew
            ? diskB64 === null
            : diskB64 === (cliFile.originalBase64 ?? null);
          const expectedNow = cliFile.isDeleted ? null : (cliFile.currentBase64 ?? null);
          if (!alreadyClean && diskB64 !== expectedNow) {
            const msg = `File ${cliFile.relativePath} has external edits since this turn; refusing to overwrite or delete your changes automatically.`;
            setStatus('error', msg);
            get().pushToast('error', msg);
            return;
          }
        } else {
          const currentDisk = await readWorkspaceFileByRelative(
            workspacePath,
            cliFile.relativePath,
          ).catch(() => null);
          alreadyClean = cliFile.isNew
            ? currentDisk === null
            : currentDisk === (cliFile.originalContent ?? '');
          const expectedNow = cliFile.isDeleted ? null : (cliFile.currentContent ?? '');
          if (!alreadyClean && currentDisk !== expectedNow) {
            const msg = `File ${cliFile.relativePath} has external edits since this turn; refusing to overwrite or delete your changes automatically.`;
            setStatus('error', msg);
            get().pushToast('error', msg);
            return;
          }
        }
        if (!alreadyClean) {
          const confirmed = await get().requestConfirm({
            title: 'Undo file changes?',
            message: `Revert ${cliFile.relativePath} to its content before this turn. You can redo right after.`,
            confirmLabel: 'Undo file',
            danger: true,
          });
          if (!confirmed) return;
          await revertWorkspaceFile(
            workspacePath,
            cliFile.relativePath,
            cliFile.originalContent ?? '',
            Boolean(cliFile.isNew),
            cliFile.originalBase64,
          );
        }
        setStatus('rejected');
        markPathRolledBack(cliFile.relativePath);
        patchInspectorRejected(cliFile.isNew ? '' : (cliFile.originalContent ?? ''));
        await get().refreshWorkspaceTree();
        const canRedo = !isBinary && !alreadyClean;
        if (canRedo) {
          set({
            redoStack: [
              ...get().redoStack.slice(-9),
              {
                id: createId('redo'),
                threadId: ownerThreadId,
                messageId,
                editId,
                label: cliFile.relativePath,
                files: [
                  {
                    relativePath: cliFile.relativePath,
                    content: cliFile.isDeleted ? null : (cliFile.currentContent ?? ''),
                    expected: cliFile.isNew ? null : (cliFile.originalContent ?? ''),
                  },
                ],
                previousStatus:
                  ownerMessage?.fileEditStatuses?.[editId]?.status ?? 'pending',
              },
            ],
          });
        }
        get().pushToast(
          'info',
          cliFile.isNew && !alreadyClean
            ? `Removed new file ${cliFile.relativePath}`
            : `Undid changes to ${cliFile.relativePath} on disk`,
          canRedo
            ? { label: 'Redo', run: () => void get().redoLastUndo() }
            : undefined,
        );
      } catch (err) {
        const msg = toErrorMessage(err, 'Failed to undo file changes.');
        setStatus('error', msg);
        get().pushToast('error', msg);
      }
      return;
    }

    const prevEntry = ownerMessage?.fileEditStatuses?.[editId];
    const acceptedEdit = extractFileEdits(ownerMessage?.content ?? '', messageId).find(
      (e) => e.id === editId,
    );
    if (prevEntry?.status === 'accepted' && workspacePath && acceptedEdit) {
      try {
        const wasNew = Boolean(prevEntry.wasNew);
        const currentDisk = await readWorkspaceFileByRelative(
          workspacePath,
          acceptedEdit.path,
        ).catch(() => null);
        const alreadyClean = wasNew && currentDisk === null;
        if (!alreadyClean && currentDisk !== null && currentDisk !== acceptedEdit.content) {
          const msg = `File ${acceptedEdit.path} has external edits since it was accepted; refusing to overwrite your changes automatically.`;
          setStatus('error', msg);
          get().pushToast('error', msg);
          return;
        }
        if (!alreadyClean) {
          const confirmed = await get().requestConfirm({
            title: 'Undo file changes?',
            message: `Revert ${acceptedEdit.path} to its content before this edit was applied. You can redo right after.`,
            confirmLabel: 'Undo file',
            danger: true,
          });
          if (!confirmed) return;
          await revertWorkspaceFile(
            workspacePath,
            acceptedEdit.path,
            prevEntry.originalContent ?? '',
            wasNew,
            undefined,
          );
        }
        setStatus('rejected');
        patchInspectorRejected(wasNew ? '' : (prevEntry.originalContent ?? ''));
        await get().refreshWorkspaceTree();
        const canRedo = !alreadyClean;
        if (canRedo) {
          set({
            redoStack: [
              ...get().redoStack.slice(-9),
              {
                id: createId('redo'),
                threadId: ownerThreadId,
                messageId,
                editId,
                label: acceptedEdit.path,
                files: [
                  {
                    relativePath: acceptedEdit.path,
                    content: acceptedEdit.content,
                    expected: wasNew ? null : (prevEntry.originalContent ?? ''),
                  },
                ],
                previousStatus: 'accepted',
              },
            ],
          });
        }
        get().pushToast(
          'info',
          wasNew ? `Removed new file ${acceptedEdit.path}` : `Undid changes to ${acceptedEdit.path}`,
          canRedo
            ? { label: 'Redo', run: () => void get().redoLastUndo() }
            : undefined,
        );
      } catch (err) {
        const msg = toErrorMessage(err, 'Failed to undo file changes.');
        setStatus('error', msg);
        get().pushToast('error', msg);
      }
      return;
    }

    setStatus('rejected');
    patchInspectorRejected();
    get().pushToast('info', 'Rejected proposed edit (file was not modified).');
  },
  redoLastUndo: async () => {
    const entry = get().redoStack[get().redoStack.length - 1];
    if (!entry) return;
    const ownerThread = get().threads.find((t) => t.id === entry.threadId);
    const workspacePath = ownerThread?.workspacePath ?? get().workspacePath;
    if (!workspacePath) {
      get().pushToast('error', 'Workspace folder is required to redo file changes.');
      return;
    }
    try {
      // Refuse to overwrite files that changed after the undo.
      for (const file of entry.files) {
        if (file.expected === undefined) continue;
        const current = await readWorkspaceFileByRelative(
          workspacePath,
          file.relativePath,
        ).catch(() => null);
        if ((current ?? null) !== (file.expected ?? null)) {
          get().pushToast(
            'error',
            `File ${file.relativePath} changed since the undo; redo skipped.`,
          );
          return;
        }
      }
      for (const file of entry.files) {
        if (file.content === null) {
          const current = await readWorkspaceFileByRelative(
            workspacePath,
            file.relativePath,
          ).catch(() => null);
          if (current !== null) {
            await revertWorkspaceFile(workspacePath, file.relativePath, '', true);
          }
        } else {
          await writeWorkspaceFile(workspacePath, file.relativePath, file.content);
        }
      }
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Failed to redo file changes.'));
      return;
    }
    const nextThreads: Thread[] = get().threads.map((t) => {
      if (t.id !== entry.threadId) return t;
      return {
        ...t,
        messages: t.messages.map((m) => {
          if (m.id !== entry.messageId) return m;
          if (entry.editId) {
            const statuses = { ...(m.fileEditStatuses ?? {}) };
            const current = statuses[entry.editId];
            statuses[entry.editId] = {
              ...(current ?? {}),
              status: entry.previousStatus ?? 'pending',
            };
            const rolled = new Set(m.rolledBackPaths ?? []);
            for (const file of entry.files) rolled.delete(file.relativePath);
            return {
              ...m,
              fileEditStatuses: statuses,
              rolledBackPaths: [...rolled],
              turnRolledBack: false,
            };
          }
          return {
            ...m,
            fileEditStatuses: entry.previousStatuses,
            rolledBackPaths: entry.previousRolledBackPaths,
            turnRolledBack: entry.previousTurnRolledBack ?? false,
          };
        }),
      };
    });
    set({ threads: nextThreads, redoStack: get().redoStack.slice(0, -1) });
    persistThreads(nextThreads, get().activeThreadId);
    await get().refreshWorkspaceTree();
    get().pushToast('success', `Redid changes to ${pluralize(entry.files.length, 'file')}.`);
  },
  };
}
