/**
 * One shared screen-reader announcer for ephemeral confirmations ("Copied").
 *
 * Per-button live regions meant a long conversation created dozens of
 * `role="status"` nodes (one per message and per code block), which floods the
 * accessibility tree. Instead every copy button calls `announce(...)` and a
 * single `LiveAnnouncer` mounted at the app root speaks the message.
 */
let listener: ((message: string) => void) | null = null;

export function announce(message: string): void {
  listener?.(message);
}

/** Registers the single announcer; returns an unsubscribe for effect cleanup. */
export function registerAnnouncer(fn: (message: string) => void): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}
