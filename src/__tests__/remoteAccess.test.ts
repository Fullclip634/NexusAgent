import { describe, expect, it } from 'vitest';
import { buildRemoteQrSvg, generateRemoteToken } from '../lib/remoteAccess';

describe('remoteAccess', () => {
  it('generates a 32-char hex token that is valid for the Rust server', () => {
    for (let i = 0; i < 20; i += 1) {
      const token = generateRemoteToken();
      expect(token).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(generateRemoteToken()).not.toBe(generateRemoteToken());
  });

  it('builds an inline SVG QR code for the remote link', () => {
    const url = 'https://192.168.1.10:8765/?token=0123456789abcdef0123456789abcdef';
    const svg = buildRemoteQrSvg(url);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('</svg>');
    expect(svg).toContain('<path');
    expect(svg).toBe(buildRemoteQrSvg(url));
  });

  it('handles long links without throwing', () => {
    const url = `https://192.168.1.10:8765/?token=${'a'.repeat(128)}`;
    expect(buildRemoteQrSvg(url)).toContain('<svg');
  });
});
