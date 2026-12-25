export interface PatchLine {
  type: ' ' | '-' | '+';
  text: string;
}

export interface PatchHunk {
  oldStart: number | null;
  lines: PatchLine[];
  noNewlineAtEnd?: boolean;
}

export interface FilePatch {
  path: string;
  isNew: boolean;
  hunks: PatchHunk[];
}

export interface FilePatchResult {
  ok: true;
  path: string;
  content: string;
  additions: number;
  deletions: number;
}

export interface FilePatchError {
  ok: false;
  path: string;
  error: string;
}

function cleanDiffPath(raw: string): string {
  const trimmed = raw.trim().split('\t')[0].trim().replace(/^"|"$/g, '');
  const noPrefix = trimmed.replace(/^[ab]\//, '');
  return noPrefix.replace(/\\/g, '/').replace(/^\/+/, '');
}

function parseHunkHeader(line: string): number | null {
  const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.exec(line.trim());
  if (match) return Math.max(1, Number(match[1]));
  return null;
}

/**
 * Parses standard unified diffs (`--- a/x`, `+++ b/x`, `@@ -l,c +l,c @@`) and
 * OpenAI Codex patch envelopes (`*** Begin Patch` / `*** Update File:` /
 * `*** Add File:` / `*** End Patch`).
 */
export function parsePatchInput(input: string): FilePatch[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const files: FilePatch[] = [];
  let current: FilePatch | null = null;
  let hunk: PatchHunk | null = null;
  let pendingOldHeader: string | null = null;
  let inCodexBlock = false;

  const flushHunk = () => {
    if (hunk && current) {
      if (hunk.lines.some((l) => l.type !== ' ' || l.text !== '')) {
        current.hunks.push(hunk);
      }
    }
    hunk = null;
  };
  const flushFile = () => {
    flushHunk();
    if (current && (current.hunks.length > 0 || current.isNew)) {
      files.push(current);
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];

    if (rawLine.startsWith('*** Begin Patch')) {
      inCodexBlock = true;
      continue;
    }
    if (rawLine.startsWith('*** End Patch')) {
      flushFile();
      inCodexBlock = false;
      continue;
    }

    if (rawLine.startsWith('*** Add File:')) {
      flushFile();
      const path = cleanDiffPath(rawLine.slice('*** Add File:'.length));
      current = { path, isNew: true, hunks: [] };
      hunk = { oldStart: 1, lines: [] };
      continue;
    }
    if (rawLine.startsWith('*** Update File:')) {
      flushFile();
      current = {
        path: cleanDiffPath(rawLine.slice('*** Update File:'.length)),
        isNew: false,
        hunks: [],
      };
      continue;
    }
    if (rawLine.startsWith('*** Delete File:') || rawLine.startsWith('*** Move to:')) {
      throw new Error(
        `Unsupported patch directive (use delete via terminal or plain update): ${rawLine.trim()}`,
      );
    }

    if (rawLine.startsWith('--- ')) {
      flushFile();
      pendingOldHeader = rawLine.slice(4).trim();
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      flushHunk();
      const newPathRaw = rawLine.slice(4).trim();
      if (newPathRaw === '/dev/null') {
        throw new Error('Whole-file deletion via apply_patch is not supported.');
      }
      const path = cleanDiffPath(newPathRaw);
      if (current && current.path !== path) flushFile();
      if (!current) {
        current = { path, isNew: pendingOldHeader === '/dev/null', hunks: [] };
      } else {
        current.path = path;
      }
      pendingOldHeader = null;
      continue;
    }

    if (!current) continue;

    if (rawLine.startsWith('@@')) {
      flushHunk();
      hunk = { oldStart: parseHunkHeader(rawLine), lines: [] };
      continue;
    }

    if (rawLine.startsWith('diff --git')) {
      flushFile();
      continue;
    }
    if (rawLine.startsWith('index ')) continue;

    if (!hunk) continue;
    if (rawLine.startsWith('\\ No newline at end of file')) {
      hunk.noNewlineAtEnd = true;
      continue;
    }
    const prefix = rawLine[0];
    if (prefix === ' ' || prefix === '-' || prefix === '+') {
      hunk.lines.push({ type: prefix, text: rawLine.slice(1) });
    } else if (rawLine === '') {
      // Models frequently omit the leading space on blank context lines.
      hunk.lines.push({ type: ' ', text: '' });
    }
  }
  flushFile();
  void inCodexBlock;

  return files.filter((f) => {
    const cleaned = f.hunks.filter((h) => h.lines.length > 0);
    f.hunks = cleaned;
    return cleaned.length > 0;
  });
}

function splitLines(text: string): { lines: string[]; trailingNewline: boolean } {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized) return { lines: [], trailingNewline: false };
  const parts = normalized.split('\n');
  const trailingNewline = parts[parts.length - 1] === '';
  if (trailingNewline) parts.pop();
  return { lines: parts, trailingNewline };
}

