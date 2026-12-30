import { describe, expect, it } from 'vitest';
import {
  computeNextRunAt,
  describeSchedule,
  isScheduledTaskDue,
  normalizeScheduledTasks,
} from '../lib/scheduledTasks';
import type { ScheduledTask } from '../types';

const BASE = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();

describe('scheduled task scheduling helpers', () => {
  it('computes interval next runs in minutes, clamped and validated', () => {
    expect(computeNextRunAt({ kind: 'interval', minutes: 15 }, BASE)).toBe(BASE + 15 * 60_000);
    expect(computeNextRunAt({ kind: 'interval', minutes: 1.9 }, BASE)).toBe(BASE + 60_000);
    expect(computeNextRunAt({ kind: 'interval', minutes: 0 }, BASE)).toBeNull();
    expect(computeNextRunAt({ kind: 'interval', minutes: -5 }, BASE)).toBeNull();
    expect(computeNextRunAt({ kind: 'interval', minutes: Number.NaN }, BASE)).toBeNull();
    // A huge interval is clamped to 7 days.
    expect(computeNextRunAt({ kind: 'interval', minutes: 999_999 }, BASE)).toBe(
      BASE + 7 * 24 * 60 * 60_000,
    );
  });

  it('computes daily next runs later today or tomorrow', () => {
    const laterToday = computeNextRunAt({ kind: 'daily', time: '18:30' }, BASE);
    expect(new Date(laterToday!).getHours()).toBe(18);
    expect(new Date(laterToday!).getMinutes()).toBe(30);
    expect(laterToday).toBeGreaterThan(BASE);
    // Already passed (or exactly now) → tomorrow.
    const tomorrow = computeNextRunAt({ kind: 'daily', time: '10:00' }, BASE);
    expect(tomorrow).toBe(BASE + 24 * 60 * 60_000);
    const earlier = computeNextRunAt({ kind: 'daily', time: '07:00' }, BASE);
    expect(new Date(earlier!).getDate()).toBe(new Date(BASE).getDate() + 1);
    // Invalid times are rejected.
    expect(computeNextRunAt({ kind: 'daily', time: '24:00' }, BASE)).toBeNull();
    expect(computeNextRunAt({ kind: 'daily', time: 'noon' }, BASE)).toBeNull();
    expect(computeNextRunAt({ kind: 'daily', time: '9:5' }, BASE)).toBeNull();
  });

  it('describes schedules in plain language', () => {
    expect(describeSchedule({ kind: 'interval', minutes: 1 })).toBe('Every 1 minute');
    expect(describeSchedule({ kind: 'interval', minutes: 30 })).toBe('Every 30 minutes');
    expect(describeSchedule({ kind: 'interval', minutes: 60 })).toBe('Every 1 hour');
    expect(describeSchedule({ kind: 'interval', minutes: 120 })).toBe('Every 2 hours');
    expect(describeSchedule({ kind: 'interval', minutes: 1440 })).toBe('Every 1 day');
    expect(describeSchedule({ kind: 'daily', time: '09:00' })).toBe('Daily at 09:00');
  });

  it('flags only enabled tasks whose next run is due', () => {
    const task = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
      id: 't1',
      name: 'Daily summary',
      prompt: 'Summarize the workspace',
      schedule: { kind: 'interval', minutes: 60 },
      enabled: true,
      createdAt: BASE,
      nextRunAt: BASE + 60_000,
      lastRunAt: null,
      ...over,
    });
    expect(isScheduledTaskDue(task(), BASE + 30_000)).toBe(false);
    expect(isScheduledTaskDue(task(), BASE + 60_000)).toBe(true);
    expect(isScheduledTaskDue(task({ enabled: false }), BASE + 60_000)).toBe(false);
    expect(isScheduledTaskDue(task({ nextRunAt: null }), BASE + 60_000)).toBe(false);
  });

  it('normalizes persisted tasks and drops malformed entries', () => {
    const valid = {
      id: 'a',
      name: '  Morning brief  ',
      prompt: 'Give me a status summary',
      schedule: { kind: 'daily', time: '08:00' },
      enabled: true,
      createdAt: BASE,
      nextRunAt: null,
      lastRunAt: null,
    };
    const tasks = normalizeScheduledTasks([
      valid,
      { ...valid, id: '', },
      { ...valid, id: 'b', prompt: '   ' },
      { ...valid, id: 'c', schedule: { kind: 'weekly' } },
      { ...valid, id: 'd', schedule: { kind: 'interval', minutes: 0 } },
      null,
      'junk',
      { ...valid, id: 'e', enabled: false, nextRunAt: 123, lastStatus: 'sent' },
    ]);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({
      id: 'a',
      name: 'Morning brief',
      enabled: true,
      lastRunAt: null,
    });
    // Disabled entries get no computed next run; unknown nextRunAt recomputes for enabled.
    expect(tasks[1]).toMatchObject({ id: 'e', enabled: false, nextRunAt: 123, lastStatus: 'sent' });
    expect(normalizeScheduledTasks(null)).toEqual([]);
    expect(normalizeScheduledTasks('nope')).toEqual([]);
  });
});
