import { describe, expect, it, vi } from 'vitest';
import { formatMcpToolResult, type McpToolInfo } from '../lib/mcpBridge';
import { buildMcpToolRegistry, executeAgentTool } from '../lib/agentTools';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Resource: class Resource {},
  convertFileSrc: (p: string) => p,
}));

const sampleTools: McpToolInfo[] = [
  {
    serverId: 'mcp-1',
    serverName: 'Memory',
    name: 'create-entities',
    description: 'Create entities',
    inputSchema: { type: 'object', properties: { entities: { type: 'array' } } },
    readOnlyHint: true,
  },
  {
    serverId: 'mcp-1',
    serverName: 'Memory',
    name: 'create_entities',
    description: 'Collision candidate',
    inputSchema: { type: 'object' },
  },
];

describe('native MCP registry and tool bridge', () => {
  it('formats MCP text, structured, and image content blocks', () => {
    expect(
      formatMcpToolResult({
        content: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'world' }],
      }),
    ).toEqual({ text: 'hello\nworld', isError: false });

    expect(
      formatMcpToolResult({ isError: true, content: [{ type: 'text', text: 'boom' }] }),
    ).toEqual({ text: 'boom', isError: true });

    const withImg = formatMcpToolResult({
      content: [
        { type: 'text', text: 'shot taken' },
        { type: 'image', data: 'BASE64', mimeType: 'image/png' },
      ],
    });
    expect(withImg.images).toEqual([{ data: 'BASE64', mimeType: 'image/png' }]);
    expect(withImg.text).toContain('[Image returned: image/png]');

    const big = formatMcpToolResult({
      content: [{ type: 'text', text: 'a'.repeat(30_000) }],
    });
    expect(big.text.endsWith('...[truncated]')).toBe(true);
  });

  it('builds collision-free native tool names and maps them back to server tools', () => {
    const reg = buildMcpToolRegistry(sampleTools);
    expect(reg.tools).toHaveLength(2);
    const names = reg.tools.map((t) => t.name);
    expect(new Set(names).size).toBe(2);
    expect(reg.lookup(names[0])).toEqual({
      serverId: 'mcp-1',
      serverName: 'Memory',
      toolName: 'create-entities',
      readOnlyHint: true,
    });
    expect(reg.lookup(names[1])).toEqual({
      serverId: 'mcp-1',
      serverName: 'Memory',
      toolName: 'create_entities',
    });
    expect(reg.lookup('missing')).toBeNull();
  });

  it('denies Plan mode MCP calls even when the server marks a tool read-only', async () => {
    invokeMock.mockReset();
    const reg = buildMcpToolRegistry(sampleTools);
    const toolName = reg.tools[0].name;
    const out = await executeAgentTool(
      toolName,
      { entities: [] },
      {
        workspacePath: '/repo',
        permissionMode: 'plan',
        sessionGrants: new Set<string>(),
        requestApproval: async () => 'allow',
        lookupMcpTool: reg.lookup,
      },
    );
    expect(out.isError).toBe(true);
    expect(out.content).toContain('Plan mode');
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('executes allowed MCP tool calls and returns image blocks', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValueOnce({
      content: [{ type: 'image', data: 'IMG', mimeType: 'image/png' }],
    });
    const reg = buildMcpToolRegistry(sampleTools);
    const toolName = reg.tools[1].name;
    const out = await executeAgentTool(
      toolName,
      {},
      {
        workspacePath: '/repo',
        permissionMode: 'full_auto',
        sessionGrants: new Set<string>(),
        requestApproval: async () => 'allow',
        lookupMcpTool: reg.lookup,
      },
    );
    expect(invokeMock).toHaveBeenCalledWith('mcp_call_tool', {
      serverId: 'mcp-1',
      toolName: 'create_entities',
      arguments: {},
      workspacePath: '/repo',
    });
    expect(out.isError).toBe(false);
    expect(out.images).toEqual([{ data: 'IMG', mimeType: 'image/png' }]);
  });
});
