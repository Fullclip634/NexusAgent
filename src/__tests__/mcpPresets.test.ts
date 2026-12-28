import { describe, expect, it } from 'vitest';
import {
  BROWSER_MCP_PRESETS,
  buildBrowserMcpPresetServer,
  isBrowserMcpPresetInstalled,
} from '../lib/mcpPresets';
import type { McpServerConfig } from '../types';

describe('browser MCP presets', () => {
  it('ships Playwright and Chrome DevTools stdio presets that run through npx', () => {
    expect(BROWSER_MCP_PRESETS.map((preset) => preset.key)).toEqual([
      'playwright',
      'chrome-devtools',
    ]);
    for (const preset of BROWSER_MCP_PRESETS) {
      expect(preset.command).toBe('npx');
      expect(preset.args[0]).toBe('-y');
      expect(preset.args.join(' ')).toContain(preset.packageName);
    }
  });

  it('builds an enabled stdio server with no secrets or remote URL', () => {
    const preset = BROWSER_MCP_PRESETS[0];
    const server = buildBrowserMcpPresetServer(preset, 'mcp-1');
    expect(server).toEqual({
      id: 'mcp-1',
      name: 'Playwright Browser',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@playwright/mcp@latest'],
      enabled: true,
    });
    expect(server.url).toBeUndefined();
    expect(server.env).toBeUndefined();
    expect(server.headers).toBeUndefined();
  });

  it('detects an installed preset regardless of the pinned version or leading args', () => {
    const preset = BROWSER_MCP_PRESETS[0];
    const installed: McpServerConfig[] = [
      {
        id: 'existing',
        name: 'My browser',
        transport: 'stdio',
        command: 'npx',
        args: ['--yes', '@playwright/mcp@0.0.40'],
        enabled: true,
      },
    ];
    expect(isBrowserMcpPresetInstalled(installed, preset)).toBe(true);

    const differentPackage: McpServerConfig[] = [
      {
        id: 'other',
        name: 'Filesystem',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
        enabled: true,
      },
    ];
    expect(isBrowserMcpPresetInstalled(differentPackage, preset)).toBe(false);
  });

  it('ignores remote transports that merely mention the package in their name', () => {
    const preset = BROWSER_MCP_PRESETS[0];
    const remote: McpServerConfig[] = [
      {
        id: 'remote',
        name: '@playwright/mcp',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://example.com/mcp',
        enabled: true,
      },
    ];
    expect(isBrowserMcpPresetInstalled(remote, preset)).toBe(false);
  });
});
