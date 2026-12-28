import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMacPlatform, modKeyLabel } from '../lib/platform';

describe('platform shortcut labels', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses ⌘ on macOS', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: 'Macintosh' });
    expect(isMacPlatform()).toBe(true);
    expect(modKeyLabel()).toBe('⌘');
  });

  it('uses Ctrl on other platforms', () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64', userAgent: 'Linux' });
    expect(isMacPlatform()).toBe(false);
    expect(modKeyLabel()).toBe('Ctrl');
  });

  it('falls back safely when navigator is unavailable', () => {
    vi.stubGlobal('navigator', undefined);
    expect(isMacPlatform()).toBe(false);
    expect(modKeyLabel()).toBe('Ctrl');
  });
});
