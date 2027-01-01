import { createId, detectLanguageFromPath } from '../../lib/diffUtils';
import { isSecretFilePath } from '../../lib/agentTools';
import { toErrorMessage } from '../../lib/errors';
import { parseAgentMarkdown,
  type SubagentDefinition } from '../../lib/subagents';
import { invalidateProjectContextCache,
  loadWorkspaceSkills } from '../../lib/projectContext';
import { artifactTypeForPath } from '../../lib/preview';
import { gitFileDiff,
  listCustomAgents } from '../../lib/tauriBridge';
import { extractPdfText } from '../../lib/pdfText';
import { withTimeout } from '../../lib/timeout';
import { extractOfficeText,
  officeKindFromMime,
  officeKindFromName,
  officeMime } from '../../lib/officeText';
import { writePersistedValue } from '../../lib/storage';
import type { } from '../../lib/diagnostics';
import { createWorkspaceEntry,
  deleteWorkspaceEntry,
  isTauriRuntime,
  loadWorkspaceTree,
  pickWorkspaceFolder,
  readWorkspaceFileByRelative,
  readWorkspaceFileBytesBase64,
  renameWorkspaceEntry,
  revealWorkspacePathInOs,
  writeWorkspaceFile } from '../../lib/tauriBridge';
import { isCliProvider } from '../../providers';
import type {
  AttachedFile,
  FileEditStatus,
  InspectorState,
} from '../../types';
import { STORAGE_KEY_WORKSPACE,
  activeRuns,
  sessionGrants,
  type AppState,
  pushEditorTab,
  removeEditorTab,
  persistThreads } from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';

import { storeMutable } from '../storeMutable';

import type { StoreGet, StoreSet, } from '../storeRuntime';

