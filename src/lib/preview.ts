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
 * Idempotent when the artifact already ships a CSP meta tag.
 */
export function injectArtifactCspMeta(html: string): string {
  const lower = html.toLowerCase();
  if (
    lower.includes('http-equiv="content-security-policy"') ||
    lower.includes("http-equiv='content-security-policy'")
  ) {
    return html;
  }
  const meta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;
  const headPos = lower.indexOf('<head>');
  if (headPos >= 0) {
    const at = headPos + '<head>'.length;
    return `${html.slice(0, at)}${meta}${html.slice(at)}`;
  }
  const htmlPos = lower.indexOf('<html');
  if (htmlPos >= 0) {
    const close = html.indexOf('>', htmlPos);
    if (close >= 0) return `${html.slice(0, close + 1)}${meta}${html.slice(close + 1)}`;
  }
  return `${meta}${html}`;
}
