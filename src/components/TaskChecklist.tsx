import { CheckCircle2, Circle, Loader2 } from 'lucide-react';
import type { TaskItem } from '../types';

export function TaskChecklist({ tasks }: { tasks: TaskItem[] }) {
  if (tasks.length === 0) return null;
  const done = tasks.filter((task) => task.status === 'done').length;
  return (
    <section
      aria-label="Task checklist"
      className="my-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        <span>Tasks</span>
        <span className="font-mono normal-case tracking-normal">
          {done}/{tasks.length} done
        </span>
      </div>
      <ul className="mt-2 space-y-1.5">
        {tasks.map((task) => {
          const isDone = task.status === 'done';
          const isActive = task.status === 'in_progress';
          return (
            <li key={task.id} className="flex items-start gap-2 text-[12.5px] leading-snug">
              {isDone ? (
                <CheckCircle2
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]"
                  aria-hidden="true"
                />
              ) : isActive ? (
                <Loader2
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]"
                  aria-hidden="true"
                />
              ) : (
                <Circle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
              )}
              <span
                className={
                  isDone
                    ? 'text-[var(--text-muted)] line-through'
                    : isActive
                      ? 'font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                }
              >
                {task.content}
              </span>
              <span className="sr-only">
                {isDone ? 'done' : isActive ? 'in progress' : 'pending'}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
