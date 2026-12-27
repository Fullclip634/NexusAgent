import { useMemo } from 'react';
import { Gauge, Loader2, RefreshCw, X } from 'lucide-react';
import type {
  ChatMessage,
  CliToolKey,
  CliUsageSnapshot,
  ContextWindowSource,
} from '../types';
import type { ContextUsage } from '../lib/slashCommands';
import { formatTokenCount } from '../lib/slashCommands';
import { CLI_TOOL_LABELS } from '../lib/cliStatus';
import {
  USAGE_CAPABLE_CLI_TOOLS,
  clampPercent,
  contextWindowSourceLabel,
  formatRelativeTime,
  formatResetTime,
  summarizeThreadUsage,
} from '../lib/cliUsage';

export interface UsagePanelProps {
  modelLabel?: string;
  isCli: boolean;
  cliTool?: CliToolKey;
  contextStats: ContextUsage;
  contextWindowSource: ContextWindowSource;
  messages: ChatMessage[];
  cliUsage?: CliUsageSnapshot;
  usageLoading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

function usageBarClass(usedPercent: number): string {
  if (usedPercent >= 90) return 'bg-[var(--danger)]';
  if (usedPercent >= 70) return 'bg-amber-500';
  return 'bg-[var(--accent)]';
}

export function UsagePanel({
  modelLabel,
  isCli,
  cliTool,
  contextStats,
  contextWindowSource,
  messages,
  cliUsage,
  usageLoading,
  onRefresh,
  onClose,
}: UsagePanelProps) {
  const totals = useMemo(() => summarizeThreadUsage(messages), [messages]);
  const lastMessage = messages[messages.length - 1];
  const reportedContext =
    lastMessage?.role === 'assistant' ? lastMessage.tokenUsage?.contextTokens : undefined;
  const cliLabel = cliTool ? CLI_TOOL_LABELS[cliTool] : undefined;
  const canFetchUsage = Boolean(cliTool && USAGE_CAPABLE_CLI_TOOLS.includes(cliTool));
  const contextPct = contextStats.pct;
  const contextNote = contextWindowSourceLabel(contextWindowSource, cliLabel);

  return (
    <div
      role="dialog"
      aria-label="Usage and limits"
      className="absolute bottom-full left-0 z-40 mb-2 w-[380px] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Gauge className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
            Usage &amp; limits
          </span>
          <span className="truncate text-[11px] text-[var(--text-muted)]">
            {cliLabel ?? modelLabel ?? ''}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          title="Close usage panel"
          aria-label="Close usage panel"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="max-h-[420px] space-y-3.5 overflow-y-auto px-3.5 py-3">
        {/* Context window */}
        <section aria-label="Context window">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Context window
            </span>
            <span className="font-mono text-[10.5px] text-[var(--text-secondary)]">
              {contextStats.windowSize
                ? `${formatTokenCount(contextStats.windowSize)} limit`
                : 'Limit unknown'}
            </span>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--border-subtle)]">
              <div
                className={`h-full rounded-full transition-[width] ${usageBarClass(contextPct ?? 0)}`}
                style={{ width: `${clampPercent(contextPct ?? 0)}%` }}
              />
            </div>
            <span className="w-9 shrink-0 text-right font-mono text-[11px] text-[var(--text-secondary)]">
              {contextPct === null ? '—' : `${contextPct}%`}
            </span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
            {contextStats.label}
          </p>
          {reportedContext !== undefined && reportedContext > 0 && (
            <p className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
              Last request context:{' '}
              <span className="font-mono text-[var(--text-secondary)]">
                {formatTokenCount(reportedContext)} tokens
              </span>{' '}
              reported by the CLI
            </p>
          )}
          <p className="mt-0.5 text-[10.5px] leading-snug text-[var(--text-muted)]">
            {contextNote}
          </p>
        </section>

