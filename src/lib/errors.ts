/**
 * Normalizes unknown thrown values (Error, string, Tauri IPC rejection objects, JSON payloads)
 * into a useful human-readable message.
 */
export function toErrorMessage(err: unknown, fallback = 'Unknown error'): string {
  if (err === null || err === undefined) return fallback;
  if (typeof err === 'string') return err.trim() || fallback;
  if (err instanceof Error) {
    const msg = err.message?.trim();
    if (msg) return msg;
    try {
      return String(err);
    } catch {
      return fallback;
    }
  }
  if (typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
    if (obj.error && typeof obj.error === 'object') {
      const nested = (obj.error as Record<string, unknown>).message;
      if (typeof nested === 'string' && nested.trim()) return nested.trim();
    }
    try {
      const json = JSON.stringify(err);
      if (json && json !== '{}') return json;
    } catch {
      // Fall through
    }
  }
  try {
    const s = String(err);
    return s && s !== '[object Object]' ? s : fallback;
  } catch {
    return fallback;
  }
}

/**
 * First line of a multi-line stderr/stdout blob that carries the actual
 * failure. Prefers `fatal:` / `error:` lines, otherwise the first non-empty
 * line that is not a warning or a blank separator.
 */
export function firstMeaningfulLine(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return '';
  const explicit = lines.find((line) => /^(?:fatal|error):/i.test(line));
  if (explicit) return explicit;
  const nonWarning = lines.find((line) => !/^warning:/i.test(line));
  return nonWarning ?? lines[0];
}

/** True when the raw error describes a provider rate limit / quota exhaustion. */
export function isRateLimitError(raw: string): boolean {
  return /\b429\b|rate[-\s]?limit|too many requests|quota.*(?:used up|exceeded)|insufficient[_-]?quota/i.test(
    raw,
  );
}

function mapGitError(text: string): string | null {
  if (/author identity unknown|unable to auto-detect email address|please tell me who you are/.test(text)) {
    return 'Set your Git name and email first: run "git config --global user.name \'Your Name\'" and "git config --global user.email \'you@example.com\'", then commit again.';
  }
  if (/not a git repository/.test(text)) {
    return 'This folder is not a Git repository. Open a Git repository or run "git init" first.';
  }
  if (/nothing to commit|no changes added to commit/.test(text)) {
    return 'Nothing to commit — stage your changes and write a commit message first.';
  }
  if (/failed to push|updates were rejected|non-fast-forward|fetch first/.test(text)) {
    return 'Git rejected the push. Pull the latest changes (or create a branch) and try again.';
  }
  if (/automatic merge failed|merge conflict|conflict \(content\)/.test(text)) {
    return 'Git found a merge conflict. Resolve the conflicted files, stage them, and commit.';
  }
  if (/permission denied \(publickey\)|could not read from remote repository|authentication failed/.test(text)) {
    return 'Git authentication failed. Check your SSH key or Git credentials.';
  }
  return null;
}

/**
 * Turns raw provider / IPC error strings into plain, actionable language for
 * the UI. The original text stays available via "Copy details" for debugging.
 */
export function friendlyErrorMessage(raw: string): string {
  const original = raw.trim();
  if (!original) return 'Something went wrong. Please try again.';

  let readable = original;
  if (original.startsWith('{')) {
    try {
      const parsed = JSON.parse(original) as Record<string, unknown>;
      const nested =
        parsed.error && typeof parsed.error === 'object'
          ? (parsed.error as { message?: unknown }).message
          : undefined;
      const candidate =
        (typeof parsed.error === 'string' ? parsed.error : '') ||
        (typeof nested === 'string' ? nested : '') ||
        (typeof parsed.message === 'string' ? parsed.message : '');
      if (candidate.trim()) readable = candidate.trim();
    } catch {
      // Not JSON; keep the original text.
    }
  }
  const text = readable.toLowerCase();

  const gitMapped = mapGitError(text);
  if (gitMapped) return gitMapped;

  // Git/CLI failures start with `fatal:` / `error:` — show that line directly
  // instead of letting an embedded status code (e.g. "error: 500") trigger a
  // misleading provider outage message.
  if (/^(?:fatal|error):/im.test(readable)) {
    const line = firstMeaningfulLine(readable);
    if (line && !/\b(?:401|403|429)\b/.test(line)) {
      return line.length > 300 ? `${line.slice(0, 297)}…` : line;
    }
  }

  if (
    /failed to fetch|networkerror|load failed|err_connection|err_name_not_resolved|connection refused|connection reset|socket hang up|tls|certificate/.test(
      text,
    )
  ) {
    return 'Could not reach the provider. Check your internet connection, base URL, and API key, then try again.';
  }
  if (
    /\b401\b|unauthorized|invalid api key|incorrect api key|authentication failed|api key.*invalid|missing.*api key/.test(
      text,
    )
  ) {
    return 'Your API key was rejected. Check the key for this provider in Settings and try again.';
  }
  if (/\b403\b|forbidden|permission denied|insufficient[_-]?quota/.test(text)) {
    return 'This provider denied access. Check your API key permissions or account plan, then try again.';
  }
  if (isRateLimitError(text)) {
    const detail = firstMeaningfulLine(
      readable.replace(/^HTTP\s+429\s*:?\s*/i, ''),
    );
    const usefulDetail =
      detail &&
      !/^(?:rate[-\s]?limit|too many requests)/i.test(detail) &&
      detail.length <= 300
        ? detail
        : '';
    return `The provider is rate-limiting requests or your quota is used up.${
      usefulDetail ? ` ${usefulDetail}` : ''
    } Wait a moment, then retry — or try another free model.`;
  }
  if (/\b404\b|unknown model|model .*not found|endpoint .*not found/.test(text)) {
    return 'The selected model or endpoint was not found. Check the model name and base URL in Settings.';
  }
  if (
    /\b5\d\d\b|bad gateway|service unavailable|internal server error|provider is overloaded|upstream.*error/.test(
      text,
    )
  ) {
    return 'This provider is temporarily unavailable. Try again in a moment.';
  }
  if (
    /\b400\b|invalid_request|context length|maximum context|too many tokens|unsupported.*parameter/.test(
      text,
    )
  ) {
    return 'The provider rejected this request. Try a shorter prompt, or check your model and reasoning settings.';
  }
  if (/os keychain|secret-tool|libsecret|keyring/.test(text)) {
    return 'Could not access the OS keychain. Install libsecret-tools (Linux) or check keychain permissions, then try again.';
  }
  if (/os error \d+|enoent|eacces|spawn .*failed|no such file or directory/.test(text)) {
    return 'A local command or file could not be accessed. Check the CLI path and workspace folder in Settings.';
  }
  // Local/git/CLI stderr is often long but actionable: show the first meaningful
  // line instead of replacing it with the generic "try again" sentence.
  const looksLocal =
    /^(?:fatal|error):/i.test(readable) ||
    /\b(?:git|stderr|exit code|exit status|command failed|process exited|panic|os error|eacces|enoent)\b/i.test(
      text,
    ) ||
    readable.includes('\n');
  if (readable.length > 220 || /https?:\/\/|"error"|^\s*error:/i.test(readable)) {
    if (looksLocal) {
      const line = firstMeaningfulLine(readable);
      if (line) return line.length > 300 ? `${line.slice(0, 297)}…` : line;
    }
    return 'The request could not be completed. Try again, or use "Copy details" to share the full error.';
  }
  return readable;
}

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
