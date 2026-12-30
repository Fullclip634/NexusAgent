import { describe, expect, it } from 'vitest';
import {
  executeAgentTool,
  filterBuiltinToolsForRuntime,
  filterBuiltinToolsForWorkspace,
  getBuiltinToolDefinitions,
} from '../lib/agentTools';
import { getToolRisk, summarizeToolApproval } from '../lib/permissions';

describe('built-in web tools for API providers', () => {
  it('registers web_search and web_fetch outside Plan mode', () => {
    const autoEdit = getBuiltinToolDefinitions('auto_edit').map((tool) => tool.name);
    expect(autoEdit).toContain('web_search');
    expect(autoEdit).toContain('web_fetch');
    expect(getBuiltinToolDefinitions('full_auto').map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['web_search', 'web_fetch']),
    );
    // Plan mode stays read-only workspace analysis: no network tools.
    const plan = getBuiltinToolDefinitions('plan').map((tool) => tool.name);
    expect(plan).not.toContain('web_search');
    expect(plan).not.toContain('web_fetch');
  });

  it('does not advertise desktop-only web tools when running in browser preview', () => {
    const definitions = getBuiltinToolDefinitions('ask');
    const browser = filterBuiltinToolsForRuntime(definitions, false).map((tool) => tool.name);
    expect(browser).not.toContain('web_search');
    expect(browser).not.toContain('web_fetch');
    expect(browser).toContain('read_file');
    expect(browser).toContain('update_tasks');
    const desktop = filterBuiltinToolsForRuntime(definitions, true).map((tool) => tool.name);
    expect(desktop).toEqual(expect.arrayContaining(['web_search', 'web_fetch']));
  });

  it('declares query/url parameters for the model', () => {
    const tools = getBuiltinToolDefinitions('ask');
    const search = tools.find((tool) => tool.name === 'web_search');
    const fetch = tools.find((tool) => tool.name === 'web_fetch');
    expect(search?.parameters).toMatchObject({
      required: ['query'],
      properties: { query: { type: 'string' }, limit: { type: 'number' } },
    });
    expect(fetch?.parameters).toMatchObject({
      required: ['url'],
      properties: { url: { type: 'string' }, max_chars: { type: 'number' } },
    });
  });

  it('gates the web tools like run_command in the approval flow', () => {
    expect(getToolRisk('web_search', { query: 'x' }, false)).toBe('command');
    expect(getToolRisk('web_fetch', { url: 'https://example.com' }, false)).toBe('command');
    expect(summarizeToolApproval('web_search', { query: 'rust release' })).toEqual({
      title: 'Search the web',
      detail: 'rust release',
    });
    expect(summarizeToolApproval('web_fetch', { url: 'https://example.com/a' })).toEqual({
      title: 'Read web page',
      detail: 'https://example.com/a',
    });
  });
});

describe('workspace-independent tools and browser-preview guards', () => {
  it('keeps only web tools + task checklist when no workspace folder is open', () => {
    const all = getBuiltinToolDefinitions('auto_edit');
    expect(filterBuiltinToolsForWorkspace(all, true)).toBe(all);
    const noWorkspace = filterBuiltinToolsForWorkspace(all, false)
      .map((tool) => tool.name)
      .sort();
    expect(noWorkspace).toEqual(['update_tasks', 'web_fetch', 'web_search']);
    // Plan mode stays read-only: no web tools even without a workspace.
    expect(
      filterBuiltinToolsForWorkspace(getBuiltinToolDefinitions('plan'), false).map(
        (tool) => tool.name,
      ),
    ).toEqual(['update_tasks']);
  });

  it('returns a friendly message for web tools in browser preview instead of a raw invoke error', async () => {
    expect('__TAURI_INTERNALS__' in globalThis).toBe(false);
    const ctx = {
      workspacePath: null,
      permissionMode: 'auto_edit' as const,
      sessionGrants: new Set<string>(),
      requestApproval: async () => 'deny' as const,
    };
    const search = await executeAgentTool('web_search', { query: 'rust' }, ctx);
    expect(search.isError).toBe(true);
    expect(search.content).toMatch(/desktop app/i);
    const fetch = await executeAgentTool('web_fetch', { url: 'https://example.com' }, ctx);
    expect(fetch.isError).toBe(true);
    expect(fetch.content).toMatch(/desktop app/i);
  });
});
