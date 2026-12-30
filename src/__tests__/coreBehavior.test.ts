import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock, memFiles } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  memFiles: new Map<string, string>(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Resource: class Resource {},
  convertFileSrc: (p: string) => p,
}));

vi.mock('../lib/tauriBridge', () => {
  const normalize = (rel: string): string => {
    const parts = rel.replace(/\\/g, '/').split('/');
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (out.length === 0) throw new Error('Path escapes the workspace folder.');
        out.pop();
      } else {
        out.push(part);
      }
    }
    return out.join('/');
  };
  return {
    listCustomAgents: async () => [],
    isTauriRuntime: () => true,
    resolveWorkspacePath: (root: string, rel: string) => `${root}/${normalize(rel)}`,
    readWorkspaceFileByRelative: async (_root: string, rel: string) =>
      memFiles.get(normalize(rel)) ?? null,
    readWorkspaceFileBytesBase64: async (_root: string, rel: string) => {
      const value = memFiles.get(normalize(rel));
      return value === undefined ? null : Buffer.from(value, 'utf8').toString('base64');
    },
    writeWorkspaceFile: async (root: string, rel: string, content: string) => {
      memFiles.set(normalize(rel), content);
      return `${root}/${normalize(rel)}`;
    },
    deleteWorkspaceFile: async (_root: string, rel: string) => {
      memFiles.delete(normalize(rel));
    },
    revertWorkspaceFile: async (
      _root: string,
      rel: string,
      originalContent: string,
      deleteFile: boolean,
    ) => {
      if (deleteFile) memFiles.delete(normalize(rel));
      else memFiles.set(normalize(rel), originalContent);
    },
    listDirectoryChildren: async () => [],
    loadWorkspaceTree: async () => [],
    flattenTreePaths: () => [],
  };
});

import { applyFilePatch, parsePatchInput } from '../lib/agentPatch';
import {
  executeAgentTool,
  getBuiltinToolDefinitions,
  isSecretFilePath,
  buildMcpToolRegistry,
  grantKeyForTool,
  type AgentToolContext,
} from '../lib/agentTools';
import {
  describeGrantScope,
  describeToolAction,
  getPermissionModeDescription,
  getPermissionModeLabel,
  getPermissionModeSummary,
  getShortPermissionModeLabel,
  getToolRisk,
  PERMISSION_MODE_LABELS,
  summarizeToolApproval,
} from '../lib/permissions';
import { extractArtifacts, extractFileEdits, parseAssistantContent } from '../lib/parser';
import { partitionForCompaction } from '../lib/compaction';
import { buildCliPrompt, splitCustomArgs } from '../providers/cliBridge';
import { formatMcpToolResult } from '../lib/mcpBridge';
import { checkLatestRelease } from '../lib/updateCheck';
import { computeLineDiffPreview } from '../lib/diffUtils';
import { formatGeminiContents, formatResponsesInput } from '../providers/toolProtocol';
import type { ChatMessage, CliToolKey, PermissionMode } from '../types';
import type { ProviderMessage } from '../providers/types';
import type { McpToolInfo } from '../lib/mcpBridge';

