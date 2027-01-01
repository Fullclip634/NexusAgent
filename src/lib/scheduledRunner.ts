/**
 * Runs due scheduled tasks through the regular turn pipeline, so a scheduled
 * prompt behaves exactly like the user typing it (same tools, permissions and
 * stop button). Each run gets its own background thread: it never reuses the
 * empty active thread, never steals the active thread, and never touches the
 * composer's staged attachments. Runs only while the app is open.
 */
import { computeNextRunAt, isScheduledTaskDue } from './scheduledTasks';
import { defaultThreadTarget } from '../store/storeSupport';
import { useAppStore } from '../store/useAppStore';

let running = false;

export interface RunScheduledTaskOptions {
  /** True for "Run now": the pending next-run time is left untouched. */
  manual?: boolean;
}

/**
 * Runs one task: creates a dedicated background thread and sends the saved
 * prompt there. Returns the created thread id, or null when the run was
 * skipped (with the reason persisted in `lastStatus` for scheduled runs).
 */
export async function runScheduledTask(
  taskId: string,
  options: RunScheduledTaskOptions = {},
): Promise<string | null> {
  const store = useAppStore.getState();
  const task = store.scheduledTasks.find((t) => t.id === taskId);
  if (!task) return null;
  const now = Date.now();
  const manual = Boolean(options.manual);
  // A manual run must not consume the schedule: keep the next scheduled time.
  const nextRunAt = manual
    ? task.nextRunAt ?? computeNextRunAt(task.schedule, now)
    : computeNextRunAt(task.schedule, now);
  const skip = (reason: string) => {
    if (manual) {
      useAppStore.getState().pushToast('info', `Scheduled task "${task.name}" was not run: ${reason}.`);
      return null;
    }
    useAppStore
      .getState()
      .markScheduledTaskRun(task.id, { at: now, status: `skipped — ${reason}`, nextRunAt });
    return null;
  };
  if (running) return skip('another scheduled task is already running');
  // The new thread gets the app's default target, so the readiness check must
  // be made against that target — not against whichever thread is open.
  if (defaultThreadTarget(store.settings, store.cliStatuses).unset) {
    return skip('no model connected');
  }
  if (!task.prompt.trim()) return skip('empty prompt');
  running = true;
  try {
    const threadId = await useAppStore
      .getState()
      .startScheduledRun(task.name, task.prompt);
    if (!threadId) return skip('could not create a thread');
    useAppStore.getState().markScheduledTaskRun(task.id, {
      at: now,
      status: manual ? 'sent (run now)' : 'sent',
      threadId,
      nextRunAt,
    });
    useAppStore.getState().pushToast('info', `Scheduled task "${task.name}" started.`);
    return threadId;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (manual) {
      useAppStore.getState().pushToast('error', `Scheduled task "${task.name}" failed: ${reason}`);
      return null;
    }
    useAppStore.getState().markScheduledTaskRun(task.id, {
      at: now,
      status: `error — ${reason}`,
      nextRunAt,
    });
    return null;
  } finally {
    running = false;
  }
}

/** Runs every enabled task whose next-run time has passed. */
export async function runDueScheduledTasks(now: number = Date.now()): Promise<string[]> {
  if (running) return [];
  const due = useAppStore.getState().scheduledTasks.filter((t) => isScheduledTaskDue(t, now));
  const ran: string[] = [];
  for (const task of due) {
    const id = await runScheduledTask(task.id);
    if (id) ran.push(task.id);
  }
  return ran;
}
