import { useEffect } from 'react';
import { applyThemeClass } from '../store/storeSupport';
import { useAppStore } from '../store/useAppStore';
import {
  fetchRemoteSnapshot,
  isRemoteClient,
  postRemoteAction,
  useRemoteLinkState,
  type RemoteAction,
} from '../lib/remoteClient';
import type { RemoteMirrorSnapshot } from '../lib/remoteMirror';
import type { OpenAIApiStyle, PermissionMode, ProviderId } from '../types';

const POLL_MS = 700;
let actionsInstalled = false;

function applyRemoteSnapshot(snapshot: RemoteMirrorSnapshot) {
  useAppStore.setState((state) => ({
    threads: snapshot.threads,
    activeThreadId: snapshot.activeThreadId,
    settings: {
      ...state.settings,
      ...snapshot.settings,
      providers: { ...state.settings.providers, ...snapshot.settings.providers },
      cliProviders: { ...state.settings.cliProviders, ...snapshot.settings.cliProviders },
      mcpServers: snapshot.settings.mcpServers ?? state.settings.mcpServers,
    },
    cliStatuses: snapshot.cliStatuses,
    workspacePath: snapshot.workspacePath,
    runningThreadIds: snapshot.runningThreadIds,
    runStates: snapshot.runStates,
    pendingApproval: snapshot.pendingApproval,
    hydrated: true,
  }));
  applyThemeClass(snapshot.settings.theme);
}

function reportActionError() {
  useAppStore.getState().pushToast('error', 'The desktop app did not accept that action.');
}

function fire(action: RemoteAction) {
  void postRemoteAction(action).catch(reportActionError);
}

/**
 * In remote-client mode, replaces the local actions that would otherwise run
 * on this phone (sending, stopping, thread management, approvals) with HTTP
 * calls that the desktop executes on its own store.
 */
function installRemoteActions() {
  if (actionsInstalled) return;
  actionsInstalled = true;
  useAppStore.setState({
    sendMessage: async (text: string) => {
      const state = useAppStore.getState();
      // Attachments only exist on this phone; never drop them silently.
      if (
        state.attachedFiles.length > 0 ||
        state.pendingImages.length > 0 ||
        state.pendingDocuments.length > 0
      ) {
        state.pushToast(
          'error',
          'Attachments can only be sent from the desktop app — remove them to send from remote control.',
        );
        return;
      }
      const trimmed = text.trim();
      if (!trimmed) return;
      try {
        await postRemoteAction({ type: 'send_message', text: trimmed });
      } catch {
        reportActionError();
      }
    },
    stopStreaming: () => fire({ type: 'stop' }),
    createThread: async () => fire({ type: 'new_thread' }),
    selectThread: async (threadId: string) => fire({ type: 'select_thread', threadId }),
    renameThread: (threadId: string, title: string) =>
      fire({ type: 'rename_thread', threadId, title }),
    deleteThread: async (threadId: string) => fire({ type: 'delete_thread', threadId }),
    setThreadPermissionMode: (mode: PermissionMode) => {
      fire({ type: 'set_permission', threadId: useAppStore.getState().activeThreadId, mode });
    },
    setThreadModel: (providerId: ProviderId, model: string, apiStyle?: OpenAIApiStyle) => {
      fire({
        type: 'set_model',
        threadId: useAppStore.getState().activeThreadId,
        providerId,
        model,
        ...(apiStyle ? { apiStyle } : {}),
      });
    },
    setThreadEffort: (effort: string | undefined) => {
      fire({
        type: 'set_effort',
        threadId: useAppStore.getState().activeThreadId,
        effort: effort ?? '',
      });
    },
    updateSettings: (partial) => {
      // Only the Agent/Chat mode switch is mirrored; every other setting stays desktop-only.
      if (partial.promptMode === 'chat' || partial.promptMode === 'agentic') {
        fire({ type: 'set_prompt_mode', mode: partial.promptMode });
      }
    },
    resolveApproval: (choice) => {
      const approvalId = useAppStore.getState().pendingApproval?.id;
      if (!approvalId) {
        useAppStore.getState().pushToast('error', 'That approval request is no longer active.');
        return;
      }
      fire({ type: 'approval', approvalId, choice });
    },
  });
}

/**
 * Mounted once in App. Returns true when this page is the LAN-mirrored UI:
 * hydrates the real store from the desktop snapshot on a short poll and
 * forwards user actions to the desktop. No-op elsewhere.
 */
export function useRemoteClient(): boolean {
  const remote = isRemoteClient();
  useEffect(() => {
    if (!remote) return;
    installRemoteActions();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let connected = false;
    let hasConnected = false;
    let lastApplied = '';
    const poll = async () => {
      try {
        const snapshot = await fetchRemoteSnapshot();
        if (disposed) return;
        const encoded = JSON.stringify(snapshot);
        if (encoded !== lastApplied) {
          lastApplied = encoded;
          applyRemoteSnapshot(snapshot);
        }
        if (hasConnected && !connected) {
          useAppStore.getState().pushToast('info', 'Reconnected to the remote desktop.');
        }
        hasConnected = true;
        connected = true;
        useRemoteLinkState.setState({ connected: true, everConnected: true });
      } catch {
        if (disposed) return;
        if (hasConnected && connected) {
          connected = false;
          useRemoteLinkState.setState({ connected: false });
          useAppStore
            .getState()
            .pushToast('error', 'Remote desktop unreachable — retrying…');
        }
      }
      if (!disposed) timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
    };
  }, [remote]);
  return remote;
}