describe('agentPatch real git diff fidelity', () => {
  it('does not invent a phantom trailing context line from the final newline', () => {
    const original = 'line1\nline2\nline3\n';
    const patch = [
      'diff --git a/f.txt b/f.txt',
      'index 1111111..2222222 100644',
      '--- a/f.txt',
      '+++ b/f.txt',
      '@@ -1,3 +1,3 @@',
      ' line1',
      '-line2',
      '+line2-fixed',
      ' line3',
      '',
    ].join('\n');
    const files = parsePatchInput(patch);
    expect(files).toHaveLength(1);
    expect(files[0].hunks[0].lines).toHaveLength(4);
    expect(files[0].hunks[0].lines.some((l) => l.type === ' ' && l.text === '')).toBe(false);
    const result = applyFilePatch(original, files[0]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.content).toBe('line1\nline2-fixed\nline3\n');
  });

  it('handles per-side "No newline at end of file" for both directions', () => {
    const addNewlinePatch = [
      '--- a/f.txt',
      '+++ b/f.txt',
      '@@ -1,2 +1,2 @@',
      ' hello',
      '-last',
      '\\ No newline at end of file',
      '+last-fixed',
    ].join('\n');
    const files1 = parsePatchInput(addNewlinePatch);
    const res1 = applyFilePatch('hello\nlast', files1[0]);
    expect(res1.ok).toBe(true);
    if (res1.ok) expect(res1.content).toBe('hello\nlast-fixed\n');

    const removeNewlinePatch = [
      '--- a/f.txt',
      '+++ b/f.txt',
      '@@ -1,2 +1,2 @@',
      ' hello',
      '-last',
      '+last-fixed',
      '\\ No newline at end of file',
    ].join('\n');
    const files2 = parsePatchInput(removeNewlinePatch);
    const res2 = applyFilePatch('hello\nlast\n', files2[0]);
    expect(res2.ok).toBe(true);
    if (res2.ok) expect(res2.content).toBe('hello\nlast-fixed');
  });

  it('preserves operation metadata for Add File and Delete File patches', () => {
    const addFiles = parsePatchInput(
      ['*** Begin Patch', '*** Add File: created.txt', '+alpha', '+beta', '*** End Patch'].join(
        '\n',
      ),
    );
    expect(addFiles[0].operation).toBe('add');
    expect(addFiles[0].isNew).toBe(true);
    const addRes = applyFilePatch('', addFiles[0]);
    expect(addRes.ok).toBe(true);
    if (addRes.ok) expect(addRes.content).toBe('alpha\nbeta\n');

    const delFiles = parsePatchInput(
      ['diff --git a/gone.txt b/gone.txt', '--- a/gone.txt', '+++ /dev/null'].join('\n'),
    );
    expect(delFiles[0].operation).toBe('delete');
    const delRes = applyFilePatch('one\ntwo\n', delFiles[0]);
    expect(delRes.ok).toBe(true);
    if (delRes.ok) expect(delRes.content).toBe('');
  });

  it('unquotes git C-quoted UTF-8 paths', () => {
    const patch = [
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/caf\\303\\251.txt"',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    const files = parsePatchInput(patch);
    expect(files[0].path).toBe('café.txt');
    const res = applyFilePatch('old\n', files[0]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.content).toBe('new\n');
  });

  it('supports pure insertion hunks (oldCount 0) and multi-file diffs', () => {
    const files = parsePatchInput(
      ['--- a/list.txt', '+++ b/list.txt', '@@ -2,0 +3,1 @@', '+inserted'].join('\n'),
    );
    const res = applyFilePatch('one\ntwo\nthree\n', files[0]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.content).toBe('one\ntwo\ninserted\nthree\n');

    const multi = parsePatchInput(
      [
        'diff --git a/a.txt b/a.txt',
        '--- a/a.txt',
        '+++ b/a.txt',
        '@@ -1 +1 @@',
        '-a',
        '+A',
        'diff --git a/b.txt b/b.txt',
        '--- a/b.txt',
        '+++ b/b.txt',
        '@@ -1 +1 @@',
        '-b',
        '+B',
      ].join('\n'),
    );
    expect(multi.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
  });
});

describe('parser streaming vs finished extraction', () => {
  it('extractFileEdits ignores unclosed blocks for finished messages but includes them while streaming', () => {
    const raw = [
      '<file_edit path="closed.txt">',
      'closed',
      '</file_edit>',
      '<file_edit path="open.txt">',
      'still streaming',
    ].join('\n');
    expect(extractFileEdits(raw).map((e) => e.path)).toEqual(['closed.txt']);
    expect(extractFileEdits(raw, 'm', true).map((e) => e.path)).toEqual([
      'closed.txt',
      'open.txt',
    ]);
  });

  it('does not terminate a file_edit at a closing tag inside a fenced code block', () => {
    const raw = [
      '<file_edit path="doc.md">',
      'before',
      '```html',
      '</file_edit>',
      '```',
      'after',
      '</file_edit>',
    ].join('\n');
    const edits = extractFileEdits(raw);
    expect(edits).toHaveLength(1);
    expect(edits[0].content).toContain('```html');
    expect(edits[0].content).toContain('after');
  });

  it('does not extract artifacts that only appear inside fenced code', () => {
    const raw = ['```html', '<artifact title="Fake" type="html">', '<p>x</p>', '</artifact>', '```'].join(
      '\n',
    );
    expect(extractArtifacts(raw)).toHaveLength(0);
    expect(parseAssistantContent(raw, 'm', false).some((s) => s.type === 'artifact')).toBe(false);
  });
});

describe('permissions and native tool enforcement', () => {
  it('treats MCP tools as command risk regardless of server annotations', () => {
    expect(getToolRisk('mcp__srv__read', {}, true)).toBe('command');
    expect(getToolRisk('mcp__srv__write', {}, true)).toBe('command');
  });

  it('uses per-tool MCP grants and separates delete from write grants', () => {
    expect(grantKeyForTool('mcp__srv__a', 'command', 'srv', '/ws', 'a')).toBe('mcp:srv:a@/ws');
    expect(grantKeyForTool('delete_file', 'write')).toBe('workspace:delete');
    expect(grantKeyForTool('write_file', 'write')).toBe('workspace:write');
    expect(grantKeyForTool('apply_patch', 'write')).toBe('workspace:write');
    expect(describeGrantScope('delete_file', 'write')).not.toBe(
      describeGrantScope('write_file', 'write'),
    );
    expect(describeGrantScope('write_file', 'write')).toContain('not deletions');
  });

  it('uses friendly action labels in session-grant scopes instead of raw tool ids', () => {
    expect(describeGrantScope('web_search', 'command')).toBe('web searches (this session)');
    expect(describeGrantScope('web_fetch', 'command')).toBe('web page reads (this session)');
    expect(describeGrantScope('get_app_help', 'read')).toBe(
      'NexusAgent guide lookups (this session)',
    );
    expect(describeGrantScope('web_search', 'command')).not.toContain('web_search');
  });

  it('advertises only read tools in Plan mode', () => {
    const planNames = getBuiltinToolDefinitions('plan').map((t) => t.name);
    expect(planNames).toEqual([
      'read_file',
      'list_files',
      'search_files',
      'update_tasks',
      'task_output',
    ]);
    const askNames = getBuiltinToolDefinitions('ask').map((t) => t.name);
    expect(askNames).toContain('run_command');
    expect(askNames).toContain('apply_patch');
  });

  it('provides accurate per-CLI permission labels and descriptions', () => {
    const keys: CliToolKey[] = [
      'claude',
      'codebuddy',
      'codex',
      'copilot',
      'cline',
      'opencode',
      'antigravity',
    ];
    const modes: PermissionMode[] = ['plan', 'ask', 'auto_edit', 'full_auto'];
    for (const key of keys) {
      for (const mode of modes) {
        expect(getPermissionModeLabel(mode, key)).toBeTruthy();
        expect(getPermissionModeDescription(mode, key)).toBeTruthy();
        expect(getPermissionModeSummary(mode, key)).toBeTruthy();
        expect(getPermissionModeSummary(mode, key)).not.toContain('`');
        expect(getPermissionModeSummary(mode, key)).not.toContain('--');
        expect(getShortPermissionModeLabel(mode, key)).toBeTruthy();
      }
    }
    expect(getPermissionModeLabel('plan')).toBe(PERMISSION_MODE_LABELS.plan);
    expect(getPermissionModeLabel('ask', 'codex')).toContain('NexusAgent');
    expect(getPermissionModeLabel('ask', 'codex', false)).toContain('read-only');
    expect(getPermissionModeLabel('full_auto', 'copilot')).toContain('--allow-all-tools');
    expect(getPermissionModeDescription('auto_edit', 'copilot')).toContain('`write`');
    for (const mode of modes) {
      expect(getPermissionModeSummary(mode)).toBeTruthy();
      expect(getPermissionModeSummary(mode)).not.toContain('`');
    }
  });

  it('labels CLI ask mode as No approvals and explains what is blocked per CLI', () => {
    const unbridged: CliToolKey[] = ['copilot', 'cline', 'opencode', 'antigravity'];
    expect(getShortPermissionModeLabel('ask')).toBe('Ask');
    for (const key of unbridged) {
      expect(getShortPermissionModeLabel('ask', key)).toBe('No approvals');
      expect(getPermissionModeLabel('ask', key)).toContain('No approvals');
      const summary = getPermissionModeSummary('ask', key);
      expect(summary.startsWith('No approvals:')).toBe(true);
      expect(summary).toMatch(/denied|rejected|blocked|depends/);
    }
    // Claude Code, CodeBuddy, and Codex ask through NexusAgent's approval
    // dialog by default and fall back to the headless wording when the bridge
    // is off.
    for (const key of ['claude', 'codebuddy', 'codex'] as CliToolKey[]) {
      expect(getShortPermissionModeLabel('ask', key)).toBe('Ask');
      expect(getShortPermissionModeLabel('ask', key, false)).toBe('No approvals');
      expect(getPermissionModeLabel('ask', key)).toContain('NexusAgent');
      expect(getPermissionModeSummary('ask', key)).toContain('asks NexusAgent');
      expect(getPermissionModeLabel('ask', key, false)).toContain('No approvals');
      expect(getPermissionModeSummary('ask', key, false).startsWith('No approvals:')).toBe(true);
      expect(getPermissionModeDescription('ask', key, false)).not.toContain('NexusAgent');
    }
    expect(getPermissionModeDescription('ask', 'claude')).toContain('--permission-prompt-tool');
    expect(getPermissionModeDescription('ask', 'codebuddy')).toContain('--settings');
    expect(getPermissionModeDescription('ask', 'codebuddy')).toContain('PreToolUse');
    expect(getPermissionModeDescription('ask', 'codex')).toContain('approval_policy');
    expect(getPermissionModeDescription('ask', 'codex')).toContain('PermissionRequest');
    expect(getPermissionModeLabel('auto_edit', 'copilot')).toContain('shell denied');
    expect(getPermissionModeLabel('auto_edit', 'claude')).toContain('shell');
    expect(getPermissionModeLabel('auto_edit', 'codebuddy')).toContain('shell');
    expect(getPermissionModeLabel('auto_edit', 'codex')).toContain('sandbox');
    expect(PERMISSION_MODE_LABELS.full_auto).toBe('Full auto (asks only for sensitive actions)');
    expect(getPermissionModeSummary('full_auto')).toContain('secret');
  });

  it('describes approval actions in plain language', () => {
    expect(describeToolAction('run_command')).toBe('Run a command');
    expect(describeToolAction('write_file')).toBe('Write a file');
    expect(describeToolAction('apply_patch')).toBe('Apply a patch');
    expect(describeToolAction('mcp__srv__tool')).toBe('Run an MCP tool');
    expect(describeToolAction('unknown_tool')).toBe('Call a tool');
  });

  it('uses a plain-language title for MCP approvals instead of the raw tool id', () => {
    const mcp = summarizeToolApproval('mcp__files__read_file', { path: 'a.txt' });
    expect(mcp.title).toBe('Run MCP tool read_file');
    expect(mcp.title).not.toContain('mcp__');
    const named = summarizeToolApproval('mcp__files__read_file', { path: 'a.txt' }, 'everything');
    expect(named.title).toBe('Run MCP tool read_file on everything');
    expect(named.detail).toContain('"path": "a.txt"');
    expect(
      describeGrantScope('mcp__files__read_file', 'command', 'mcp-my5v7cal-ldzn3', 'read_file', 'everything'),
    ).toBe('MCP tool "read_file" on server "everything" (this session)');
    expect(summarizeToolApproval('run_command', { command: 'ls' }).title).toBe(
      'Run shell command',
    );
  });

  it('rejects unadvertised tools in Plan mode before asking for approval', async () => {
    const approval = vi.fn(async () => 'allow' as const);
    const out = await executeAgentTool(
      'run_command',
      { command: 'echo hi' },
      {
        workspacePath: '/repo',
        permissionMode: 'plan',
        sessionGrants: new Set<string>(),
        requestApproval: approval,
      },
    );
    expect(out.isError).toBe(true);
    expect(out.content).toContain('not available in plan mode');
    expect(approval).not.toHaveBeenCalled();
  });

  it('rejects tools outside the advertised allowedToolNames set', async () => {
    const approval = vi.fn(async () => 'allow' as const);
    const out = await executeAgentTool(
      'read_file',
      { path: 'a.txt' },
      {
        workspacePath: '/repo',
        permissionMode: 'ask',
        sessionGrants: new Set<string>(),
        requestApproval: approval,
        allowedToolNames: new Set(['list_files']),
      },
    );
    expect(out.isError).toBe(true);
    expect(out.content).toContain('not advertised');
    expect(approval).not.toHaveBeenCalled();
  });

  it('requires explicit, non-grantable consent for .env reads in every mode including Plan', async () => {
    memFiles.clear();
    memFiles.set('.env', 'SECRET=1\n');
    const denied = vi.fn(async () => 'deny' as const);
    const outDenied = await executeAgentTool(
      'read_file',
      { path: '.env' },
      {
        workspacePath: '/repo',
        permissionMode: 'plan',
        sessionGrants: new Set<string>(),
        requestApproval: denied,
      },
    );
    expect(outDenied.isError).toBe(true);
    expect(outDenied.content).toContain('denied');
    expect(denied).toHaveBeenCalledTimes(1);
    const request = (denied.mock.calls[0] as unknown[])[0] as {
      title: string;
      allowSessionGrant?: boolean;
    };
    expect(request.allowSessionGrant).toBe(false);
    expect(request.title.toLowerCase()).toContain('secret');

    const allowed = vi.fn(async () => 'allow' as const);
    const outAllowed = await executeAgentTool(
      'read_file',
      { path: '.env' },
      {
        workspacePath: '/repo',
        permissionMode: 'full_auto',
        sessionGrants: new Set<string>(),
        requestApproval: allowed,
      },
    );
    expect(outAllowed.isError).toBeFalsy();
    expect(outAllowed.content).toContain('SECRET=1');
  });

  it('recognizes secret dotenv filenames only', () => {
    expect(isSecretFilePath('.env')).toBe(true);
    expect(isSecretFilePath('config/.env.local')).toBe(true);
    expect(isSecretFilePath('.ENV.PRODUCTION')).toBe(true);
    expect(isSecretFilePath('src/env.ts')).toBe(false);
    expect(isSecretFilePath('environment.md')).toBe(false);
  });

  it('blocks Add File on an existing file and Update File on a missing file', async () => {
    memFiles.clear();
    memFiles.set('existing.txt', 'old\n');
    const ctx: AgentToolContext = {
      workspacePath: '/repo',
      permissionMode: 'full_auto',
      sessionGrants: new Set<string>(),
      requestApproval: async () => 'allow',
    };
    const addExisting = await executeAgentTool(
      'apply_patch',
      {
        patch: [
          '*** Begin Patch',
          '*** Add File: existing.txt',
          '+new content',
          '*** End Patch',
        ].join('\n'),
      },
      ctx,
    );
    expect(addExisting.isError).toBe(true);
    expect(addExisting.content).toContain('already exists');
    expect(memFiles.get('existing.txt')).toBe('old\n');

    const updateMissing = await executeAgentTool(
      'apply_patch',
      {
        patch: ['*** Begin Patch', '*** Update File: missing.txt', '@@', '-a', '+b', '*** End Patch'].join(
          '\n',
        ),
      },
      ctx,
    );
    expect(updateMissing.isError).toBe(true);
    expect(updateMissing.content).toContain('does not exist');
  });

  it('applies a unified diff through executeAgentTool and reports modified files', async () => {
    memFiles.clear();
    memFiles.set('existing.txt', 'old\n');
    const out = await executeAgentTool(
      'apply_patch',
      {
        patch: [
          '--- a/existing.txt',
          '+++ b/existing.txt',
          '@@ -1 +1 @@',
          '-old',
          '+new',
        ].join('\n'),
      },
      {
        workspacePath: '/repo',
        permissionMode: 'full_auto',
        sessionGrants: new Set<string>(),
        requestApproval: async () => 'allow',
      },
    );
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain('Applied patch successfully');
    expect(memFiles.get('existing.txt')).toBe('new\n');
    expect(out.modifiedFiles?.[0]).toMatchObject({
      relativePath: 'existing.txt',
      originalContent: 'old\n',
      currentContent: 'new\n',
    });
  });

  it('honors per-tool MCP grants instead of whole-server grants', async () => {
    memFiles.clear();
    const tools: McpToolInfo[] = [
      {
        serverId: 'srv',
        serverName: 'Server',
        name: 'first_tool',
        description: 'first',
        inputSchema: { type: 'object' },
      },
      {
        serverId: 'srv',
        serverName: 'Server',
        name: 'second_tool',
        description: 'second',
        inputSchema: { type: 'object' },
      },
      {
        serverId: 'srv',
        serverName: 'Server',
        name: 'ro_tool',
        description: 'read-only',
        inputSchema: { type: 'object' },
        readOnlyHint: true,
      },
    ];
    const reg = buildMcpToolRegistry(tools);
    const [first, second, ro] = reg.tools.map((t) => t.name);
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const approval = vi.fn(async () => 'deny' as const);
    const ctx: AgentToolContext = {
      workspacePath: '/repo',
      permissionMode: 'ask',
      sessionGrants: new Set(['mcp:srv:first_tool@/repo']),
      requestApproval: approval,
      lookupMcpTool: reg.lookup,
    };
    const firstOut = await executeAgentTool(first, {}, ctx);
    expect(firstOut.isError).toBeFalsy();
    expect(approval).not.toHaveBeenCalled();

    const secondOut = await executeAgentTool(second, {}, ctx);
    expect(secondOut.isError).toBe(true);
    expect(approval).toHaveBeenCalledTimes(1);

    const readOnlyOut = await executeAgentTool(ro, {}, ctx);
    expect(readOnlyOut.isError).toBe(true);
    expect(approval).toHaveBeenCalledTimes(2);

    const planCtx: AgentToolContext = { ...ctx, permissionMode: 'plan', sessionGrants: new Set() };
    const roOut = await executeAgentTool(ro, {}, planCtx);
    expect(roOut.isError).toBe(true);
    expect(roOut.content).toContain('Plan mode');
    expect(approval).toHaveBeenCalledTimes(2);
  });
});

describe('compaction partition boundaries', () => {
  const m = (id: string, role: 'user' | 'assistant', extra: Partial<ChatMessage> = {}) =>
    ({ id, role, content: `content ${id}`, createdAt: 1, ...extra }) as ChatMessage;

  it('cuts on a user-turn boundary instead of leaving an orphan assistant reply', () => {
    const messages = [
      m('u0', 'user'),
      m('a0', 'assistant'),
      m('u1', 'user'),
      m('a1', 'assistant'),
      m('a2', 'assistant'),
      m('a3', 'assistant'),
      m('a4', 'assistant'),
      m('a5', 'assistant'),
    ];
    const { toSummarize, keepRecent } = partitionForCompaction(messages);
    expect(keepRecent[0].role).toBe('user');
    expect(keepRecent[0].id).toBe('u1');
    expect(toSummarize.map((x) => x.id)).toEqual(['u0', 'a0']);
  });

  it('never cuts at a compact summary message', () => {
    const messages = [
      m('u0', 'user'),
      m('a0', 'assistant'),
      m('u1', 'user'),
      m('a1', 'assistant'),
      m('sum', 'user', { isCompactSummary: true }),
      m('a2', 'assistant'),
      m('u2', 'user'),
      m('a3', 'assistant'),
    ];
    const { keepRecent } = partitionForCompaction(messages);
    expect(keepRecent[0].id).not.toBe('sum');
    expect(keepRecent[0].role).toBe('user');
  });
});

describe('buildCliPrompt context handling', () => {
  const user = (content: string, extra: Partial<ProviderMessage> = {}): ProviderMessage => ({
    role: 'user',
    content,
    ...extra,
  });
  const assistant = (content: string): ProviderMessage => ({ role: 'assistant', content });

  it('caps prior turns at 8,000 chars but keeps compact summaries up to 24,000 chars', () => {
    const longPrior = 'p'.repeat(9000);
    const longSummary = 's'.repeat(10_000);
    const messages: ProviderMessage[] = [
      user(longPrior),
      assistant('ok'),
      user(longSummary, { isCompactSummary: true }),
      assistant('summarized'),
      user('latest question'),
    ];
    const prompt = buildCliPrompt(
      messages,
      { workspacePath: '/repo', fileTreeSummary: [], attachedFiles: [] },
      'SYSTEM PROMPT',
    );
    expect(prompt).toContain('SYSTEM PROMPT');
    expect(prompt).not.toContain('p'.repeat(8001));
    expect(prompt).toContain('s'.repeat(10_000));
    expect(prompt.endsWith('latest question')).toBe(true);
  });

  it('omits the system prompt and prior turns for resumed sessions', () => {
    const prompt = buildCliPrompt(
      [user('first'), assistant('reply'), user('follow-up')],
      { workspacePath: '/repo', fileTreeSummary: [], attachedFiles: [] },
      'SYSTEM PROMPT',
      { isResume: true },
    );
    expect(prompt).not.toContain('SYSTEM PROMPT');
    expect(prompt).not.toContain('Recent conversation context');
    expect(prompt).toBe('follow-up');
  });

  it('deduplicates attached files and truncates files over 100KB with a marker', () => {
    const big = 'x'.repeat(100_050);
    const prompt = buildCliPrompt(
      [user('question')],
      {
        workspacePath: '/repo',
        fileTreeSummary: [],
        attachedFiles: [
          { relativePath: 'a.ts', content: 'alpha' },
          { relativePath: 'a.ts', content: 'alpha' },
          { relativePath: 'big.txt', content: big },
        ],
      },
      undefined,
    );
    expect(prompt.match(/--- a\.ts ---/g)).toHaveLength(1);
    expect(prompt).toContain('[file truncated at 100KB]');
    expect(prompt).not.toContain('x'.repeat(100_001));
  });

  it('splits custom args honoring single and double quotes', () => {
    expect(splitCustomArgs('--model "gpt 5" --flag')).toEqual(['--model', 'gpt 5', '--flag']);
    expect(splitCustomArgs("--path 'a b'")).toEqual(['--path', 'a b']);
    expect(splitCustomArgs('   ')).toBeUndefined();
  });
});

describe('MCP image limits', () => {
  it('omits oversized images and notes them in text', () => {
    const out = formatMcpToolResult({
      content: [
        { type: 'text', text: 'before' },
        { type: 'image', data: 'A'.repeat(2_600_000), mimeType: 'image/png' },
      ],
    });
    expect(out.images).toBeUndefined();
    expect(out.text).toContain('[Image omitted from model context');
  });

  it('keeps at most four images and strips data URL prefixes', () => {
    const content = Array.from({ length: 5 }, (_, i) => ({
      type: 'image',
      data: `data:image/png;base64,IMG${i}`,
      mimeType: 'image/png',
    }));
    const out = formatMcpToolResult({ content });
    expect(out.images).toHaveLength(4);
    expect(out.images?.[0].data).toBe('IMG0');
    expect(out.text).toContain('[Image omitted from model context');
  });
});

describe('updateCheck error reporting', () => {
  const fakeFetch = (res: Response) => async () => res;

  it('returns version and update flag on success', async () => {
    const res = await checkLatestRelease(
      fakeFetch(
        new Response(
          JSON.stringify({ tag_name: 'v0.4.0', html_url: 'https://github.com/x/releases/v0.4.0' }),
          { status: 200 },
        ),
      ),
      '0.3.0',
    );
    expect(res).toEqual({
      version: '0.4.0',
      url: 'https://github.com/x/releases/v0.4.0',
      hasUpdate: true,
    });
  });

  it('offers the next release (0.11.9 -> 0.12.0) and ignores the installed version', async () => {
    const next = await checkLatestRelease(
      fakeFetch(
        new Response(
          JSON.stringify({
            tag_name: 'v0.12.0',
            html_url: 'https://github.com/Fullclip634/NexusAgent/releases/tag/v0.12.0',
          }),
          { status: 200 },
        ),
      ),
      '0.11.9',
    );
    expect(next.hasUpdate).toBe(true);
    expect(next.version).toBe('0.12.0');

    const same = await checkLatestRelease(
      fakeFetch(
        new Response(
          JSON.stringify({
            tag_name: 'v0.11.9',
            html_url: 'https://github.com/Fullclip634/NexusAgent/releases/tag/v0.11.9',
          }),
          { status: 200 },
        ),
      ),
      '0.11.9',
    );
    expect(same.hasUpdate).toBe(false);
  });

  it('throws specific errors for 403, 404, 5xx, bad JSON, and missing fields', async () => {
    await expect(
      checkLatestRelease(fakeFetch(new Response('rate', { status: 403 })), '0.3.0'),
    ).rejects.toThrow(/403/);
    await expect(
      checkLatestRelease(fakeFetch(new Response('missing', { status: 404 })), '0.3.0'),
    ).rejects.toThrow(/404/);
    await expect(
      checkLatestRelease(fakeFetch(new Response('oops', { status: 500 })), '0.3.0'),
    ).rejects.toThrow(/HTTP 500/);
    await expect(
      checkLatestRelease(fakeFetch(new Response('not json', { status: 200 })), '0.3.0'),
    ).rejects.toThrow(/invalid JSON/);
    await expect(
      checkLatestRelease(fakeFetch(new Response('{}', { status: 200 })), '0.3.0'),
    ).rejects.toThrow(/tag_name/);
  });

  it('wraps transport failures with a descriptive message', async () => {
    const failing = async () => {
      throw new Error('scope not allowed');
    };
    await expect(checkLatestRelease(failing, '0.3.0')).rejects.toThrow(/scope not allowed/);
  });
});

describe('inline diff previews', () => {
  it('shows added/removed lines and trims distant unchanged context', () => {
    const original = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10'].join('\n');
    const modified = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10-changed'].join('\n');
    const preview = computeLineDiffPreview(original, modified, 30);
    expect(preview.lines.some((l) => l.type === '-' && l.text === 'l10')).toBe(true);
    expect(preview.lines.some((l) => l.type === '+' && l.text === 'l10-changed')).toBe(true);
    expect(preview.lines.length).toBeLessThanOrEqual(4);
  });

  it('marks truncated previews and handles identical content', () => {
    const original = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
    const modified = Array.from({ length: 50 }, (_, i) => `changed ${i}`).join('\n');
    const preview = computeLineDiffPreview(original, modified, 10);
    expect(preview.truncated).toBe(true);
    expect(preview.lines).toHaveLength(10);

    const same = computeLineDiffPreview('same\n', 'same\n');
    expect(same.truncated).toBe(false);
    expect(same.lines).toEqual([{ type: ' ', text: '(no changes)' }]);
  });
});

describe('Responses / Gemini replay protocol', () => {
  it('replays responseOutputItems before function_call_output', () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [] };
    const fnCall = {
      type: 'function_call',
      id: 'fc_1',
      call_id: 'call_1',
      name: 'read_file',
      arguments: '{}',
    };
    const out = formatResponsesInput([
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'read_file', arguments: {} }],
        responseOutputItems: [reasoning, fnCall],
      },
      {
        role: 'user',
        content: '',
        toolResults: [{ toolCallId: 'call_1', name: 'read_file', content: 'file body' }],
      },
    ]);
    expect(out[0]).toEqual(reasoning);
    expect(out[1]).toEqual(fnCall);
    expect(out[2]).toMatchObject({ type: 'function_call_output', call_id: 'call_1' });
  });

  it('attaches the stored thoughtSignature to assistant text only when tool calls lack one', () => {
    const withStoredOnly = formatGeminiContents([
      {
        role: 'assistant',
        content: 'Answer',
        thinkingBlocks: [{ type: 'thinking', text: 'plan', signature: 'sigT' }],
        toolCalls: [{ id: 'c1', name: 'read_file', arguments: {} }],
      },
    ]);
    const parts = withStoredOnly[0].parts as Array<Record<string, unknown>>;
    expect(parts[0].thoughtSignature).toBe('sigT');
    expect(parts[1].thoughtSignature).toBeUndefined();

    const withCallSignature = formatGeminiContents([
      {
        role: 'assistant',
        content: 'Answer',
        thinkingBlocks: [{ type: 'thinking', text: 'plan', signature: 'sigT' }],
        toolCalls: [
          { id: 'c1', name: 'read_file', arguments: {}, thoughtSignature: 'sigCall' },
        ],
      },
    ]);
    const parts2 = withCallSignature[0].parts as Array<Record<string, unknown>>;
    expect(parts2[0].thoughtSignature).toBeUndefined();
    expect(parts2[1].thoughtSignature).toBe('sigCall');
  });
});

beforeEach(() => {
  invokeMock.mockReset();
});
