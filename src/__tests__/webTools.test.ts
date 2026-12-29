import { describe, expect, it } from 'vitest';
import { getBuiltinToolDefinitions } from '../lib/agentTools';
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
