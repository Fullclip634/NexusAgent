import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPersistedWritesForTests, writePersistedValue } from '../lib/storage';

describe('storage persistence error reporting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('announces localStorage write failures instead of failing silently', async () => {
    const dispatched: Array<{ type: string; detail?: { key?: string; message?: string } }> = [];
    const fakeWindow = {
      localStorage: {
        getItem: vi.fn(() => null),
        setItem: vi.fn(() => {
          throw new Error('quota exceeded');
        }),
      },
      dispatchEvent: vi.fn((event: { type: string; detail?: { key?: string; message?: string } }) => {
        dispatched.push(event);
        return true;
      }),
    };
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal(
      'CustomEvent',
      class {
        type: string;
        detail?: unknown;
        constructor(type: string, init?: { detail?: unknown }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await writePersistedValue('test-key-quota', { a: 1 });
    await flushPersistedWritesForTests();

    expect(warn).toHaveBeenCalled();
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe('nexus:persistence-error');
    expect(dispatched[0].detail?.key).toBe('test-key-quota');
    expect(dispatched[0].detail?.message).toMatch(/Could not save changes/i);
  });
});
