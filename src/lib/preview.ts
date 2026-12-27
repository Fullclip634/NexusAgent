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
