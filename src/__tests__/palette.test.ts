import { describe, expect, it } from 'vitest';
import {
  filterCommands,
  groupSearchMatches,
  rankWorkspaceFiles,
  threadMatchesQuery,
} from '../lib/palette';
import type { WorkspaceNode } from '../types';

function file(relativePath: string): WorkspaceNode {
  return {
    name: relativePath.split('/').pop() ?? relativePath,
    path: `/ws/${relativePath}`,
    relativePath,
    isDir: false,
  };
}

describe('palette helpers', () => {
  it('groups search hits by file and keeps first-seen order', () => {
    const groups = groupSearchMatches([
      { relativePath: 'src/a.ts', lineNumber: 3, lineText: 'const a = 1;' },
      { relativePath: 'src/b.ts', lineNumber: 8, lineText: 'a++' },
      { relativePath: 'src/a.ts', lineNumber: 9, lineText: 'return a;' },
    ]);
    expect(groups.map((g) => g.relativePath)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(groups[0].matches.map((m) => m.lineNumber)).toEqual([3, 9]);
    expect(groups[1].matches).toHaveLength(1);
  });

  it('ranks exact and prefix file-name matches above path matches', () => {
    const files = [
      file('docs/appendix/notes.md'),
      file('src/application.ts'),
      file('src/App.tsx'),
      file('src/app.ts'),
    ];
    const ranked = rankWorkspaceFiles(files, 'app');
    expect(ranked[0].relativePath).toBe('src/app.ts');
    expect(ranked[1].relativePath).toBe('src/App.tsx');
    expect(ranked.map((f) => f.relativePath)).toContain('src/application.ts');
    expect(ranked).toHaveLength(4);
  });

  it('returns every file in path-length order when the query is empty', () => {
    const files = [file('src/very/deep/nested/file.ts'), file('a.ts'), file('src/b.ts')];
    const ranked = rankWorkspaceFiles(files, '   ');
    expect(ranked.map((f) => f.relativePath)).toEqual([
      'a.ts',
      'src/b.ts',
      'src/very/deep/nested/file.ts',
    ]);
  });

  it('respects the result limit', () => {
    const files = Array.from({ length: 10 }, (_, i) => file(`src/f${i}.ts`));
    expect(rankWorkspaceFiles(files, 'f', 3)).toHaveLength(3);
  });

  it('filters commands by label or hint, case-insensitively', () => {
    const commands = [
      { label: 'New thread', hint: 'Start a fresh conversation' },
      { label: 'Open Git panel', hint: 'Changes, staging and commits' },
    ];
    expect(filterCommands(commands, 'git')).toHaveLength(1);
    expect(filterCommands(commands, 'staging')[0].label).toBe('Open Git panel');
    expect(filterCommands(commands, '')).toHaveLength(2);
    expect(filterCommands(commands, 'zzz')).toHaveLength(0);
  });

  it('matches threads by title or message text', () => {
    const thread = {
      title: 'Fix composer layout',
      messages: [{ content: 'The footer wrapped onto two rows.' }],
    };
    expect(threadMatchesQuery(thread, 'composer')).toBe(true);
    expect(threadMatchesQuery(thread, 'footer')).toBe(true);
    expect(threadMatchesQuery(thread, 'zzz')).toBe(false);
    expect(threadMatchesQuery(thread, '')).toBe(true);
  });
});
