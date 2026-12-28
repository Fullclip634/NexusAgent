import type { McpServerConfig } from '../types';

export interface BrowserMcpPreset {
  key: string;
  name: string;
  /** Package name matched inside existing server args to detect duplicates. */
  packageName: string;
  description: string;
  command: string;
  args: string[];
}

/**
 * One-click stdio MCP servers that give the assistant browser control. Both
 * are open source and run locally through `npx`; nothing here requires an
 * account or an API key. The MCP client starts them with the active thread's
 * workspace as the working directory.
 */
export const BROWSER_MCP_PRESETS: BrowserMcpPreset[] = [
  {
    key: 'playwright',
    name: 'Playwright Browser',
    packageName: '@playwright/mcp',
    description:
      'Navigate, click, type, take screenshots, and read console logs in Chromium.',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
  },
  {
    key: 'chrome-devtools',
    name: 'Chrome DevTools',
    packageName: 'chrome-devtools-mcp',
    description:
      'Control Chrome through DevTools: inspect network requests, console output, and performance.',
    command: 'npx',
    args: ['-y', 'chrome-devtools-mcp@latest'],
  },
];

export function isBrowserMcpPresetInstalled(
  servers: McpServerConfig[],
  preset: BrowserMcpPreset,
): boolean {
  return servers.some((server) => {
    if (server.transport === 'http' || server.transport === 'sse') return false;
    if (server.command.trim() !== preset.command) return false;
    return server.args.some(
      (arg) => arg === preset.packageName || arg.startsWith(`${preset.packageName}@`),
    );
  });
}

export function buildBrowserMcpPresetServer(
  preset: BrowserMcpPreset,
  id: string,
): McpServerConfig {
  return {
    id,
    name: preset.name,
    transport: 'stdio',
    command: preset.command,
    args: [...preset.args],
    enabled: true,
  };
}
