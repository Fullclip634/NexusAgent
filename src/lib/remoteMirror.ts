/**
 * Snapshot helpers for the LAN remote mirror: the desktop packs its live state
 * into a size-bounded, secret-free JSON snapshot; the phone's real NexusAgent
 * UI hydrates from it. API keys and attachment blobs never leave the desktop.
 */
import type { ApprovalRequest } from './agentTools';
import { sanitizeSettingsForPersistence } from './keychain';
import type {
  AppSettings,
  ChatMessage,
  CliStatus,
  Thread,
  ThreadRunState,
} from '../types';

/**
 * Character budget for the serialized snapshot. The Rust side caps snapshots at
 * 2 MB of UTF-8, and one UTF-16 code unit can take up to 4 bytes, so 400k
 * characters always fits.
 */
export const REMOTE_SNAPSHOT_LIMIT = 400_000;
const ACTIVE_MESSAGE_LIMIT = 80;
const BACKGROUND_MESSAGE_LIMIT = 1;
const MESSAGE_CONTENT_LIMIT = 12_000;

export interface RemoteMirrorSnapshot {
  threads: Thread[];
  activeThreadId: string;
  settings: AppSettings;
  cliStatuses: CliStatus[];
  workspacePath: string | null;
  runningThreadIds: string[];
  runStates: Record<string, ThreadRunState>;
  pendingApproval: ApprovalRequest | null;
  /** Feedback for the phone about an action the desktop ignored. */
  remoteNotice?: { message: string; at: number } | null;
}

export interface RemoteMirrorSource {
  threads: Thread[];
  activeThreadId: string;
  settings: AppSettings;
  cliStatuses: CliStatus[];
  workspacePath: string | null;
  runningThreadIds: string[];
  runStates: Record<string, ThreadRunState>;
  pendingApproval: ApprovalRequest | null;
  remoteNotice?: { message: string; at: number } | null;
}

type FileEditStatuses = NonNullable<ChatMessage['fileEditStatuses']>;

function trimFileEdits(fileEditStatuses: FileEditStatuses): FileEditStatuses {
  const clean: FileEditStatuses = {};
  for (const [path, info] of Object.entries(fileEditStatuses)) {
    clean[path] = {
      status: info.status,
      ...(info.errorMessage ? { errorMessage: info.errorMessage } : {}),
      ...(info.wasNew ? { wasNew: true } : {}),
    };
  }
  return clean;
}

/**
 * Keeps what the chat view needs, dropping bulky/private blobs (images, diffs,
 * tool transcripts and full before/after file contents). The phone only needs
 * the file list (path + status) to render diff summaries; the diff itself is
 * read on the desktop.
 */
export function trimMessageForRemote(message: ChatMessage): ChatMessage {
  const {
    attachedImages: _images,
    attachedDocuments: _documents,
    contextMessages: _context,
    fileEditStatuses,
    detectedFiles,
    ...rest
  } = message;
  let content = rest.content ?? '';
  if (content.length > MESSAGE_CONTENT_LIMIT) {
    content = `${content.slice(0, MESSAGE_CONTENT_LIMIT)}\n\n… (truncated in remote view)`;
  }
  const trimmed: ChatMessage = { ...rest, content };
  if (fileEditStatuses) trimmed.fileEditStatuses = trimFileEdits(fileEditStatuses);
  if (detectedFiles && detectedFiles.length > 0) {
    trimmed.detectedFiles = detectedFiles.map((file) => ({
      relativePath: file.relativePath,
      status: file.status,
      originalContent: '',
      currentContent: '',
      ...(file.isNew ? { isNew: true } : {}),
      ...(file.isDeleted ? { isDeleted: true } : {}),
    }));
  }
  return trimmed;
}

/**
 * Settings safe for the LAN snapshot: no API keys (sanitized like persistence)
 * and a placeholder key for providers that DO have a key on the desktop, so the
 * mirrored UI shows them as connected instead of "Set up in Settings".
 */
