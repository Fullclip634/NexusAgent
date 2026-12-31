import { useRemoteLinkState } from '../lib/remoteClient';

/**
 * Shown at the top of the LAN-mirrored phone UI after the link drops: without
 * it the last snapshot would keep looking live while the desktop is unreachable.
 */
export function RemoteConnectionBanner() {
  const connected = useRemoteLinkState((s) => s.connected);
  const everConnected = useRemoteLinkState((s) => s.everConnected);
  if (!everConnected || connected) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="remote-disconnected-banner"
      className="flex shrink-0 items-center justify-center border-b border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 py-1.5 text-center text-[12px] font-medium text-[var(--warning)]"
    >
      Remote desktop unreachable — retrying…
    </div>
  );
}
