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
