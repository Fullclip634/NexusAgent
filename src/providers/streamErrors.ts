import type { StreamChunk } from './types';

/**
 * Extracts a human-readable message from CLI error payloads, which may be a
 * string, a JSON-encoded string, or an object like `{ message, code }`.
 */
export function extractErrorText(value: unknown, depth = 0): string {
  if (value === null || value === undefined || depth > 4) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const inner = extractErrorText(parsed, depth + 1);
        if (inner) return inner;
      } catch {
        // Not JSON — use the raw string.
      }
    }
    return value;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    for (const key of ['message', 'error', 'detail', 'reason']) {
      const inner = extractErrorText(rec[key], depth + 1);
      if (inner) return inner;
    }
  }
  return '';
}

/**
 * Wraps an adapter's chunk callback so fatal `error` chunks are deduplicated
 * (exact duplicates and substring-equivalent repeats are dropped) and tracks
 * whether any fatal error was surfaced for `executeCliStream`.
 */
export function createChunkErrorGuard(onChunk: (chunk: StreamChunk) => void) {
  const messages: string[] = [];
  const emit = (chunk: StreamChunk) => {
    if (chunk.type === 'error' && chunk.error) {
      const msg = chunk.error.trim();
      if (msg) {
        if (
          messages.some(
            (prev) => prev === msg || prev.includes(msg) || msg.includes(prev),
          )
        ) {
          return;
        }
        messages.push(msg);
      }
    }
    onChunk(chunk);
  };
  return {
    emit,
    hasError: () => messages.length > 0,
    messages: () => [...messages],
  };
}
