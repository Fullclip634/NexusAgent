import { useEffect, useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ListChecks,
  Loader2,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { BackgroundTask } from '../types';

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function statusMeta(task: BackgroundTask): {
  label: string;
  icon: ReactNode;
  tone: string;
} {
  switch (task.status) {
    case 'running':
      return {
        label: 'Running',
        icon: <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />,
        tone: 'text-[var(--accent-text)]',
      };
    case 'done':
      return {
        label: 'Done',
        icon: <CheckCircle2 className="h-3 w-3" aria-hidden="true" />,
        tone: 'text-[var(--success)]',
      };
    case 'cancelled':
      return {
        label: 'Stopped',
        icon: <Square className="h-3 w-3 fill-current" aria-hidden="true" />,
        tone: 'text-[var(--text-muted)]',
      };
    default:
      return {
        label: 'Failed',
        icon: <XCircle className="h-3 w-3" aria-hidden="true" />,
        tone: 'text-[var(--danger)]',
      };
  }
}

export function BackgroundTasksPanel() {
  const tasks = useAppStore((s) => s.backgroundTasks);
  const threads = useAppStore((s) => s.threads);
  const stopBackgroundTask = useAppStore((s) => s.stopBackgroundTask);
  const clearFinished = useAppStore((s) => s.clearFinishedBackgroundTasks);
  const selectThread = useAppStore((s) => s.selectThread);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const hasRunning = tasks.some((task) => task.status === 'running');

  useEffect(() => {
    if (!hasRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  const ordered = [...tasks].reverse();
  const finishedCount = tasks.filter((task) => task.status !== 'running').length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
          {tasks.length === 0
            ? 'Background tasks'
            : `${tasks.length} task${tasks.length === 1 ? '' : 's'}${
                hasRunning ? ' · running' : ''
              }`}
        </span>
        {finishedCount > 0 && (
          <button
            type="button"
            onClick={clearFinished}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            title="Remove finished tasks from this list"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            Clear finished
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {ordered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
              <ListChecks className="h-4 w-4" />
            </div>
            <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
              No background tasks
            </h3>
            <p className="mt-1.5 max-w-[250px] text-[11.5px] leading-relaxed text-[var(--text-muted)]">
              When the agent starts a long build, test watcher or dev server in the
              background, it appears here with live status, output and a Stop button.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {ordered.map((task) => {
              const meta = statusMeta(task);
              const expanded = expandedId === task.id;
              const thread = threads.find((t) => t.id === task.threadId);
              const elapsedMs = (task.finishedAt ?? (task.status === 'running' ? now : task.startedAt)) - task.startedAt;
              return (
                <div
                  key={task.id}
                  className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                >
                  <div className="flex items-start gap-2 px-2.5 py-2">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-label={expanded ? 'Hide task output' : 'Show task output'}
                      onClick={() => setExpandedId(expanded ? null : task.id)}
                      className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                    >
                      {expanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[11.5px] text-[var(--text-primary)]" title={task.command}>
                        {task.command}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--text-muted)]">
                        <span className={`inline-flex items-center gap-1 font-medium ${meta.tone}`}>
                          {meta.icon}
                          {meta.label}
                        </span>
                        <span>{formatElapsed(elapsedMs)}</span>
                        {task.exitCode !== undefined && task.exitCode !== null && (
                          <span className="font-mono">exit {task.exitCode}</span>
                        )}
                        {thread && (
                          <button
                            type="button"
                            onClick={() => void selectThread(thread.id)}
                            className="truncate underline-offset-2 hover:text-[var(--text-secondary)] hover:underline"
                            title={`Open thread: ${thread.title}`}
                          >
                            {thread.title}
                          </button>
                        )}
                      </div>
                    </div>
                    {task.status === 'running' && (
                      <button
                        type="button"
                        onClick={() => void stopBackgroundTask(task.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)]"
                        title="Stop this background task"
                        aria-label={`Stop task: ${task.command}`}
                      >
                        <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                        Stop
                      </button>
                    )}
                  </div>
                  {expanded && (
                    <div className="border-t border-[var(--border-subtle)] px-2.5 py-2">
                      {task.error && (
                        <p className="mb-1.5 text-[11px] leading-snug text-[var(--danger)]">
                          {task.error}
                        </p>
                      )}
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg-elevated)] px-2 py-1.5 font-mono text-[10.5px] leading-snug text-[var(--text-secondary)]">
                        {task.output?.trim()
                          ? task.output
                          : task.status === 'running'
                            ? 'No output captured yet. Output appears when the command finishes.'
                            : '(no output)'}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
