import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  exists,
  mkdir,
  readDir,
  readTextFile,
  writeTextFile,
} from '@tauri-apps/plugin-fs';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import type { WorkspaceNode } from '../types';

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window
  );
}

/**
 * Uses Tauri's HTTP plugin inside the desktop app to avoid WebView CORS errors,
 * and falls back cleanly to standard `window.fetch` in browser dev/preview mode.
 */
export async function apiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  if (isTauriRuntime()) {
    return tauriFetch(input, init);
  }
  return window.fetch(input, init);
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

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.venv',
]);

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
  const normalizedRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalizedRel.split('/').includes('..')) {
    throw new Error(`Invalid relative path (parent traversal rejected): ${relativePath}`);
  }
  return joinPath(workspaceRoot, normalizedRel);
}

function getParentDir(filePath: string): string | null {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx <= 0) return null;
  return filePath.slice(0, idx);
}

export async function loadWorkspaceTree(
  workspaceRoot: string,
): Promise<WorkspaceNode[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  try {
    return await invoke<WorkspaceNode[]>('scan_workspace', {
      root: workspaceRoot,
      maxDepth: 5,
    });
  } catch {
    // Fallback to direct plugin-fs shallow read if command is unavailable
    const entries = await readDir(workspaceRoot);
    return entries
      .filter((entry) => !(entry.isDirectory && IGNORED_DIRS.has(entry.name)))
      .map((entry) => ({
        name: entry.name,
        path: joinPath(workspaceRoot, entry.name),
        relativePath: entry.name,
        isDir: entry.isDirectory,
        children: entry.isDirectory ? [] : undefined,
      }))
      .sort((a, b) =>
        a.isDir === b.isDir
          ? a.name.toLowerCase().localeCompare(b.name.toLowerCase())
          : a.isDir
            ? -1
            : 1,
      );
  }
}

export async function readWorkspaceFile(fullPath: string): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Reading local files requires the Tauri desktop runtime.');
  }
  return readTextFile(fullPath);
}

export async function readWorkspaceFileByRelative(
  workspaceRoot: string,
  relativePath: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const fullPath = resolveWorkspacePath(workspaceRoot, relativePath);
  const fileExists = await exists(fullPath);
  if (!fileExists) return null;
  return readTextFile(fullPath);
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
  const parentDir = getParentDir(fullPath);
  if (parentDir) {
    const dirExists = await exists(parentDir);
    if (!dirExists) {
      await mkdir(parentDir, { recursive: true });
    }
  }
  await writeTextFile(fullPath, content);
  return fullPath;
}

export async function revertWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  originalContent: string,
  deleteFile: boolean,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Reverting files on disk requires the Tauri desktop runtime.');
  }
  await invoke('revert_workspace_file', {
    workspacePath: workspaceRoot,
    relativePath,
    originalContent,
    deleteFile,
  });
}

export async function getRuntimeInfo(): Promise<{
  os: string;
  arch: string;
  version: string;
  cliWrappersSupported: boolean;
  mcpTransportSupported: boolean;
}> {
  if (!isTauriRuntime()) {
    return {
      os: 'browser',
      arch: 'web',
      version: '0.1.0',
      cliWrappersSupported: false,
      mcpTransportSupported: false,
    };
  }
  return invoke('get_runtime_info');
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
