import { Channel, invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  GitBranch,
  GitDiffContent,
  GitStatus,
  GitWorktreeInfo,
  LocalFileInput,
  WorkspaceNode,
} from '../types';
import { toErrorMessage } from './errors';

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window
  );
}

const CONNECT_TIMEOUT_MS = 30_000;
const STREAM_IDLE_TIMEOUT_MS = 120_000;

/**
 * Wraps a `Response.body` stream with an idle/read timeout that resets on every
 * chunk, and links the caller's `AbortSignal` so cancelling aborts the transport.
 */
function withIdleTimeout(
  response: Response,
  idleMs: number,
  transportController: AbortController,
  externalSignal?: AbortSignal | null,
): Response {
  if (!response.body || response.status === 204 || response.status === 304) return response;

  const reader = response.body.getReader();
  let cancelled = false;
  let activeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (activeTimer !== null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
  };
  const cleanup = () => {
    clearTimer();
    externalSignal?.removeEventListener('abort', onExternalAbort);
  };
  const onExternalAbort = () => {
    cancelled = true;
    clearTimer();
    void reader.cancel().catch(() => undefined);
  };
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const wrapped = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelled) {
        cleanup();
        controller.close();
        return;
      }
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          activeTimer = setTimeout(() => {
            cancelled = true;
            cleanup();
            transportController.abort();
            void reader.cancel().catch(() => undefined);
            reject(
              new Error(
                `Model stream stalled: no data received for ${Math.round(idleMs / 1000)}s (idle timeout).`,
              ),
            );
          }, idleMs);
        });
        const result = await Promise.race([reader.read(), timeoutPromise]);
        clearTimer();
        if (cancelled) {
          cleanup();
          controller.close();
          return;
        }
        if (result.done) {
          cleanup();
          controller.close();
          return;
        }
        if (result.value) controller.enqueue(result.value);
      } catch (err) {
        cleanup();
        controller.error(err);
      }
    },
    async cancel() {
      cancelled = true;
      cleanup();
      transportController.abort();
      try {
        await reader.cancel();
      } catch {
        // Stream may already be released.
      }
    },
  });

  return new Response(wrapped, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

type ScopedHttpMessage =
  | { type: 'head'; status: number; statusText: string; headers: Array<[string, string]> }
  | { type: 'data'; data: string }
  | { type: 'end' }
  | { type: 'error'; message: string };

/**
 * Performs an API HTTP request through NexusAgent's origin-scoped Rust HTTP
 * client (no `tauri-plugin-http` wildcard scope, no browser CORS or Origin
 * headers, redirects and link-local metadata endpoints blocked by Rust).
 */
async function scopedTauriFetch(input: string, init?: RequestInit): Promise<Response> {
  const signal = init?.signal;
  const requestHost = (() => {
    try {
      return new URL(input).host;
    } catch {
      return 'the provider';
    }
  })();
  const requestId = `http-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const transportController = new AbortController();
  const cancelRust = () => {
    void invoke('cancel_api_http_fetch', { requestId }).catch(() => undefined);
  };
  transportController.signal.addEventListener('abort', cancelRust, { once: true });
  if (signal) {
    if (signal.aborted) transportController.abort();
    else signal.addEventListener('abort', () => transportController.abort(), { once: true });
  }

  const headers: Array<[string, string]> = [];
  new Headers(init?.headers).forEach((value, key) => headers.push([key, value]));

  let bodyBase64: string | undefined;
  if (init?.body !== undefined && init.body !== null) {
    const buf = await new Response(init.body as BodyInit).arrayBuffer();
    bodyBase64 = bytesToBase64(new Uint8Array(buf));
  }
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let finished = false;
  let headSettled = false;
  let resolveHead!: (res: Response) => void;
  let rejectHead!: (err: unknown) => void;
  const headPromise = new Promise<Response>((res, rej) => {
    resolveHead = res;
    rejectHead = rej;
  });
  // Prevent unhandled rejection warnings if caller aborts before reading.
  void headPromise.catch(() => undefined);

  const cleanupSignal = () => {
    signal?.removeEventListener('abort', onExternalAbort);
  };
  const fail = (err: unknown) => {
    if (finished) return;
    finished = true;
    const e = err instanceof Error ? err : new Error(toErrorMessage(err, 'HTTP request failed'));
    if (!headSettled) {
      headSettled = true;
      rejectHead(e);
    }
    try {
      controller?.error(e);
    } catch {
      // Stream may already be cancelled by the reader.
    }
    cleanupSignal();
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    try {
      controller?.close();
    } catch {
      // Already closed or errored.
    }
    cleanupSignal();
  };
  const onExternalAbort = () => {
    transportController.abort();
    cancelRust();
    fail(new DOMException('The operation was aborted.', 'AbortError'));
  };
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  if (signal?.aborted) {
    onExternalAbort();
  }

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      finished = true;
      transportController.abort();
      cancelRust();
      cleanupSignal();
    },
  });

  const channel = new Channel<unknown>();
  channel.onmessage = (raw) => {
    if (finished) return;
    try {
      const msg: ScopedHttpMessage =
        typeof raw === 'string' ? (JSON.parse(raw) as ScopedHttpMessage) : (raw as ScopedHttpMessage);
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'head') {
        if (headSettled) return;
        headSettled = true;
        resolveHead(
          new Response(stream, {
            status: msg.status,
            statusText: msg.statusText,
            headers: new Headers(msg.headers),
          }),
        );
      } else if (msg.type === 'data') {
        controller?.enqueue(base64ToBytes(msg.data));
      } else if (msg.type === 'end') {
        finish();
      } else if (msg.type === 'error') {
        fail(new Error(msg.message || 'HTTP stream failed'));
      }
    } catch (err) {
      fail(err);
    }
  };

  void invoke('api_http_fetch', {
    requestId,
    url: input,
    method: init?.method ?? 'GET',
    headers,
    bodyBase64: bodyBase64 ?? null,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    onEvent: channel,
  }).catch((err) => fail(err));

  // The body idle timeout below only starts once headers arrive. A provider
  // that accepts the connection and then never sends a response head would
  // otherwise hang the turn (and keep the thread's run registered) forever.
  let headTimer: ReturnType<typeof setTimeout> | null = null;
  const headTimeout = new Promise<never>((_, reject) => {
    headTimer = setTimeout(() => {
      const err = new Error(
        `Model stream stalled: no response from ${requestHost} after ${Math.round(STREAM_IDLE_TIMEOUT_MS / 1000)}s (idle timeout). Check your internet connection, VPN/proxy or firewall, then try again.`,
      );
      transportController.abort();
      cancelRust();
      reject(err);
    }, STREAM_IDLE_TIMEOUT_MS);
  });
  let response: Response;
  try {
    response = await Promise.race([headPromise, headTimeout]);
  } catch (err) {
    fail(err);
    throw err;
  } finally {
    if (headTimer) clearTimeout(headTimer);
  }
  return withIdleTimeout(response, STREAM_IDLE_TIMEOUT_MS, transportController, signal);
}

export async function apiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const signal = init?.signal;
  const transportController = new AbortController();
  if (signal) {
    if (signal.aborted) transportController.abort();
    else signal.addEventListener('abort', () => transportController.abort(), { once: true });
  }
  if (isTauriRuntime()) {
    return scopedTauriFetch(input, init);
  }
  const response = await window.fetch(input, { ...init, signal: transportController.signal });
  return withIdleTimeout(response, STREAM_IDLE_TIMEOUT_MS, transportController, signal);
}

/** One custom subagent definition file returned by the desktop shell. */
export interface CustomAgentFile {
  /** File stem or directory name (fallback when the frontmatter has no name). */
  name: string;
  path: string;
  relativePath?: string | null;
  source: 'project' | 'user';
  content: string;
}

/** Lists custom subagent definitions from the workspace and user folders (desktop only). */
export async function listCustomAgents(
  workspacePath: string | null,
): Promise<CustomAgentFile[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<CustomAgentFile[]>('list_custom_agents', {
      workspacePath: workspacePath ?? null,
    });
  } catch {
    return [];
  }
}

export async function pickWorkspaceFolder(): Promise<string | null> {
  if (!isTauriRuntime()) {
    throw new Error(
      'Choosing a folder requires the NexusAgent desktop app.',
    );
  }
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Select Workspace Folder',
  });
  if (typeof selected === 'string') {
    return selected;
  }
  return null;
}

function joinPath(base: string, child: string): string {
  const sep = base.includes('\\') ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanChild = child.replace(/^[\\/]+/, '').replace(/\//g, sep);
  return `${cleanBase}${sep}${cleanChild}`;
}

export function resolveWorkspacePath(
  workspaceRoot: string,
  relativePath: string,
): string {
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed === '.') {
    throw new Error(`Invalid relative path (empty path): ${relativePath}`);
  }
  const normalizedRel = trimmed.replace(/\\/g, '/');
  if (normalizedRel.split('/').includes('..')) {
    throw new Error(`Invalid relative path (parent traversal rejected): ${relativePath}`);
  }
  if (normalizedRel.startsWith('/')) {
    throw new Error(`Invalid relative path (absolute paths rejected): ${relativePath}`);
  }
  const firstSegment = normalizedRel.split('/')[0] ?? '';
  if (firstSegment.includes(':')) {
    throw new Error(`Invalid relative path (drive prefixes rejected): ${relativePath}`);
  }
  // `.git` internals are off-limits to file tools: `.git/config` can define
  // commands (e.g. core.fsmonitor) that Git runs on ordinary reads like `git status`.
  const targetsGitMetadata = normalizedRel.split('/').some((segment) => {
    const cleaned = segment.trim().replace(/[. ]+$/g, '').toLowerCase();
    return cleaned === '.git';
  });
  if (targetsGitMetadata) {
    throw new Error(`Access to .git metadata is blocked: ${relativePath}`);
  }
  return joinPath(workspaceRoot, normalizedRel);
}

export async function loadWorkspaceTree(
  workspaceRoot: string,
  maxDepth = 10,
): Promise<WorkspaceNode[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<WorkspaceNode[]>('scan_workspace', {
    root: workspaceRoot,
    maxDepth,
  });
}

export async function listDirectoryChildren(
  workspaceRoot: string,
  relativePath: string,
): Promise<WorkspaceNode[]> {
  if (!isTauriRuntime()) return [];
  return invoke<WorkspaceNode[]>('list_workspace_dir_children', {
    workspacePath: workspaceRoot,
    relativePath,
  });
}

export async function readWorkspaceFileByRelative(
  workspaceRoot: string,
  relativePath: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  resolveWorkspacePath(workspaceRoot, relativePath);
  try {
    return await invoke<string>('read_workspace_file_safe', {
      workspacePath: workspaceRoot,
      relativePath,
      maxBytes: 2_000_000,
    });
  } catch (err) {
    const msg = toErrorMessage(err, '');
    if (/does not exist|not found|not a file/i.test(msg)) return null;
    throw err;
  }
}

/** Opens the OS file picker and returns absolute paths for the chosen files. */
export async function pickLocalFiles(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({
    directory: false,
    multiple: true,
    title: 'Attach files',
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

/** Reads a user-picked file from disk (text inline, small images base64, other files metadata only). */
export async function readLocalFile(
  path: string,
  maxBytes = 2_000_000,
): Promise<LocalFileInput> {
  return invoke<LocalFileInput>('read_external_file', { path, maxBytes });
}

/** Saves an attached image to a temp folder and returns its absolute path. */
export async function saveTempAttachment(
  name: string,
  base64Data: string,
): Promise<string> {
  return invoke<string>('save_temp_attachment', { name, base64Data });
}

/** Returns base64 content of any file (text or binary), or `null` when missing. */
export async function readWorkspaceFileBytesBase64(
  workspaceRoot: string,
  relativePath: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  resolveWorkspacePath(workspaceRoot, relativePath);
  return invoke<string | null>('read_workspace_file_bytes_base64', {
    workspacePath: workspaceRoot,
    relativePath,
    maxBytes: 5_000_000,
  });
}

export async function writeWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  content: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Writing files to disk requires the Tauri desktop runtime.');
  }
  const fullPath = resolveWorkspacePath(workspaceRoot, relativePath);
  await invoke('write_workspace_file_safe', {
    workspacePath: workspaceRoot,
    relativePath,
    content,
  });
  return fullPath;
}

export async function deleteWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Deleting files requires the Tauri desktop runtime.');
  }
  resolveWorkspacePath(workspaceRoot, relativePath);
  await invoke('delete_workspace_file_safe', {
    workspacePath: workspaceRoot,
    relativePath,
  });
}

export async function revertWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  originalContent: string,
  deleteFile: boolean,
  originalBase64?: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Undoing file changes requires the Tauri desktop runtime.');
  }
  await invoke('revert_workspace_file', {
    workspacePath: workspaceRoot,
    relativePath,
    originalContent,
    deleteFile,
    originalBase64: originalBase64 ?? null,
  });
}

export async function getRuntimeInfo(): Promise<{
  os: string;
  arch: string;
  version: string;
  cliWrappersSupported: boolean;
  mcpSupported: boolean;
}> {
  if (!isTauriRuntime()) {
    return {
      os: 'browser',
      arch: 'web',
      version: __APP_VERSION__,
      cliWrappersSupported: false,
      mcpSupported: false,
    };
  }
  return invoke('get_runtime_info');
}

export async function openExternalUrlSafe(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL.');
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported link protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  if (isTauriRuntime()) {
    await invoke('open_external_url_safe', { url: parsed.toString() });
  } else {
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  }
}

let lastSyncedOriginKey: string | null = null;

/**
 * Registers user-configured provider base URLs with the Rust scoped HTTP
 * proxy. Built-in provider hosts and loopback servers are always allowed;
 * custom HTTPS/LAN endpoints must be explicitly listed here.
 */
export async function syncAllowedApiOrigins(
  baseUrls: Iterable<string>,
): Promise<void> {
  if (!isTauriRuntime()) return;
  const origins = new Set<string>();
  for (const raw of baseUrls) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed/in-progress base URLs; they cannot be fetched anyway.
    }
  }
  const list = [...origins].sort();
  const key = list.join('\n');
  if (key === lastSyncedOriginKey) return;
  try {
    await invoke('set_allowed_api_origins', { origins: list });
    lastSyncedOriginKey = key;
  } catch (err) {
    console.warn('Failed to sync allowed API origins', err);
  }
}

export async function createWorkspaceEntry(
  workspaceRoot: string,
  relativePath: string,
  isDir: boolean,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('File creation requires the Tauri desktop runtime.');
  }
  resolveWorkspacePath(workspaceRoot, relativePath);
  await invoke('create_workspace_entry', {
    workspacePath: workspaceRoot,
    relativePath,
    isDir,
  });
}

export async function renameWorkspaceEntry(
  workspaceRoot: string,
  oldRelativePath: string,
  newRelativePath: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Renaming entries requires the Tauri desktop runtime.');
  }
  resolveWorkspacePath(workspaceRoot, oldRelativePath);
  resolveWorkspacePath(workspaceRoot, newRelativePath);
  await invoke('rename_workspace_entry', {
    workspacePath: workspaceRoot,
    oldRelativePath,
    newRelativePath,
  });
}

export async function deleteWorkspaceEntry(
  workspaceRoot: string,
  relativePath: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Deleting entries requires the Tauri desktop runtime.');
  }
  resolveWorkspacePath(workspaceRoot, relativePath);
  await invoke('delete_workspace_entry_safe', {
    workspacePath: workspaceRoot,
    relativePath,
  });
}

export async function revealWorkspacePathInOs(
  workspaceRoot: string,
  relativePath: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Reveal in file manager requires the Tauri desktop runtime.');
  }
  await invoke('reveal_workspace_path_in_os', {
    workspacePath: workspaceRoot,
    relativePath,
  });
}

export function flattenTreePaths(nodes: WorkspaceNode[], limit = 160): string[] {
  const result: string[] = [];
  const walk = (items: WorkspaceNode[]) => {
    for (const item of items) {
      if (result.length >= limit) return;
      result.push(item.isDir ? `${item.relativePath}/` : item.relativePath);
      if (item.children?.length) {
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return result;
}


/** Runs `git status --porcelain -z` in the workspace. */
export async function gitStatus(workspacePath: string): Promise<GitStatus> {
  if (!isTauriRuntime()) {
    return {
      isRepo: false,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [],
      error: 'Git runs in the NexusAgent desktop app.',
    };
  }
  return invoke<GitStatus>('git_status', { workspacePath });
}

export async function gitFileDiff(
  workspacePath: string,
  relativePath: string,
  staged = false,
): Promise<GitDiffContent> {
  if (!isTauriRuntime()) {
    return {
      original: '',
      modified: '',
      isBinary: false,
      originalExists: false,
      modifiedExists: false,
    };
  }
  return invoke<GitDiffContent>('git_file_diff', {
    workspacePath,
    relativePath,
    staged,
  });
}

export async function gitStage(workspacePath: string, paths: string[]): Promise<void> {
  if (!isTauriRuntime() || paths.length === 0) return;
  await invoke('git_stage', { workspacePath, paths });
}

export async function gitUnstage(workspacePath: string, paths: string[]): Promise<void> {
  if (!isTauriRuntime() || paths.length === 0) return;
  await invoke('git_unstage', { workspacePath, paths });
}

export async function gitCommit(workspacePath: string, message: string): Promise<string> {
  if (!isTauriRuntime()) return '';
  return invoke<string>('git_commit', { workspacePath, message });
}

export async function gitBranches(workspacePath: string): Promise<GitBranch[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GitBranch[]>('git_branches', { workspacePath });
}

export async function gitCheckoutBranch(
  workspacePath: string,
  name: string,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('git_checkout_branch', { workspacePath, name });
}

/**
 * Creates a linked Git worktree for `branch` next to the main repository (or
 * at an explicit absolute path) and returns its location. If the branch does
 * not exist it is created from HEAD; an existing branch is checked out as-is.
 */
export async function gitWorktreeAdd(
  workspacePath: string,
  branch: string,
  path?: string,
): Promise<GitWorktreeInfo> {
  if (!isTauriRuntime()) {
    throw new Error('Git worktrees require the NexusAgent desktop app.');
  }
  return invoke<GitWorktreeInfo>('git_worktree_add', {
    workspacePath,
    branch,
    path: path ?? null,
  });
}

export async function gitWorktreeList(workspacePath: string): Promise<GitWorktreeInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GitWorktreeInfo[]>('git_worktree_list', { workspacePath });
}

/** Removes a registered linked worktree. The branch itself is always kept. */
export async function gitWorktreeRemove(
  workspacePath: string,
  worktreePath: string,
  force = false,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('git_worktree_remove', { workspacePath, worktreePath, force });
}

export interface WorkspaceSearchMatch {
  relativePath: string;
  lineNumber: number;
  lineText: string;
}

/** Searches text files in the workspace for a case-insensitive substring. */
export async function searchWorkspaceFiles(
  workspacePath: string,
  query: string,
  maxResults = 80,
): Promise<WorkspaceSearchMatch[]> {
  if (!isTauriRuntime() || !query.trim()) return [];
  return invoke<WorkspaceSearchMatch[]>('agent_search_files', {
    root: workspacePath,
    query,
    maxResults,
  });
}

/**
 * Turns background mode on or off: with it on, closing the window hides it and
 * leaves a tray icon, so scheduled tasks keep running.
 */
export async function setBackgroundMode(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('set_background_mode', { enabled });
}

export async function getBackgroundMode(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('get_background_mode');
}
