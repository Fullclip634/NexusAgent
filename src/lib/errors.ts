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
  if (/\b429\b|rate limit|too many requests/.test(text)) {
    return 'The provider is rate-limiting requests or your quota is used up. Wait a moment, then retry.';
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
  if (readable.length > 220 || /https?:\/\/|"error"|^\s*error:/i.test(readable)) {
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
