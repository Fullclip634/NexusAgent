import type { WorkspaceNode } from '../types';
import type { WorkspaceSearchMatch } from './tauriBridge';

export interface SearchGroup {
  relativePath: string;
  matches: WorkspaceSearchMatch[];
}

/** Groups flat search hits by file, preserving the order files were first seen. */
export function groupSearchMatches(matches: WorkspaceSearchMatch[]): SearchGroup[] {
  const grouped = new Map<string, WorkspaceSearchMatch[]>();
  for (const match of matches) {
    const list = grouped.get(match.relativePath) ?? [];
    list.push(match);
    grouped.set(match.relativePath, list);
  }
  return [...grouped.entries()].map(([relativePath, hits]) => ({
    relativePath,
    matches: hits,
  }));
}

/**
 * Filters and ranks workspace files for quick open. Exact and prefix matches on
 * the file name rank first, then shorter paths, so typing "app" surfaces
 * `src/App.tsx` before `docs/appendix/notes.md`.
 */
export function rankWorkspaceFiles(
  files: WorkspaceNode[],
  query: string,
  limit = 60,
): WorkspaceNode[] {
  const q = query.trim().toLowerCase();
  const scored = files
    .filter((file) => !q || file.relativePath.toLowerCase().includes(q))
    .map((file) => {
      if (!q) return { file, score: 0 };
      const base = (file.relativePath.split('/').pop() ?? file.name).toLowerCase();
      let score = 3;
      if (base === q) score = 0;
      else if (base.startsWith(q)) score = 1;
      else if (base.includes(q)) score = 2;
      return { file, score };
    });
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.file.relativePath.length - b.file.relativePath.length ||
      a.file.relativePath.localeCompare(b.file.relativePath),
  );
  return scored.slice(0, limit).map((entry) => entry.file);
}

/** Case-insensitive command search over labels and helper hints. */
export function filterCommands<T extends { label: string; hint?: string }>(
  commands: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter(
    (command) =>
      command.label.toLowerCase().includes(q) || (command.hint ?? '').toLowerCase().includes(q),
  );
}

/** Matches a thread on its title or the text of any of its messages. */
export function threadMatchesQuery(
  thread: { title: string; messages: Array<{ content: string }> },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (thread.title.toLowerCase().includes(q)) return true;
  return thread.messages.some((message) => message.content.toLowerCase().includes(q));
}
