import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileText,
  ListChecks,
  Loader2,
  Plug,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { ActivityItem, ActivityKind } from '../types';

function iconForKind(kind: ActivityKind) {
  switch (kind) {
    case 'command':
      return Terminal;
    case 'file':
      return FileText;
    case 'search':
      return Search;
    case 'task':
      return ListChecks;
    case 'mcp':
      return Plug;
    case 'status':
      return Check;
    default:
      return Wrench;
  }
}

function formatDuration(startedAt: number, finishedAt?: number): string {
  if (!finishedAt || finishedAt < startedAt) return '';
  const ms = finishedAt - startedAt;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

interface ActivityTimelineProps {
  activities: ActivityItem[];
  isStreaming?: boolean;
}

/**
 * Live tool/command timeline for an assistant turn. Expanded while the turn is
 * running so progress is visible, then collapsed into a compact summary once
 * it finishes (click to inspect every step).
 */
export function ActivityTimeline({ activities, isStreaming }: ActivityTimelineProps) {
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    if (!isStreaming) setExpanded(false);
  }, [isStreaming]);

  if (activities.length === 0) return null;

  const running = [...activities].reverse().find((item) => item.status === 'running');
  const failed = activities.filter((item) => item.status === 'error').length;
  const latest = running ?? activities[activities.length - 1];
  const visible = expanded ? activities : activities.slice(-3);
  const hiddenCount = activities.length - visible.length;

  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        )}
        {running ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
        ) : failed > 0 ? (
          <CircleAlert className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
        )}
        <span className="shrink-0 font-medium">
          {running
            ? running.label
            : `Activity · ${activities.length} step${activities.length === 1 ? '' : 's'}${
                failed > 0 ? ` · ${failed} failed` : ''
              }`}
        </span>
        {latest?.detail && (
          <span className="ml-auto min-w-0 truncate pl-3 font-mono text-[10.5px] font-normal text-[var(--text-muted)]">
            {latest.detail}
          </span>
        )}
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] py-1">
          {hiddenCount > 0 && (
            <div className="px-3 py-1 text-[10.5px] text-[var(--text-muted)]">
              {hiddenCount} earlier step{hiddenCount === 1 ? '' : 's'} — expand to see all
            </div>
          )}
          {visible.map((item) => {
            const Icon = iconForKind(item.kind);
            return (
              <div key={item.id} className="flex items-start gap-2 px-3 py-1">
                {item.status === 'running' ? (
                  <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
                ) : item.status === 'error' ? (
                  <CircleAlert className="mt-0.5 h-3 w-3 shrink-0 text-[var(--danger)]" />
                ) : (
                  <Check className="mt-0.5 h-3 w-3 shrink-0 text-[var(--success)]" />
                )}
                <Icon className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[11.5px] font-medium text-[var(--text-secondary)]">
                      {item.label}
                    </span>
                    {item.finishedAt && (
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                        {formatDuration(item.startedAt, item.finishedAt)}
                      </span>
                    )}
                  </div>
                  {item.detail && (
                    <div
                      className="truncate font-mono text-[10.5px] text-[var(--text-muted)]"
                      title={item.detail}
                    >
                      {item.detail}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
