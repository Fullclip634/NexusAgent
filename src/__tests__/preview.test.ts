import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_CSP,
  artifactTypeForPath,
  injectArtifactCspMeta,
  isPreviewablePath,
} from '../lib/preview';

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

describe('artifact CSP injection', () => {
  it('injects the strict CSP meta after <head> and is idempotent', () => {
    const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><script>1</script></body></html>';
    const out = injectArtifactCspMeta(html);
    expect(out).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`,
    );
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<body>'));
    expect(injectArtifactCspMeta(out)).toBe(out);
    expect(injectArtifactCspMeta('<div>fragment</div>')).toBe(
      `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}"><div>fragment</div>`,
    );
  });

  it('still injects ARTIFACT_CSP when a weaker or commented CSP meta exists and stays idempotent', () => {
    const permissive =
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src * \'unsafe-inline\'"></head></html>';
    const out = injectArtifactCspMeta(permissive);
    const expectedMeta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;
    expect(out).toBe(
      `<html><head>${expectedMeta}<meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-inline'"></head></html>`,
    );
    expect(injectArtifactCspMeta(out)).toBe(out);

    const reversed =
      '<html><head><meta content="default-src *" http-equiv=\'content-security-policy\'></head></html>';
    expect(injectArtifactCspMeta(reversed)).toContain(expectedMeta);

    const commented = `<html><head><!-- ${expectedMeta} --></head></html>`;
    expect(injectArtifactCspMeta(commented)).toBe(
      `<html><head>${expectedMeta}<!-- ${expectedMeta} --></head></html>`,
    );
  });
});
