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
  /** MCP tool annotation `annotations.readOnlyHint`; only honored when explicitly `true`. */
  readOnlyHint?: boolean;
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
        const rawData = block.data.replace(/^data:[^;]+;base64,/i, '');
        const mime = block.mimeType || 'image/png';
        const perImageMax = 2_500_000; // ~1.8 MB binary
        const totalMax = 6_000_000;
        const usedTotal = images.reduce((acc, im) => acc + im.data.length, 0);
        if (rawData.length > perImageMax || images.length >= 4 || usedTotal + rawData.length > totalMax) {
          parts.push(
            `[Image omitted from model context: exceeded size/count limit (${mime}, ${rawData.length} base64 chars)]`,
          );
        } else {
          images.push({ data: rawData, mimeType: mime });
          parts.push(`[Image returned: ${mime}]`);
        }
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
