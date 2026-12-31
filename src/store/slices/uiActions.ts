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

export function createUiActions(set: StoreSet, get: StoreGet): Pick<AppState, 'setSettingsOpen' | 'setCheckpointsOpen' | 'setHelpOpen' | 'setSidebarOpen' | 'setDrawerOpen' | 'setDrawerTab' | 'setTerminalOpen' | 'setPaletteMode' | 'pushToast' | 'dismissToast' | 'requestConfirm' | 'resolveConfirm' | 'resolveApproval' | 'resolveApprovalById' | 'receiveCliApproval'> {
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
    approvalQueue.push({
      request,
      threadId,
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
  },
  };
}
