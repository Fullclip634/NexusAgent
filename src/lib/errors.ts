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

const MODEL_ERROR_PATTERNS: RegExp[] = [
  /model_not_found/,
  /unknown model/,
  /invalid model/,
  /no such model/,
  /unsupported model/,
  /no endpoints found/,
  /not a valid model\b/,
  /\bmodel\b[^\n]{0,120}\b(?:does not exist|doesn't exist|not found|not exist|is not supported|not supported|is not available|not available|is not a valid|not valid|not allowed|not permitted|has been deprecated|is deprecated)\b/,
  /\b(?:does not have|don't have|do not have|not allowed to|can't|cannot)\s+(?:access to\s+)?(?:use\s+|access\s+)?(?:that|this|the)\s+model\b/,
];

/** True when a provider error means the selected model id is unknown, unsupported or not accessible. */
export function isModelSelectionError(raw: string): boolean {
  const text = raw.toLowerCase();
  if (MODEL_ERROR_PATTERNS.some((re) => re.test(text))) return true;
  return /\b404\b|not_found_error/.test(text) && /\bmodel\b/.test(text);
}

/** First meaningful provider message, with any leading HTTP status stripped and length clamped. */
function providerDetail(readable: string): string {
  const line = firstMeaningfulLine(readable.replace(/^HTTP\s+\d{3}\s*:?\s*/i, ''));
  const collapsed = line.replace(/\s+/g, ' ').trim();
  return collapsed.length > 280 ? `${collapsed.slice(0, 277)}…` : collapsed;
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
  // Provider-supplied remedy text (OpenRouter sends `metadata.remedy_hint` and
  // `metadata.manage_url`); keeping it is the difference between an actionable
  // message and a generic "check your account" dead end.
  let remedyHint = '';
  let manageUrl = '';
  const jsonBody = original.replace(/^HTTP\s+\d{3}\s*:?\s*/i, '').trim();
  if (jsonBody.startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonBody) as Record<string, unknown>;
      const errorObj =
        parsed.error && typeof parsed.error === 'object'
          ? (parsed.error as Record<string, unknown>)
          : null;
      const nested = errorObj ? errorObj.message : undefined;
      const candidate =
        (typeof parsed.error === 'string' ? parsed.error : '') ||
        (typeof nested === 'string' ? nested : '') ||
        (typeof parsed.message === 'string' ? parsed.message : '');
      if (candidate.trim()) readable = candidate.trim();
      const metadata =
        (errorObj && typeof errorObj.metadata === 'object'
          ? (errorObj.metadata as Record<string, unknown>)
          : null) ??
        (parsed.metadata && typeof parsed.metadata === 'object'
          ? (parsed.metadata as Record<string, unknown>)
          : null);
      if (metadata) {
        if (typeof metadata.remedy_hint === 'string') remedyHint = metadata.remedy_hint.trim();
        if (typeof metadata.manage_url === 'string') manageUrl = metadata.manage_url.trim();
      }
    } catch {
      // Not JSON; keep the original text.
    }
  }
  const text = readable.toLowerCase();
  const rawText = original.toLowerCase();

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

  // Browser fetch, plus the reqwest/OS error chain that the Tauri HTTP bridge
  // flattens into the message ("HTTP request failed: error sending request for
  // url (…) — error trying to connect: dns error: …"). Note: no bare
  // "timed out" here — local CLI/shell run timeouts carry that phrase and must
  // stay actionable instead of claiming the provider is unreachable.
  if (
    /failed to fetch|fetch failed|network request failed|networkerror|load failed|err_connection|err_name_not_resolved|connection refused|connection reset|socket hang up|tls|certificate|error sending request|error trying to connect|dns error|dns failure|failed to lookup address information|name or service not known|temporary failure in name resolution|network is unreachable|no route to host|host unreachable|connection closed before message completed|econnrefused|econnreset|etimedout|enotfound|eai_again|getaddrinfo/.test(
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
  // A hard spend / credit / quota ceiling never clears by retrying, so it gets
  // its own message (with the provider's own remedy) instead of the generic
  // rate-limit or "denied access" text.
  if (
    /\bkey limit exceeded\b|\bspend limit\b|\bbudget\b[^\n]{0,40}\bexceeded\b|\binsufficient[_-]?credits?\b|\binsufficient[_-]?quota\b|\bcredit balance\b[^\n]{0,40}\b(?:too low|insufficient|exhausted)\b|\bout of credits?\b|\bno remaining (?:spend|credit|budget|quota)\b/.test(
      `${text} ${rawText}`,
    )
  ) {
    const parts = [
      'This API key has no remaining spend, credit or quota, so the provider rejects requests.',
    ];
    const detail = providerDetail(readable);
    if (detail) parts.push(`Provider said: “${detail}”.`);
    if (remedyHint && !detail.includes(remedyHint)) parts.push(remedyHint);
    if (manageUrl && !detail.includes(manageUrl) && !remedyHint.includes(manageUrl)) {
      parts.push(`Manage it at ${manageUrl}`);
    }
    return parts.join(' ');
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
    } Wait a moment, then retry — or switch to another model or provider.`;
  }
  if (/\b403\b|forbidden|permission denied/.test(text)) {
    const base =
      'This provider denied access. Check your API key permissions or account plan, then try again.';
    const detail = providerDetail(readable);
    const withDetail =
      detail && !/^(?:forbidden|permission denied)$/i.test(detail)
        ? `${base} Provider said: “${detail}”.`
        : base;
    const extra = [
      remedyHint,
      manageUrl && !remedyHint.includes(manageUrl) ? `Manage it at ${manageUrl}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return extra ? `${withDetail} ${extra}` : withDetail;
  }
  if (isModelSelectionError(original) || isModelSelectionError(readable)) {
    const detail = providerDetail(readable);
    return `The selected model isn't available on this connection — pick another model from the model switcher or update it in Settings.${
      detail ? ` Provider said: “${detail}”.` : ''
    }`;
  }
  if (/\b404\b|endpoint .*not found|not_found_error/.test(text) || /\b404\b/.test(rawText)) {
    return 'The endpoint was not found. Check the base URL in Settings.';
  }
  if (
    /\b5\d\d\b|bad gateway|service unavailable|internal server error|provider is overloaded|upstream.*error/.test(
      text,
    )
  ) {
    return 'This provider is temporarily unavailable. Try again in a moment.';
  }
  if (
    /context[_\s-]?length|maximum context|context window|too many tokens|token limit|prompt is too long|input is too long|request too large|reduce the length of the messages/.test(
      text,
    ) ||
    /context[_\s-]?length|maximum context|context window|too many tokens|token limit|prompt is too long|input is too long|request too large/.test(
      rawText,
    )
  ) {
    const detail = providerDetail(readable);
    return `The prompt is too long for this model's context window. Use /compact, remove large attachments, or pick a model with a larger context window.${
      detail ? ` Provider said: “${detail}”.` : ''
    }`;
  }
  if (
    /unsupported.*parameter|unknown.*parameter|unrecognized.*parameter|extra inputs are not permitted|invalid.*(?:temperature|max_tokens|max_output_tokens|top_p|reasoning|effort|parameter)/.test(
      text,
    ) ||
    /unsupported.*parameter|unknown.*parameter|unrecognized.*parameter|extra inputs are not permitted|invalid.*(?:temperature|max_tokens|max_output_tokens|top_p|reasoning|effort|parameter)/.test(
      rawText,
    )
  ) {
    const detail = providerDetail(readable);
    return `The provider rejected a request setting (for example reasoning effort, temperature or max tokens) — check Advanced settings or pick another model.${
      detail ? ` Provider said: “${detail}”.` : ''
    }`;
  }
  if (/\b400\b|invalid_request/.test(text) || /\b400\b|invalid_request/.test(rawText)) {
    const detail = providerDetail(readable);
    return detail && detail.length <= 280
      ? `The provider rejected this request: “${detail}”. Check the model and reasoning settings, then try again.`
      : 'The provider rejected this request. Check the model and reasoning settings, then try again.';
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
