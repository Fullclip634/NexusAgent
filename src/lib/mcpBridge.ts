import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './tauriBridge';
import type { McpServerConfig } from '../types';

export type { McpServerConfig };

export interface McpToolInfo {
  serverId: string;
  serverName: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerToolsReport {
  serverId: string;
  serverName: string;
  tools: McpToolInfo[];
  error?: string | null;
}

export interface ParsedMcpToolCall {
  serverId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  rawBlock: string;
}

const TOOL_CALL_REGEX = /<mcp_tool_call\b([^>]*)>([\s\S]*?)<\/mcp_tool_call>/gi;
const ATTR_REGEX = /(\w+)="([^"]*)"/g;

export function parseMcpToolCalls(text: string): ParsedMcpToolCall[] {
  const calls: ParsedMcpToolCall[] = [];
  TOOL_CALL_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOOL_CALL_REGEX.exec(text)) !== null) {
    const attrs: Record<string, string> = {};
    ATTR_REGEX.lastIndex = 0;
    let attr: RegExpExecArray | null;
    while ((attr = ATTR_REGEX.exec(match[1])) !== null) {
      attrs[attr[1]] = attr[2];
    }
    const serverId = attrs.server?.trim();
    const toolName = attrs.tool?.trim();
    if (!serverId || !toolName) continue;
    const body = match[2].trim();
    let args: Record<string, unknown> = {};
    if (body) {
      try {
        const parsed = JSON.parse(body) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        } else {
          continue;
        }
      } catch {
        continue;
      }
    }
    calls.push({
      serverId,
      toolName,
      arguments: args,
      rawBlock: match[0],
    });
  }
  return calls;
}

/**
 * Formats MCP tool results from the MCP `content` block format into readable text.
 */
export function formatMcpToolResult(raw: unknown): {
  text: string;
  isError: boolean;
} {
  if (!raw || typeof raw !== 'object') {
    return { text: String(raw ?? ''), isError: false };
  }
  const obj = raw as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
    structuredContent?: unknown;
  };
  const parts: string[] = [];
  if (Array.isArray(obj.content)) {
    for (const block of obj.content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'image') {
        parts.push(`[Image content omitted: ${block.mimeType ?? 'image'}]`);
      } else if (block.text) {
        parts.push(block.text);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
  }
  if (parts.length === 0 && obj.structuredContent !== undefined) {
    parts.push(JSON.stringify(obj.structuredContent, null, 2));
  }
  const text = parts.join('\n') || JSON.stringify(raw, null, 2);
  // Keep tool responses bounded in conversation context.
  const clipped =
    text.length > 24_000 ? `${text.slice(0, 24_000)}\n...[truncated]` : text;
  return { text: clipped, isError: Boolean(obj.isError) };
}

export function buildMcpToolsPrompt(tools: McpToolInfo[]): string {
  if (tools.length === 0) return '';
  const summaries = tools.slice(0, 60).map((tool) => ({
    server: tool.serverId,
    serverName: tool.serverName,
    tool: tool.name,
    description: tool.description.slice(0, 300),
    inputSchema: tool.inputSchema,
  }));
  return [
    'You have access to external MCP (Model Context Protocol) tools.',
    'When you need to use an MCP tool, emit ONE OR MORE tool-call blocks in this exact format, and then STOP and wait for the tool result:',
    '<mcp_tool_call server="server_id" tool="tool_name">{"arg": "value"}</mcp_tool_call>',
    'Rules:',
    '- Use the exact `server` (server id) and `tool` names from the list below.',
    '- The tag body must be a single valid JSON object matching the tool inputSchema (or {} if no arguments).',
    '- Do not fabricate tool results. After emitting tool-call blocks, stop your message so the system can execute them and return the results.',
    'Available MCP tools (JSON):',
    JSON.stringify(summaries, null, 2),
  ].join('\n');
}

export function isMcpBridgeSupported(): boolean {
  return isTauriRuntime();
}

export async function testMcpServer(
  spec: McpServerConfig,
  workspacePath?: string | null,
): Promise<McpToolInfo[]> {
  if (!isTauriRuntime()) {
    throw new Error('MCP servers run in the Tauri desktop app (`npm run tauri dev`).');
  }
  return invoke<McpToolInfo[]>('mcp_test_server', {
    spec,
    workspacePath: workspacePath ?? null,
  });
}

export async function listMcpTools(
  servers: McpServerConfig[],
  workspacePath?: string | null,
): Promise<McpServerToolsReport[]> {
  if (!isTauriRuntime()) return [];
  return invoke<McpServerToolsReport[]>('mcp_list_tools', {
    servers,
    workspacePath: workspacePath ?? null,
  });
}

export async function callMcpTool(
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return invoke<unknown>('mcp_call_tool', {
    serverId,
    toolName,
    arguments: args,
  });
}

export async function disconnectMcpServer(serverId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('mcp_disconnect', { serverId });
}

export async function disconnectAllMcpServers(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('mcp_disconnect_all');
}
