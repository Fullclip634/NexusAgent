import { describe, expect, it } from 'vitest';
import { applyFilePatch, parsePatchInput } from '../lib/agentPatch';
import {
  evaluatePermission,
  getToolRisk,
  isReadOnlyShellCommand,
} from '../lib/permissions';
import {
  describeContextUsage,
  estimateTextTokens,
  expandSlashPrompt,
  extractMentionedPaths,
  formatTokenCount,
  parseContextWindowSize,
  parseSlashCommand,
} from '../lib/slashCommands';
import { isNewerVersion } from '../lib/updateCheck';

describe('apply_patch parser and engine', () => {
  it('applies a standard multi-hunk unified diff with exact output', () => {
    const original = ['line1', 'line2', 'line3', 'line4', 'line5'].join('\n') + '\n';
    const patchText = [
      'diff --git a/example.txt b/example.txt',
      '--- a/example.txt',
      '+++ b/example.txt',
      '@@ -1,3 +1,3 @@',
      ' line1',
      '-line2',
      '+line2-updated',
      ' line3',
      '@@ -4,2 +4,2 @@',
      ' line4',
      '-line5',
      '+line5-updated',
    ].join('\n');

    const files = parsePatchInput(patchText);
    expect(files).toHaveLength(1);
    expect(files[0].hunks).toHaveLength(2);

    const result = applyFilePatch(original, files[0]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content).toBe(
        ['line1', 'line2-updated', 'line3', 'line4', 'line5-updated'].join('\n') + '\n',
      );
      expect(result.additions).toBe(2);
      expect(result.deletions).toBe(2);
    }
  });

  it('applies multi-file patches without losing the first file at diff --git boundaries', () => {
    const patch = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      'diff --git a/b.ts b/b.ts',
      '--- a/b.ts',
      '+++ b/b.ts',
      '@@ -1 +1 @@',
      '-const b = 1;',
      '+const b = 2;',
    ].join('\n');
    const files = parsePatchInput(patch);
    expect(files.map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
  });

  it('supports Codex Begin Patch envelopes, bare @@ hunks, and Add File', () => {
    const codex = [
      '*** Begin Patch',
      '*** Update File: src/app.ts',
      '@@',
      ' alpha',
      '-oldLine',
      '+newLine',
      '@@',
      ' omega',
      '-endOld',
      '+endNew',
      '*** Add File: src/new.ts',
      '+export const fresh = true;',
      '*** End Patch',
    ].join('\n');

    const files = parsePatchInput(codex);
    expect(files).toHaveLength(2);

    const original = ['start', 'alpha', 'oldLine', 'middle1', 'middle2', 'omega', 'endOld', 'tail'].join('\n') + '\n';
    const updated = applyFilePatch(original, files[0]);
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.content).toContain('newLine');
      expect(updated.content).toContain('endNew');
      expect(updated.content).not.toContain('oldLine');
      expect(updated.content).toContain('middle1\nmiddle2');
    }

    const added = applyFilePatch('', files[1]);
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.content).toBe('export const fresh = true;\n');
  });

  it('preserves CRLF line endings and tolerates missing leading spaces on blank context lines', () => {
    const original = 'a\r\n\r\nb\r\n';
    const patch = parsePatchInput(['--- a/f.txt', '+++ b/f.txt', '@@ -1,3 +1,4 @@', ' a', '', '+inserted', ' b'].join('\n'))[0];
    const res = applyFilePatch(original, patch);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.content).toBe('a\r\n\r\ninserted\r\nb\r\n');
  });

  it('rejects mismatched context cleanly without mutating input', () => {
    const original = 'alpha\nbeta\n';
    const patch = parsePatchInput(['--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', ' gamma', '-beta', '+changed'].join('\n'))[0];
    const res = applyFilePatch(original, patch);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('Hunk #1');
  });
});

