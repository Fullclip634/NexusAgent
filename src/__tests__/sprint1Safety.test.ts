import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyFilePatch, parsePatchInput } from '../lib/agentPatch';
import { executeAgentTool } from '../lib/agentTools';
import { isReadOnlyShellCommand } from '../lib/permissions';
import { computeDiffStats } from '../lib/diffUtils';
import { parseAssistantContent } from '../lib/parser';
import { resolveWorkspacePath } from '../lib/tauriBridge';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Resource: class Resource {},
  convertFileSrc: (p: string) => p,
}));

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

let files: Map<string, string>;
let failWritePath: string | null = null;

function normPath(p: string): string {
  return p.replace(/\\/g, '/');
}

beforeEach(() => {
  (globalThis as any).window = globalThis;
  (globalThis as any).__TAURI_INTERNALS__ = {};
  files = new Map();
  failWritePath = null;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === 'read_workspace_file_safe') {
      const p = normPath(args.relativePath);
      if (!files.has(p)) throw `File not found: ${p}`;
      const v = files.get(p)!;
      if (v.includes('\0')) throw `Binary file cannot be read as text: ${p}`;
      return v;
    }
    if (cmd === 'write_workspace_file_safe') {
      const p = normPath(args.relativePath);
      if (failWritePath === p) throw `EPERM simulated failure for ${p}`;
      files.set(p, args.content);
      return null;
    }
    if (cmd === 'delete_workspace_file_safe') {
      files.delete(normPath(args.relativePath));
      return null;
    }
    if (cmd === 'revert_workspace_file') {
      const p = normPath(args.relativePath);
      if (args.deleteFile) files.delete(p);
      else files.set(p, args.originalContent);
      return null;
    }
    throw new Error('Unexpected invoke: ' + cmd);
  });
});

const baseCtx = {
  workspacePath: 'D:/repo',
  permissionMode: 'auto_edit' as const,
  sessionGrants: new Set<string>(),
  requestApproval: async () => 'allow' as const,
};

describe('transactional apply_patch execution', () => {
  it('composes multiple Update File sections for the same file without losing edits', async () => {
    files.set('f.ts', 'one\ntwo\nthree\nfour\n');
    const patch = [
      '*** Begin Patch',
      '*** Update File: f.ts',
      '@@',
      '-one',
      '+ONE',
      '*** Update File: f.ts',
      '@@',
      '-four',
      '+FOUR',
      '*** End Patch',
    ].join('\n');

    const res = await executeAgentTool('apply_patch', { patch }, baseCtx);
    expect(res.isError).toBeFalsy();
    expect(files.get('f.ts')).toBe('ONE\ntwo\nthree\nFOUR\n');
    expect(res.modifiedFiles).toHaveLength(1);
    expect(res.modifiedFiles![0].originalContent).toBe('one\ntwo\nthree\nfour\n');
    expect(res.modifiedFiles![0].currentContent).toBe('ONE\ntwo\nthree\nFOUR\n');
  });

  it('rolls back earlier file writes when a later file write fails', async () => {
    files.set('a.ts', 'old-a\n');
    files.set('b.ts', 'old-b\n');
    failWritePath = 'b.ts';
    const patch = [
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '-old-a',
      '+new-a',
      '--- a/b.ts',
      '+++ b/b.ts',
      '@@ -1 +1 @@',
      '-old-b',
      '+new-b',
    ].join('\n');

    const res = await executeAgentTool('apply_patch', { patch }, baseCtx);
    expect(res.isError).toBe(true);
    expect(res.content).toContain('Rolled back 1 of 1');
    expect(files.get('a.ts')).toBe('old-a\n');
    expect(files.get('b.ts')).toBe('old-b\n');
    expect(res.modifiedFiles ?? []).toHaveLength(0);
  });

  it('supports Codex Delete File, Move to, and pure insertion positions', async () => {
    files.set('del.txt', 'bye\n');
    files.set('old.ts', 'alpha\nbeta\n');
    const patch = [
      '*** Begin Patch',
      '*** Delete File: del.txt',
      '*** Update File: old.ts',
      '*** Move to: new.ts',
      '@@',
      '-beta',
      '+BETA',
      '*** End Patch',
    ].join('\n');
    const res = await executeAgentTool('apply_patch', { patch }, baseCtx);
    expect(res.isError).toBeFalsy();
    expect(files.has('del.txt')).toBe(false);
    expect(files.has('old.ts')).toBe(false);
    expect(files.get('new.ts')).toBe('alpha\nBETA\n');

    const fp = parsePatchInput(['--- a/f', '+++ b/f', '@@ -2,0 +3,1 @@', '+ins'].join('\n'))[0];
    const out = applyFilePatch('L1\nL2\nL3\n', fp);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.content).toBe('L1\nL2\nins\nL3\n');
  });
});

describe('permissions, paths, parser and diff regressions', () => {
  it('blocks dangerous read-only flags and shell expansions', () => {
    expect(isReadOnlyShellCommand('git diff')).toBe(true);
    expect(isReadOnlyShellCommand('git diff --ext-diff')).toBe(false);
    expect(isReadOnlyShellCommand('git show --textconv')).toBe(false);
    expect(isReadOnlyShellCommand('git diff --output=out.patch')).toBe(false);
    expect(isReadOnlyShellCommand('cat %COMSPEC%')).toBe(false);
  });

  it('rejects absolute and drive-letter relative paths', () => {
    expect(() => resolveWorkspacePath('D:/repo', '/etc/passwd')).toThrow();
    expect(() => resolveWorkspacePath('D:/repo', 'C:/Windows/win.ini')).toThrow();
    expect(() => resolveWorkspacePath('D:/repo', '../secret')).toThrow(/traversal/i);
    expect(resolveWorkspacePath('D:/repo', 'src/a.ts')).toBe('D:/repo/src/a.ts');
  });

  it('does not swallow answers after unclosed tags once streaming ends, and ignores inline closing strings', () => {
    const raw = 'Answer:\n<thinking>plan\nFINAL TEXT';
    const during = parseAssistantContent(raw, 'm', true);
    expect(during.some((s) => s.type === 'thinking')).toBe(true);
    const after = parseAssistantContent(raw, 'm', false);
    expect(after.every((s) => s.type === 'markdown')).toBe(true);
    expect(after.map((s) => ('content' in s ? s.content : '')).join('')).toContain('FINAL TEXT');

    const code = '<file_edit path="a.ts">\nconst s = "</file_edit>";\nexport const ok = 1;\n</file_edit>';
    const segs = parseAssistantContent(code, 'm2', false);
    const edit = segs.find((s) => s.type === 'file_edit');
    expect(edit).toBeTruthy();
    if (edit && edit.type === 'file_edit') {
      expect(edit.content).toContain('export const ok = 1;');
    }
  });

  it('counts a single newline-terminated line as one added line', () => {
    expect(computeDiffStats('', 'one\n')).toEqual({ additions: 1, deletions: 0 });
    expect(computeDiffStats('', 'a\nb\nc')).toEqual({ additions: 3, deletions: 0 });
  });
});
