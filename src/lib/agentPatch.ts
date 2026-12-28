export type PatchOperation = 'update' | 'add' | 'delete' | 'move';

export interface PatchLine {
  type: ' ' | '-' | '+';
  text: string;
  /** True when `\ No newline at end of file` immediately follows this line for its side. */
  noNewline?: boolean;
}

export interface PatchHunk {
  oldStart: number | null;
  oldCount?: number;
  newCount?: number;
  lines: PatchLine[];
  noNewlineAtEnd?: boolean;
}

export interface FilePatch {
  path: string;
  isNew: boolean;
  hunks: PatchHunk[];
  operation?: PatchOperation;
  movePath?: string;
}

export interface FilePatchResult {
  ok: true;
  path: string;
  content: string;
  additions: number;
  deletions: number;
  operation?: PatchOperation;
  movePath?: string;
}

export interface FilePatchError {
  ok: false;
  path: string;
  error: string;
}

/** Decodes git's C-style quoted path (`"a/\303\251.txt"`, octal escapes → UTF-8). */
function unquoteGitPath(raw: string): string {
  const s = raw.trim();
  if (!s.startsWith('"')) return s;
  let end = -1;
  for (let i = 1; i < s.length; i++) {
    if (s[i] === '\\') {
      i++;
      continue;
    }
    if (s[i] === '"') {
      end = i;
      break;
    }
  }
  const inner = end > 0 ? s.slice(1, end) : s.slice(1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      const code = inner.codePointAt(i)!;
      if (code > 0xffff) i++;
      for (const b of new TextEncoder().encode(String.fromCodePoint(code))) bytes.push(b);
      continue;
    }
    const next = inner[++i];
    if (next === undefined) break;
    if (next >= '0' && next <= '7') {
      let oct = next;
      for (let k = 0; k < 2 && inner[i + 1] >= '0' && inner[i + 1] <= '7'; k++) {
        oct += inner[++i];
      }
      bytes.push(Number.parseInt(oct, 8) & 0xff);
    } else if (next === 'n') bytes.push(0x0a);
    else if (next === 'r') bytes.push(0x0d);
    else if (next === 't') bytes.push(0x09);
    else bytes.push(next.charCodeAt(0) & 0xff);
  }
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
  } catch {
    return inner;
  }
}

