import type { ActivityKind } from '../types';

export interface ClassifiedToolActivity {
  kind: ActivityKind;
  label: string;
  detail?: string;
}

const SEARCH_TOOL_NAMES = new Set([
  'websearch',
  'web_search',
  'web-search',
  'search_web',
  'google_search',
  'google_web_search',
  'browser.search',
  'browser_search',
  'web_search_tool',
]);

const FETCH_TOOL_NAMES = new Set([
  'webfetch',
  'web_fetch',
  'web-fetch',
  'fetch_url',
  'read_url',
  'browse',
  'browser.navigate',
  'browser_navigate',
  'open_url',
  'open_page',
  'read_url_content',
  'fetch_page',
  'fetch_webpage',
  'webpage_fetch',
  'read_page',
  'read_webpage',
  'browse_url',
  'get_url',
  'webpage_read',
]);

const SUBAGENT_TOOL_NAMES = new Set([
  'task',
  'agent',
  'subagent',
  'spawn_agent',
  'invoke_subagent',
  'define_subagent',
  'collab_tool_call',
  'agent_tool',
]);

function pickInputString(input: unknown, keys: string[]): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  const record = input as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function truncateDetail(value: string, max = 140): string | undefined {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function hostFromUrl(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/**
 * Maps a tool name (and its input) to the activity shown in the chat timeline
 * and composer status line. Web search and page-reading tools from every CLI
 * shape share one "web" activity kind (globe icon, Codex-style wording), kept
 * separate from local file search tools ("search", magnifier icon).
 */
export function classifyToolActivity(name: string, input?: unknown): ClassifiedToolActivity {
  const raw = (name ?? '').trim();
  const lower = raw.toLowerCase();
  const tail = lower.split(/__|[./]/).filter(Boolean).pop() ?? lower;
  const isSearch =
    SEARCH_TOOL_NAMES.has(lower) ||
    SEARCH_TOOL_NAMES.has(tail) ||
    tail === 'websearch' ||
    tail === 'web_search' ||
    tail === 'search_web';
  const isFetch =
    FETCH_TOOL_NAMES.has(lower) ||
    FETCH_TOOL_NAMES.has(tail) ||
    lower.startsWith('playwright_') ||
    tail.startsWith('playwright_') ||
    tail === 'web_fetch' ||
    tail === 'webfetch' ||
    tail === 'fetch_url' ||
    tail === 'read_url' ||
    tail === 'browser_navigate';

  const isSubagent = SUBAGENT_TOOL_NAMES.has(lower) || SUBAGENT_TOOL_NAMES.has(tail);
  if (isSubagent && !isSearch && !isFetch) {
    const name = pickInputString(input, [
      'subagent_type',
      'subagent',
      'agent',
      'agent_name',
      'subagent_name',
      'name',
      'role',
    ]);
    const task = pickInputString(input, ['description', 'prompt', 'task', 'message', 'instructions']);
    return {
      kind: 'subagent',
      label: name ? `Subagent · ${name}` : 'Subagent',
      detail: truncateDetail(task),
    };
  }
  if (isSearch) {
    const query = pickInputString(input, ['query', 'q', 'pattern', 'search', 'term', 'prompt']);
    return {
      kind: 'web',
      label: 'Searching the web',
      detail: truncateDetail(query),
    };
  }
  if (isFetch) {
    const target = pickInputString(input, ['url', 'uri', 'href', 'page_url', 'link']);
    const fallback = pickInputString(input, ['query', 'pattern', 'path']);
    const detail = truncateDetail(hostFromUrl(target) || target || fallback);
    return {
      kind: 'web',
      label: 'Reading page',
      detail,
    };
  }
  return { kind: 'tool', label: raw || 'Tool' };
}
