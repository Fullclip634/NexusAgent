import { describe, expect, it } from 'vitest';
import {
  buildMcpToolsPrompt,
  formatMcpToolResult,
  parseMcpToolCalls,
  type McpToolInfo,
} from '../lib/mcpBridge';

const sampleTools: McpToolInfo[] = [
  {
    serverId: 'mcp-1',
    serverName: 'Memory',
    name: 'create_entities',
    description: 'Create new entities in the knowledge graph',
    inputSchema: {
      type: 'object',
      properties: {
        entities: { type: 'array' },
      },
      required: ['entities'],
    },
  },
];

describe('MCP tool bridge helpers', () => {
  it('parses single and multiple well-formed mcp_tool_call blocks', () => {
    const text = [
      'Let me look that up.',
      '<mcp_tool_call server="mcp-1" tool="create_entities">{"entities": [{"name": "Ada"}]}</mcp_tool_call>',
      '<mcp_tool_call server="s2" tool="ping">{}</mcp_tool_call>',
    ].join('\n');

    const calls = parseMcpToolCalls(text);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      serverId: 'mcp-1',
      toolName: 'create_entities',
      arguments: { entities: [{ name: 'Ada' }] },
    });
    expect(calls[1]).toMatchObject({
      serverId: 's2',
      toolName: 'ping',
      arguments: {},
    });
  });

  it('ignores malformed JSON, arrays, missing attributes, and empty bodies with non-JSON', () => {
    const bad = [
      '<mcp_tool_call server="mcp-1" tool="x">{not json}</mcp_tool_call>',
      '<mcp_tool_call server="mcp-1" tool="x">[1,2,3]</mcp_tool_call>',
      '<mcp_tool_call tool="x">{"a":1}</mcp_tool_call>',
      '<mcp_tool_call server="mcp-1" tool="x"></mcp_tool_call>',
      '<mcp_tool_call server="mcp-1" tool="x">   </mcp_tool_call>',
    ].join('\n');

    const calls = parseMcpToolCalls(bad);
    // Only the two empty-body calls are valid (empty object arguments).
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => Object.keys(c.arguments).length === 0)).toBe(true);
  });

  it('formats MCP content blocks and structured content cleanly with size cap', () => {
    expect(
      formatMcpToolResult({
        content: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'world' }],
      }),
    ).toEqual({ text: 'hello\nworld', isError: false });

    expect(
      formatMcpToolResult({ isError: true, content: [{ type: 'text', text: 'boom' }] }),
    ).toEqual({ text: 'boom', isError: true });

    const big = formatMcpToolResult({
      content: [{ type: 'text', text: 'a'.repeat(30_000) }],
    });
    expect(big.text.length).toBeLessThan(25_000);
    expect(big.text.endsWith('...[truncated]')).toBe(true);
  });

  it('builds a prompt with exact server and tool identifiers and schemas', () => {
    const prompt = buildMcpToolsPrompt(sampleTools);
    expect(prompt).toContain('mcp_tool_call');
    expect(prompt).toContain('mcp-1');
    expect(prompt).toContain('create_entities');
    expect(prompt).toContain('entities');
    expect(buildMcpToolsPrompt([])).toBe('');
  });
});
