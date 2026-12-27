import { describe, expect, it } from 'vitest';
import {
  buildCompactionProviderMessages,
  buildCompactSummaryContent,
  looksLikeUnsupportedToolsError,
  partitionForCompaction,
} from '../lib/compaction';
import {
  buildMcpToolRegistry,
  getBuiltinToolDefinitions,
  grantKeyForTool,
} from '../lib/agentTools';
import {
  createClaudeStreamState,
  handleClaudeJsonLine,
} from '../providers/claudeCli';
import type { StreamChunk } from '../providers/types';
import type { ChatMessage } from '../types';
import type { McpToolInfo } from '../lib/mcpBridge';

function msg(id: string, content: string): ChatMessage {
  return { id, role: 'user', content, createdAt: 1 };
}

describe('compaction helpers', () => {
  it('partitions older messages from the last 4 turns and keeps summaries user-role', () => {
    const messages = Array.from({ length: 10 }, (_, i) => msg(`m${i}`, `content ${i}`));
    const { toSummarize, keepRecent } = partitionForCompaction(messages);
    expect(toSummarize).toHaveLength(6);
    expect(keepRecent).toHaveLength(4);
    expect(keepRecent[0].id).toBe('m6');

    expect(partitionForCompaction(messages.slice(0, 3)).toSummarize).toHaveLength(0);

    const providerMsgs = buildCompactionProviderMessages(toSummarize);
    expect(providerMsgs[0].role).toBe('user');
    expect(providerMsgs[0].content).toContain('content 0');
    expect(buildCompactSummaryContent('summary here')).toContain('summary here');
  });

  it('detects unsupported native tools errors without false positives', () => {
    expect(
      looksLikeUnsupportedToolsError(
        'Error: model qwen2.5-coder does not support tools',
      ),
    ).toBe(true);
    expect(looksLikeUnsupportedToolsError('Authentication failed: invalid API key')).toBe(false);
    expect(looksLikeUnsupportedToolsError('HTTP 500 Internal Server Error')).toBe(false);
  });
});

describe('tool definitions and MCP registry', () => {
  it('excludes write and shell tools in plan mode', () => {
    const planNames = getBuiltinToolDefinitions('plan').map((t) => t.name);
    expect(planNames).toEqual([
      'read_file',
      'list_files',
      'search_files',
      'update_tasks',
      'task_output',
    ]);
    const full = getBuiltinToolDefinitions('auto_edit').map((t) => t.name);
    expect(full).toContain('apply_patch');
    expect(full).toContain('write_file');
    expect(full).toContain('run_command');
  });

  it('builds collision-safe MCP tool names and lookups', () => {
    const tools: McpToolInfo[] = [
      {
        serverId: 's1',
        serverName: 'S1',
        name: 'do-thing',
        description: 'd',
        inputSchema: { type: 'object' },
      },
    ];
    const reg = buildMcpToolRegistry(tools);
    expect(reg.tools).toHaveLength(1);
    const name = reg.tools[0].name;
    expect(name.startsWith('mcp__')).toBe(true);
    expect(reg.lookup(name)).toEqual({ serverId: 's1', serverName: 'S1', toolName: 'do-thing' });
    expect(reg.lookup('missing')).toBeNull();
  });

  it('scopes session grants sensibly', () => {
    expect(grantKeyForTool('apply_patch', 'write')).toBe('workspace:write');
    expect(grantKeyForTool('run_command', 'command')).toBe('workspace:run_command');
    expect(grantKeyForTool('x', 'command', 'srv1')).toBe('mcp:srv1:x');
    expect(grantKeyForTool('x', 'read', 'srv1')).toBe('mcp:srv1:x');
    expect(grantKeyForTool('delete_file', 'command')).toBe('workspace:delete');
    expect(grantKeyForTool('write_file', 'write')).toBe('workspace:write');
  });
});

describe('Claude session_id capture', () => {
  it('emits session_id chunk once and ignores repeats on later frames', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-abc-123' }),
      state,
      (c) => chunks.push(c),
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({ type: 'result', result: 'done', session_id: 'sess-abc-123' }),
      state,
      (c) => chunks.push(c),
      () => {},
    );
    const sidChunks = chunks.filter((c) => c.type === 'session_id');
    expect(sidChunks).toHaveLength(1);
    expect(sidChunks[0].sessionId).toBe('sess-abc-123');
  });
});
