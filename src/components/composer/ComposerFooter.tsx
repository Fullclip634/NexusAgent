import {
  FolderOpen,
  Plug,
} from 'lucide-react';
import type { } from '../../types';
import { UsagePanel } from '../UsagePanel';
import type { ComposerController } from './useComposerController';

export function ComposerFooter({ ctx }: { ctx: ComposerController }) {
  const {
    usagePanelOpen,
    setUsagePanelOpen,
    usagePanelRef,
    activeThread,
    settings,
    threadPricing,
    monthlySpend,
    isRunning,
    refreshCliUsage,
    workspacePath,
    workspaceFolderName,
    selectWorkspaceFolder,
    compactActiveThread,
    isCompacting,
    mcpStatus,
    redoStack,
    redoLastUndo,
    providerUnset,
    currentProvider,
    currentIsCli,
    currentCliToolKey,
    currentModelLabel,
    hasMessages,
    contextWindowResolution,
    contextStats,
    activeCliUsage,
    activeCliUsageLoading,
    mentionMatch,
    unresolvedMentions,
  } = ctx;

  // The "@ file or subagent · / for commands" line is training wheels: it
  // disappears once the thread has a few sends so the footer stays quiet.
  const userSendCount = (activeThread?.messages ?? []).filter(
    (message) => message.role === 'user',
  ).length;
  const showComposerHint = userSendCount < 5;

  return (
        <div className="mt-1.5 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-1 text-[12px] text-[var(--text-muted)]">
          <div ref={usagePanelRef} className="relative flex min-w-0 items-center gap-1.5">
            {workspacePath && (
            <button
              type="button"
              id="composer-workspace-chip"
              onClick={() => void selectWorkspaceFolder()}
              title={
                workspacePath
                  ? `Workspace: ${workspacePath} — click to switch folder`
                  : 'No project folder open — file tools are off until you open one. Click to choose a folder.'
              }
              aria-label={
                workspacePath
                  ? `Workspace folder: ${workspaceFolderName}. Click to switch folder.`
                  : 'Open folder — no project folder open. Click to open a folder.'
              }
              className={`inline-flex min-h-7 min-w-0 max-w-[180px] items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-[var(--bg-elevated)] @max-[620px]:max-w-[118px] ${
                workspacePath
                  ? 'hover:text-[var(--text-secondary)]'
                  : 'text-[var(--accent-text)] hover:text-[var(--accent-text)]'
              }`}
            >
              <FolderOpen
                className="h-3 w-3 shrink-0 text-[var(--accent)]"
                aria-hidden="true"
              />
              <span className="truncate">{workspaceFolderName}</span>
            </button>
            )}
            {!providerUnset && (
              <>
                {workspacePath && (
                  <span aria-hidden="true" className="text-[var(--border-strong)]">
                    ·
                  </span>
                )}
                <button
                  type="button"
                  id="context-meter-btn"
                  onClick={() => setUsagePanelOpen((open) => !open)}
                  aria-expanded={usagePanelOpen}
                  aria-controls={usagePanelOpen ? 'usage-panel' : undefined}
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-secondary)]"
                  title="Context window usage — ≥ means reported by the provider, ≈ is a local estimate. Also shows thread token totals and CLI account limits."
                >
                  <span>{contextStats.label}</span>
                  {contextStats.pct !== null && (
                    <span className="h-1 w-14 overflow-hidden rounded-full bg-[var(--border-subtle)]">
                      <span
                        className={`block h-full rounded-full ${
                          contextStats.pct >= 85
                            ? 'bg-[var(--danger)]'
                            : contextStats.pct >= 65
                              ? 'bg-[var(--warning)]'
                              : 'bg-[var(--accent)]'
                        }`}
                        style={{ width: `${contextStats.pct}%` }}
                      />
                    </span>
                  )}
                </button>
              </>
            )}
            {mcpStatus && mcpStatus.total > 0 && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden text-[var(--border-strong)] sm:inline"
                >
                  ·
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 px-0.5 ${
                    mcpStatus.connected === 0
                      ? 'text-[var(--danger)]'
                      : mcpStatus.errors.length > 0
                        ? 'text-[var(--warning)]'
                        : 'text-[var(--text-muted)]'
                  }`}
                  title={
                    mcpStatus.errors.length > 0
                      ? `MCP: ${mcpStatus.connected}/${mcpStatus.total} connected · ${mcpStatus.tools} tools\n${mcpStatus.errors.join('\n')}`
                      : `MCP: ${mcpStatus.connected}/${mcpStatus.total} connected · ${mcpStatus.tools} tools ready`
                  }
                >
                  <Plug className="h-3 w-3" aria-hidden="true" />
                  MCP {mcpStatus.connected}/{mcpStatus.total}
                </span>
              </>
            )}
            {usagePanelOpen && (
              <UsagePanel
                modelLabel={
                  providerUnset
                    ? 'No model selected'
                    : currentModelLabel || currentProvider.shortName
                }
                isCli={currentIsCli}
                cliTool={currentCliToolKey}
                contextStats={contextStats}
                contextWindowSource={contextWindowResolution.source}
                messages={activeThread?.messages ?? []}
                cliUsage={activeCliUsage}
                usageLoading={activeCliUsageLoading}
                pricing={threadPricing}
                monthlySpend={monthlySpend}
                monthlyBudgetUsd={settings.monthlyBudgetUsd}
                onRefresh={() => {
                  if (currentCliToolKey) void refreshCliUsage(currentCliToolKey);
                }}
                onClose={() => setUsagePanelOpen(false)}
              />
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5">
            {!mentionMatch && unresolvedMentions.length > 0 && (
              <span
                className="truncate font-medium text-[var(--warning)]"
                title={`Not found in this workspace: ${unresolvedMentions.map((m) => `@${m}`).join(', ')}`}
              >
                Not found: {unresolvedMentions.map((m) => `@${m}`).join(', ')}
              </span>
            )}
            {showComposerHint && (
              <>
                <span className="hidden truncate sm:inline">
                  @ file or subagent · / for commands
                </span>
                <span
                  aria-hidden="true"
                  className="hidden text-[var(--border-strong)] sm:inline"
                >
                  ·
                </span>
              </>
            )}
            {redoStack.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => void redoLastUndo()}
                  className="inline-flex min-h-7 items-center rounded-md px-1.5 py-0.5 font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  title={`Redo: ${redoStack[redoStack.length - 1]?.label ?? 'last undo'}`}
                >
                  Redo
                </button>
                <span aria-hidden="true" className="text-[var(--border-strong)]">
                  ·
                </span>
              </>
            )}
            <button
              type="button"
              disabled={isCompacting || isRunning || !hasMessages}
              onClick={() => void compactActiveThread()}
              className="inline-flex min-h-7 items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
              title={
                hasMessages
                  ? 'Compact: summarize older turns into a short recap to free context space (/compact). Recent messages are kept as-is.'
                  : 'Nothing to compact yet — send a message first'
              }
            >
              {isCompacting ? 'Compacting…' : 'Compact'}
            </button>
          </div>
        </div>
  );
}
