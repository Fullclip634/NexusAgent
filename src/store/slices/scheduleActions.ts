import type { AppState } from '../storeSupport';
import type { ScheduledTask } from '../../types';
import { computeNextRunAt, normalizeScheduledTasks } from '../../lib/scheduledTasks';
import type { StoreGet, StoreSet } from '../storeRuntime';
import { persistScheduledTasks } from '../storeSupport';

/** Scheduled prompt tasks: persistence + next-run bookkeeping (no timers here). */
export function createScheduleActions(
  set: StoreSet,
  get: StoreGet,
): Pick<
  AppState,
  'saveScheduledTask' | 'deleteScheduledTask' | 'toggleScheduledTask' | 'markScheduledTaskRun'
> {
  const commit = (tasks: ScheduledTask[]) => {
    const clean = normalizeScheduledTasks(tasks);
    set({ scheduledTasks: clean });
    persistScheduledTasks(clean);
  };
  return {
    saveScheduledTask: (task) => {
      const now = Date.now();
      const saved: ScheduledTask = {
        ...task,
        name: task.name.trim() || 'Scheduled task',
        nextRunAt: task.enabled ? computeNextRunAt(task.schedule, now) : null,
      };
      const existing = get().scheduledTasks;
      commit(
        existing.some((t) => t.id === saved.id)
          ? existing.map((t) => (t.id === saved.id ? saved : t))
          : [...existing, saved],
      );
    },
    deleteScheduledTask: (id) => {
      commit(get().scheduledTasks.filter((t) => t.id !== id));
    },
    toggleScheduledTask: (id) => {
      const now = Date.now();
      commit(
        get().scheduledTasks.map((t) =>
          t.id === id
            ? {
                ...t,
                enabled: !t.enabled,
                nextRunAt: !t.enabled ? computeNextRunAt(t.schedule, now) : null,
              }
            : t,
        ),
      );
    },
    markScheduledTaskRun: (id, run) => {
      commit(
        get().scheduledTasks.map((t) =>
          t.id === id
            ? {
                ...t,
                lastRunAt: run.at,
                lastStatus: run.status,
                ...(run.threadId ? { lastThreadId: run.threadId } : {}),
                nextRunAt: run.nextRunAt,
              }
            : t,
        ),
      );
    },
  };
}
