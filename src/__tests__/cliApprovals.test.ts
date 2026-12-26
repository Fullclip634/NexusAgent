import { describe, expect, it } from 'vitest';
import {
  buildCliApprovalRequest,
  isCliApprovalEvent,
  summarizeCliToolApproval,
  type CliApprovalEvent,
} from '../lib/cliApprovals';

describe('summarizeCliToolApproval', () => {
  it('describes Bash commands with their description', () => {
    const summary = summarizeCliToolApproval('Bash', {
      command: 'rm -rf build',
      description: 'Clean build output',
    });
    expect(summary.title).toBe('Run shell command');
    expect(summary.actionLabel).toBe('Run a shell command');
    expect(summary.detail).toBe('rm -rf build\n\n# Clean build output');
  });

  it('shows Write content and relativizes workspace paths', () => {
    const summary = summarizeCliToolApproval(
      'Write',
      { file_path: '/work/project/src/app.ts', content: 'export const x = 1;\n' },
      '/work/project',
    );
    expect(summary.title).toBe('Write file');
    expect(summary.filesSummary).toEqual(['write src/app.ts (20 chars)']);
    expect(summary.detail).toBe('export const x = 1;\n');
  });

  it('renders Edit old/new lines as a compact diff', () => {
    const summary = summarizeCliToolApproval(
      'Edit',
      {
        file_path: 'C:\\repo\\src\\main.rs',
        old_string: 'let a = 1;',
        new_string: 'let a = 2;',
      },
      'C:\\repo',
    );
    expect(summary.title).toBe('Edit file');
    expect(summary.filesSummary).toEqual(['edit src/main.rs']);
    expect(summary.detail).toBe('- let a = 1;\n+ let a = 2;');
  });

  it('summarizes MultiEdit with a change count', () => {
    const summary = summarizeCliToolApproval('MultiEdit', {
      file_path: 'src/lib.ts',
      edits: [
        { old_string: 'a', new_string: 'b' },
        { old_string: 'c', new_string: 'd' },
      ],
    });
    expect(summary.title).toBe('Edit file (multiple changes)');
    expect(summary.filesSummary).toEqual(['edit src/lib.ts (2 changes)']);
    expect(summary.detail).toContain('--- change 1 ---');
    expect(summary.detail).toContain('--- change 2 ---');
  });

  it('labels MCP tools by their tool segment', () => {
    const summary = summarizeCliToolApproval('mcp__linear__create_issue', {
      title: 'Bug',
    });
    expect(summary.title).toBe('Run MCP tool create_issue');
    expect(summary.actionLabel).toBe('Run an MCP tool');
    expect(summary.detail).toContain('"title": "Bug"');
  });

  it('falls back to a generic summary for unknown tools and clips huge input', () => {
    const summary = summarizeCliToolApproval('MysteryTool', {
      blob: 'x'.repeat(5000),
    });
    expect(summary.title).toBe('Run MysteryTool');
    expect(summary.actionLabel).toBe('Call a tool');
    expect(summary.detail.length).toBeLessThan(4100);
    expect(summary.detail).toContain('…[truncated]');
  });
});

describe('buildCliApprovalRequest', () => {
  it('maps a bridge event to an ApprovalRequest with a session grant label', () => {
    const event: CliApprovalEvent = {
      sessionId: 'cli-1',
      requestId: 'req-1',
      toolName: 'Bash',
      input: { command: 'npm test' },
      toolUseId: 'toolu_1',
    };
    const request = buildCliApprovalRequest(event, null);
    expect(request.toolName).toBe('Bash');
    expect(request.title).toBe('Run shell command');
    expect(request.detail).toBe('npm test');
    expect(request.grantScopeLabel).toBe('all "Bash" calls this session');
    expect(request.actionLabel).toBe('Run a shell command');
  });
});

describe('isCliApprovalEvent', () => {
  it('accepts bridge payloads and rejects malformed ones', () => {
    expect(
      isCliApprovalEvent({
        sessionId: 's',
        requestId: 'r',
        toolName: 'Write',
        input: {},
      }),
    ).toBe(true);
    expect(isCliApprovalEvent(null)).toBe(false);
    expect(isCliApprovalEvent({ sessionId: 's', toolName: 'Write' })).toBe(false);
    expect(isCliApprovalEvent('cli-approval-request')).toBe(false);
  });
});