export function createWorkspaceActions(set: StoreSet, get: StoreGet): Pick<AppState, 'openArtifact' | 'selectWorkspaceFolder' | 'refreshCustomAgents' | 'refreshSkills' | 'toggleSkillDisabled' | 'refreshWorkspaceTree' | 'clearWorkspace' | 'createWorkspaceEntry' | 'renameWorkspaceEntry' | 'deleteWorkspaceEntry' | 'revealWorkspaceEntry' | 'attachFileFromTree' | 'removeAttachment' | 'clearAttachments' | 'addPendingImage' | 'removePendingImage' | 'clearPendingImages' | 'addPendingDocument' | 'removePendingDocument' | 'clearPendingDocuments' | 'attachLocalFiles' | 'openFileInInspector' | 'previewWorkspaceFile' | 'switchEditorTab' | 'closeEditorTab' | 'openFileAtLine' | 'openGitDiff' | 'openDiffInInspector' | 'updateInspectorModified' | 'saveInspectorFile'> {
  return {
  openArtifact: (artifact) =>
    set({
      activeArtifact: artifact,
      drawerTab: 'preview',
      isDrawerOpen: true,
    }),
  selectWorkspaceFolder: async () => {
    if (
      activeRuns.has(get().activeThreadId) ||
      (get().isCompacting && storeMutable.compactThreadId === get().activeThreadId)
    ) {
      get().pushToast('info', 'Stop the active run before switching workspaces.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message: 'You have unsaved edits in the inspector. Discard them and switch workspaces?',
        confirmLabel: 'Discard & Switch',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const selected = await pickWorkspaceFolder();
      if (!selected) return;
      if (
        activeRuns.has(get().activeThreadId) ||
        (get().isCompacting && storeMutable.compactThreadId === get().activeThreadId)
      ) {
        get().pushToast('info', 'Stop the active run before switching workspaces.');
        return;
      }
      const activeId = get().activeThreadId;
      const nextThreads = get().threads.map((t) => {
        if (t.id !== activeId) return t;
        // Picking a folder detaches the thread from any worktree it used.
        const {
          worktreePath: _worktreePath,
          worktreeBranch: _worktreeBranch,
          worktreeRepoPath: _worktreeRepoPath,
          ...rest
        } = t;
        return { ...rest, workspacePath: selected };
      });
      sessionGrants.clear();
      set({
        workspacePath: selected,
        threads: nextThreads,
        attachedFiles: [],
        pendingImages: [],
        pendingDocuments: [],
        inspector: null,
      });
      persistThreads(nextThreads, activeId);
      void writePersistedValue(STORAGE_KEY_WORKSPACE, selected);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Opened workspace: ${selected.split(/[\\/]/).pop()}`);
    } catch (err) {
      const message = toErrorMessage(err, 'Unable to open workspace folder.');
      const previewOnly = message.includes('requires the NexusAgent desktop app');
      get().pushToast(previewOnly ? 'info' : 'error', message);
    }
  },
  refreshCustomAgents: async () => {
    if (!isTauriRuntime()) {
      if (get().customAgents.length > 0 || get().customAgentErrors.length > 0) {
        set({ customAgents: [], customAgentErrors: [] });
      }
      return;
    }
    const root = get().workspacePath;
    // A failed scan (permission error, unreadable folder) must never abort the
    // caller: this runs at the start of every turn, and an unhandled rejection
    // there would make the turn vanish without a message.
    let files: Awaited<ReturnType<typeof listCustomAgents>>;
    try {
      files = await listCustomAgents(root);
    } catch (err) {
      set({
        customAgents: [],
        customAgentErrors: [{ path: root ?? '', error: toErrorMessage(err, 'Could not load custom agents.') }],
      });
      return;
    }
    const agents: SubagentDefinition[] = [];
    const errors: Array<{ path: string; error: string }> = [];
    for (const file of files) {
      const parsed = parseAgentMarkdown(
        file.content,
        file.source,
        file.path,
        file.relativePath ?? undefined,
        file.name,
      );
      if (parsed.agent) agents.push(parsed.agent);
      else if (parsed.error) errors.push({ path: file.relativePath ?? file.path, error: parsed.error });
    }
    set({ customAgents: agents, customAgentErrors: errors });
  },
  refreshSkills: async (workspaceRoot) => {
    if (!isTauriRuntime()) {
      if (get().skills.length > 0) set({ skills: [] });
      return;
    }
    const root = workspaceRoot === undefined ? get().workspacePath : workspaceRoot;
    invalidateProjectContextCache();
    const list = await loadWorkspaceSkills(root ?? '').catch(() => []);
    set({ skills: list });
  },
  toggleSkillDisabled: (path, disabled) => {
    const current = get().settings.disabledSkills ?? [];
    const next = disabled
      ? Array.from(new Set([...current, path]))
      : current.filter((item) => item !== path);
    get().updateSettings({ disabledSkills: next.length > 0 ? next : undefined });
  },
  refreshWorkspaceTree: async () => {
    const root = get().workspacePath;
    if (!root) {
      set({ fileTree: [] });
      void get().refreshCustomAgents();
      void get().refreshSkills();
      return;
    }
    set({ isLoadingTree: true });
    void get().refreshCustomAgents();
    void get().refreshSkills();
    try {
      // Bounded: a hung scan must not leave the tree spinner running forever.
      const tree = await withTimeout(
        loadWorkspaceTree(root),
        15_000,
        'Scanning the workspace took too long (15 s). The folder tree may be incomplete — press Refresh file tree to try again.',
      );
      set({ fileTree: tree, isLoadingTree: false });
    } catch (err) {
      set({ isLoadingTree: false });
      get().pushToast(
        'error',
        toErrorMessage(err, 'Failed to scan workspace directory.'),
      );
    }
  },
  clearWorkspace: async () => {
    if (
      activeRuns.has(get().activeThreadId) ||
      (get().isCompacting && storeMutable.compactThreadId === get().activeThreadId)
    ) {
      get().pushToast('info', 'Stop the active run before clearing the workspace.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message: 'You have unsaved edits in the inspector. Discard them and clear the workspace?',
        confirmLabel: 'Discard & Clear',
        danger: true,
      });
      if (!ok) return;
    }
    sessionGrants.clear();
    const activeId = get().activeThreadId;
    const nextThreads = get().threads.map((t) => {
      if (t.id !== activeId) return t;
      const {
        worktreePath: _worktreePath,
        worktreeBranch: _worktreeBranch,
        worktreeRepoPath: _worktreeRepoPath,
        ...rest
      } = t;
      return { ...rest, workspacePath: null };
    });
    set({
      workspacePath: null,
      fileTree: [],
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      threads: nextThreads,
    });
    void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, null);
    persistThreads(nextThreads, activeId);
  },
  createWorkspaceEntry: async (relativePath, isDir) => {
    const root = get().workspacePath;
    if (!root) return;
    const trimmed = relativePath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!trimmed) return;
    try {
      await createWorkspaceEntry(root, trimmed, isDir);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `${isDir ? 'Folder' : 'File'} created: ${trimmed}`);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not create entry.'));
    }
  },
  renameWorkspaceEntry: async (oldRelativePath, newRelativePath) => {
    const root = get().workspacePath;
    if (!root) return;
    const trimmed = newRelativePath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!trimmed || trimmed === oldRelativePath) return;
    try {
      await renameWorkspaceEntry(root, oldRelativePath, trimmed);
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Renamed to ${trimmed}`);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not rename entry.'));
    }
  },
  deleteWorkspaceEntry: async (relativePath, isDir) => {
    const root = get().workspacePath;
    if (!root) return;
    const secret = isSecretFilePath(relativePath);
    const ok = await get().requestConfirm({
      title: isDir ? 'Delete folder?' : 'Delete file?',
      message: secret
        ? `"${relativePath}" looks like a secret/credential file. Permanently delete it from disk?`
        : `Permanently delete "${relativePath}" from the workspace? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteWorkspaceEntry(root, relativePath);
      const prefix = `${relativePath}/`;
      const inspectorPath = get().inspector?.relativePath;
      set({
        attachedFiles: get().attachedFiles.filter(
          (f) => f.relativePath !== relativePath && !f.relativePath.startsWith(prefix),
        ),
        ...(inspectorPath === relativePath || inspectorPath?.startsWith(prefix)
          ? { inspector: null }
          : {}),
      });
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Deleted ${relativePath}`);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not delete entry.'));
    }
  },
  revealWorkspaceEntry: async (relativePath) => {
    const root = get().workspacePath;
    if (!root) return;
    try {
      await revealWorkspacePathInOs(root, relativePath);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not reveal entry in file manager.'));
    }
  },
  attachFileFromTree: async (node) => {
    if (node.isDir) return;
    if (get().attachedFiles.some((f) => f.path === node.path)) {
      get().pushToast('info', `${node.name} is already attached.`);
      return;
    }
    if (get().attachedFiles.length >= 12) {
      get().pushToast(
        'info',
        'Attachment limit reached (12 files). Remove a file before attaching more.',
      );
      return;
    }
    if (isSecretFilePath(node.relativePath)) {
      const ok = await get().requestConfirm({
        title: 'Attach secret file?',
        message: `"${node.relativePath}" looks like a secret/credential file. Its contents will be sent to the model provider when you send a message. Attach anyway?`,
        confirmLabel: 'Attach secret file',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const isPdf = node.name.toLowerCase().endsWith('.pdf');
      // A PDF must actually parse before it is attached: otherwise its raw
      // bytes would be inlined as text with no warning to the user.
      if (isPdf) {
        const base64 = await readWorkspaceFileBytesBase64(
          get().workspacePath ?? '',
          node.relativePath,
        );
        if (!base64) throw new Error(`Could not read ${node.name} (not found or binary).`);
        let extracted: Awaited<ReturnType<typeof extractPdfText>>;
        try {
          extracted = await extractPdfText(base64);
        } catch {
          throw new Error(
            `${node.name} could not be read as a PDF (the file may be corrupt). Nothing was attached.`,
          );
        }
        if (!extracted.text.trim()) {
          get().pushToast(
            'info',
            `${node.name} has no selectable text (scanned?). Attach it from the paperclip to send it as a document instead.`,
          );
          return;
        }
        const pdfText = `--- ${node.name} (${extracted.pages} page${
          extracted.pages === 1 ? '' : 's'
        }) ---\n\n${extracted.text}`;
        const pdfClipped =
          pdfText.length > 100_000
            ? `${pdfText.slice(0, 100_000)}\n...[truncated at 100KB]`
            : pdfText;
        set((state) => ({
          attachedFiles: [
            ...state.attachedFiles,
            {
              path: node.path,
              relativePath: node.relativePath,
              name: node.name,
              content: pdfClipped,
              size: new TextEncoder().encode(pdfClipped).length,
              mimeType: 'text/plain',
            },
          ],
        }));
        get().pushToast('info', `Attached ${node.relativePath} (extracted PDF text)`);
        return;
      }
      const content = await readWorkspaceFileByRelative(
        get().workspacePath ?? '',
        node.relativePath,
      );
      if (content === null) throw new Error(`Could not read ${node.name} (not found or binary).`);
      const clipped =
        content.length > 100_000
          ? `${content.slice(0, 100_000)}\n...[truncated at 100KB]`
          : content;
      const attachment: AttachedFile = {
        path: node.path,
        relativePath: node.relativePath,
        name: node.name,
        content: clipped,
        size: new TextEncoder().encode(clipped).length,
      };
      set((state) => ({
        attachedFiles: [...state.attachedFiles, attachment],
      }));
      get().pushToast('info', `Attached ${node.relativePath}`);
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Could not read ${node.name}.`),
      );
    }
  },
  removeAttachment: (path) =>
    set((state) => ({
      attachedFiles: state.attachedFiles.filter((f) => f.path !== path),
    })),
  clearAttachments: () => set({ attachedFiles: [] }),
  addPendingImage: (image) => {
    if (get().pendingImages.length >= 4) {
      get().pushToast('info', 'Image limit reached (max 4 images per message).');
      return;
    }
    if (image.data.length > 2_500_000) {
      get().pushToast(
        'info',
        `Skipped ${image.name}: image is too large (max 1.8 MB per image).`,
      );
      return;
    }
    set((state) => ({
      pendingImages: [
        ...state.pendingImages,
        {
          id: createId('img'),
          name: image.name,
          mimeType: image.mimeType,
          data: image.data,
        },
      ],
    }));
  },
  removePendingImage: (id) =>
    set((state) => ({
      pendingImages: state.pendingImages.filter((img) => img.id !== id),
    })),
  clearPendingImages: () => set({ pendingImages: [] }),
  addPendingDocument: (doc) => {
    if (get().pendingDocuments.length >= 4) {
      get().pushToast('info', 'PDF limit reached (max 4 PDFs per message).');
      return;
    }
    set((state) => ({
      pendingDocuments: [
        ...state.pendingDocuments,
        { id: createId('doc'), ...doc },
      ],
    }));
  },
  removePendingDocument: (id) =>
    set((state) => ({
      pendingDocuments: state.pendingDocuments.filter((doc) => doc.id !== id),
    })),
  clearPendingDocuments: () => set({ pendingDocuments: [] }),
  attachLocalFiles: async (files) => {
    if (files.length === 0) return;
    const activeThread = get().threads.find((t) => t.id === get().activeThreadId);
    const cliActive = activeThread ? isCliProvider(activeThread.providerId) : false;
    for (const file of files) {
      if (file.kind === 'image' && file.base64) {
        const mime = file.mimeType ?? 'image/png';
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) {
          get().pushToast(
            'info',
            `${file.name}: only PNG, JPEG, WebP, and GIF images can be sent as images.`,
          );
          continue;
        }
        get().addPendingImage({ name: file.name, mimeType: mime, data: file.base64 });
        continue;
      }
      // PDFs and Office documents are read here for API models; local CLI
      // agents get the original file by path instead (below).
      if (file.kind === 'document' && file.base64 && !cliActive) {
        const officeKind =
          officeKindFromName(file.name) ?? officeKindFromMime(file.mimeType);
        if (officeKind) {
          if (get().attachedFiles.some((item) => item.path === file.path)) {
            get().pushToast('info', `${file.name} is already attached.`);
            continue;
          }
          if (get().attachedFiles.length >= 12) {
            get().pushToast(
              'info',
              'Attachment limit reached (12 files). Remove a file before attaching more.',
            );
            continue;
          }
          try {
            const { text } = await extractOfficeText(
              file.name,
              file.mimeType,
              file.base64,
            );
            const clipped =
              text.length > 100_000
                ? `${text.slice(0, 100_000)}\n...[truncated at 100KB]`
                : text;
            if (!clipped.trim()) {
              get().pushToast('info', `${file.name} has no readable text.`);
              continue;
            }
            set((state) => ({
              attachedFiles: [
                ...state.attachedFiles,
                {
                  path: file.path,
                  relativePath: file.name,
                  name: file.name,
                  content: clipped,
                  size: new TextEncoder().encode(clipped).length,
                  mimeType: file.mimeType ?? officeMime(officeKind),
                  source: 'upload',
                },
              ],
            }));
            get().pushToast('info', `Attached ${file.name}`);
          } catch (err) {
            get().pushToast(
              'error',
              toErrorMessage(err, `Could not read ${file.name}.`),
            );
          }
          continue;
        }
        if (get().pendingDocuments.some((doc) => doc.name === file.name)) {
          get().pushToast('info', `${file.name} is already attached.`);
          continue;
        }
        if (get().pendingDocuments.length >= 4) {
          get().pushToast('info', 'PDF limit reached (max 4 PDFs per message).');
          continue;
        }
        try {
          const extracted = await extractPdfText(file.base64);
          get().addPendingDocument({
            name: file.name,
            mimeType: file.mimeType ?? 'application/pdf',
            data: file.base64,
            pages: extracted.pages,
            text: extracted.text,
            ...(extracted.truncated ? { truncated: true } : {}),
          });
          get().pushToast(
            'info',
            extracted.text.trim()
              ? `Attached ${file.name} (${extracted.pages} page${
                  extracted.pages === 1 ? '' : 's'
                })`
              : `${file.name} has no selectable text (scanned?). Claude, Gemini, and CLI agents can still read it.`,
          );
        } catch (err) {
          get().pushToast(
            'error',
            toErrorMessage(err, `Could not read ${file.name}.`),
          );
        }
        continue;
      }
      if (get().attachedFiles.some((item) => item.path === file.path)) {
        get().pushToast('info', `${file.name} is already attached.`);
        continue;
      }
      if (get().attachedFiles.length >= 12) {
        get().pushToast(
          'info',
          'Attachment limit reached (12 files). Remove a file before attaching more.',
        );
        continue;
      }
      if (file.kind === 'text' && file.text != null) {
        const clipped =
          file.text.length > 100_000
            ? `${file.text.slice(0, 100_000)}\n...[truncated at 100KB]`
            : file.text;
        set((state) => ({
          attachedFiles: [
            ...state.attachedFiles,
            {
              path: file.path,
              relativePath: file.name,
              name: file.name,
              content: clipped,
              size: new TextEncoder().encode(clipped).length,
              mimeType: file.mimeType ?? undefined,
              source: 'upload',
            },
          ],
        }));
        get().pushToast('info', `Attached ${file.name}`);
        continue;
      }
      if (!cliActive) {
        get().pushToast(
          'info',
          `${file.name} is a ${file.mimeType ?? 'binary'} file. Only local CLI agents can open it — switch to a CLI provider, or attach text and images instead.`,
        );
        continue;
      }
      const sizeLabel =
        file.size >= 1_048_576
          ? `${(file.size / 1_048_576).toFixed(1)} MB`
          : `${Math.max(1, Math.round(file.size / 1024))} KB`;
      set((state) => ({
        attachedFiles: [
          ...state.attachedFiles,
          {
            path: file.path,
            relativePath: file.name,
            name: file.name,
            content: `[Local file attached by the user — not inlined: ${file.name} (${sizeLabel}, ${
              file.mimeType ?? 'binary'
            }).\nAbsolute path: ${file.path}\nUse your file or shell tools to open or process it if the task needs it.]`,
            size: file.size,
            mimeType: file.mimeType ?? undefined,
            source: 'upload',
            referenceOnly: true,
          },
        ],
      }));
      get().pushToast('info', `Attached ${file.name} by path (the CLI agent can open it).`);
    }
  },
  openFileInInspector: async (node) => {
    if (node.isDir) return;
    try {
      const content = await readWorkspaceFileByRelative(
        get().workspacePath ?? '',
        node.relativePath,
      );
      if (content === null) throw new Error(`Could not read ${node.name} (not found or binary).`);
      const state = get();
      const nextInspector: InspectorState = {
        mode: 'file',
        path: node.path,
        relativePath: node.relativePath,
        language: detectLanguageFromPath(node.relativePath),
        originalContent: content,
        modifiedContent: content,
        isDirty: false,
      };
      set({
        inspector: nextInspector,
        editorTabs: removeEditorTab(
          pushEditorTab(state.editorTabs, state.inspector),
          node.relativePath,
        ),
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Unable to open ${node.name}.`),
      );
    }
  },
  previewWorkspaceFile: async (node) => {
    if (node.isDir) return;
    const workspaceRoot = get().workspacePath;
    if (!workspaceRoot) {
      get().pushToast('info', 'Open a workspace folder to preview files.');
      return;
    }
    const type = artifactTypeForPath(node.relativePath);
    if (!type) {
      get().pushToast('info', `${node.name} has no visual preview — opening it in the editor.`);
      void get().openFileInInspector(node);
      return;
    }
    try {
      const content = await readWorkspaceFileByRelative(workspaceRoot, node.relativePath);
      if (content === null) throw new Error(`Could not read ${node.name}.`);
      get().openArtifact({
        id: `workspace-preview:${node.path}`,
        title: node.name,
        type,
        content,
        messageId: 'workspace-file',
        createdAt: Date.now(),
      });
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, `Unable to preview ${node.name}.`));
    }
  },
  switchEditorTab: (relativePath) => {
    const state = get();
    if (state.inspector?.relativePath === relativePath) return;
    const target = state.editorTabs.find((tab) => tab.relativePath === relativePath);
    if (!target) return;
    const tabs = removeEditorTab(pushEditorTab(state.editorTabs, state.inspector), relativePath);
    set({
      inspector: target,
      editorTabs: tabs,
      drawerTab: 'inspector',
      isDrawerOpen: true,
    });
  },
  closeEditorTab: async (relativePath) => {
    const state = get();
    const closingActive = state.inspector?.relativePath === relativePath;
    if (closingActive && state.inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Close without saving?',
        message: `${relativePath} has unsaved edits. Closing the tab will discard them.`,
        confirmLabel: 'Discard & close',
        danger: true,
      });
      if (!ok) return;
    }
    if (!closingActive) {
      set({ editorTabs: removeEditorTab(state.editorTabs, relativePath) });
      return;
    }
    const remaining = [...state.editorTabs];
    const next = remaining.pop() ?? null;
    set({ inspector: next, editorTabs: remaining });
  },
  openFileAtLine: async (relativePath, line) => {
    const workspaceRoot = get().workspacePath;
    if (!workspaceRoot) return;
    try {
      const content = await readWorkspaceFileByRelative(workspaceRoot, relativePath);
      if (content === null) throw new Error(`Could not read ${relativePath}.`);
      const state = get();
      set({
        inspector: {
          mode: 'file',
          path: `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`,
          relativePath,
          language: detectLanguageFromPath(relativePath),
          originalContent: content,
          modifiedContent: content,
          isDirty: false,
          revealLine: line,
        },
        editorTabs: removeEditorTab(
          pushEditorTab(state.editorTabs, state.inspector),
          relativePath,
        ),
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, `Could not open ${relativePath}.`));
    }
  },
  openGitDiff: async (relativePath, staged = false) => {
    const workspaceRoot = get().workspacePath;
    if (!workspaceRoot) {
      get().pushToast('info', 'Open a workspace folder to view Git changes.');
      return;
    }
    try {
      const diff = await gitFileDiff(workspaceRoot, relativePath, staged);
      if (diff.isBinary) {
        get().pushToast('info', `${relativePath} is a binary file — no text diff to show.`);
        return;
      }
      const state = get();
      set({
        inspector: {
          mode: 'diff',
          path: `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`,
          relativePath,
          language: detectLanguageFromPath(relativePath),
          originalContent: diff.original,
          modifiedContent: diff.modified,
          isDirty: false,
        },
        editorTabs: removeEditorTab(
          pushEditorTab(state.editorTabs, state.inspector),
          relativePath,
        ),
        drawerTab: 'inspector',
        isDrawerOpen: true,
      });
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Could not load the diff for ${relativePath}.`),
      );
    }
  },
  openDiffInInspector: async ({
    messageId,
    editId,
    relativePath,
    proposedContent,
    fallbackOriginal,
    preferDiskOriginal = false,
  }) => {
    const workspaceRoot = get().workspacePath;
    const ownerMessage = get()
      .threads.flatMap((t) => t.messages)
      .find((m) => m.id === messageId);
    const storedStatus = ownerMessage?.fileEditStatuses?.[editId];
    let originalContent =
      fallbackOriginal ?? storedStatus?.originalContent ?? '';
    let fullPath = relativePath;

    if (workspaceRoot) {
      try {
        const diskContent = await readWorkspaceFileByRelative(
          workspaceRoot,
          relativePath,
        );
        if (diskContent !== null && (preferDiskOriginal || fallbackOriginal === undefined)) {
          originalContent = diskContent;
        }
        fullPath = `${workspaceRoot.replace(/[\\/]+$/, '')}/${relativePath.replace(/^\/+/, '')}`;
      } catch {
        // Keep fallback original content when disk file cannot be read
      }
    }

    const state = get();
    set({
      inspector: {
        mode: 'diff',
        path: fullPath,
        relativePath,
        language: detectLanguageFromPath(relativePath),
        originalContent,
        modifiedContent: proposedContent,
        editId,
        messageId,
        isDirty: false,
        proposedBaseline: proposedContent,
        editStatus: storedStatus?.status ?? 'pending',
      },
      editorTabs: removeEditorTab(
        pushEditorTab(state.editorTabs, state.inspector),
        relativePath,
      ),
      drawerTab: 'inspector',
      isDrawerOpen: true,
    });
  },
  updateInspectorModified: (value) =>
    set((state) => {
      if (!state.inspector) return state;
      return {
        inspector: {
          ...state.inspector,
          modifiedContent: value,
          isDirty:
            state.inspector.mode === 'diff'
              ? value !== (state.inspector.proposedBaseline ?? value)
              : value !== state.inspector.originalContent,
        },
      };
    }),
  saveInspectorFile: async () => {
    const { inspector, workspacePath } = get();
    if (!inspector) return;
    if (!workspacePath) {
      get().pushToast('error', 'Select a workspace folder before saving to disk.');
      return;
    }
    try {
      const savedContent = inspector.modifiedContent;
      await writeWorkspaceFile(
        workspacePath,
        inspector.relativePath,
        savedContent,
      );
      set({
        inspector:
          inspector.mode === 'diff'
            ? {
                ...inspector,
                modifiedContent: savedContent,
                proposedBaseline: savedContent,
                isDirty: false,
                editStatus: 'accepted',
              }
            : {
                ...inspector,
                originalContent: savedContent,
                modifiedContent: savedContent,
                isDirty: false,
              },
      });
      if (inspector.mode === 'diff' && inspector.messageId && inspector.editId) {
        const editId = inspector.editId;
        const messageId = inspector.messageId;
        const nextThreads = get().threads.map((t) => ({
          ...t,
          messages: t.messages.map((m) => {
            if (m.id !== messageId) return m;
            const prevEntry = m.fileEditStatuses?.[editId];
            return {
              ...m,
              fileEditStatuses: {
                ...m.fileEditStatuses,
                [editId]: {
                  status: 'accepted' as FileEditStatus,
                  originalContent:
                    prevEntry?.originalContent ?? inspector.originalContent,
                },
              },
            };
          }),
        }));
        set({ threads: nextThreads });
        persistThreads(nextThreads, get().activeThreadId);
      }
      await get().refreshWorkspaceTree();
      get().pushToast('success', `Saved ${inspector.relativePath}`);
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, 'Failed to save file.'),
      );
    }
  },
  };
}
