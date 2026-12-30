import { useEffect, useState } from 'react';
import {
  Ban,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleSlash,
  FileText,
  Globe,
  ListChecks,
  Loader2,
  Plug,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { ActivityItem, ActivityKind } from '../types';
import { McpIcon } from './McpIcon';

function iconForKind(kind: ActivityKind) {
  switch (kind) {
    case 'command':
      return Terminal;
    case 'file':
      return FileText;
    case 'search':
      return Search;
    case 'web':
      return Globe;
    case 'subagent':
      return Bot;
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

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function formatDuration(item: ActivityItem): string {
  if (!item.finishedAt || item.finishedAt < item.startedAt) return '';
  const total = item.finishedAt - item.startedAt;
  const wait = Math.min(total, item.approvalWaitMs ?? 0);
  const work = Math.max(0, total - wait);
  // Approval waits are reported separately so a slow human answer is never
  // mistaken for a slow command.
  return wait >= 1000 ? `${formatMs(work)} (+${formatMs(wait)} approval)` : formatMs(work);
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
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!isStreaming) setExpanded(false);
  }, [isStreaming]);

  if (activities.length === 0) return null;

  const running = [...activities].reverse().find((item) => item.status === 'running');
  const failed = activities.filter((item) => item.status === 'error').length;
  const denied = activities.filter((item) => item.status === 'denied').length;
  const blocked = activities.filter((item) => item.status === 'blocked').length;
  const stopped = activities.filter((item) => item.status === 'stopped').length;
  const latest = running ?? activities[activities.length - 1];
  const visible = expanded ? activities : activities.slice(-3);
  const hiddenCount = activities.length - visible.length;
  const summaryParts = [
    `Activity · ${activities.length} step${activities.length === 1 ? '' : 's'}`,
    failed > 0 ? `${failed} failed` : null,
    denied > 0 ? `${denied} denied` : null,
    blocked > 0 ? `${blocked} blocked` : null,
    stopped > 0 ? `${stopped} stopped` : null,
  ].filter(Boolean);
  // Collapsed summaries surface the last failed/denied step so the reason is
  // visible without expanding the timeline.
  const issue = running
    ? undefined
    : [...activities]
        .reverse()
        .find(
          (item) =>
            item.status === 'error' ||
            item.status === 'denied' ||
            item.status === 'blocked' ||
            item.status === 'stopped',
        );
  const summaryTail = issue
    ? `${issue.label}${issue.detail ? `: ${issue.detail}` : ''}`
    : latest?.detail;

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
        ) : denied > 0 || blocked > 0 || stopped > 0 ? (
          <CircleSlash className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
        )}
        <span className="shrink-0 font-medium">
          {running ? running.label : summaryParts.join(' · ')}
        </span>
        {summaryTail && (
          <span
            className={`ml-auto min-w-0 truncate pl-3 font-mono text-[11px] font-normal ${
              issue?.status === 'error'
                ? 'text-[var(--danger)]'
                : 'text-[var(--text-muted)]'
            }`}
          >
            {summaryTail}
          </span>
        )}
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] py-1">
          {hiddenCount > 0 && (
            <div className="px-3 py-1 text-[11px] text-[var(--text-muted)]">
              {hiddenCount} earlier step{hiddenCount === 1 ? '' : 's'} — expand to see all
            </div>
          )}
          {visible.map((item) => {
            const Icon = iconForKind(item.kind);
            const isOpen = openIds.has(item.id);
            const toggleOpen = () => {
              if (!item.detail && !item.subagent) return;
              setOpenIds((prev) => {
                const next = new Set(prev);
                if (next.has(item.id)) next.delete(item.id);
                else next.add(item.id);
                return next;
              });
            };
            return (
              <button
                key={item.id}
                type="button"
                onClick={toggleOpen}
                aria-expanded={item.detail || item.subagent ? isOpen : undefined}
                className="flex w-full items-start gap-2 px-3 py-1 text-left"
              >
                {item.status === 'running' ? (
                  <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                ) : item.status === 'error' ? (
                  <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                ) : item.status === 'denied' ? (
                  <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                ) : item.status === 'blocked' || item.status === 'stopped' ? (
                  <CircleSlash className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                ) : (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                )}
                {item.kind === 'mcp' ? (
                  <McpIcon
                    server={item.label.split('/')[0]}
                    size={12}
                    className="mt-0.5 text-[var(--text-muted)]"
                  />
                ) : (
                  <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[12px] font-medium text-[var(--text-secondary)]">
                      {item.label}
                    </span>
                    {item.finishedAt && (
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                        {formatDuration(item)}
                      </span>
                    )}
                  </div>
                  {item.detail && (
                    <div
                      className={
                        isOpen
                          ? 'mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-[var(--text-secondary)]'
                          : 'truncate font-mono text-[11px] text-[var(--text-muted)]'
                      }
                      title={isOpen ? undefined : item.detail}
                    >
                      {item.detail}
                    </div>
                  )}
                  {item.status === 'error' && item.detail && !isOpen && (
                    <div className="mt-0.5 text-[11px] text-[var(--danger)]">
                      Failed — click to see the reason
                    </div>
                  )}
                  {item.status === 'denied' && item.detail && !isOpen && (
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Denied by you — click to see the request
                    </div>
                  )}
                  {item.status === 'blocked' && item.detail && !isOpen && (
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Blocked by permission mode — click to see why
                    </div>
                  )}
                  {item.status === 'stopped' && !isOpen && (
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Stopped by you — click to see details
                    </div>
                  )}
                  {item.kind === 'subagent' && item.subagent && isOpen && (
                    <div className="mt-2 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {(item.subagent.model ||
                        item.subagent.tokens !== undefined ||
                        item.subagent.background) && (
                        <div className="font-mono text-[10px] text-[var(--text-muted)]">
                          {[
                            item.subagent.model,
                            item.subagent.background ? 'background' : null,
                            item.subagent.tokens !== undefined
                              ? `${item.subagent.tokens.toLocaleString()} tokens`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                      {item.subagent.worktree && (
                        <div className="break-all font-mono text-[10px] text-[var(--text-muted)]">
                          Worktree {item.subagent.worktree.branch} →{' '}
                          {item.subagent.worktree.path} (
                          {item.subagent.worktree.kept ? 'kept' : 'cleaned up'})
                        </div>
                      )}
                      {item.subagent.steps && item.subagent.steps.length > 0 && (
                        <div>
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Steps
                          </div>
                          <div className="space-y-0.5">
                            {item.subagent.steps.map((step, stepIndex) => (
                              <div
                                key={`${step.label}-${stepIndex}`}
                                className="flex items-start gap-1.5 text-[11px]"
                              >
                                <span
                                  className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                                    step.status === 'done'
                                      ? 'bg-[var(--success)]'
                                      : step.status === 'error'
                                        ? 'bg-[var(--danger)]'
                                        : 'bg-[var(--text-muted)]'
                                  }`}
                                  aria-hidden="true"
                                />
                                <span className="shrink-0 font-medium text-[var(--text-secondary)]">
                                  {step.label}
                                </span>
                                {step.detail && (
                                  <span className="min-w-0 truncate font-mono text-[10px] text-[var(--text-muted)]">
                                    {step.detail}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {item.subagent.prompt && (
                        <div>
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Task
                          </div>
                          <div className="whitespace-pre-wrap break-words font-mono">
                            {item.subagent.prompt}
                          </div>
                        </div>
                      )}
                      {item.subagent.summary && (
                        <div>
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Result
                          </div>
                          <div className="whitespace-pre-wrap break-words">
                            {item.subagent.summary}
                          </div>
                        </div>
                      )}
                      {item.subagent.error && !item.subagent.summary && (
                        <div className="whitespace-pre-wrap break-words text-[var(--danger)]">
                          {item.subagent.error}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
