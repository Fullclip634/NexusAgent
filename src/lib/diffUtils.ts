export function detectLanguageFromPath(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const ext = name.includes('.') ? name.split('.').pop() ?? '' : '';

  const byExt: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    rs: 'rust',
    py: 'python',
    go: 'go',
    java: 'java',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    cc: 'cpp',
    cs: 'csharp',
    rb: 'ruby',
    php: 'php',
    swift: 'swift',
    kt: 'kotlin',
    sql: 'sql',
    html: 'html',
    htm: 'html',
    svg: 'xml',
    xml: 'xml',
    css: 'css',
    scss: 'scss',
    less: 'less',
    md: 'markdown',
    mdx: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'ini',
    ini: 'ini',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    ps1: 'powershell',
    dockerfile: 'dockerfile',
    graphql: 'graphql',
    gql: 'graphql',
    vue: 'html',
    svelte: 'html',
  };

  if (name === 'dockerfile') return 'dockerfile';
  if (name === 'cargo.toml' || name === 'pyproject.toml') return 'ini';
  return byExt[ext] ?? 'plaintext';
}

export interface DiffStats {
  additions: number;
  deletions: number;
}

/**
 * Computes line-level addition/deletion counts for inline diff cards.
 * Uses an LCS approach capped for large files so scrolling stays smooth.
 */
function splitContentLines(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (text.endsWith('\n') && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function computeDiffStats(
  original: string,
  modified: string,
): DiffStats {
  if (!original) {
    const lines = modified ? splitContentLines(modified).length : 0;
    return { additions: lines, deletions: 0 };
  }
  if (original === modified) {
    return { additions: 0, deletions: 0 };
  }

  const a = splitContentLines(original);
  const b = splitContentLines(modified);

  if (a.length * b.length > 160_000) {
    const setA = new Set(a);
    const setB = new Set(b);
    let additions = 0;
    let deletions = 0;
    for (const line of b) if (!setA.has(line)) additions++;
    for (const line of a) if (!setB.has(line)) deletions++;
    return { additions, deletions };
  }

  const m = a.length;
  const n = b.length;
  const dp = new Uint32Array(n + 1);

  for (let i = 1; i <= m; i++) {
    let prevDiag = 0;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prevDiag + 1;
      } else if (dp[j - 1] > dp[j]) {
        dp[j] = dp[j - 1];
      }
      prevDiag = temp;
    }
  }

  const common = dp[n];
  return {
    additions: n - common,
    deletions: m - common,
  };
}

export interface DiffPreviewLine {
  type: '+' | '-' | ' ';
  text: string;
}

export interface DiffPreviewResult {
  lines: DiffPreviewLine[];
  truncated: boolean;
}

/**
 * Computes a compact unified-style line preview for inline diff cards.
 * Unchanged context is trimmed to lines adjacent to actual changes.
 */
export function computeLineDiffPreview(
  original: string,
  modified: string,
  maxLines = 30,
): DiffPreviewResult {
  const a = splitContentLines(original);
  const b = splitContentLines(modified);
  const m = a.length;
  const n = b.length;
  let ops: DiffPreviewLine[];

  if (original === modified) {
    ops = [{ type: ' ', text: '(no changes)' }];
  } else if (m === 0) {
    ops = b.map((text) => ({ type: '+' as const, text }));
  } else if (n === 0) {
    ops = a.map((text) => ({ type: '-' as const, text }));
  } else if (m * n > 40_000) {
    const setA = new Set(a);
    const setB = new Set(b);
    ops = [];
    for (const line of a) if (!setB.has(line)) ops.push({ type: '-', text: line });
    for (const line of b) if (!setA.has(line)) ops.push({ type: '+', text: line });
    if (ops.length === 0) ops = [{ type: ' ', text: '(no line changes)' }];
  } else {
    const dp: Uint32Array[] = Array.from(
      { length: m + 1 },
      () => new Uint32Array(n + 1),
    );
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] =
          a[i] === b[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: ' ', text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: '-', text: a[i] });
        i++;
      } else {
        ops.push({ type: '+', text: b[j] });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: '-', text: a[i] });
      i++;
    }
    while (j < n) {
      ops.push({ type: '+', text: b[j] });
      j++;
    }
  }

  const trimmed: DiffPreviewLine[] = [];
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].type !== ' ') {
      trimmed.push(ops[k]);
      continue;
    }
    const prevChanged = k > 0 && ops[k - 1].type !== ' ';
    const nextChanged = k + 1 < ops.length && ops[k + 1].type !== ' ';
    if (prevChanged || nextChanged) trimmed.push(ops[k]);
  }
  const finalOps = trimmed.length > 0 ? trimmed : ops;
  const truncated = finalOps.length > maxLines;
  return { lines: finalOps.slice(0, maxLines), truncated };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createId(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'Yesterday';
  return `${diffDays}d ago`;
}
