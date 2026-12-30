import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { parsePatchInput } from '../lib/agentPatch';
import { executeAgentTool, type AgentToolContext, type ApprovalRequest } from '../lib/agentTools';
import { firstMeaningfulLine, friendlyErrorMessage, isRateLimitError } from '../lib/errors';

function baseCtx(
  requestApproval: (req: ApprovalRequest) => Promise<'allow' | 'always' | 'deny'>,
): AgentToolContext {
  return {
    workspacePath: '/ws',
    permissionMode: 'ask',
    sessionGrants: new Set(),
    requestApproval,
  };
}

describe('write_file approval shows the diff', () => {
  beforeEach(() => memFiles.clear());

  it('includes old/new content, overwrite badge, and stats in the approval request', async () => {
    memFiles.set('src/a.ts', 'const a = 1;\nconst b = 2;\n');
    let captured: ApprovalRequest | null = null;
    const result = await executeAgentTool(
      'write_file',
      { path: 'src/a.ts', content: 'const a = 1;\nconst b = 3;\n' },
      baseCtx(async (req) => {
        captured = req;
        return 'allow';
      }),
    );

    expect(result.isError).toBeFalsy();
    expect(captured).not.toBeNull();
    expect(captured!.title).toContain('Overwrite src/a.ts');
    expect(captured!.diffPreview).toEqual({
      path: 'src/a.ts',
      original: 'const a = 1;\nconst b = 2;\n',
      proposed: 'const a = 1;\nconst b = 3;\n',
      isNew: false,
    });
    expect(captured!.filesSummary?.[0]).toMatch(/Overwrite existing file/);
  });

  it('marks a brand-new file as New', async () => {
    let captured: ApprovalRequest | null = null;
    const result = await executeAgentTool(
      'write_file',
      { path: 'src/new.ts', content: 'export const x = 1;\n' },
      baseCtx(async (req) => {
        captured = req;
        return 'allow';
      }),
    );
    expect(result.isError).toBeFalsy();
    expect(captured!.title).toContain('Create new file src/new.ts');
    expect(captured!.diffPreview?.isNew).toBe(true);
    expect(captured!.diffPreview?.original).toBe('');
  });
});