        {/* Thread usage */}
        <section aria-label="Thread token usage" className="border-t border-[var(--border-subtle)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              This thread
            </span>
            {totals.hasUsage && (
              <span className="font-mono text-[10.5px] text-[var(--text-secondary)]">
                {formatTokenCount(totals.totalTokens)} total
              </span>
            )}
          </div>
          {totals.hasUsage ? (
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {[
                { label: 'Input', value: totals.inputTokens },
                { label: 'Output', value: totals.outputTokens },
                { label: 'Cached', value: totals.cachedTokens },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5"
                >
                  <div className="text-[9.5px] uppercase tracking-wide text-[var(--text-muted)]">
                    {item.label}
                  </div>
                  <div className="font-mono text-[11.5px] text-[var(--text-primary)]">
                    {formatTokenCount(item.value)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              No token usage recorded in this thread yet.
            </p>
          )}
        </section>

        {/* CLI account limits */}
        {isCli && (
          <section aria-label="Account limits" className="border-t border-[var(--border-subtle)] pt-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  Account limits
                </span>
                {cliUsage?.plan && (
                  <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-[var(--accent-text)]">
                    {cliUsage.plan}
                  </span>
                )}
              </div>
              {canFetchUsage && (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={usageLoading}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                  title={`Refresh ${cliLabel ?? 'CLI'} account limits`}
                >
                  {usageLoading ? (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                  )}
                  {usageLoading ? 'Checking…' : 'Refresh'}
                </button>
              )}
            </div>

            {!canFetchUsage ? (
              <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
                Account limit monitoring is available for Claude Code, Codex, and Antigravity
                CLI.
              </p>
            ) : (
              <div className="mt-1.5 space-y-2">
                {cliUsage?.error && (
                  <p className="rounded-md border border-[var(--danger)]/25 bg-[var(--danger-soft)] px-2 py-1.5 text-[11px] leading-snug text-[var(--danger)]">
                    {cliUsage.error}
                  </p>
                )}
                {usageLoading && (!cliUsage || cliUsage.windows.length === 0) && (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Checking {cliLabel ?? 'CLI'} limits…
                  </p>
                )}
                {cliUsage && cliUsage.windows.length > 0 && (
                  <div className="space-y-2">
                    {cliUsage.windows.map((window) => {
                      const resetLabel = formatResetTime(window.resetsAt, window.resetsAtText);
                      return (
                        <div key={window.id}>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-medium text-[var(--text-secondary)]">
                              {window.label}
                            </span>
                            <span className="shrink-0 font-mono text-[var(--text-primary)]">
                              {Math.round(window.usedPercent)}% used
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--border-subtle)]">
                            <div
                              className={`h-full rounded-full ${usageBarClass(window.usedPercent)}`}
                              style={{ width: `${clampPercent(window.usedPercent)}%` }}
                            />
                          </div>
                          {resetLabel && (
                            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                              {resetLabel}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {cliUsage?.summaryText && (
                  <div>
                    <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                      Latest CLI report
                    </div>
                    <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono text-[10px] leading-snug text-[var(--text-secondary)]">
                      {cliUsage.summaryText}
                    </pre>
                  </div>
                )}
                {cliTool === 'claude' &&
                  cliUsage &&
                  cliUsage.windows.length === 0 &&
                  !cliUsage.error && (
                    <p className="text-[10.5px] leading-snug text-[var(--text-muted)]">
                      Claude Code reports its 5-hour and weekly limit windows while a reply
                      runs; they appear here automatically after the next Claude Code turn.
                    </p>
                  )}
                {cliUsage && !cliUsage.error && cliUsage.windows.length === 0 && !cliUsage.summaryText && !usageLoading && (
                  <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                    No account limit windows were reported by {cliLabel ?? 'this CLI'}.
                  </p>
                )}
                {!cliUsage && !usageLoading && (
                  <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                    {cliTool === 'claude'
                      ? 'Claude Code reports 5-hour and weekly limits while it runs. Send a message with Claude Code CLI to populate live limits.'
                      : `Open this panel or press Refresh to read ${cliLabel ?? 'CLI'} account limits.`}
                  </p>
                )}
                {cliUsage && (
                  <p className="text-[10px] text-[var(--text-muted)]">
                    Updated {formatRelativeTime(cliUsage.fetchedAt)}
                    {cliUsage.source === 'live' ? ' · reported live by the CLI' : ' · read from the CLI'}
                  </p>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
