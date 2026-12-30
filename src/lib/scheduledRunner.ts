/**
 * Runs due scheduled tasks through the regular send pipeline, so a scheduled
 * prompt behaves exactly like the user typing it (same tools, permissions and
 * stop button). Runs only while the app is open and idle in the composer.
 */
import { computeNextRunAt, isScheduledTaskDue } from './scheduledTasks';
import { isProviderUsable } from './providerReadiness';
import { defaultThreadTarget } from '../store/storeSupport';
import { useAppStore } from '../store/useAppStore';

let running = false;

function activeThreadOf() {
  const state = useAppStore.getState();
  return state.threads.find((t) => t.id === state.activeThreadId) ?? null;
}

/**
 * Runs one task now: creates a dedicated thread, renames it with a clock
 * prefix and sends the saved prompt. Returns the created thread id, or null
 * when the run was skipped (with the reason persisted in `lastStatus`).
 */
export async function runScheduledTask(taskId: string): Promise<string | null> {
  const store = useAppStore.getState();
  const task = store.scheduledTasks.find((t) => t.id === taskId);
  if (!task) return null;
  const now = Date.now();
  const nextRunAt = computeNextRunAt(task.schedule, now);
  const skip = (reason: string) => {
    useAppStore
      .getState()
      .markScheduledTaskRun(task.id, { at: now, status: `skipped — ${reason}`, nextRunAt });
    return null;
  };
  if (running) return skip('another scheduled task is already running');
  if (store.inspector?.isDirty) return skip('unsaved edits in the inspector');
  const before = useAppStore.getState();
  const current = activeThreadOf();
  const usable = current
    ? current.providerUnset
      ? !defaultThreadTarget(before.settings, before.cliStatuses).unset
      : isProviderUsable(current.providerId, before.settings, before.cliStatuses)
    : false;
  if (!usable) return skip('no model connected');
  if (!task.prompt.trim()) return skip('empty prompt');
  running = true;
  try {
    await store.createThread();
    const after = useAppStore.getState();
    const thread = activeThreadOf();
    if (!thread) return skip('could not create a thread');
    store.renameThread(thread.id, `⏱ ${task.name}`);
    after.markScheduledTaskRun(task.id, {
      at: now,
      status: 'sent',
      threadId: thread.id,
      nextRunAt,
    });
    useAppStore.getState().pushToast('info', `Scheduled task "${task.name}" started.`);
    // Fire and forget: the turn streams in the new thread like any other.
    void after.sendMessage(task.prompt);
    return thread.id;
  } catch (err) {
    useAppStore.getState().markScheduledTaskRun(task.id, {
      at: now,
      status: `error — ${err instanceof Error ? err.message : String(err)}`,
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
