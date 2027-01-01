import { createId } from '../../lib/diffUtils';
import { friendlyErrorMessage } from '../../lib/errors';
import { buildCliApprovalRequest,
  resolveCliApproval } from '../../lib/cliApprovals';
import type { } from '../../lib/diagnostics';
import { activeRuns,
  cliSessionToThread,
  approvalQueue,
  confirmQueue,
  sessionGrants,
  type AppState } from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';


import type { StoreGet, StoreSet, } from '../storeRuntime';

/** Rust `APPROVAL_WAIT` (600 s) plus a margin: when the bridge denies on timeout. */
const CLI_APPROVAL_BRIDGE_TTL_MS = 610_000;

export function createUiActions(set: StoreSet, get: StoreGet): Pick<AppState, 'setSettingsOpen' | 'setCheckpointsOpen' | 'setHelpOpen' | 'setSidebarOpen' | 'setDrawerOpen' | 'setDrawerTab' | 'setTerminalOpen' | 'setPaletteMode' | 'setRemoteNotice' | 'clearSessionGrants' | 'pushToast' | 'dismissToast' | 'requestConfirm' | 'resolveConfirm' | 'resolveApproval' | 'resolveApprovalById' | 'receiveCliApproval'> {
  return {
  setSettingsOpen: (open, tab) =>
    set({ isSettingsOpen: open, settingsTab: open ? (tab ?? null) : null }),
  setCheckpointsOpen: (open) => set({ isCheckpointsOpen: open }),
  setHelpOpen: (open) => set({ isHelpOpen: open }),
  setSidebarOpen: (open) => set({ isSidebarOpen: open }),
  setDrawerOpen: (open) => set({ isDrawerOpen: open }),
  setDrawerTab: (tab) => set({ drawerTab: tab, isDrawerOpen: true }),
  setTerminalOpen: (open) => set({ isTerminalOpen: open }),
  setPaletteMode: (mode) => set({ paletteMode: mode }),
  setRemoteNotice: (notice) => set({ remoteNotice: notice }),
  clearSessionGrants: () => {
    const count = sessionGrants.size;
    sessionGrants.clear();
    return count;
  },
  pushToast: (kind, message, action) => {
    const id = createId('toast');
    const text = kind === 'error' ? friendlyErrorMessage(message) : message;
    set((state) => ({
      toasts: [
        ...state.toasts.slice(-3),
        {
          id,
          kind,
          message: text,
          actionLabel: action?.label,
          onAction: action?.run,
        },
      ],
      ...(kind === 'error'
        ? {
            recentErrors: [
              ...state.recentErrors.slice(-19),
              { at: Date.now(), message: text.slice(0, 300) },
            ],
          }
        : {}),
    }));
    globalThis.setTimeout(() => {
      get().dismissToast(id);
    }, 3800);
  },
  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
  requestConfirm: (request) =>
    new Promise<boolean>((resolve) => {
      confirmQueue.push({ request, resolve });
      set({ pendingConfirm: confirmQueue[0].request });
    }),
  resolveConfirm: (confirmed) => {
    const next = confirmQueue.shift();
    next?.resolve(confirmed);
    const head = confirmQueue[0];
    set({ pendingConfirm: head ? head.request : null });
  },
  resolveApproval: (choice) => {
    // Resolve the prompt that is actually on screen, by its request id, so a
    // late click or Esc can never answer a different (unseen) prompt.
    const shown = get().pendingApproval;
    if (shown?.id) {
      get().resolveApprovalById(shown.id, choice);
      return;
    }
    const next = approvalQueue.shift();
    next?.resolve(choice);
    const head = approvalQueue[0];
    set({ pendingApproval: head ? head.request : null });
  },
  resolveApprovalById: (approvalId, choice) => {
    const head = approvalQueue[0];
    if (!approvalId || !head || head.request.id !== approvalId) return false;
    approvalQueue.shift();
    head.resolve(choice);
    const next = approvalQueue[0];
    set({ pendingApproval: next ? next.request : null });
    return true;
  },
  receiveCliApproval: (event) => {
    // Drop prompts from a run that already ended or was cancelled; the bridge
    // is gone by then and the request can no longer be answered.
    const threadId = cliSessionToThread.get(event.sessionId);
    if (!threadId || !activeRuns.has(threadId)) {
      void resolveCliApproval(event.sessionId, event.requestId, 'deny');
      return;
    }
    // "Allow for this session" grants are tracked in the same set as Direct
    // API tool approvals, so a permission-mode or workspace change clears both.
    const grantKey = `cli:${event.toolName}`;
    if (sessionGrants.has(grantKey)) {
      void resolveCliApproval(event.sessionId, event.requestId, 'allow');
      return;
    }
    const threadTitle = get().threads.find((t) => t.id === threadId)?.title;
    const baseRequest = buildCliApprovalRequest(event, get().workspacePath);
    const request = {
      ...baseRequest,
      id: createId('approval'),
      ...(threadTitle ? { threadLabel: threadTitle } : {}),
    };
    const cliKey = `${event.sessionId}:${event.requestId}`;
    approvalQueue.push({
      request,
      threadId,
      cliKey,
      resolve: (choice) => {
        if (choice === 'always') sessionGrants.add(grantKey);
        void resolveCliApproval(event.sessionId, event.requestId, choice);
        set((state) => {
          const prev = state.runStates[threadId];
          if (!prev || prev.status !== 'waiting_approval') return {};
          return {
            runStates: {
              ...state.runStates,
              [threadId]: {
                ...prev,
                status: 'running',
                lastActivityAt: Date.now(),
              },
            },
          };
        });
      },
    });
    set((state) => ({
      pendingApproval: approvalQueue[0].request,
      runStates: state.runStates[threadId]
        ? {
            ...state.runStates,
            [threadId]: {
              ...state.runStates[threadId],
              status: 'waiting_approval',
              lastActivityAt: Date.now(),
            },
          }
        : state.runStates,
    }));
    // The Rust bridge gives up on its own after 10 minutes and answers the CLI
    // with a deny. Drop the matching prompt here at the same time (plus a
    // small margin) so an unanswered request cannot sit at the head of the
    // queue and block every later approval until the app restarts.
    globalThis.setTimeout(() => {
      const index = approvalQueue.findIndex((entry) => entry.cliKey === cliKey);
      if (index < 0) return;
      const [expired] = approvalQueue.splice(index, 1);
      const head = approvalQueue[0];
      set({ pendingApproval: head ? head.request : null });
      set((state) => {
        const prev = state.runStates[threadId];
        if (!prev || prev.status !== 'waiting_approval') return {};
        return {
          runStates: {
            ...state.runStates,
            [threadId]: { ...prev, status: 'running', lastActivityAt: Date.now() },
          },
        };
      });
      get().pushToast(
        'info',
        `The permission prompt for ${expired.request.toolName} expired unanswered and was denied.`,
      );
    }, CLI_APPROVAL_BRIDGE_TTL_MS);
  },
  };
}
