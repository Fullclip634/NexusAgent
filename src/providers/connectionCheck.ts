/** Shared helpers for provider connection verification ("Test connection"). */

/** Human-readable detail for an HTTP 401/403 auth rejection. */
export function authRejectedDetail(status: number): string {
  return `Key rejected (${status}). Check the API key for this connection in Settings and try again.`;
}

export function isAuthRejection(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * Gemini reports an invalid key as HTTP 400 with `API_KEY_INVALID` instead of
 * 401, so also treat that response body as an auth failure.
 */
export function looksLikeInvalidKey(detail: string): boolean {
  return /api[_ ]?key.*(?:not valid|invalid)|invalid.*api[_ ]?key|API_KEY_INVALID/i.test(detail);
}
