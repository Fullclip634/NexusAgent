export type BuiltinSlashCommand =
  | 'clear'
  | 'compact'
  | 'goal'
  | 'help'
  | 'plan'
  | 'review'
  | 'explain'
  | 'test'
  | 'fix'
  | 'subagent';

export interface ParsedSlashCommand {
  kind: 'builtin' | 'skill';
  name: string;
  args: string;
}

const BUILTIN_SET = new Set<string>([
  'clear',
  'compact',
  'goal',
  'help',
  'plan',
  'review',
  'explain',
  'test',
  'fix',
  'subagent',
]);

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const name = match[1].toLowerCase();
  const args = (match[2] ?? '').trim();
  if (BUILTIN_SET.has(name)) {
    return { kind: 'builtin', name: name as BuiltinSlashCommand, args };
  }
  return { kind: 'skill', name, args };
}

const PROMPT_TEMPLATES: Record<string, string> = {
  review:
    'Perform a thorough code review of the relevant files in this workspace (or the files mentioned below). Look for correctness bugs, security issues, edge cases, and missing error handling. Cite file paths and specific code, and propose concrete fixes.',
  explain:
    'Explain clearly and concisely how the relevant code works, its structure, key data flow, and important edge cases. Reference file paths.',
  test:
    'Inspect the workspace and implement or improve unit tests for the relevant code. Follow the project’s existing test runner and conventions, and run the tests if a shell tool is available to verify they pass.',
  fix:
    'Diagnose and fix the issue described below. Inspect the relevant files, make minimal and clean edits using available tools, and verify the fix.',
};

export function expandSlashPrompt(command: string, args: string): string {
  const template = PROMPT_TEMPLATES[command];
  if (!template) return args;
  return args ? `${template}\n\nSpecific focus / instructions:\n${args}` : template;
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  // Heuristic: ~4 chars per token for Latin/code, denser for CJK characters.
  let count = 0;
  for (const ch of text) {
    count += ch.charCodeAt(0) > 0x2e7f ? 1.5 : 0.25;
  }
  return Math.ceil(count);
}

/**
 * Parses a model's advertised context window (e.g. "200k", "1M").
 * Returns null when the limit is unknown — callers must not guess a fallback.
 */
export function parseContextWindowSize(raw?: string): number | null {
  if (!raw) return null;
  const m = /^([\d.]+)\s*([km])?$/i.exec(raw.trim());
  if (!m) return null;
  const base = Number.parseFloat(m[1]);
  if (Number.isNaN(base) || base <= 0) return null;
  const unit = m[2]?.toLowerCase();
  if (unit === 'm') return Math.round(base * 1_000_000);
  if (unit === 'k') return Math.round(base * 1_000);
  return Math.round(base);
}

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export interface ContextUsage {
  tokens: number;
  /** Known model limit, or null when the model has no advertised window. */
  windowSize: number | null;
  /** Percentage of the window used, or null when the limit is unknown. */
  pct: number | null;
  /** Meter text: "≈1.2k tokens" when estimated, "1.2k / 200.0k tokens (1%)" when reported. */
  label: string;
}

export function describeContextUsage(
  tokens: number,
  contextWindow?: string,
  reported = false,
): ContextUsage {
  // Reported prompt tokens are shown as plain numbers; local estimates keep
  // the ≈ prefix so the meter stays honest without a non-standard ≥ symbol.
  const prefix = reported ? '' : '≈';
  const windowSize = parseContextWindowSize(contextWindow);
  if (windowSize === null) {
    return {
      tokens,
      windowSize: null,
      pct: null,
      label: `${prefix}${formatTokenCount(tokens)} tokens`,
    };
  }
  const pct = Math.min(100, Math.round((tokens / windowSize) * 100));
  return {
    tokens,
    windowSize,
    pct,
    label: `${prefix}${formatTokenCount(tokens)} / ${formatTokenCount(windowSize)} tokens (${pct}%)`,
  };
}

/**
 * Extracts `@relative/path` or `@"path with spaces"` mentions that match real
 * workspace file paths (longest match wins, deduplicated).
 */
export function extractMentionedPaths(
  text: string,
  knownPaths: string[],
): string[] {
  const known = [...new Set(knownPaths)].sort((a, b) => b.length - a.length);
  const found = new Set<string>();
  const tokenRegex = /@(?:"([^"]+)"|([^\s@]+))/g;
  for (const match of text.matchAll(tokenRegex)) {
    const raw = (match[1] ?? match[2] ?? '').replace(/[.,;:!?]+$/, '');
    if (!raw) continue;
    const exact = known.find((p) => p === raw);
    if (exact) {
      found.add(exact);
      continue;
    }
    // Allow filename-only mentions when unambiguous (e.g. @App.tsx)
    if (!raw.includes('/')) {
      const byName = known.filter(
        (p) => p.split('/').pop()?.toLowerCase() === raw.toLowerCase(),
      );
      if (byName.length === 1) found.add(byName[0]);
    }
  }
  return [...found];
}
