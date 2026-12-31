import { useEffect } from 'react';
import { runDueScheduledTasks } from '../lib/scheduledRunner';
import { isRemoteClient } from '../lib/remoteClient';
import { isTauriRuntime } from '../lib/tauriBridge';

const TICK_MS = 20_000;
const FIRST_TICK_MS = 8_000;

/**
 * Mounted once in App: periodically runs scheduled tasks whose time has come.
 * Local only — timers live in the renderer and pause when the app is closed.
 */
export function useScheduledTasks() {
  useEffect(() => {
    if (!isTauriRuntime() || isRemoteClient()) return;
    let first: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      void runDueScheduledTasks().catch(() => undefined);
    };
    first = setTimeout(tick, FIRST_TICK_MS);
    const interval = setInterval(tick, TICK_MS);
    return () => {
      if (first) clearTimeout(first);
      clearInterval(interval);
    };
  }, []);
}