describe('malformed patch lines fail loudly', () => {
  beforeEach(() => memFiles.clear());

  it('rejects an unprefixed code line inside a hunk with its line number', () => {
    const patch = [
      '--- a/src/index.js',
      '+++ b/src/index.js',
      '@@ -1,1 +1,2 @@',
      ' line1',
      '+',
      '// auto-edit test',
    ].join('\n');

    expect(() => parsePatchInput(patch)).toThrow(/Patch line 6 is missing a \+?\/?- prefix/);
  });

  it('returns a retryable tool error and writes nothing for a malformed patch', async () => {
    memFiles.set('src/index.js', 'line1\n');
    const patch = [
      '--- a/src/index.js',
      '+++ b/src/index.js',
      '@@ -1,1 +1,2 @@',
      ' line1',
      '+',
      '// auto-edit test',
    ].join('\n');
    const result = await executeAgentTool(
      'apply_patch',
      { patch },
      baseCtx(async () => 'allow'),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain('missing a +/- prefix');
    expect(memFiles.get('src/index.js')).toBe('line1\n');
  });

  it('still accepts explanatory prose after a completed patch body', () => {
    const files = parsePatchInput(
      [
        '--- a/f.txt',
        '+++ b/f.txt',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
        'Done. Updated the file.',
      ].join('\n'),
    );
    expect(files).toHaveLength(1);
    expect(files[0].hunks[0].lines.map((l) => l.type)).toEqual(['-', '+']);
  });
});

describe('local/git errors stay actionable', () => {
  it('maps the missing git identity error to the exact fix', () => {
    const raw =
      'Author identity unknown\n\n*** Please tell me who you are.\n\nRun\n\n  git config --global user.email "you@example.com"\n  git config --global user.name "Your Name"';
    const msg = friendlyErrorMessage(raw);
    expect(msg).toMatch(/Git name and email/i);
    expect(msg).toContain('git config --global user.name');
  });

  it('passes through the first meaningful stderr line instead of a generic fallback', () => {
    const raw = [
      'fatal: unable to access repository: The requested URL returned error: 500',
      'additional details '.repeat(30),
    ].join('\n');
    expect(firstMeaningfulLine(raw)).toContain('fatal: unable to access repository');
    const msg = friendlyErrorMessage(raw);
    expect(msg).toContain('fatal: unable to access repository');
    expect(msg).not.toMatch(/could not be completed/i);
  });

  it('maps common git failures and keeps rate-limit model details', () => {
    expect(friendlyErrorMessage('fatal: not a git repository (or any of the parent directories)')).toMatch(
      /not a Git repository/i,
    );
    expect(friendlyErrorMessage('error: failed to push some refs; updates were rejected')).toMatch(
      /rejected the push/i,
    );

    const rate = friendlyErrorMessage(
      'HTTP 429: z-ai/glm-5.3:free is temporarily rate-limited upstream. Please retry or route to another provider.',
    );
    expect(rate).toMatch(/rate-limiting/i);
    expect(rate).toContain('z-ai/glm-5.3:free');
    expect(rate).toMatch(/switch to another model or provider/i);
    expect(rate).not.toMatch(/free model/i);
    const quota = friendlyErrorMessage('HTTP 403: {"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}');
    expect(quota).toMatch(/rate-limiting|quota/i);
    expect(quota).not.toMatch(/denied access/i);
    expect(isRateLimitError('HTTP 429: too many requests')).toBe(true);
    expect(isRateLimitError('HTTP 401: unauthorized')).toBe(false);
  });
});

describe('offline and unreachable provider errors', () => {
  const unreachable = /Could not reach the provider/i;

  it('maps the desktop bridge DNS / timeout / send failures to "could not reach the provider"', () => {
    // Shapes produced by describe_request_error() in src-tauri/src/http_fetch.rs.
    for (const raw of [
      'HTTP request failed: error sending request for url (https://api.deepseek.com/chat/completions) — error trying to connect: dns error: failed to lookup address information: Temporary failure in name resolution',
      'HTTP request failed: error sending request for url (https://api.openai.com/v1/chat/completions) — error trying to connect: dns error: failed to lookup address information: Name or service not known',
      'HTTP request failed: error sending request for url (https://api.deepseek.com/chat/completions): operation timed out',
      'error sending request for url (https://api.openai.com/v1/chat/completions)',
      'HTTP request failed: error sending request for url (https://x.test/v1/chat) — error trying to connect: tcp connect error: Network is unreachable (os error 101)',
    ]) {
      const msg = friendlyErrorMessage(raw);
      expect(msg, raw).toMatch(unreachable);
      expect(msg, raw).not.toMatch(/could not be completed/i);
    }
  });

  it('still maps browser fetch failures and connection resets', () => {
    expect(friendlyErrorMessage('TypeError: Failed to fetch')).toMatch(unreachable);
    expect(friendlyErrorMessage('TypeError: fetch failed')).toMatch(unreachable);
    expect(
      friendlyErrorMessage(
        'HTTP request failed: error sending request for url (https://api.deepseek.com/chat/completions) — error trying to connect: tcp connect error: Connection refused (os error 111)',
      ),
    ).toMatch(unreachable);
  });

  it('leaves local CLI and shell run timeouts alone instead of blaming the provider', () => {
    const cliTimeout =
      '`claude` timed out after 5m and was stopped. Increase or disable the run timeout in Settings → Local AI apps.';
    expect(friendlyErrorMessage(cliTimeout)).toBe(cliTimeout);
    expect(friendlyErrorMessage('Command exited with code 124 (timed out)')).toBe(
      'Command exited with code 124 (timed out)',
    );
    expect(friendlyErrorMessage('HTTP 504: Gateway Timeout')).toMatch(
      /temporarily unavailable/i,
    );
  });
});