export function remoteSafeSettings(settings: AppSettings): AppSettings {
  const clean = sanitizeSettingsForPersistence(settings);
  const providers: AppSettings['providers'] = { ...clean.providers };
  for (const [id, cfg] of Object.entries(clean.providers)) {
    const key = id as keyof AppSettings['providers'];
    const original = settings.providers[key];
    if (cfg && original && typeof original.apiKey === 'string' && original.apiKey.trim()) {
      providers[key] = { ...cfg, apiKey: 'remote-connected' };
    }
  }
  return { ...clean, providers };
}

/**
 * Serializes the current desktop state for the phone UI. The active thread gets
 * its recent messages; other threads keep only a preview message. If the JSON
 * is still too large, older active messages are dropped until it fits.
 */
export function buildMirrorSnapshot(state: RemoteMirrorSource): string {
  const activeId = state.activeThreadId;
  const threads: Thread[] = state.threads.map((thread) => {
    const limit = thread.id === activeId ? ACTIVE_MESSAGE_LIMIT : BACKGROUND_MESSAGE_LIMIT;
    return {
      ...thread,
      messages: thread.messages.slice(-limit).map(trimMessageForRemote),
    };
  });
  const snapshot: RemoteMirrorSnapshot = {
    threads,
    activeThreadId: activeId,
    settings: remoteSafeSettings(state.settings),
    cliStatuses: state.cliStatuses,
    workspacePath: state.workspacePath,
    runningThreadIds: state.runningThreadIds,
    runStates: state.runStates,
    pendingApproval: state.pendingApproval,
    remoteNotice: state.remoteNotice ?? null,
  };
  let json = JSON.stringify(snapshot);
  if (json.length > REMOTE_SNAPSHOT_LIMIT) {
    snapshot.threads = snapshot.threads.map((thread) =>
      thread.id === activeId ? thread : { ...thread, messages: [] },
    );
    json = JSON.stringify(snapshot);
  }
  // The active thread is trimmed first (oldest message first). When the active
  // id is missing from `threads` — or its own history is already down to one
  // message — keep dropping the oldest messages from whichever thread still
  // has any, so the snapshot always fits the Rust-side cap.
  const activeIndex = snapshot.threads.findIndex((thread) => thread.id === activeId);
  const dropOldest = (index: number) => {
    snapshot.threads[index] = {
      ...snapshot.threads[index],
      messages: snapshot.threads[index].messages.slice(1),
    };
    json = JSON.stringify(snapshot);
  };
  while (json.length > REMOTE_SNAPSHOT_LIMIT) {
    if (activeIndex >= 0 && snapshot.threads[activeIndex].messages.length > 1) {
      dropOldest(activeIndex);
      continue;
    }
    // The active thread is missing (or down to its last message): take the
    // oldest message from whichever thread still has more than one.
    const donor = snapshot.threads.findIndex((thread) => thread.messages.length > 1);
    if (donor >= 0) {
      dropOldest(donor);
      continue;
    }
    // Last resort: drop the single preview message from the oldest thread that
    // still has one, so a pathological snapshot can always be brought under cap.
    const preview = snapshot.threads.findIndex((thread) => thread.messages.length > 0);
    if (preview < 0) break;
    dropOldest(preview);
  }
  return json;
}

/** Validates the shape of a snapshot fetched from the desktop. */
export function isMirrorSnapshot(value: unknown): value is RemoteMirrorSnapshot {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<RemoteMirrorSnapshot>;
  return (
    Array.isArray(v.threads) &&
    typeof v.activeThreadId === 'string' &&
    Boolean(v.settings) &&
    typeof v.settings === 'object' &&
    Array.isArray(v.cliStatuses) &&
    Array.isArray(v.runningThreadIds) &&
    Boolean(v.runStates) &&
    typeof v.runStates === 'object'
  );
}
