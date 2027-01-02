/**
 * The native OS dialogs (workspace folder picker, attachment file picker and the
 * export save dialog) are the one part of these surfaces that no test has ever
 * driven: every existing suite mocks `../lib/tauriBridge` wholesale, so the
 * options actually handed to `tauri-plugin-dialog` and the IPC payloads for
 * `read_external_file` / `save_temp_attachment` were never asserted.
 *
 * These tests exercise the real `tauriBridge` wrappers against a mocked dialog
 * plugin and a mocked `invoke`, which is the closest thing to the desktop
 * contract that can run without a window server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  Channel: class {},
  Resource: class {},
  convertFileSrc: (path: string) => path,
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open, save: mocks.save }));

import {
  isTauriRuntime,
  pickLocalFiles,
  pickWorkspaceFolder,
  readLocalFile,
  saveTempAttachment,
} from '../lib/tauriBridge';

/* eslint-disable @typescript-eslint/no-explicit-any */
const globalRef = globalThis as any;

function enableTauriRuntime(): void {
  globalRef.window = { __TAURI_INTERNALS__: {} };
}

function disableTauriRuntime(): void {
  delete globalRef.window;
}

describe('native folder picker', () => {
  beforeEach(() => {
    mocks.open.mockReset();
    enableTauriRuntime();
  });
  afterEach(() => {
    disableTauriRuntime();
  });

  it('asks the OS for a single directory and returns the chosen path', async () => {
    mocks.open.mockResolvedValueOnce('/home/jo/projects/nexus');
    await expect(pickWorkspaceFolder()).resolves.toBe('/home/jo/projects/nexus');
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.open).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: 'Select Workspace Folder',
    });
  });

  it('reports a cancelled dialog as null instead of throwing', async () => {
    mocks.open.mockResolvedValueOnce(null);
    await expect(pickWorkspaceFolder()).resolves.toBeNull();
  });

  it('never returns an array even if the plugin answers with one', async () => {
    mocks.open.mockResolvedValueOnce(['/a', '/b']);
    await expect(pickWorkspaceFolder()).resolves.toBeNull();
  });

  it('refuses to run outside the desktop app and never opens a dialog', async () => {
    disableTauriRuntime();
    expect(isTauriRuntime()).toBe(false);
    await expect(pickWorkspaceFolder()).rejects.toThrow(
      /requires the NexusAgent desktop app/i,
    );
    expect(mocks.open).not.toHaveBeenCalled();
  });
});

describe('native attachment file picker', () => {
  beforeEach(() => {
    mocks.open.mockReset();
    mocks.invoke.mockReset();
    enableTauriRuntime();
  });
  afterEach(() => {
    disableTauriRuntime();
  });

  it('asks for multiple files and normalizes a single answer to an array', async () => {
    mocks.open.mockResolvedValueOnce('/tmp/notes.md');
    await expect(pickLocalFiles()).resolves.toEqual(['/tmp/notes.md']);
    expect(mocks.open).toHaveBeenCalledWith({
      directory: false,
      multiple: true,
      title: 'Attach files',
    });
  });

  it('passes a multi-selection through unchanged', async () => {
    mocks.open.mockResolvedValueOnce(['/tmp/a.png', '/tmp/b.pdf']);
    await expect(pickLocalFiles()).resolves.toEqual(['/tmp/a.png', '/tmp/b.pdf']);
  });

  it('returns no files when the dialog is cancelled or the app is not desktop', async () => {
    mocks.open.mockResolvedValueOnce(null);
    await expect(pickLocalFiles()).resolves.toEqual([]);
    disableTauriRuntime();
    await expect(pickLocalFiles()).resolves.toEqual([]);
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it('reads a picked file through read_external_file with the documented size cap', async () => {
    mocks.invoke.mockResolvedValueOnce({
      name: 'notes.md',
      path: '/tmp/notes.md',
      size: 12,
      mimeType: 'text/markdown',
      kind: 'text',
      text: 'hello',
      base64: null,
    });
    const info = await readLocalFile('/tmp/notes.md');
    expect(info.kind).toBe('text');
    expect(mocks.invoke).toHaveBeenCalledWith('read_external_file', {
      path: '/tmp/notes.md',
      maxBytes: 2_000_000,
    });
  });

  it('honours an explicit max_bytes override for large text files', async () => {
    mocks.invoke.mockResolvedValueOnce({ kind: 'binary' });
    await readLocalFile('/tmp/big.log', 20_000_000);
    expect(mocks.invoke).toHaveBeenCalledWith('read_external_file', {
      path: '/tmp/big.log',
      maxBytes: 20_000_000,
    });
  });

  it('saves a CLI attachment through save_temp_attachment', async () => {
    mocks.invoke.mockResolvedValueOnce('/tmp/nexusagent-attachments/pixel.png');
    await expect(saveTempAttachment('pixel.png', 'AAAA')).resolves.toBe(
      '/tmp/nexusagent-attachments/pixel.png',
    );
    expect(mocks.invoke).toHaveBeenCalledWith('save_temp_attachment', {
      name: 'pixel.png',
      base64Data: 'AAAA',
    });
  });
});
