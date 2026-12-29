import { describe, expect, it, vi } from 'vitest';

const { memFiles } = vi.hoisted(() => ({ memFiles: new Map<string, string>() }));

vi.mock('../lib/tauriBridge', () => {
  const normalize = (rel: string): string =>
    rel
      .replace(/\\/g, '/')
      .split('/')
      .filter((part) => part && part !== '.')
      .join('/');
  return {
    listCustomAgents: async () => [],
    isTauriRuntime: () => true,
    resolveWorkspacePath: (root: string, rel: string) => `${root}/${normalize(rel)}`,
    readWorkspaceFileByRelative: async (_root: string, rel: string) =>
      memFiles.get(normalize(rel)) ?? null,
    readWorkspaceFileBytesBase64: async () => null,
    writeWorkspaceFile: async (root: string, rel: string, content: string) => {
      memFiles.set(normalize(rel), content);
      return `${root}/${normalize(rel)}`;
    },
    deleteWorkspaceFile: async (_root: string, rel: string) => {
      memFiles.delete(normalize(rel));
    },
    revertWorkspaceFile: async () => {},
    loadWorkspaceTree: async () => [],
    flattenTreePaths: () => [],
    listDirectoryChildren: async () => [],
  };
});

import { executeAgentTool, type AgentToolContext } from '../lib/agentTools';
import { pluralize } from '../lib/grammar';
import { capitalizeLabel } from '../lib/labels';
import { describeGrantScopeShort } from '../lib/permissions';
import { checkSyntax, syntaxLanguageForPath } from '../lib/syntaxCheck';

function baseCtx(): AgentToolContext {
  return {
    workspacePath: '/ws',
    permissionMode: 'ask',
    sessionGrants: new Set(),
    requestApproval: async () => 'allow',
  };
}

describe('post-edit syntax check', () => {
  it('routes supported file extensions to a checker', () => {
    expect(syntaxLanguageForPath('src/app.ts')).toBe('javascript');
    expect(syntaxLanguageForPath('src/App.tsx')).toBe('javascript');
    expect(syntaxLanguageForPath('config.json')).toBe('json');
    expect(syntaxLanguageForPath('tools/run.py')).toBe('python');
    expect(syntaxLanguageForPath('README.md')).toBeNull();
  });

  it('accepts valid TypeScript, TSX, JSON, JSONC, and Python', async () => {
    expect(
      await checkSyntax('src/a.ts', 'export const value: number = 1;\n'),
    ).toEqual({ ok: true });
    expect(
      await checkSyntax('src/App.tsx', 'export const App = () => <div />;\n'),
    ).toEqual({ ok: true });
    expect(await checkSyntax('package.json', '{"name":"x"}')).toEqual({ ok: true });
    expect(
      await checkSyntax('tsconfig.json', '{\n  // comment\n  "compilerOptions": {},\n}\n'),
    ).toEqual({ ok: true });
    expect(
      await checkSyntax('tools/run.py', 'def main():\n    print("ok")\n'),
    ).toEqual({ ok: true });
  });

  it('reports the parse error for broken TypeScript, JSON, and Python', async () => {
    const ts = await checkSyntax('src/a.ts', 'export function x( {\n');
    expect(ts.ok).toBe(false);
    expect(ts.message).toBeTruthy();

    const json = await checkSyntax('package.json', '{"name": }');
    expect(json.ok).toBe(false);

    const pyBracket = await checkSyntax('run.py', 'def main():\n    print("ok"\n');
    expect(pyBracket.ok).toBe(false);
    expect(pyBracket.message).toContain('Unclosed "("');

    const pyString = await checkSyntax('run.py', 'name = "unterminated\n');
    expect(pyString.ok).toBe(false);
    expect(pyString.message).toContain('Unterminated string');
  });

  it('warns when write_file introduces a parse error', async () => {
    memFiles.clear();
    const result = await executeAgentTool(
      'write_file',
      { path: 'src/broken.ts', content: 'export const x = ;\n' },
      baseCtx(),
    );
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain('Syntax check failed: src/broken.ts');
    expect(result.syntaxWarnings?.[0]).toContain('src/broken.ts');
  });

  it('does not warn when write_file keeps a file parsing', async () => {
    memFiles.clear();
    const result = await executeAgentTool(
      'write_file',
      { path: 'src/fine.ts', content: 'export const x = 1;\n' },
      baseCtx(),
    );
    expect(result.syntaxWarnings).toBeUndefined();
    expect(result.content).not.toContain('Syntax check failed');
  });

  it('does not warn about a file that was already broken before the edit', async () => {
    memFiles.clear();
    memFiles.set('src/legacy.ts', 'export const x = ;\n');
    const result = await executeAgentTool(
      'write_file',
      { path: 'src/legacy.ts', content: 'export const y = ;\n' },
      baseCtx(),
    );
    expect(result.syntaxWarnings).toBeUndefined();
  });
});

describe('short session-grant labels', () => {
  it('keeps the approval button label short for each tool category', () => {
    expect(describeGrantScopeShort('write_file', 'write')).toBe(
      'file edits for this session',
    );
    expect(describeGrantScopeShort('apply_patch', 'write')).toBe(
      'file edits for this session',
    );
    expect(describeGrantScopeShort('run_command', 'command')).toBe(
      'shell commands for this session',
    );
    expect(describeGrantScopeShort('delete_file', 'write')).toBe(
      'file deletions for this session',
    );
    expect(describeGrantScopeShort('mcp__srv__tool', 'write', 'srv', 'tool', 'Srv')).toBe(
      'this MCP tool for this session',
    );
  });
});

describe('labels and grammar', () => {
  it('capitalizes effort labels next to "Default"', () => {
    expect(capitalizeLabel('low')).toBe('Low');
    expect(capitalizeLabel('medium')).toBe('Medium');
    expect(capitalizeLabel('xhigh')).toBe('Xhigh');
    expect(capitalizeLabel('')).toBe('');
  });

  it('pluralizes counts in user-facing text', () => {
    expect(pluralize(1, 'file')).toBe('1 file');
    expect(pluralize(3, 'file')).toBe('3 files');
  });
});
