import { describe, expect, it } from 'vitest';
import { artifactTypeForPath, isPreviewablePath } from '../lib/preview';

describe('file preview detection', () => {
  it('maps HTML, SVG and Markdown files to preview types', () => {
    expect(artifactTypeForPath('hello.html')).toBe('html');
    expect(artifactTypeForPath('site/index.HTM')).toBe('html');
    expect(artifactTypeForPath('docs/logo.svg')).toBe('svg');
    expect(artifactTypeForPath('README.md')).toBe('markdown');
    expect(artifactTypeForPath('notes.markdown')).toBe('markdown');
  });

  it('ignores code and extensionless files', () => {
    expect(artifactTypeForPath('src/app.tsx')).toBeNull();
    expect(artifactTypeForPath('Makefile')).toBeNull();
    expect(isPreviewablePath('src/lib/preview.ts')).toBe(false);
    expect(isPreviewablePath('report.md')).toBe(true);
  });
});
