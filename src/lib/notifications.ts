import { invoke } from '@tauri-apps/api/core';
import type { AppSettings, ChatMessage, Thread } from '../types';
import { isTauriRuntime } from './tauriBridge';

const PENDING_KEY = 'nexus_notification_target_v1';
const PENDING_TTL_MS = 2 * 60_000;

export interface TurnNotificationInput {
  settings: Pick<AppSettings, 'notifyOnTurnEnd'>;
  thread: Pick<Thread, 'id' | 'title' | 'muted'>;
  message: Pick<ChatMessage, 'content' | 'error' | 'stopped' | 'interrupted'>;
  /** Override for tests; defaults to `document.hasFocus()`. */
  focused?: boolean;
}

function isWindowFocused(): boolean {
  if (typeof document === 'undefined') return true;
  if (typeof document.hasFocus === 'function') return document.hasFocus();
  return document.visibilityState === 'visible';
}

/** Plain-text preview for the notification body (drops code fences and markdown noise). */
export function notificationPreview(content: string, maxLength = 160): string {
  const text = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[#>\-*+]+\s*/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Whether a finished turn should raise a desktop notification. Only when the
 * user opted in, the window is unfocused, and this thread is not muted.
 */
export function shouldNotifyTurnEnd(input: TurnNotificationInput): boolean {
  if (input.settings.notifyOnTurnEnd === false) return false;
  if (input.thread.muted) return false;
  if (input.message.stopped || input.message.interrupted) return false;
  const focused = input.focused ?? isWindowFocused();
  if (focused) return false;
  if (!input.message.content.trim() && !input.message.error) return false;
  return true;
}

export function buildTurnNotification(
  thread: Pick<Thread, 'title'>,
  message: Pick<ChatMessage, 'content' | 'error'>,
): { title: string; body: string } {
  const title = thread.title.trim() || 'NexusAgent';
  if (message.error) {
    return {
      title,
      body: `Reply failed: ${notificationPreview(message.error, 140)}`,
    };
  }
  const preview = notificationPreview(message.content);
  return {
    title,
    body: preview || 'Reply finished.',
  };
}

export function rememberNotificationTarget(threadId: string, now = Date.now()): void {
  try {
    window.localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ threadId, at: now }),
    );
  } catch {
    // Storage unavailable — the notification still shows, only click-through is skipped.
  }
}

/** Returns the thread id for a recently clicked notification, consuming it. */
export function takeNotificationTarget(now = Date.now()): string | null {
  try {
    const raw = window.localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    window.localStorage.removeItem(PENDING_KEY);
    const parsed = JSON.parse(raw) as { threadId?: unknown; at?: unknown };
    if (typeof parsed.threadId !== 'string' || typeof parsed.at !== 'number') return null;
    if (now - parsed.at > PENDING_TTL_MS) return null;
    return parsed.threadId;
  } catch {
    return null;
  }
}

export function clearNotificationTarget(): void {
  try {
    window.localStorage.removeItem(PENDING_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Sends a desktop notification for a finished turn. Never throws: a missing
 * notification daemon must not affect the reply that already completed.
 */
export async function notifyTurnEnd(input: TurnNotificationInput): Promise<boolean> {
  if (!shouldNotifyTurnEnd(input)) return false;
  if (!isTauriRuntime()) return false;
  const { title, body } = buildTurnNotification(input.thread, input.message);
  rememberNotificationTarget(input.thread.id);
  try {
    await invoke('notify_desktop', { title, body });
    return true;
  } catch {
    clearNotificationTarget();
    return false;
  }
}