describe('permission policy', () => {
  it('classifies only safe shell commands as read-only', () => {
    expect(isReadOnlyShellCommand('git status')).toBe(true);
    expect(isReadOnlyShellCommand('git branch')).toBe(true);
    expect(isReadOnlyShellCommand('git branch --show-current')).toBe(true);
    expect(isReadOnlyShellCommand('git branch -a -v')).toBe(true);
    expect(isReadOnlyShellCommand('npm run build && rm -rf /')).toBe(false);
    expect(isReadOnlyShellCommand('cat package.json > out.txt')).toBe(false);
    expect(isReadOnlyShellCommand('ls | xargs rm')).toBe(false);
    expect(isReadOnlyShellCommand('find . -delete')).toBe(false);
    expect(isReadOnlyShellCommand('find . -exec rm {} +')).toBe(false);
    expect(isReadOnlyShellCommand('git branch -D main')).toBe(false);
    expect(isReadOnlyShellCommand('git branch new-branch')).toBe(false);
    expect(isReadOnlyShellCommand('ls \nrm -rf /')).toBe(false);
    expect(isReadOnlyShellCommand('git status\r\nwhoami')).toBe(false);
    expect(getToolRisk('run_command', { command: 'git diff' }, false)).toBe('read');
    expect(getToolRisk('run_command', { command: 'npm install foo' }, false)).toBe('command');
    expect(getToolRisk('run_command', { command: 'find . -delete' }, false)).toBe('command');
  });

  it('enforces plan, ask, auto_edit, and full_auto policies', () => {
    expect(evaluatePermission('plan', 'read', false)).toBe('auto');
    expect(evaluatePermission('plan', 'write', true)).toBe('deny');
    expect(evaluatePermission('plan', 'command', true)).toBe('deny');
    expect(evaluatePermission('ask', 'write', false)).toBe('ask');
    expect(evaluatePermission('ask', 'write', true)).toBe('auto');
    expect(evaluatePermission('auto_edit', 'write', false)).toBe('auto');
    expect(evaluatePermission('auto_edit', 'command', false)).toBe('ask');
    expect(evaluatePermission('full_auto', 'command', false)).toBe('auto');
  });
});

describe('slash commands, context meter, mentions, and updates', () => {
  it('parses builtin and skill slash commands', () => {
    expect(parseSlashCommand('/compact')).toEqual({ kind: 'builtin', name: 'compact', args: '' });
    expect(parseSlashCommand('/plan')).toEqual({ kind: 'builtin', name: 'plan', args: '' });
    expect(parseSlashCommand('/plan check auth')).toEqual({ kind: 'builtin', name: 'plan', args: 'check auth' });
    expect(parseSlashCommand('/review src/api')).toEqual({ kind: 'builtin', name: 'review', args: 'src/api' });
    expect(parseSlashCommand('/my-skill do thing')).toEqual({ kind: 'skill', name: 'my-skill', args: 'do thing' });
    expect(parseSlashCommand('normal message')).toBeNull();
    expect(expandSlashPrompt('fix', 'crash on boot')).toContain('crash on boot');
  });

  it('computes context windows and token formatting', () => {
    expect(parseContextWindowSize('200k')).toBe(200_000);
    expect(parseContextWindowSize('1M')).toBe(1_000_000);
    expect(parseContextWindowSize(undefined)).toBeNull();
    expect(parseContextWindowSize('')).toBeNull();
    expect(parseContextWindowSize('not-a-size')).toBeNull();
    expect(parseContextWindowSize('0')).toBeNull();
    expect(estimateTextTokens('abcd')).toBe(1);
    expect(formatTokenCount(12_400)).toBe('12.4k');
  });

  it('shows only the token count when a model has no known context limit', () => {
    const unknown = describeContextUsage(1_200, undefined);
    expect(unknown.windowSize).toBeNull();
    expect(unknown.pct).toBeNull();
    expect(unknown.label).toBe('≈1.2k tokens');

    const unknownCliPreset = describeContextUsage(1_200, undefined);
    expect(unknownCliPreset.label).not.toContain('/');
    expect(unknownCliPreset.label).not.toContain('%');

    const known = describeContextUsage(2_000, '200k');
    expect(known.windowSize).toBe(200_000);
    expect(known.pct).toBe(1);
    expect(known.label).toBe('≈2.0k / 200.0k tokens (1%)');

    const full = describeContextUsage(500_000, '200k');
    expect(full.pct).toBe(100);
    expect(full.label).toBe('≈500.0k / 200.0k tokens (100%)');
  });

  it('extracts exact, quoted, and unambiguous filename @mentions', () => {
    const paths = ['src/App.tsx', 'src/lib/utils.ts', 'src/a/index.ts', 'src/b/index.ts', 'docs/my file.md'];
    expect(extractMentionedPaths('check @App.tsx and @src/lib/utils.ts', paths).sort()).toEqual([
      'src/App.tsx',
      'src/lib/utils.ts',
    ]);
    expect(extractMentionedPaths('see @"docs/my file.md"', paths)).toEqual(['docs/my file.md']);
    expect(extractMentionedPaths('see @index.ts', paths)).toEqual([]); // ambiguous -> skipped
  });

  it('compares semantic versions accurately', () => {
    expect(isNewerVersion('0.2.0', 'v0.3.0')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.2.1', 'v0.2.0')).toBe(false);
    expect(isNewerVersion('0.1.9', '0.2.0')).toBe(true);
  });
});
