import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { open as shellOpen } from '@tauri-apps/plugin-shell';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import type { WorkspaceNode } from '../types';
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
    // `connectTimeout` bounds TCP/TLS connect only; wrap the body stream with an
    // idle timeout so a stalled SSE stream cannot hang forever after headers arrive.
    const response = await tauriFetch(input, {
      ...init,
      signal: transportController.signal,
      connectTimeout: CONNECT_TIMEOUT_MS,
    });
    return withIdleTimeout(response, STREAM_IDLE_TIMEOUT_MS, transportController, signal);
  }
  const response = await window.fetch(input, { ...init, signal: transportController.signal });
  return withIdleTimeout(response, STREAM_IDLE_TIMEOUT_MS, transportController, signal);
}

export async function pickWorkspaceFolder(): Promise<string | null> {
  if (!isTauriRuntime()) {
    throw new Error(
      'Native folder picker requires the Tauri desktop app (`npm run tauri dev`).',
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
    throw new Error('Reverting files on disk requires the Tauri desktop runtime.');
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
  if (isTauriRuntime()) {
    await shellOpen(parsed.toString());
  } else {
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  }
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
