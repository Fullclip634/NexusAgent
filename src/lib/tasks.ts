import type { TaskItem, TaskStatus } from '../types';

export const MAX_TASKS = 50;
const MAX_TASK_CONTENT = 300;

/** Maps any tool/CLI status string to one of the three checklist states. Unknown states stay pending, never done. */
export function normalizeTaskStatus(raw: unknown): TaskStatus {
  if (typeof raw !== 'string') return 'pending';
  const value = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (value === 'done' || value === 'completed' || value === 'complete') return 'done';
  if (value === 'in_progress' || value === 'active' || value === 'doing') return 'in_progress';
  return 'pending';
}

function taskContent(rec: Record<string, unknown>): string {
  const raw =
    typeof rec.content === 'string'
      ? rec.content
      : typeof rec.text === 'string'
        ? rec.text
        : typeof rec.title === 'string'
          ? rec.title
          : '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_TASK_CONTENT);
}

/**
 * Normalizes a list of `{ content, status }` items into the checklist shape.
 * Returns null when the input is not a list or contains no usable item at all
 * (so a malformed tool call never silently clears the checklist). An explicit
 * empty list returns [] and clears it.
 */
export function normalizeTaskList(raw: unknown): TaskItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: TaskItem[] = [];
  for (const entry of raw) {
    if (items.length >= MAX_TASKS) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const content = taskContent(rec);
    if (!content) continue;
    const rawStatus =
      rec.status ??
      (rec.completed === true ? 'done' : rec.completed === false ? 'pending' : undefined);
    items.push({
      id: `task-${items.length + 1}`,
      content,
      status: normalizeTaskStatus(rawStatus),
    });
  }
  if (items.length === 0 && raw.length > 0) return null;
  return items;
}

function readTodosField(input: unknown): unknown {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>).todos;
}

/** Claude Code (and CodeBuddy) TodoWrite tool input: `{ todos: [{ content, status, activeForm }] }`. */
export function tasksFromClaudeTodoWrite(input: unknown): TaskItem[] | null {
  return normalizeTaskList(readTodosField(input));
}

/** Codex CLI `todo_list` exec item: `{ items: [{ text, completed }] }`. */
export function tasksFromCodexTodoList(items: unknown): TaskItem[] | null {
  if (!Array.isArray(items)) return null;
  return normalizeTaskList(
    items.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const rec = item as Record<string, unknown>;
      return {
        content: typeof rec.text === 'string' ? rec.text : rec.content,
        status: rec.completed === true ? 'done' : 'pending',
      };
    }),
  );
}

/** OpenCode `todowrite` tool input: `{ todos: [{ content, status }] }`; cancelled items are dropped. */
export function tasksFromOpenCodeTodos(input: unknown): TaskItem[] | null {
  const todos = readTodosField(input);
  if (!Array.isArray(todos)) return null;
  const active = todos.filter((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return true;
    const status = (item as Record<string, unknown>).status;
    return typeof status !== 'string' || status.trim().toLowerCase() !== 'cancelled';
  });
  return normalizeTaskList(active);
}

export function countCompletedTasks(tasks: TaskItem[]): number {
  return tasks.filter((task) => task.status === 'done').length;
}
