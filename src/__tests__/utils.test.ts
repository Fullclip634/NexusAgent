import { describe, expect, it } from 'vitest';
import {
  computeDiffStats,
  detectLanguageFromPath,
  formatBytes,
} from '../lib/diffUtils';
import { flattenTreePaths, resolveWorkspacePath } from '../lib/tauriBridge';

describe('diffUtils', () => {
  it('detects languages from file extensions and special names', () => {
    expect(detectLanguageFromPath('src/App.tsx')).toBe('typescript');
    expect(detectLanguageFromPath('src-tauri/src/lib.rs')).toBe('rust');
    expect(detectLanguageFromPath('Cargo.toml')).toBe('ini');
    expect(detectLanguageFromPath('Dockerfile')).toBe('dockerfile');
    expect(detectLanguageFromPath('unknown.xyz')).toBe('plaintext');
  });

  it('computes addition and deletion counts accurately', () => {
    expect(computeDiffStats('', 'a\nb\nc')).toEqual({ additions: 3, deletions: 0 });
    expect(computeDiffStats('a\nb', 'a\nb')).toEqual({ additions: 0, deletions: 0 });
    expect(computeDiffStats('a\nb\nc', 'a\nx\nc\nd')).toEqual({
      additions: 2,
      deletions: 1,
    });
  });

  it('formats byte sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.5 MB');
  });
});

describe('tauriBridge path helpers', () => {
  it('resolves contained paths and rejects parent traversal', () => {
    expect(resolveWorkspacePath('/repo', 'src/index.ts')).toBe('/repo/src/index.ts');
    expect(resolveWorkspacePath('C:\\repo', 'src/index.ts')).toBe('C:\\repo\\src\\index.ts');
    expect(() => resolveWorkspacePath('/repo', '../etc/passwd')).toThrow(/traversal/i);
  });

  it('flattens tree paths up to limit', () => {
    const flat = flattenTreePaths(
      [
        {
          name: 'src',
          path: '/repo/src',
          relativePath: 'src',
          isDir: true,
          children: [
            { name: 'a.ts', path: '/repo/src/a.ts', relativePath: 'src/a.ts', isDir: false },
            { name: 'b.ts', path: '/repo/src/b.ts', relativePath: 'src/b.ts', isDir: false },
          ],
        },
      ],
      2,
    );
    expect(flat).toEqual(['src/', 'src/a.ts']);
  });
});
