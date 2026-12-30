import type { ArtifactType } from '../types';

/**
 * Maps a workspace file path to the artifact preview type it supports.
 * HTML/SVG preview in an isolated iframe; Markdown renders as prose.
 */
export function artifactTypeForPath(path: string): ArtifactType | null {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'svg') return 'svg';
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown';
  return null;
}

export function isPreviewablePath(path: string): boolean {
  return artifactTypeForPath(path) !== null;
}


/** Same CSP as the Rust `artifact:` protocol handler (network fully disabled). */
export const ARTIFACT_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/**
 * Injects an artifact CSP meta tag into HTML for browser-preview `srcDoc`
 * iframes (which do not receive the custom protocol's CSP response header).
 * Multiple CSP policies are intersected per W3C CSP3 §8.1, so existing weaker
 * policies must not suppress injection. Idempotent when our exact meta tag is
 * already at the insertion slot.
 */
export function injectArtifactCspMeta(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;
  const lower = html.toLowerCase();
  const headPos = lower.indexOf('<head>');
  let insertAt = 0;
  if (headPos >= 0) {
    insertAt = headPos + '<head>'.length;
  } else {
    const htmlPos = lower.indexOf('<html');
    if (htmlPos >= 0) {
      const close = html.indexOf('>', htmlPos);
      if (close >= 0) insertAt = close + 1;
    }
  }
  if (lower.slice(insertAt).startsWith(meta.toLowerCase())) {
    return html;
  }
  return `${html.slice(0, insertAt)}${meta}${html.slice(insertAt)}`;
}
