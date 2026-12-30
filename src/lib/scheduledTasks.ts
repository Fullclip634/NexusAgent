/**
 * Pure scheduling helpers for the local "Scheduled tasks" feature. Tasks are
 * persisted with the rest of the app state and only run while NexusAgent is
 * open — nothing is sent to a server and no background daemon is installed.
 */

import type { ScheduledTask, ScheduledTaskSchedule } from '../types';

export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60;

/** Next epoch-ms wall-clock time the schedule fires, strictly after `fromMs`. */
export function computeNextRunAt(
  schedule: ScheduledTaskSchedule,
  fromMs: number,
): number | null {
  if (!schedule || typeof schedule !== 'object') return null;
  if (schedule.kind === 'interval') {
    const minutes = Number(schedule.minutes);
    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES) return null;
    const clamped = Math.min(Math.floor(minutes), MAX_INTERVAL_MINUTES);
    return fromMs + clamped * 60_000;
  }
  if (schedule.kind === 'daily') {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(schedule.time ?? '').trim());
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) return null;
    const next = new Date(fromMs);
    next.setHours(hour, minute, 0, 0);
    if (next.getTime() <= fromMs) next.setDate(next.getDate() + 1);
    return next.getTime();
  }
  return null;
}

export function describeSchedule(schedule: ScheduledTaskSchedule): string {
  if (schedule?.kind === 'interval') {
    const minutes = Math.max(1, Math.floor(Number(schedule.minutes) || 0));
    if (minutes % 1440 === 0) {
      const days = minutes / 1440;
      return `Every ${days} day${days === 1 ? '' : 's'}`;
    }
    if (minutes % 60 === 0) {
      const hours = minutes / 60;
      return `Every ${hours} hour${hours === 1 ? '' : 's'}`;
    }
    return `Every ${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  if (schedule?.kind === 'daily') return `Daily at ${schedule.time}`;
  return 'Unknown schedule';
}

export function isScheduledTaskDue(task: ScheduledTask, now: number = Date.now()): boolean {
  return (
    Boolean(task.enabled) &&
    typeof task.nextRunAt === 'number' &&
    task.nextRunAt <= now
  );
}

/** Validates persisted tasks, dropping entries that can never run correctly. */
export function normalizeScheduledTasks(raw: unknown): ScheduledTask[] {
  if (!Array.isArray(raw)) return [];
  const out: ScheduledTask[] = [];
  const now = Date.now();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const task = item as Partial<ScheduledTask>;
    if (
      typeof task.id !== 'string' ||
      !task.id ||
      typeof task.name !== 'string' ||
      typeof task.prompt !== 'string' ||
      !task.prompt.trim()
    ) {
      continue;
    }
    const schedule = task.schedule as ScheduledTaskSchedule | undefined;
    if (!schedule || (schedule.kind !== 'interval' && schedule.kind !== 'daily')) continue;
    if (computeNextRunAt(schedule, 0) === null) continue;
    const enabled = Boolean(task.enabled);
    out.push({
      id: task.id,
      name: task.name.trim() || 'Scheduled task',
      prompt: task.prompt,
      schedule,
      enabled,
      createdAt: typeof task.createdAt === 'number' && Number.isFinite(task.createdAt) ? task.createdAt : now,
      nextRunAt:
        typeof task.nextRunAt === 'number' && Number.isFinite(task.nextRunAt)
          ? task.nextRunAt
          : enabled
            ? computeNextRunAt(schedule, now)
            : null,
      lastRunAt:
        typeof task.lastRunAt === 'number' && Number.isFinite(task.lastRunAt)
          ? task.lastRunAt
          : null,
      ...(typeof task.lastStatus === 'string' ? { lastStatus: task.lastStatus } : {}),
      ...(typeof task.lastThreadId === 'string' ? { lastThreadId: task.lastThreadId } : {}),
    });
  }
  return out;
}
