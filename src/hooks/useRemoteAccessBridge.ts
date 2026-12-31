import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import type { ApprovalChoice } from '../lib/agentTools';
import { buildMirrorSnapshot } from '../lib/remoteMirror';
import { isTauriRuntime } from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';

const SNAPSHOT_DEBOUNCE_MS = 250;
const MAX_REMOTE_TEXT = 8000;
const MAX_ID = 200;
const APPROVAL_CHOICES: ApprovalChoice[] = ['allow', 'always', 'deny'];

function isApprovalChoice(value: unknown): value is ApprovalChoice {
  return typeof value === 'string' && APPROVAL_CHOICES.includes(value as ApprovalChoice);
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
    case 'approval':
      if (isApprovalChoice(action.choice)) store.resolveApproval(action.choice);
      return;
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
