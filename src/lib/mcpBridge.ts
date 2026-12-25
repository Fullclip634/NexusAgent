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

export function formatMcpToolResult(raw: unknown): {
  text: string;
  isError: boolean;
  images?: Array<{ data: string; mimeType: string }>;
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
  const images: Array<{ data: string; mimeType: string }> = [];
  if (Array.isArray(obj.content)) {
    for (const block of obj.content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'image' && typeof block.data === 'string' && block.data) {
        images.push({ data: block.data, mimeType: block.mimeType || 'image/png' });
        parts.push(`[Image returned: ${block.mimeType ?? 'image/png'}]`);
      } else if (block.type === 'image') {
        parts.push(`[Image block missing data: ${block.mimeType ?? 'image'}]`);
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
  const clipped =
    text.length > 24_000 ? `${text.slice(0, 24_000)}\n...[truncated]` : text;
  return {
    text: clipped,
    isError: Boolean(obj.isError),
    ...(images.length > 0 ? { images } : {}),
  };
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
  workspacePath?: string | null,
): Promise<unknown> {
  return invoke<unknown>('mcp_call_tool', {
    serverId,
    toolName,
    arguments: args,
    workspacePath: workspacePath ?? null,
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
