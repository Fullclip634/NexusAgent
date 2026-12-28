import { Brain, Clock, Folder, Globe, ListOrdered, Plug } from 'lucide-react';
import { MCP_BRAND_MARKS, type McpBrandKey } from './icons/mcpBrandPaths';

/**
 * Icons for MCP servers. MCP servers are user-defined, so there is no fixed
 * provider catalog to look up; instead the configured name (and, when the name
 * is generic, the command/args/URL) is matched against well-known servers and
 * brands. Unrecognized servers fall back to a generic plug.
 */
export type McpIconKey =
  | McpBrandKey
  | 'filesystem'
  | 'fetch'
  | 'memory'
  | 'sequential'
  | 'time'
  | 'mcp';

export interface McpIconSource {
  name?: string | null;
  command?: string | null;
  args?: readonly string[] | null;
  url?: string | null;
}

/**
 * Normalized names contain only `[a-z0-9-]`, so `(^|-)` / `($|-)` act as word
 * boundaries for names like `github`, `GitHub MCP`, or
 * `@modelcontextprotocol/server-github`.
 */
const MCP_NAME_RULES: Array<[RegExp, McpIconKey]> = [
  [/(^|-)gitlab($|-)/, 'gitlab'],
  [/(^|-)github($|-)|(^|-)gh($|-)/, 'github'],
  [/(^|-)git($|-)/, 'git'],
  [/(^|-)playwright($|-)/, 'playwright'],
  [/(^|-)puppeteer($|-)/, 'puppeteer'],
  [/(^|-)brave($|-)/, 'brave'],
  [/(^|-)sentry($|-)/, 'sentry'],
  [/(^|-)notion($|-)/, 'notion'],
  [/(^|-)slack($|-)/, 'slack'],
  [/(^|-)postgres(ql)?($|-)|(^|-)pg($|-)/, 'postgresql'],
  [/(^|-)sqlite($|-)/, 'sqlite'],
  [/(^|-)redis($|-)/, 'redis'],
  [/(^|-)mongo(db)?($|-)/, 'mongodb'],
  [/(^|-)docker($|-)/, 'docker'],
  [/(^|-)kubernetes($|-)|(^|-)k8s($|-)/, 'kubernetes'],
  [/(^|-)linear($|-)/, 'linear'],
  [/(^|-)stripe($|-)/, 'stripe'],
  [/(^|-)figma($|-)/, 'figma'],
  [/(^|-)supabase($|-)/, 'supabase'],
  [/(^|-)cloudflare($|-)/, 'cloudflare'],
  [/(^|-)google-?drive($|-)|(^|-)gdrive($|-)/, 'googledrive'],
  [/(^|-)google-?calendar($|-)|(^|-)gcal($|-)|(^|-)calendar($|-)/, 'googlecalendar'],
  [/(^|-)gmail($|-)|(^|-)google-?mail($|-)/, 'gmail'],
  [/(^|-)jira($|-)/, 'jira'],
  [/(^|-)atlassian($|-)/, 'atlassian'],
  [/(^|-)confluence($|-)/, 'confluence'],
  [/(^|-)discord($|-)/, 'discord'],
  [/(^|-)telegram($|-)/, 'telegram'],
  [/(^|-)grafana($|-)/, 'grafana'],
  [/(^|-)datadog($|-)/, 'datadog'],
  [/(^|-)npm($|-)/, 'npm'],
  [/(^|-)obsidian($|-)/, 'obsidian'],
  [/(^|-)vercel($|-)/, 'vercel'],
  [/(^|-)netlify($|-)/, 'netlify'],
  [/(^|-)perplexity($|-)/, 'perplexity'],
  [/(^|-)neon($|-)/, 'neon'],
  [/(^|-)asana($|-)/, 'asana'],
  [/(^|-)trello($|-)/, 'trello'],
  [/(^|-)airtable($|-)/, 'airtable'],
  [/(^|-)hubspot($|-)/, 'hubspot'],
  [/(^|-)shopify($|-)/, 'shopify'],
  [/(^|-)todoist($|-)/, 'todoist'],
  [/(^|-)youtube($|-)/, 'youtube'],
  [/(^|-)spotify($|-)/, 'spotify'],
  [/(^|-)aws($|-)|(^|-)amazon($|-)/, 'aws'],
  [/(^|-)azure($|-)/, 'azure'],
  [/(^|-)google-?cloud($|-)|(^|-)gcloud($|-)/, 'googlecloud'],
  [/(^|-)files?($|-)|(^|-)filesystem($|-)|(^|-)fs($|-)/, 'filesystem'],
  [/(^|-)fetch($|-)/, 'fetch'],
  [/(^|-)memory($|-)/, 'memory'],
  [/(^|-)sequential($|-)/, 'sequential'],
  [/(^|-)time($|-)|(^|-)timezone($|-)/, 'time'],
];

