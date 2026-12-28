import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { McpBadge, McpIcon, resolveMcpIcon } from '../components/McpIcon';

describe('MCP icon resolution', () => {
  it('matches well-known server names regardless of casing, prefixes, or suffixes', () => {
    expect(resolveMcpIcon('github')).toBe('github');
    expect(resolveMcpIcon('GitHub MCP')).toBe('github');
    expect(resolveMcpIcon('gh-mcp')).toBe('github');
    expect(resolveMcpIcon('@modelcontextprotocol/server-github')).toBe('github');
    expect(resolveMcpIcon('github-mcp-server')).toBe('github');
    expect(resolveMcpIcon('gitlab')).toBe('gitlab');
    expect(resolveMcpIcon('git')).toBe('git');
    expect(resolveMcpIcon('Filesystem')).toBe('filesystem');
    expect(resolveMcpIcon('@modelcontextprotocol/server-filesystem')).toBe('filesystem');
    expect(resolveMcpIcon('playwright')).toBe('playwright');
    expect(resolveMcpIcon('Playwright MCP')).toBe('playwright');
    expect(resolveMcpIcon('postgres')).toBe('postgresql');
    expect(resolveMcpIcon('PostgreSQL')).toBe('postgresql');
    expect(resolveMcpIcon('k8s')).toBe('kubernetes');
    expect(resolveMcpIcon('sequential-thinking')).toBe('sequential');
    expect(resolveMcpIcon('brave-search')).toBe('brave');
    expect(resolveMcpIcon('slack')).toBe('slack');
    expect(resolveMcpIcon('google-drive')).toBe('googledrive');
    expect(resolveMcpIcon('gcal')).toBe('googlecalendar');
    expect(resolveMcpIcon('aws-kb-retrieval')).toBe('aws');
    expect(resolveMcpIcon('time')).toBe('time');
  });

  it('falls back to the command, args, or URL when the name is generic', () => {
    expect(
      resolveMcpIcon({
        name: 'tools',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-slack'],
      }),
    ).toBe('slack');
    expect(resolveMcpIcon({ name: 'docs', url: 'https://mcp.notion.com/mcp' })).toBe('notion');
    expect(resolveMcpIcon({ name: 'browser', args: ['@playwright/mcp@latest'] })).toBe(
      'playwright',
    );
  });

  it('prefers the configured name over command hints', () => {
    expect(
      resolveMcpIcon({
        name: 'filesystem',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
      }),
    ).toBe('filesystem');
  });

  it('falls back to a generic plug for unknown servers', () => {
    expect(resolveMcpIcon('my-internal-tools')).toBe('mcp');
    expect(resolveMcpIcon('')).toBe('mcp');
    expect(resolveMcpIcon(null)).toBe('mcp');
    expect(resolveMcpIcon(undefined)).toBe('mcp');
  });
});

describe('MCP icon rendering', () => {
  it('renders a brand path for matched servers and the generic plug otherwise', () => {
    const github = renderToStaticMarkup(<McpIcon server="github" title="GitHub" />);
    expect(github).toContain('viewBox="0 0 24 24"');
    expect(github).toContain('aria-label="GitHub"');
    expect(github).toContain('role="img"');
    // GitHub's ink is near-black, so the mark follows the theme instead.
    expect(github).toContain('fill="currentColor"');

    const postgres = renderToStaticMarkup(<McpIcon server="postgres" />);
    expect(postgres).toContain('fill="#4169E1"');
    expect(postgres).toContain('aria-hidden="true"');

    const unknown = renderToStaticMarkup(<McpIcon server="my-tools" />);
    expect(unknown).toContain('lucide-plug');
  });

  it('renders a neutral tile around the glyph for the badge', () => {
    const html = renderToStaticMarkup(
      <McpBadge server={{ name: 'postgres' }} size={26} title="PostgreSQL" />,
    );
    expect(html).toContain('width:26px');
    expect(html).toContain('title="PostgreSQL"');
    expect(html).toContain('width="16"');
    expect(html).toContain('fill="#4169E1"');
  });
});
