import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));

import { decodeTerminalChunk, nextTerminalTitle } from '../lib/terminal';

describe('terminal helpers', () => {
  it('decodes base64 PTY chunks byte-for-byte', () => {
    const text = 'hello \u001b[32mworld\u001b[0m';
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const encoded = btoa(binary);

    const decoded = decodeTerminalChunk(encoded);
    expect(Array.from(decoded)).toEqual(Array.from(bytes));
    expect(new TextDecoder().decode(decoded)).toBe(text);
  });

  it('numbers terminal tabs with the next free title', () => {
    expect(nextTerminalTitle([])).toBe('Terminal 1');
    expect(nextTerminalTitle(['Terminal 1'])).toBe('Terminal 2');
    expect(nextTerminalTitle(['Terminal 1', 'Terminal 2'])).toBe('Terminal 3');
    expect(nextTerminalTitle(['Terminal 2'])).toBe('Terminal 1');
    expect(nextTerminalTitle(['notes', 'Terminal 2', 'Terminal 2'])).toBe('Terminal 1');
  });
});