function cleanDiffPath(raw: string, stripDiffPrefix = false): string {
  const trimmedRaw = raw.trim();
  let unquoted = unquoteGitPath(trimmedRaw);
  if (!trimmedRaw.startsWith('"')) {
    unquoted = unquoted.split('\t')[0].trim();
  } else {
    unquoted = unquoted.trim();
  }
  if (unquoted === '/dev/null') return '/dev/null';
  // Only git ---/+++ header paths carry `a/` or `b/` prefixes. Codex envelope
  // paths like `*** Add File: a/foo.ts` are literal workspace paths.
  const noPrefix = stripDiffPrefix ? unquoted.replace(/^[ab]\//, '') : unquoted;
  return noPrefix.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

interface HunkHeaderInfo {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

function parseHunkHeader(line: string): HunkHeaderInfo | null {
  const match = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(line.trim());
  if (!match) return null;
  const oldStart = Number(match[1]);
  const oldCount = match[2] !== undefined ? Number(match[2]) : 1;
  const newStart = Number(match[3]);
  const newCount = match[4] !== undefined ? Number(match[4]) : 1;
  if (
    !Number.isFinite(oldStart) ||
    !Number.isFinite(oldCount) ||
    !Number.isFinite(newStart) ||
    !Number.isFinite(newCount)
  ) {
    return null;
  }
  return { oldStart, oldCount, newStart, newCount };
}

function isStructuralBoundary(line: string): boolean {
  return (
    line.startsWith('*** Begin Patch') ||
    line.startsWith('*** End Patch') ||
    line.startsWith('*** Update File:') ||
    line.startsWith('*** Add File:') ||
    line.startsWith('*** Delete File:') ||
    line.startsWith('*** Move to:') ||
    line.startsWith('diff --git') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('Index: ') ||
    line.startsWith('@@')
  );
}

/**
 * Conservative check for explanatory text that legitimately follows a patch
 * body (e.g. "Done. I updated the file."). Code-like unprefixed lines such as
 * `// auto-edit test` or `const x = 1;` are NOT prose and must fail instead of
 * being silently dropped.
 */
function looksLikeTrailingProse(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('```')) return true;
  if (/^(?:here(?:'s| is| are)?|note:|n\.b\.|summary:|changes:|explanation:|done\b|i(?:'ve| have| will| applied| updated| changed| added| fixed| rewrote)\b|the (?:file|patch|change|update)\b|this (?:patch|change|update|file)\b|let me know\b|you can\b|please\b)/i.test(trimmed)) {
    return true;
  }
  // A sentence-like line (several words, no code punctuation) after the hunk.
  return (
    /^[A-Z][A-Za-z ,.'-]{20,}$/.test(trimmed) &&
    !/[{}();=<>[\]]/.test(trimmed)
  );
}

export function parsePatchInput(input: string): FilePatch[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const files: FilePatch[] = [];
  let current: FilePatch | null = null;
  let hunk: PatchHunk | null = null;
  let oldRemaining = 0;
  let newRemaining = 0;
  let enforceCounts = false;
  let pendingOldHeader: string | null = null;

  const flushHunk = () => {
    if (hunk && current) {
      const meaningful = hunk.lines.some((l) => l.type !== ' ' || l.text !== '');
      if (meaningful || hunk.lines.length > 0) {
        current.hunks.push(hunk);
      }
    }
    hunk = null;
    enforceCounts = false;
    oldRemaining = 0;
    newRemaining = 0;
  };
  const flushFile = () => {
    flushHunk();
    if (
      current &&
      current.path &&
      (current.hunks.length > 0 ||
        current.isNew ||
        current.operation === 'delete' ||
        current.operation === 'move')
    ) {
      files.push(current);
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];

    if (rawLine.startsWith('*** Begin Patch')) {
      flushFile();
      continue;
    }
    if (rawLine.startsWith('*** End Patch')) {
      flushFile();
      continue;
    }
    if (rawLine.startsWith('*** Add File:')) {
      flushFile();
      const path = cleanDiffPath(rawLine.slice('*** Add File:'.length));
      current = { path, isNew: true, hunks: [], operation: 'add' };
      hunk = { oldStart: 1, oldCount: 0, newCount: 0, lines: [] };
      enforceCounts = false;
      continue;
    }
    if (rawLine.startsWith('*** Update File:')) {
      flushFile();
      current = {
        path: cleanDiffPath(rawLine.slice('*** Update File:'.length)),
        isNew: false,
        hunks: [],
        operation: 'update',
      };
      continue;
    }
    if (rawLine.startsWith('*** Delete File:')) {
      flushFile();
      current = {
        path: cleanDiffPath(rawLine.slice('*** Delete File:'.length)),
        isNew: false,
        hunks: [],
        operation: 'delete',
      };
      flushFile();
      continue;
    }
    if (rawLine.startsWith('*** Move to:')) {
      if (current) {
        flushHunk();
        current.operation = 'move';
        current.movePath = cleanDiffPath(rawLine.slice('*** Move to:'.length));
      }
      continue;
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
        const deletePath = pendingOldHeader ? cleanDiffPath(pendingOldHeader, true) : '';
        current = { path: deletePath, isNew: false, hunks: [], operation: 'delete' };
        pendingOldHeader = null;
        continue;
      }
      const path = cleanDiffPath(newPathRaw, true);
      if (current && current.path !== path && current.operation !== 'delete') flushFile();
      if (!current) {
        const isNew = pendingOldHeader === '/dev/null';
        current = { path, isNew, hunks: [], operation: isNew ? 'add' : 'update' };
      } else {
        current.path = path;
      }
      pendingOldHeader = null;
      continue;
    }

    if (!current) continue;

    if (rawLine.startsWith('@@')) {
      flushHunk();
      const hdr = parseHunkHeader(rawLine);
      if (hdr) {
        hunk = {
          oldStart: hdr.oldStart,
          oldCount: hdr.oldCount,
          newCount: hdr.newCount,
          lines: [],
        };
        oldRemaining = hdr.oldCount;
        newRemaining = hdr.newCount;
        enforceCounts = true;
      } else {
        hunk = { oldStart: null, lines: [] };
        enforceCounts = false;
      }
      continue;
    }

    if (rawLine.startsWith('diff --git')) {
      flushFile();
      // Pre-populate a candidate path so metadata-only rename sections (which have
      // no `---`/`+++` or `@@` lines) still resolve a target path on `rename to`.
      const rest = rawLine.slice('diff --git'.length).trim();
      const m = /^("(?:\\.|[^"])*"|\S+)\s+("(?:\\.|[^"])*"|\S+)$/.exec(rest);
      if (m) {
        current = {
          path: cleanDiffPath(m[2], true),
          isNew: false,
          hunks: [],
          operation: 'update',
        };
      }
      continue;
    }
    if (rawLine.startsWith('rename from')) {
      flushHunk();
      const fromPath = cleanDiffPath(rawLine.slice('rename from'.length));
      if (!current) {
        current = { path: fromPath, isNew: false, hunks: [], operation: 'update' };
      } else {
        current.path = fromPath;
      }
      continue;
    }
    if (rawLine.startsWith('rename to ') && current) {
      flushHunk();
      current.operation = 'move';
      // `rename from`/`rename to` git extended headers omit `a/`/`b/` prefixes.
      current.movePath = cleanDiffPath(rawLine.slice('rename to '.length));
      continue;
    }
    if (
      rawLine.startsWith('index ') ||
      rawLine.startsWith('new file mode') ||
      rawLine.startsWith('deleted file mode') ||
      rawLine.startsWith('similarity index') ||
      rawLine.startsWith('Binary files ')
    ) {
      continue;
    }

    if (!hunk) continue;
    if (isStructuralBoundary(rawLine)) {
      // Handled by top-level branches above on the next pass, except boundaries
      // like `***` that reach here only when prefixed with spaces.
      flushHunk();
      continue;
    }
    if (rawLine.startsWith('\\ No newline at end of file')) {
      const prev = hunk.lines[hunk.lines.length - 1];
      if (prev) prev.noNewline = true;
      continue;
    }

    const countsSatisfied = enforceCounts && oldRemaining <= 0 && newRemaining <= 0;
    const prefix = rawLine[0];
    if (prefix === ' ' || prefix === '-' || prefix === '+') {
      if (countsSatisfied && prefix === ' ') {
        // Declared hunk body is complete; stop consuming trailing lines.
        flushHunk();
        continue;
      }
      hunk.lines.push({ type: prefix, text: rawLine.slice(1) });
      if (enforceCounts) {
        if (prefix === ' ') {
          if (oldRemaining > 0) oldRemaining--;
          if (newRemaining > 0) newRemaining--;
        } else if (prefix === '-') {
          if (oldRemaining > 0) oldRemaining--;
        } else if (newRemaining > 0) {
          newRemaining--;
        }
      }
    } else if (rawLine === '') {
      if (enforceCounts) {
        // Only consume an unprefixed blank line as blank context when BOTH sides
        // still expect lines. Never invent a phantom trailing context line after
        // the declared hunk counts are satisfied (raw `git diff` ends with `\n`).
        if (oldRemaining > 0 && newRemaining > 0) {
          hunk.lines.push({ type: ' ', text: '' });
          oldRemaining--;
          newRemaining--;
        }
      } else if (current.operation === 'add' || current.operation === 'update') {
        // Bare blank line inside a Codex `@@` hunk: only keep it if another hunk
        // line follows (avoid swallowing the blank line after a block before `***`).
        const nextNonEmpty = lines.slice(i + 1).find((l) => l.trim() !== '') ?? '';
        if (nextNonEmpty.startsWith('+') || nextNonEmpty.startsWith(' ') || nextNonEmpty.startsWith('-')) {
          if (!isStructuralBoundary(nextNonEmpty)) {
            hunk.lines.push({ type: ' ', text: '' });
          }
        }
      }
    } else {
      // An unprefixed non-empty line while a hunk is open is malformed diff
      // content unless it is clearly explanatory prose after the patch body.
      // Dropping it silently made the model believe edits were applied.
      if (looksLikeTrailingProse(rawLine)) {
        flushHunk();
      } else {
        throw new Error(
          `Patch line ${i + 1} is missing a +/- prefix: "${rawLine.slice(0, 120)}". Prefix context lines with a space, removed lines with -, and added lines with +.`,
        );
      }
    }
  }
  flushFile();

  return files.filter((f) => {
    const cleaned = f.hunks.filter((h) => h.lines.length > 0);
    f.hunks = cleaned;
    return cleaned.length > 0 || f.isNew || f.operation === 'delete' || f.operation === 'move';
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
  if (filePatch.operation === 'delete' && filePatch.hunks.length === 0) {
    const { lines } = splitLines(original);
    return {
      ok: true,
      path: filePatch.path,
      content: '',
      additions: 0,
      deletions: lines.length,
      operation: 'delete',
    };
  }

  const hadCRLF = original.includes('\r\n');
  const newline = hadCRLF ? '\r\n' : '\n';
  const { lines, trailingNewline } = splitLines(original);
  const working = [...lines];
  let offset = 0;
  let searchCursor = 0;
  let additions = 0;
  let deletions = 0;
  let computedFinalNewline: boolean | null = null;

  for (let hIdx = 0; hIdx < filePatch.hunks.length; hIdx++) {
    const hunk = filePatch.hunks[hIdx];
    const expected = hunk.lines
      .filter((l) => l.type === ' ' || l.type === '-')
      .map((l) => l.text);
    let preferred: number;
    if (hunk.oldStart !== null) {
      const baseIndex =
        hunk.oldCount === 0 ? hunk.oldStart : Math.max(hunk.oldStart - 1, 0);
      preferred = baseIndex + offset;
    } else {
      preferred = searchCursor;
    }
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

    const replacementLines = hunk.lines.filter((l) => l.type === ' ' || l.type === '+');
    const replacement = replacementLines.map((l) => l.text);
    working.splice(start, expected.length, ...replacement);
    offset += replacement.length - expected.length;
    searchCursor = start + replacement.length;
    additions += hunk.lines.filter((l) => l.type === '+').length;
    deletions += hunk.lines.filter((l) => l.type === '-').length;

    // Per-side `\ No newline` handling: only applies to the file's final line when
    // this hunk produced that final line. For `-` old line with no newline and `+`
    // new line WITH newline, the result correctly ends WITH a newline (and vice versa).
    const atEndOfFile = start + replacement.length === working.length;
    const lastOut = replacementLines[replacementLines.length - 1];
    if (atEndOfFile && lastOut) {
      computedFinalNewline = !lastOut.noNewline;
    }
  }

  if (filePatch.operation === 'delete') {
    return {
      ok: true,
      path: filePatch.path,
      content: '',
      additions,
      deletions,
      operation: 'delete',
    };
  }

  let result = working.join(newline);
  const keepNewline =
    working.length > 0 &&
    (computedFinalNewline !== null
      ? computedFinalNewline
      : trailingNewline || (filePatch.isNew && working.length > 0));
  if (keepNewline && result.length > 0) result += newline;

  const out: FilePatchResult = {
    ok: true,
    path: filePatch.path,
    content: result,
    additions,
    deletions,
  };
  if (filePatch.operation === 'move') {
    out.operation = 'move';
    out.movePath = filePatch.movePath;
  }
  return out;
}
