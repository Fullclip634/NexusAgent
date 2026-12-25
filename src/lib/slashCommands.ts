export type BuiltinSlashCommand =
  | 'clear'
  | 'compact'
  | 'help'
  | 'plan'
  | 'review'
  | 'explain'
  | 'test'
  | 'fix';

export interface ParsedSlashCommand {
  kind: 'builtin' | 'skill';
  name: string;
  args: string;
}

const BUILTIN_SET = new Set<string>([
  'clear',
  'compact',
  'help',
  'plan',
  'review',
  'explain',
  'test',
  'fix',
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

export function parseContextWindowSize(raw?: string, fallback = 200_000): number {
  if (!raw) return fallback;
  const m = /^([\d.]+)\s*([km])?$/i.exec(raw.trim());
  if (!m) return fallback;
  const base = Number.parseFloat(m[1]);
  if (Number.isNaN(base) || base <= 0) return fallback;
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
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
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
