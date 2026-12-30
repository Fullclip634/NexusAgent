import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';

const SNAPSHOT_DEBOUNCE_MS = 400;
const SNAPSHOT_MESSAGES = 14;
const SNAPSHOT_CHARS = 24_000;

function snapshotText(): string {
  const state = useAppStore.getState();
  const thread = state.threads.find((t) => t.id === state.activeThreadId);
  if (!thread) return JSON.stringify({ title: '', text: '' });
  const recent = thread.messages.slice(-SNAPSHOT_MESSAGES);
  const lines = recent.map((m) => {
    const who = m.role === 'user' ? 'You' : m.role === 'assistant' ? 'NexusAgent' : m.role;
    return `${who}:\n${String(m.content ?? '')}`;
  });
  let text = lines.join('\n\n');
  if (text.length > SNAPSHOT_CHARS) text = `…${text.slice(-SNAPSHOT_CHARS)}`;
  return JSON.stringify({ title: thread.title, text });
}

/**
 * Bridges the LAN remote console (Rust `remote_access` server) to the store:
 * pushes a text snapshot of the active thread for the phone view, and forwards
 * prompts / Stop presses received from a paired remote back into the chat.
 */
export function useRemoteAccessBridge() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const push = () => {
      if (disposed) return;
      const next = snapshotText();
      if (next === last) return;
      last = next;
      void invoke('remote_access_set_state', { state: next }).catch(() => undefined);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(push, SNAPSHOT_DEBOUNCE_MS);
    };
    const unsubscribe = useAppStore.subscribe(schedule);
    const unlisteners: Array<() => void> = [];
    void listen<string>('remote-access-send', (event) => {
      const text = String(event.payload ?? '').trim();
      if (!text) return;
      const store = useAppStore.getState();
      store.pushToast('info', 'Prompt received from remote control.');
      void store.sendMessage(text).catch(() => undefined);
    }).then((un) => {
      if (disposed) un();
      else unlisteners.push(un);
    });
    void listen('remote-access-stop', () => {
      useAppStore.getState().stopStreaming();
    }).then((un) => {
      if (disposed) un();
      else unlisteners.push(un);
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