const GENERIC_ICONS = {
  filesystem: Folder,
  fetch: Globe,
  memory: Brain,
  sequential: ListOrdered,
  time: Clock,
  mcp: Plug,
} as const;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function matchHint(text: string): McpIconKey | undefined {
  const normalized = normalize(text);
  if (!normalized) return undefined;
  for (const [pattern, icon] of MCP_NAME_RULES) {
    if (pattern.test(normalized)) return icon;
  }
  return undefined;
}

/**
 * Resolves the icon for an MCP server from its configured name, then from its
 * command/args/URL when the name itself is generic (e.g. `tools` running
 * `npx -y @modelcontextprotocol/server-github`).
 */
export function resolveMcpIcon(source?: string | McpIconSource | null): McpIconKey {
  if (!source) return 'mcp';
  if (typeof source === 'string') return matchHint(source) ?? 'mcp';

  const byName = matchHint(source.name ?? '');
  if (byName) return byName;

  const hints = [source.command ?? '', ...(source.args ?? []), source.url ?? ''].join(' ');
  return matchHint(hints) ?? 'mcp';
}

export interface McpIconProps {
  /** Server config, or just its name. */
  server?: string | McpIconSource | null;
  /** Explicit glyph override; skips resolution. */
  icon?: McpIconKey;
  /** Glyph size in pixels. */
  size?: number;
  className?: string;
  /** Accessible name. Omit when the icon sits next to a visible label. */
  title?: string;
}

export function McpIcon({ server, icon, size = 16, className, title }: McpIconProps) {
  const resolved = icon ?? resolveMcpIcon(server);

  if (resolved in MCP_BRAND_MARKS) {
    const mark = MCP_BRAND_MARKS[resolved as McpBrandKey];
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        role={title ? 'img' : undefined}
        aria-label={title}
        aria-hidden={title ? undefined : true}
        focusable="false"
        className={`block shrink-0 ${className ?? ''}`}
      >
        <path fill={mark.color} d={mark.d} />
      </svg>
    );
  }

  const Generic = GENERIC_ICONS[resolved as keyof typeof GENERIC_ICONS];
  return (
    <Generic
      size={size}
      strokeWidth={2}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={`block shrink-0 ${className ?? ''}`}
    />
  );
}

export interface McpBadgeProps extends Omit<McpIconProps, 'title' | 'className'> {
  /** Tile size in pixels. */
  size?: number;
  className?: string;
  /** Accessible name; the badge is decorative when omitted. */
  title?: string;
}

/**
 * Server glyph inside a neutral tile, mirroring `ProviderBadge` so MCP rows
 * line up with CLI and model rows.
 */
export function McpBadge({ size = 24, className, title, ...iconProps }: McpBadgeProps) {
  const glyphSize = Math.max(10, Math.round(size * 0.62));
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-[24%] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${
        className ?? ''
      }`}
      style={{ width: size, height: size }}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      <McpIcon {...iconProps} size={glyphSize} title={title} />
    </span>
  );
}
