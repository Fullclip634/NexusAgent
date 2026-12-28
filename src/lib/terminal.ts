import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from './tauriBridge';

export const TERMINAL_OUTPUT_EVENT = 'terminal-output';
export const TERMINAL_EXIT_EVENT = 'terminal-exit';

export interface TerminalInfo {
  id: string;
  shell: string;
  cwd: string;
}

export interface TerminalOutputEvent {
  id: string;
  /** Base64-encoded PTY bytes. */
  data: string;
}

export interface TerminalExitEvent {
  id: string;
  code: number | null;
  error: string | null;
}

export async function spawnTerminal(
  cwd: string,
  cols: number,
  rows: number,
): Promise<TerminalInfo> {
  if (!isTauriRuntime()) {
    throw new Error('The built-in terminal requires the NexusAgent desktop app.');
  }
  return invoke<TerminalInfo>('terminal_spawn', { cwd, cols, rows });
}

export async function writeTerminal(id: string, data: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('terminal_write', { id, data });
}

export async function resizeTerminal(id: string, cols: number, rows: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('terminal_resize', { id, cols, rows });
}

export async function killTerminal(id: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('terminal_kill', { id });
  } catch {
    // The session may already have exited or been cleaned up.
  }
}

export function listenTerminalOutput(
  callback: (event: TerminalOutputEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return Promise.resolve(() => {});
  return listen<TerminalOutputEvent>(TERMINAL_OUTPUT_EVENT, (event) => callback(event.payload));
}

export function listenTerminalExit(
  callback: (event: TerminalExitEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return Promise.resolve(() => {});
  return listen<TerminalExitEvent>(TERMINAL_EXIT_EVENT, (event) => callback(event.payload));
}

/** Decodes a base64 PTY chunk into bytes xterm.js can write directly. */
export function decodeTerminalChunk(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Returns the next free "Terminal N" title for the current tab list. */
export function nextTerminalTitle(existingTitles: readonly string[]): string {
  const used = new Set<number>();
  for (const title of existingTitles) {
    const match = /^Terminal (\d+)$/.exec(title);
    if (match) used.add(Number(match[1]));
  }
  let n = 1;
  while (used.has(n)) n += 1;
  return `Terminal ${n}`;
}
