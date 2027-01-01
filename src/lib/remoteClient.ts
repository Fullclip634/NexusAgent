/**
 * Phone-side remote client: detected via the `<meta name="nexus-remote">` tag
 * the desktop injects when serving the real frontend over LAN HTTPS. Auth uses
 * the HttpOnly session cookie set on the initial QR-link page load.
 */
import { create } from 'zustand';
import { isMirrorSnapshot, type RemoteMirrorSnapshot } from './remoteMirror';
import type { OpenAIApiStyle, PermissionMode, PromptMode } from '../types';

export const REMOTE_MARKER_NAME = 'nexus-remote';
export const REMOTE_ACTIONS_PATH = '/api/remote/action';
export const REMOTE_STATE_PATH = '/api/remote/state';

export type RemoteAction =
  | { type: 'send_message'; text: string; threadId?: string }
  | { type: 'stop' }
  | { type: 'new_thread' }
  | { type: 'select_thread'; threadId: string }
  | { type: 'rename_thread'; threadId: string; title: string }
  | { type: 'delete_thread'; threadId: string }
  | { type: 'set_permission'; threadId: string; mode: PermissionMode }
  | {
      type: 'set_model';
      threadId: string;
      providerId: string;
      model: string;
      apiStyle?: OpenAIApiStyle;
    }
  | { type: 'set_effort'; threadId: string; effort: string }
  | { type: 'set_prompt_mode'; mode: PromptMode }
  | { type: 'approval'; approvalId: string; choice: 'allow' | 'always' | 'deny' }
  | { type: 'retry_message'; threadId: string; messageId: string }
  | { type: 'delete_message'; threadId: string; messageId: string };

/** True when this page is the mirrored UI served by the desktop remote server. */
export function isRemoteClient(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector(`meta[name="${REMOTE_MARKER_NAME}"]`));
}

export async function postRemoteAction(action: RemoteAction): Promise<void> {
  const response = await fetch(REMOTE_ACTIONS_PATH, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(action),
  });
  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') detail = `: ${body.error}`;
    } catch {
      // Non-JSON error body — keep the status code only.
    }
    throw new Error(`Remote action failed (${response.status})${detail}`);
  }
}

export async function fetchRemoteSnapshot(): Promise<RemoteMirrorSnapshot> {
  const response = await fetch(REMOTE_STATE_PATH, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error(`Remote state failed (${response.status})`);
  const data: unknown = await response.json();
  if (!isMirrorSnapshot(data)) throw new Error('Remote state has an unexpected shape');
  return data;
}

/**
 * Connection state of the LAN mirror link, rendered by RemoteConnectionBanner
 * so a stale phone view clearly shows it is offline instead of looking live.
 */
export const useRemoteLinkState = create<{ connected: boolean; everConnected: boolean }>(
  () => ({ connected: false, everConnected: false }),
);