function matchAt(lines: string[], start: number, expected: string[]): boolean {
  if (start < 0 || start + expected.length > lines.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (lines[start + i] !== expected[i]) return false;
  }
  return true;
}

function findHunkStart(
  lines: string[],
  expected: string[],
  preferred: number,
): number | null {
  if (expected.length === 0) {
    return Math.min(Math.max(preferred, 0), lines.length);
  }
  const clamped = Math.min(Math.max(preferred, 0), lines.length);
  if (matchAt(lines, clamped, expected)) return clamped;

  // Prefer nearby offsets (common when earlier edits shifted line numbers).
  const windowRadius = 40;
  let best: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (
    let pos = Math.max(0, clamped - windowRadius);
    pos <= Math.min(lines.length - expected.length, clamped + windowRadius);
    pos++
  ) {
    if (matchAt(lines, pos, expected)) {
      const dist = Math.abs(pos - clamped);
      if (dist < bestDist) {
        best = pos;
        bestDist = dist;
      }
    }
  }
  if (best !== null) return best;

  // Broader fallback: accept only a unique exact match anywhere in the file.
  const matches: number[] = [];
  for (let pos = 0; pos <= lines.length - expected.length; pos++) {
    if (matchAt(lines, pos, expected)) matches.push(pos);
    if (matches.length > 1) return null;
  }
  return matches.length === 1 ? matches[0] : null;
}

export function applyFilePatch(
  original: string,
  filePatch: FilePatch,
): FilePatchResult | FilePatchError {
  const hadCRLF = original.includes('\r\n');
  const newline = hadCRLF ? '\r\n' : '\n';
  const { lines, trailingNewline } = splitLines(original);
  const working = [...lines];
  let offset = 0;
  let searchCursor = 0;
  let additions = 0;
  let deletions = 0;
  let stripFinalNewline = false;

  for (let hIdx = 0; hIdx < filePatch.hunks.length; hIdx++) {
    const hunk = filePatch.hunks[hIdx];
    const expected = hunk.lines
      .filter((l) => l.type === ' ' || l.type === '-')
      .map((l) => l.text);
    const preferred =
      hunk.oldStart !== null ? hunk.oldStart - 1 + offset : searchCursor;
    const start =
      filePatch.isNew && working.length === 0
        ? 0
        : findHunkStart(working, expected, preferred);

    if (start === null) {
      const preview = expected.slice(0, 3).join(' | ').slice(0, 140);
      return {
        ok: false,
        path: filePatch.path,
        error: `Hunk #${hIdx + 1} context did not match ${filePatch.path}. Expected near start of lines like: "${preview}". Re-read the file with read_file before retrying.`,
      };
    }

    const replacement = hunk.lines
      .filter((l) => l.type === ' ' || l.type === '+')
      .map((l) => l.text);
    working.splice(start, expected.length, ...replacement);
    offset += replacement.length - expected.length;
    searchCursor = start + replacement.length;
    additions += hunk.lines.filter((l) => l.type === '+').length;
    deletions += hunk.lines.filter((l) => l.type === '-').length;
    stripFinalNewline = Boolean(hunk.noNewlineAtEnd);
  }

  let result = working.join(newline);
  const keepNewline = stripFinalNewline ? false : trailingNewline || (filePatch.isNew && working.length > 0);
  if (keepNewline && result.length > 0) result += newline;

  return {
    ok: true,
    path: filePatch.path,
    content: result,
    additions,
    deletions,
  };
}
