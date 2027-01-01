import { createId } from '../../lib/diffUtils';
import { toErrorMessage } from '../../lib/errors';
import { isProviderUsable } from '../../lib/providerReadiness';
import { gitWorktreeAdd } from '../../lib/tauriBridge';
import { withTimeout } from '../../lib/timeout';
import { writePersistedValue } from '../../lib/storage';
import type { } from '../../lib/diagnostics';
import { cancelAgentCli,
  getEffortOptions,
  getProvider,
  isCliProvider } from '../../providers';
import type {
  ChatMessage,
  DrawerTab,
  GitWorktreeInfo,
  PendingDocumentAttachment,
  PendingImageAttachment,
  ProviderId,
  QueuedMessage,
  Thread,
} from '../../types';
import { STORAGE_KEY_WORKSPACE,
  activeRuns,
  subagentControllers,
  sessionGrants,
  defaultThreadTarget,
  focusComposerInput,
  collectInitialArtifact,
  type AppState,
  persistThreads } from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';

import { storeMutable } from '../storeMutable';

import type { StoreGet, StoreSet, StoreRuntime } from '../storeRuntime';

export function createThreadsActions(set: StoreSet, get: StoreGet, rt: StoreRuntime): Pick<AppState, 'createThreadInWorktree' | 'createThread' | 'selectThread' | 'renameThread' | 'toggleThreadMuted' | 'deleteThread' | 'setThreadModel' | 'setThreadEffort' | 'setThreadPermissionMode' | 'setThreadSubagentsEnabled' | 'stopSubagent' | 'sendMessage' | 'sendMessageToThread' | 'startScheduledRun' | 'retryMessage' | 'editAndResendMessage' | 'deleteMessage' | 'forkThreadFromMessage' | 'stopStreaming' | 'removeQueuedMessage' | 'clearActiveThread' | 'compactActiveThread'> {
  const {
    denyApprovalsForThread,
    cleanupThreadWorktree,
    clearThreadMessages,
    compactThread,
    startThreadRun,
  } = rt;

  return {
  createThreadInWorktree: async (branch) => {
    const branchName = branch.trim();
    if (!branchName) {
      get().pushToast('error', 'Enter a branch name for the worktree.');
      return false;
    }
    const baseWorkspace = get().workspacePath;
    if (!baseWorkspace) {
      get().pushToast('error', 'Open a project folder first to create a worktree.');
      return false;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and create a new worktree thread?',
        confirmLabel: 'Discard & Create',
        danger: true,
      });
      if (!ok) return false;
    }
    let worktree: GitWorktreeInfo;
    try {
      // Bounded: a hung `git worktree add` used to leave the dialog "creating" forever.
      worktree = await withTimeout(
        gitWorktreeAdd(baseWorkspace, branchName),
        60_000,
        'Creating the Git worktree took too long (60 s). Check that git is not blocked by another process or a lock file, then try again.',
      );
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, 'Could not create the Git worktree.'),
      );
      return false;
    }
    const current = get().threads.find((t) => t.id === get().activeThreadId);
    // "Allow for this session" grants belong to the thread they were given
    // in: a brand-new thread must ask again (cleared only once the user has
    // confirmed creating it).
    sessionGrants.clear();
    const fallbackTarget = defaultThreadTarget(get().settings, get().cliStatuses);
    const inheritCurrent = Boolean(
      current &&
        !current.providerUnset &&
        isProviderUsable(
          current.providerId,
          get().settings,
          get().cliStatuses,
        ),
    );
    const providerId: ProviderId = inheritCurrent
      ? current!.providerId
      : fallbackTarget.providerId;
    const model = inheritCurrent ? current!.model : fallbackTarget.model;
    const providerUnset = !inheritCurrent && fallbackTarget.unset;
    const now = Date.now();
    const worktreeFields = {
      workspacePath: worktree.path,
      worktreePath: worktree.path,
      worktreeBranch: worktree.branch ?? branchName,
      worktreeRepoPath: worktree.repoRoot || baseWorkspace,
    };
    // Move an untouched starter thread into the worktree instead of leaving a
    // second empty "New Thread" behind. Threads already tied to a worktree are
    // never repurposed, so their folder is not abandoned.
    const reuseEmpty =
      current &&
      current.messages.length === 0 &&
      !current.worktreePath &&
      !activeRuns.has(current.id);
    let nextThreads: Thread[];
    let activeId: string;
    if (reuseEmpty && current) {
      const moved: Thread = { ...current, ...worktreeFields, updatedAt: now };
      nextThreads = get().threads.map((t) => (t.id === current.id ? moved : t));
      activeId = current.id;
    } else {
      const newThread: Thread = {
        id: createId('thread'),
        title: 'New Thread',
        providerId,
        model,
        ...(providerUnset ? { providerUnset: true } : {}),
        messages: [],
        ...worktreeFields,
        createdAt: now,
        updatedAt: now,
      };
      nextThreads = [newThread, ...get().threads];
      activeId = newThread.id;
    }
    sessionGrants.clear();
    set({
      threads: nextThreads,
      activeThreadId: activeId,
      workspacePath: worktree.path,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      activeArtifact: null,
      drawerTab: 'inspector',
    });
    void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, worktree.path);
    persistThreads(nextThreads, activeId);
    await get().refreshWorkspaceTree();
    get().pushToast(
      'success',
      `Created worktree on branch "${worktree.branch ?? branchName}".`,
    );
    return true;
  },
  createThread: async () => {
    const current = get().threads.find((t) => t.id === get().activeThreadId);
    if (current && current.messages.length === 0) {
      // Reuse the already-empty thread instead of stacking more "New Thread"s.
      focusComposerInput();
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and create a new thread?',
        confirmLabel: 'Discard & Create',
        danger: true,
      });
      if (!ok) return;
    }
    const fallbackTarget = defaultThreadTarget(get().settings, get().cliStatuses);
    const inheritCurrent = Boolean(
      current &&
        !current.providerUnset &&
        isProviderUsable(
          current.providerId,
          get().settings,
          get().cliStatuses,
        ),
    );
    const providerId: ProviderId = inheritCurrent
      ? current!.providerId
      : fallbackTarget.providerId;
    const model = inheritCurrent ? current!.model : fallbackTarget.model;
    const providerUnset = !inheritCurrent && fallbackTarget.unset;
    const now = Date.now();
    const newThread: Thread = {
      id: createId('thread'),
      title: 'New Thread',
      providerId,
      model,
      ...(providerUnset ? { providerUnset: true } : {}),
      messages: [],
      workspacePath: get().workspacePath,
      createdAt: now,
      updatedAt: now,
    };
    const nextThreads = [newThread, ...get().threads];
    set({
      threads: nextThreads,
      activeThreadId: newThread.id,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      activeArtifact: null,
      drawerTab: 'inspector',
    });
    persistThreads(nextThreads, newThread.id);
  },
  selectThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    if (threadId === get().activeThreadId) return;
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message: 'You have unsaved edits in the inspector. Discard them and switch threads?',
        confirmLabel: 'Discard & Switch',
        danger: true,
      });
      if (!ok) return;
    }
    const artifact = collectInitialArtifact(thread);
    const nextWorkspace = thread.workspacePath ?? null;
    const shouldSwitchWorkspace = nextWorkspace !== get().workspacePath;

    // Session approvals are scoped to the thread they were granted in.
    sessionGrants.clear();

    set({
      activeThreadId: threadId,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      activeArtifact: artifact,
      drawerTab: artifact ? 'preview' : 'inspector',
      ...(shouldSwitchWorkspace
        ? { workspacePath: nextWorkspace, inspector: null }
        : {}),
    });
    if (shouldSwitchWorkspace) {
      void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, nextWorkspace);
      void get().refreshWorkspaceTree();
    }
    persistThreads(get().threads, threadId);
  },
  renameThread: (threadId, title) => {
    const clean = title.trim();
    if (!clean) return;
    const nextThreads = get().threads.map((t) =>
      t.id === threadId ? { ...t, title: clean, updatedAt: Date.now() } : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
  },
  toggleThreadMuted: (threadId) => {
    const nextThreads = get().threads.map((t) =>
      t.id === threadId ? { ...t, muted: !t.muted } : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    const target = nextThreads.find((t) => t.id === threadId);
    get().pushToast(
      'info',
      target?.muted
        ? 'Desktop notifications muted for this thread.'
        : 'Desktop notifications on for this thread.',
    );
  },
  deleteThread: async (threadId) => {
    if (get().isCompacting && storeMutable.compactThreadId === threadId) {
      get().pushToast('info', 'Wait for compaction to finish before deleting this thread.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and delete this thread?',
        confirmLabel: 'Discard & Delete',
        danger: true,
      });
      if (!ok) return;
    }
    if (activeRuns.has(threadId)) {
      get().stopStreaming(threadId);
    }
    set((state) => {
      const { [threadId]: _removedQueue, ...restQueues } = state.threadQueues;
      return { threadQueues: restQueues };
    });
    const wasActive = get().activeThreadId === threadId;
    const deletedThread = get().threads.find((t) => t.id === threadId);
    const remaining = get().threads.filter((t) => t.id !== threadId);
    if (remaining.length === 0) {
      const fallbackTarget = defaultThreadTarget(get().settings, get().cliStatuses);
      const previousWorkspace = get().workspacePath;
      const freshWorkspace = deletedThread?.worktreePath
        ? (deletedThread.worktreeRepoPath ?? null)
        : previousWorkspace;
      const fresh: Thread = {
        id: createId('thread'),
        title: 'New Thread',
        providerId: deletedThread?.providerId ?? fallbackTarget.providerId,
        model: deletedThread?.model ?? fallbackTarget.model,
        ...(deletedThread
          ? deletedThread.providerUnset
            ? { providerUnset: true }
            : {}
          : fallbackTarget.unset
            ? { providerUnset: true }
            : {}),
        messages: [],
        workspacePath: freshWorkspace,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set({
        threads: [fresh],
        activeThreadId: fresh.id,
        ...(freshWorkspace !== previousWorkspace
          ? { workspacePath: freshWorkspace }
          : {}),
        ...(wasActive
          ? {
              attachedFiles: [],
              pendingImages: [],
              pendingDocuments: [],
              inspector: null,
              activeArtifact: null,
              drawerTab: 'inspector' as DrawerTab,
            }
          : {}),
      });
      if (freshWorkspace !== previousWorkspace) {
        void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, freshWorkspace);
        void get().refreshWorkspaceTree();
      }
      persistThreads([fresh], fresh.id);
      if (deletedThread?.worktreePath) void cleanupThreadWorktree(deletedThread);
      return;
    }
    const nextActive = wasActive ? remaining[0].id : get().activeThreadId;
    const nextActiveThread = remaining.find((t) => t.id === nextActive);
    const nextWorkspace = wasActive
      ? (nextActiveThread?.workspacePath ?? null)
      : get().workspacePath;
    const shouldSwitchWorkspace = wasActive && nextWorkspace !== get().workspacePath;
    const artifact = wasActive
      ? collectInitialArtifact(nextActiveThread)
      : get().activeArtifact;
    if (shouldSwitchWorkspace) sessionGrants.clear();
    set({
      threads: remaining,
      activeThreadId: nextActive,
      ...(wasActive
        ? {
            attachedFiles: [],
            pendingImages: [],
            pendingDocuments: [],
            inspector: null,
            activeArtifact: artifact,
            drawerTab: (artifact ? 'preview' : 'inspector') as DrawerTab,
          }
        : {}),
      ...(shouldSwitchWorkspace ? { workspacePath: nextWorkspace } : {}),
    });
    if (shouldSwitchWorkspace) {
      void writePersistedValue<string | null>(STORAGE_KEY_WORKSPACE, nextWorkspace);
      void get().refreshWorkspaceTree();
    }
    persistThreads(remaining, nextActive);
    if (deletedThread?.worktreePath) void cleanupThreadWorktree(deletedThread);
  },
  setThreadModel: (providerId, model, apiStyle) => {
    const state = get();
    const connectionStyle =
      providerId === 'custom' ||
      (typeof providerId === 'string' && providerId.startsWith('openai-compatible:'))
        ? state.settings.providers[providerId]?.openAiApiStyle
        : undefined;
    const resolvedApiStyle = apiStyle ?? connectionStyle;
    const effortOptions = getEffortOptions(
      providerId,
      model,
      state.settings,
      state.cliStatuses,
    );
    const nextThreads = state.threads.map((t) => {
      if (t.id !== state.activeThreadId) return t;
      const {
        openAiApiStyle: _previousStyle,
        effort: previousEffort,
        providerUnset: _previousUnset,
        ...rest
      } = t;
      const nextEffort =
        previousEffort && effortOptions.includes(previousEffort)
          ? previousEffort
          : undefined;
      return {
        ...rest,
        providerId,
        model,
        ...(nextEffort ? { effort: nextEffort } : {}),
        ...(resolvedApiStyle ? { openAiApiStyle: resolvedApiStyle } : {}),
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, state.activeThreadId);
  },
  setThreadEffort: (effort) => {
    const activeThreadId = get().activeThreadId;
    const nextThreads = get().threads.map((t) => {
      if (t.id !== activeThreadId) return t;
      const { effort: _previousEffort, ...rest } = t;
      return {
        ...rest,
        ...(effort ? { effort } : {}),
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, activeThreadId);
  },
  setThreadPermissionMode: (mode) => {
    const activeThreadId = get().activeThreadId;
    const current = get().threads.find((t) => t.id === activeThreadId);
    const effective = current?.permissionMode ?? get().settings.permissionMode;
    if (effective !== mode) sessionGrants.clear();
    const nextThreads = get().threads.map((t) => {
      if (t.id !== activeThreadId) return t;
      return {
        ...t,
        permissionMode: mode === get().settings.permissionMode ? undefined : mode,
        updatedAt: Date.now(),
      };
    });
    set({ threads: nextThreads });
    persistThreads(nextThreads, activeThreadId);
  },
  setThreadSubagentsEnabled: (threadId, enabled) => {
    const nextThreads = get().threads.map((t) =>
      t.id === threadId
        ? { ...t, subagentsEnabled: enabled ? true : undefined, updatedAt: Date.now() }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
  },
  stopSubagent: (threadId, activityId) => {
    const child = subagentControllers.get(`${threadId}:${activityId}`);
    if (child) {
      child.abort();
      return;
    }
    get().pushToast('info', 'That subagent is no longer running.');
  },
  sendMessage: async (text) => {
    const trimmedInput = text.trim();
    if (!trimmedInput) return;
    const state = get();
    const activeThreadId = state.activeThreadId;
    const activeThread = state.threads.find((t) => t.id === activeThreadId);
    if (!activeThread) return;
    const queued: QueuedMessage = {
      id: createId('queued'),
      text: trimmedInput,
      attachments: [...state.attachedFiles],
      images: [...state.pendingImages],
      documents: [...state.pendingDocuments],
      createdAt: Date.now(),
    };
    if (
      activeRuns.has(activeThreadId) ||
      (state.isCompacting && storeMutable.compactThreadId === activeThreadId)
    ) {
      set((current) => ({
        threadQueues: {
          ...current.threadQueues,
          [activeThreadId]: [
            ...(current.threadQueues[activeThreadId] ?? []),
            queued,
          ],
        },
        attachedFiles: [],
        pendingImages: [],
        pendingDocuments: [],
      }));
      get().pushToast(
        'info',
        'Message queued — it will run automatically when the current turn finishes.',
      );
      return;
    }
    set({ attachedFiles: [], pendingImages: [], pendingDocuments: [] });
    await startThreadRun(
      activeThreadId,
      trimmedInput,
      queued.attachments,
      queued.images,
      queued.documents ?? [],
    );
  },
  /**
   * Starts a prompt in a specific thread without switching the desktop's
   * active thread or consuming the composer's staged attachments. Used by
   * scheduled tasks and by remote-control prompts, which are bound to the
   * thread the user picked on the phone.
   */
  sendMessageToThread: async (threadId, text) => {
    const trimmedInput = text.trim();
    if (!trimmedInput) return;
    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) {
      get().pushToast('info', 'That thread no longer exists on the desktop.');
      return;
    }
    if (
      activeRuns.has(threadId) ||
      (state.isCompacting && storeMutable.compactThreadId === threadId)
    ) {
      const queued: QueuedMessage = {
        id: createId('queued'),
        text: trimmedInput,
        attachments: [],
        images: [],
        documents: [],
        createdAt: Date.now(),
      };
      set((current) => ({
        threadQueues: {
          ...current.threadQueues,
          [threadId]: [...(current.threadQueues[threadId] ?? []), queued],
        },
      }));
      return;
    }
    await startThreadRun(threadId, trimmedInput, [], [], []);
  },
  /**
   * Schedules a prompt in its own background thread: a fresh thread every run,
   * never the empty active thread, and the desktop's active thread (plus the
   * composer's staged attachments and inspector edits) stays untouched.
   */
  startScheduledRun: async (taskName, prompt) => {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return null;
    const state = get();
    const target = defaultThreadTarget(state.settings, state.cliStatuses);
    if (target.unset) return null;
    const now = Date.now();
    const thread: Thread = {
      id: createId('thread'),
      title: `⏱ ${taskName.trim() || 'Scheduled task'}`,
      providerId: target.providerId,
      model: target.model,
      messages: [],
      workspacePath: state.workspacePath,
      createdAt: now,
      updatedAt: now,
    };
    const nextThreads = [thread, ...state.threads];
    set({ threads: nextThreads });
    persistThreads(nextThreads, state.activeThreadId);
    // Fire and forget: the turn streams in the background thread like any other.
    void startThreadRun(thread.id, trimmedPrompt, [], [], []).catch(() => undefined);
    return thread.id;
  },
  retryMessage: async (messageId) => {
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    const index = thread.messages.findIndex((m) => m.id === messageId);
    const failed = thread.messages[index];
    if (!failed || failed.role !== 'assistant') return;
    const prevUser = [...thread.messages.slice(0, index)]
      .reverse()
      .find((m) => m.role === 'user');
    if (!prevUser) return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before retrying.');
      return;
    }
    if (thread.providerUnset) {
      get().pushToast('info', 'Choose a model before retrying this reply.');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
      }
      return;
    }
    if (!isProviderUsable(thread.providerId, get().settings, get().cliStatuses)) {
      const providerName = getProvider(thread.providerId).shortName;
      get().pushToast(
        'info',
        isCliProvider(thread.providerId)
          ? `${providerName} isn’t installed or signed in yet. Finish setup in Settings to retry.`
          : `${providerName} isn’t connected yet. Add an API key in Settings to retry.`,
      );
      get().setSettingsOpen(true, isCliProvider(thread.providerId) ? 'clis' : thread.providerId);
      return;
    }
    const nextThreads: Thread[] = get().threads.map((t) =>
      t.id === thread.id
        ? { ...t, messages: t.messages.slice(0, index), updatedAt: Date.now() }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    const images: PendingImageAttachment[] = (prevUser.attachedImages ?? []).map(
      (img, i) => ({
        id: `${messageId}-retry-image-${i}`,
        name: `image-${i + 1}`,
        mimeType: img.mimeType,
        data: img.data,
      }),
    );
    const documents: PendingDocumentAttachment[] = (
      prevUser.attachedDocuments ?? []
    ).map((doc, i) => ({
      id: `${messageId}-retry-document-${i}`,
      name: doc.name,
      mimeType: doc.mimeType,
      data: doc.data,
      ...(doc.pages !== undefined ? { pages: doc.pages } : {}),
      ...(doc.text !== undefined ? { text: doc.text } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
    }));
    await startThreadRun(
      thread.id,
      prevUser.content,
      prevUser.attachments ?? [],
      images,
      documents,
      { skipUserMessage: true },
    );
  },
  editAndResendMessage: async (messageId, newText) => {
    const trimmed = newText.trim();
    if (!trimmed) {
      get().pushToast('info', 'Message cannot be empty.');
      return;
    }
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    const index = thread.messages.findIndex((m) => m.id === messageId);
    const target = thread.messages[index];
    if (!target || target.role !== 'user') return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before editing this message.');
      return;
    }
    if (thread.providerUnset) {
      get().pushToast('info', 'Choose a model before resending this message.');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
      }
      return;
    }
    if (!isProviderUsable(thread.providerId, get().settings, get().cliStatuses)) {
      const providerName = getProvider(thread.providerId).shortName;
      get().pushToast(
        'info',
        isCliProvider(thread.providerId)
          ? `${providerName} isn’t installed or signed in yet. Finish setup in Settings to resend.`
          : `${providerName} isn’t connected yet. Add an API key in Settings to resend.`,
      );
      get().setSettingsOpen(true, isCliProvider(thread.providerId) ? 'clis' : thread.providerId);
      return;
    }
    const edited: ChatMessage = { ...target, content: trimmed };
    const nextThreads: Thread[] = get().threads.map((t) =>
      t.id === thread.id
        ? {
            ...t,
            messages: [...t.messages.slice(0, index), edited],
            updatedAt: Date.now(),
          }
        : t,
    );
    set({ threads: nextThreads });
    persistThreads(nextThreads, get().activeThreadId);
    const images: PendingImageAttachment[] = (target.attachedImages ?? []).map(
      (img, i) => ({
        id: `${messageId}-edit-image-${i}`,
        name: `image-${i + 1}`,
        mimeType: img.mimeType,
        data: img.data,
      }),
    );
    const documents: PendingDocumentAttachment[] = (
      target.attachedDocuments ?? []
    ).map((doc, i) => ({
      id: `${messageId}-edit-document-${i}`,
      name: doc.name,
      mimeType: doc.mimeType,
      data: doc.data,
      ...(doc.pages !== undefined ? { pages: doc.pages } : {}),
      ...(doc.text !== undefined ? { text: doc.text } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
    }));
    await startThreadRun(
      thread.id,
      trimmed,
      target.attachments ?? [],
      images,
      documents,
      { skipUserMessage: true },
    );
  },
  deleteMessage: async (messageId) => {
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before deleting a message.');
      return;
    }
    const nextThreads: Thread[] = get().threads.map((t) =>
      t.id === thread.id
        ? {
            ...t,
            messages: t.messages.filter((m) => m.id !== messageId),
            updatedAt: Date.now(),
          }
        : t,
    );
    const state = get();
    set({
      threads: nextThreads,
      ...(state.activeArtifact?.messageId === messageId
        ? { activeArtifact: null }
        : {}),
    });
    persistThreads(nextThreads, state.activeThreadId);
  },
  forkThreadFromMessage: async (messageId) => {
    const thread = get().threads.find((t) =>
      t.messages.some((m) => m.id === messageId),
    );
    if (!thread) return;
    if (activeRuns.has(thread.id)) {
      get().pushToast('info', 'Stop the current reply before forking this thread.');
      return;
    }
    const index = thread.messages.findIndex((m) => m.id === messageId);
    if (index < 0) return;
    const now = Date.now();
    // Fresh message ids keep actions/status keys unambiguous across the fork.
    const messages = thread.messages.slice(0, index + 1).map((message) => {
      const nextId = createId('msg');
      return {
        ...message,
        id: nextId,
        isStreaming: false,
        ...(message.fileEditStatuses
          ? {
              fileEditStatuses: Object.fromEntries(
                Object.entries(message.fileEditStatuses).map(([key, value]) => [
                  key.replaceAll(message.id, nextId),
                  value,
                ]),
              ),
            }
          : {}),
      };
    });
    const newThread: Thread = {
      id: createId('thread'),
      title: `${thread.title} (fork)`,
      providerId: thread.providerId,
      model: thread.model,
      ...(thread.providerUnset ? { providerUnset: true } : {}),
      ...(thread.effort ? { effort: thread.effort } : {}),
      ...(thread.permissionMode ? { permissionMode: thread.permissionMode } : {}),
      ...(thread.openAiApiStyle ? { openAiApiStyle: thread.openAiApiStyle } : {}),
      ...(thread.subagentsEnabled ? { subagentsEnabled: true } : {}),
      // A fork continues under the same long-running goal as its source.
      ...(thread.goal ? { goal: { ...thread.goal } } : {}),
      messages,
      workspacePath: thread.workspacePath,
      ...(thread.worktreePath ? { worktreePath: thread.worktreePath } : {}),
      ...(thread.worktreeBranch ? { worktreeBranch: thread.worktreeBranch } : {}),
      ...(thread.worktreeRepoPath ? { worktreeRepoPath: thread.worktreeRepoPath } : {}),
      createdAt: now,
      updatedAt: now,
    };
    const nextThreads = [newThread, ...get().threads];
    set({
      threads: nextThreads,
      activeThreadId: newThread.id,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      inspector: null,
      activeArtifact: null,
      drawerTab: 'preview',
    });
    persistThreads(nextThreads, newThread.id);
    get().pushToast('success', `Forked into “${newThread.title}”.`);
  },
  stopStreaming: (threadId) => {
    const targetId = threadId ?? get().activeThreadId;
    const run = activeRuns.get(targetId);
    if (run) {
      const queuedCount = get().threadQueues[targetId]?.length ?? 0;
      if (queuedCount > 0) {
        set((state) => {
          const { [targetId]: _removed, ...rest } = state.threadQueues;
          return { threadQueues: rest };
        });
        get().pushToast(
          'info',
          `Stopped and cleared ${queuedCount} queued message${queuedCount === 1 ? '' : 's'}.`,
        );
      }
      denyApprovalsForThread(targetId);
      set((state) => {
        const prev = state.runStates[targetId];
        if (!prev) return {};
        return {
          runStates: {
            ...state.runStates,
            [targetId]: { ...prev, status: 'stopping' },
          },
        };
      });
      if (run.cliSessionId) {
        void cancelAgentCli(run.cliSessionId);
      }
      run.controller.abort();
      return;
    }
    if (storeMutable.compactAbortController && storeMutable.compactThreadId === targetId) {
      storeMutable.compactAbortController.abort();
      if (storeMutable.compactCliSessionId) {
        void cancelAgentCli(storeMutable.compactCliSessionId);
      }
    }
  },
  removeQueuedMessage: (threadId, queueId) => {
    set((state) => {
      const current = state.threadQueues[threadId];
      if (!current) return {};
      const next = current.filter((item) => item.id !== queueId);
      if (next.length > 0) {
        return { threadQueues: { ...state.threadQueues, [threadId]: next } };
      }
      const { [threadId]: _removed, ...rest } = state.threadQueues;
      return { threadQueues: rest };
    });
  },
  clearActiveThread: async () => {
    const activeId = get().activeThreadId;
    if (
      activeRuns.has(activeId) ||
      (get().isCompacting && storeMutable.compactThreadId === activeId)
    ) {
      get().pushToast('info', 'Stop the active run before clearing this thread.');
      return;
    }
    if (get().inspector?.isDirty) {
      const ok = await get().requestConfirm({
        title: 'Discard unsaved edits?',
        message:
          'You have unsaved edits in the inspector. Discard them and clear this thread?',
        confirmLabel: 'Discard & Clear',
        danger: true,
      });
      if (!ok) return;
    }
    clearThreadMessages(activeId);
    get().pushToast('info', 'Cleared thread messages.');
  },
  compactActiveThread: async () => {
    await compactThread(get().activeThreadId);
  },
  };
}
