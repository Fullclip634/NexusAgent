import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import type { ApprovalChoice } from '../lib/agentTools';
import { buildMirrorSnapshot } from '../lib/remoteMirror';
import { isTauriRuntime } from '../lib/tauriBridge';
import type { AppState } from '../store/storeSupport';
import { useAppStore } from '../store/useAppStore';
import type { PermissionMode, ProviderId } from '../types';

const SNAPSHOT_DEBOUNCE_MS = 250;
const MAX_REMOTE_TEXT = 8000;
const MAX_ID = 200;
const APPROVAL_CHOICES: ApprovalChoice[] = ['allow', 'always', 'deny'];
const PERMISSION_MODES: PermissionMode[] = ['plan', 'ask', 'auto_edit', 'full_auto'];

function isApprovalChoice(value: unknown): value is ApprovalChoice {
  return typeof value === 'string' && APPROVAL_CHOICES.includes(value as ApprovalChoice);
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && PERMISSION_MODES.includes(value as PermissionMode);
}

/** Thread-scoped remote actions must target the thread the desktop is actually showing. */
function targetsActiveThread(store: AppState, threadId: string): boolean {
  if (!threadId) return false;
  if (store.activeThreadId === threadId) return true;
  store.pushToast('info', 'The desktop switched threads — repeat that change from the phone.');
  return false;
}

/** Runs a validated action coming from the mirrored phone UI on the desktop store. */
export function dispatchRemoteAction(raw: string) {
  let action: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    action = parsed as Record<string, unknown>;
  } catch {
    return;
  }
  const store = useAppStore.getState();
  const type = action.type;
  const threadId = typeof action.threadId === 'string' ? action.threadId.slice(0, MAX_ID) : '';
  switch (type) {
    case 'send_message': {
      const text = typeof action.text === 'string' ? action.text.trim().slice(0, MAX_REMOTE_TEXT) : '';
      if (!text) return;
      store.pushToast('info', 'Prompt received from remote control.');
      void store.sendMessage(text).catch(() => undefined);
      return;
    }
    case 'stop':
      store.stopStreaming();
      return;
    case 'new_thread':
      void store.createThread().catch(() => undefined);
      return;
    case 'select_thread':
      if (threadId) void store.selectThread(threadId).catch(() => undefined);
      return;
    case 'rename_thread': {
      const title = typeof action.title === 'string' ? action.title.trim().slice(0, MAX_ID) : '';
      if (threadId && title) store.renameThread(threadId, title);
      return;
    }
    case 'delete_thread':
      if (threadId) void store.deleteThread(threadId).catch(() => undefined);
      return;
    case 'set_permission':
      if (isPermissionMode(action.mode) && targetsActiveThread(store, threadId)) {
        store.setThreadPermissionMode(action.mode);
      }
      return;
    case 'set_model': {
      const providerId =
        typeof action.providerId === 'string' ? action.providerId.trim().slice(0, 120) : '';
      const model = typeof action.model === 'string' ? action.model.trim().slice(0, MAX_ID) : '';
      if (
        action.apiStyle !== undefined &&
        action.apiStyle !== 'chat_completions' &&
        action.apiStyle !== 'responses'
      ) {
        return;
      }
      const apiStyle = action.apiStyle;
      if (!providerId || !targetsActiveThread(store, threadId)) return;
      store.setThreadModel(providerId as ProviderId, model, apiStyle);
      return;
    }
    case 'set_effort': {
      const effort =
        typeof action.effort === 'string' ? action.effort.trim().slice(0, 64) : '';
      if (!targetsActiveThread(store, threadId)) return;
      store.setThreadEffort(effort || undefined);
      return;
    }
    case 'set_prompt_mode':
      if (action.mode === 'agentic' || action.mode === 'chat') {
        store.updateSettings({ promptMode: action.mode });
      }
      return;
    case 'approval': {
      const approvalId = typeof action.approvalId === 'string' ? action.approvalId : '';
      if (!approvalId || !isApprovalChoice(action.choice)) return;
      if (!store.resolveApprovalById(approvalId, action.choice)) {
        store.pushToast(
          'info',
          'Ignored a remote approval that no longer matches the pending request.',
        );
      }
      return;
    }
    default:
      return;
  }
}

/**
 * Bridges the LAN remote mirror (Rust `remote_access` server) to the store:
 * pushes a secret-free snapshot of the desktop state for the phone's real UI,
 * and forwards prompts, Stop and thread actions received from a paired phone
 * back into this app. Also keeps the legacy text-API events working.
 */
export function useRemoteAccessBridge() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const push = () => {
      if (disposed) return;
      const next = buildMirrorSnapshot(useAppStore.getState());
      if (next === last) return;
      last = next;
      void invoke('remote_access_set_state', { state: next }).catch(() => undefined);
    };
    // Throttle (not debounce): during streaming the store changes several times
    // a second, and the phone should still receive a fresh snapshot at a steady
    // ~4 Hz instead of waiting for the stream to pause.
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        push();
      }, SNAPSHOT_DEBOUNCE_MS);
    };
    const unsubscribe = useAppStore.subscribe(schedule);
    const unlisteners: Array<() => void> = [];
    const listenEvent = <T,>(event: string, handler: (payload: T) => void) => {
      void listen<T>(event, (e) => handler(e.payload)).then((un) => {
        if (disposed) un();
        else unlisteners.push(un);
      });
    };
    listenEvent<string>('remote-access-action', (payload) => {
      dispatchRemoteAction(String(payload ?? ''));
    });
    listenEvent<string>('remote-access-send', (payload) => {
      dispatchRemoteAction(JSON.stringify({ type: 'send_message', text: String(payload ?? '') }));
    });
    listenEvent<unknown>('remote-access-stop', () => {
      useAppStore.getState().stopStreaming();
    });
    push();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
      for (const un of unlisteners) un();
    };
  }, []);
}
