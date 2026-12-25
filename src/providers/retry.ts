import { apiFetch } from '../lib/tauriBridge';
import { toErrorMessage, sleepWithSignal } from '../lib/errors';

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);

function retryAfterMs(res: Response): number | null {
  const raw = res.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const when = Date.parse(raw);
  if (Number.isFinite(when)) return Math.max(0, Math.min(when - Date.now(), 30_000));
  return null;
}

function isTransientNetworkError(err: unknown): boolean {
  const msg = toErrorMessage(err, '').toLowerCase();
  return (
    msg.includes('error sending request') ||
    msg.includes('network') ||
    msg.includes('connection reset') ||
    msg.includes('econnreset') ||
    msg.includes('socket') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('dns') ||
    msg.includes('temporarily unavailable')
  );
}

export async function apiFetchWithRetry(
  input: string,
  init?: RequestInit,
  options?: { maxRetries?: number; onRetry?: (attempt: number, delayMs: number, reason: string) => void },
): Promise<Response> {
  const maxRetries = options?.maxRetries ?? 3;
  const signal = init?.signal ?? undefined;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const res = await apiFetch(input, init);
      if (res.status === 408 && attempt < maxRetries) {
        // fall through to retry below
      } else if (!RETRYABLE_STATUS.has(res.status) || attempt >= maxRetries) {
        return res;
      }
      // Drain body so underlying HTTP resource is released before retrying.
      try {
        await res.text();
      } catch {
        // ignore body drain failure
      }
      const backoff = retryAfterMs(res) ?? Math.min(800 * 2 ** attempt + Math.floor(Math.random() * 250), 15_000);
      options?.onRetry?.(attempt + 1, backoff, `HTTP ${res.status}`);
      await sleepWithSignal(backoff, signal);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      lastErr = err;
      if (!isTransientNetworkError(err) || attempt >= maxRetries) throw err;
      const backoff = Math.min(600 * 2 ** attempt, 5_000);
      options?.onRetry?.(attempt + 1, backoff, toErrorMessage(err));
      await sleepWithSignal(backoff, signal);
    }
  }
  throw lastErr ?? new Error('Request failed after retries.');
}
