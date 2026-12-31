import {
  CircleHelp,
  Clock,
  FileCode2,
  FileText,
  Film,
  Loader2,
  MessageSquare,
  Plug,
  Shield,
  Upload,
  X,
  Target,
} from 'lucide-react';
import type { } from '../types';
import { useComposerController } from './composer/useComposerController';
import { ComposerSlashMenu } from './composer/ComposerSlashMenu';
import { ComposerMentionMenu } from './composer/ComposerMentionMenu';
import { ComposerControls } from './composer/ComposerControls';
import { ComposerFooter } from './composer/ComposerFooter';
import { MAX_GOAL_STEPS } from '../lib/goals';
export function ComposerBar() {
  const ctx = useComposerController();
  const {
    draft,
    textareaRef,
    isDraggingFiles,
    previewAttachment,
    setPreviewAttachment,
    compactPlaceholder,
    activeThread,
    settings,
    activeThreadId,
    isRunning,
    runState,
    queuedMessages,
    workspacePath,
    stopSubagent,
    attachedFiles,
    pendingImages,
    pendingDocuments,
    removeQueuedMessage,
    removeAttachment,
    removePendingImage,
    removePendingDocument,
    updateSettings,
    setSettingsOpen,
    setHelpOpen,
    currentProviderId,
    providerUnset,
    currentProvider,
    currentIsCli,
    needsProviderSetup,
    runningSubagents,
    formatSubagentElapsed,
    updateDraft,
    handleKeyDown,
    currentCliConnection,
    handleBrowserFiles,
    currentConnectionLabel,
    mentionMatch,
    mentionSuggestions,
  } = ctx;

  return (
    <div
      id="nexus-composer"
      className={`shrink-0 ${
        (activeThread?.messages.length ?? 0) > 0
          ? 'border-t border-[var(--border-subtle)]'
          : ''
      } bg-[var(--bg-canvas)] px-4 pb-4 pt-3`}
    >
      <div className="@container mx-auto w-full max-w-3xl">
        {settings.promptMode === 'chat' && (!currentIsCli || providerUnset) && (
          <div
            id="chat-mode-notice"
            role="status"
            className="mb-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-2 text-[11px] leading-snug text-[var(--text-secondary)]"
          >
            <MessageSquare
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              Chat mode: file, web, command and subagent tools are off — NexusAgent
              answers from the conversation only.
            </span>
            <button
              type="button"
              id="chat-mode-switch-btn"
              onClick={() => updateSettings({ promptMode: 'agentic' })}
              className="inline-flex min-h-7 shrink-0 items-center rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 text-[11px] font-semibold text-[var(--accent-text)] transition-colors hover:border-[var(--accent)]"
            >
              Switch to Agent mode
            </button>
          </div>
        )}
        {runningSubagents.length > 0 && (
          <div
            id="active-subagents-strip"
            className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-[var(--text-muted)]"
          >
            {runningSubagents.map((sub) => (
              <span
                key={sub.id}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-2 pr-1 text-[var(--text-secondary)]"
              >
                <Loader2
                  className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span className="max-w-[220px] truncate font-medium">{sub.label}</span>
                <span className="sr-only"> running</span>
                {sub.model && (
                  <span className="hidden max-w-[140px] truncate font-mono text-[11px] text-[var(--text-muted)] @max-[520px]:hidden">
                    {sub.model}
                  </span>
                )}
                <span
                  className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]"
                  title="Elapsed time"
                >
                  {formatSubagentElapsed(sub.startedAt)}
                </span>
                <button
                  type="button"
                  onClick={() => stopSubagent(activeThreadId, sub.id)}
                  aria-label={`Stop ${sub.label}`}
                  title={`Stop ${sub.label}`}
                  className="inline-flex min-h-7 items-center rounded px-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--danger)]"
                >
                  Stop
                </button>
              </span>
            ))}
          </div>
        )}
        <div
          className={`relative rounded-xl border bg-[var(--bg-input)] transition-colors focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent)]/25 ${
            isDraggingFiles
              ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/25'
              : 'border-[var(--border-strong)]'
          }`}
        >
          {isDraggingFiles && (
            <div className="pointer-events-none absolute inset-0 z-[var(--z-overlay)] flex items-center justify-center rounded-xl bg-[var(--bg-input)]/90 text-[13px] font-medium text-[var(--accent-text)]">
              Drop files to attach
            </div>
          )}
          {/* Attached workspace files */}
          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {attachedFiles.map((file) => (
                <span
                  key={file.path}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                  title={
                    file.referenceOnly
                      ? `${file.name} — passed to the CLI agent by local path, not inlined`
                      : file.source === 'upload'
                        ? `${file.name} — uploaded from your computer`
                        : file.relativePath
                  }
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAttachment({
                        kind: 'text',
                        name: file.name,
                        content: file.content,
                      })
                    }
                    disabled={file.referenceOnly || !file.content}
                    className="inline-flex items-center gap-1.5 text-left disabled:cursor-default"
                    title={
                      file.referenceOnly || !file.content
                        ? undefined
                        : `Preview ${file.name}`
                    }
                  >
                    {file.referenceOnly ? (
                      <Film className="h-3 w-3 text-[var(--accent)]" />
                    ) : file.source === 'upload' ? (
                      <Upload className="h-3 w-3 text-[var(--accent)]" />
                    ) : (
                      <FileCode2 className="h-3 w-3 text-[var(--accent)]" />
                    )}
                    <span className="max-w-[180px] truncate">{file.name}</span>
                  </button>
                  {file.referenceOnly && (
                    <span className="rounded-md bg-[var(--accent-soft)] px-1 text-[11px] font-semibold text-[var(--accent-text)]">
                      path
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeAttachment(file.path)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove attachment"
                    aria-label={`Remove attachment ${file.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {needsProviderSetup && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2 text-[12px] leading-snug">
              <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
                <Plug
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="font-medium text-[var(--text-primary)]">
                    {currentConnectionLabel ?? currentProvider.shortName}
                  </span>
                  {currentIsCli
                    ? ' isn’t installed or signed in yet.'
                    : ' isn’t connected yet.'}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setHelpOpen(true)}
                  title="How NexusAgent works"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  <CircleHelp className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                  Help
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true, currentIsCli ? 'clis' : currentProviderId)}
                  className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Set up in Settings
                </button>
              </span>
            </div>
          )}

          <ComposerSlashMenu ctx={ctx} />

          <ComposerMentionMenu ctx={ctx} />
          {mentionMatch && mentionSuggestions.length === 0 && (
            <div className="mx-2 mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] text-[var(--text-muted)]">
              {workspacePath
                ? `No files or subagents match “${mentionMatch.query}”.`
                : 'Open a project folder to mention workspace files or subagents.'}
            </div>
          )}

          {pendingDocuments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {pendingDocuments.map((doc) => (
                <span
                  key={doc.id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 pr-2 text-[11px] text-[var(--text-secondary)]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAttachment({
                        kind: 'text',
                        name: doc.name,
                        content: doc.text?.trim()
                          ? doc.text
                          : 'No selectable text could be extracted from this PDF (it may be scanned images).',
                      })
                    }
                    className="inline-flex items-center gap-1.5 text-left"
                    title={`Preview ${doc.name}`}
                  >
                    <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span className="max-w-[160px] truncate">{doc.name}</span>
                    {doc.pages ? (
                      <span className="rounded-md bg-[var(--accent-soft)] px-1 text-[11px] font-semibold text-[var(--accent-text)]">
                        {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => removePendingDocument(doc.id)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove PDF"
                    aria-label={`Remove PDF ${doc.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {pendingImages.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {pendingImages.map((img) => (
                <span
                  key={img.id}
                  className="relative inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 pr-2 text-[11px] text-[var(--text-secondary)]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAttachment({
                        kind: 'image',
                        name: img.name,
                        src: `data:${img.mimeType};base64,${img.data}`,
                      })
                    }
                    className="shrink-0"
                    title={`Preview ${img.name}`}
                  >
                    <img
                      src={`data:${img.mimeType};base64,${img.data}`}
                      alt={img.name}
                      className="h-8 w-8 rounded-md object-cover"
                    />
                  </button>
                  <span className="max-w-[120px] truncate">{img.name}</span>
                  <button
                    type="button"
                    onClick={() => removePendingImage(img.id)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove image"
                    aria-label={`Remove image ${img.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {previewAttachment && (
            <div className="absolute inset-x-2 bottom-full z-[var(--z-overlay)] mb-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)]">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {previewAttachment.name}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewAttachment(null)}
                  className="rounded-md p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  title="Close preview"
                  aria-label="Close attachment preview"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {previewAttachment.kind === 'image' ? (
                <div className="flex max-h-64 items-center justify-center overflow-auto p-2">
                  <img
                    src={previewAttachment.src}
                    alt={previewAttachment.name}
                    className="max-h-60 max-w-full rounded-md object-contain"
                  />
                </div>
              ) : (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-snug text-[var(--text-secondary)]">
                  {previewAttachment.content}
                </pre>
              )}
            </div>
          )}

          {queuedMessages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Clock className="h-3 w-3" aria-hidden="true" />
                Queued ({queuedMessages.length})
              </span>
              {queuedMessages.map((item) => (
                <span
                  key={item.id}
                  className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  title={item.text}
                >
                  <span className="truncate">{item.text}</span>
                  <button
                    type="button"
                    onClick={() => removeQueuedMessage(activeThreadId, item.id)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--danger)]"
                    title="Remove queued message"
                    aria-label="Remove queued message"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {isRunning && runState && (
            <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2 text-[12px] text-[var(--text-secondary)]">
              {runState.status === 'waiting_approval' ? (
                <Shield className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
              ) : (
                <Loader2
                  className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">
                {runState.status === 'waiting_approval'
                  ? 'Waiting for your approval…'
                  : runState.status === 'stopping'
                    ? 'Stopping…'
                    : runState.activity
                      ? `${runState.activity.label}${runState.activity.detail ? ` · ${runState.activity.detail}` : ''}`
                      : 'Working…'}
              </span>
              <span className="hidden shrink-0 text-[11px] text-[var(--text-muted)] sm:inline">
                Keep typing — follow-ups are queued.
              </span>
            </div>
          )}

          {activeThread?.goal && (
            <div
              data-testid="goal-strip"
              className="mb-1.5 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]"
            >
              <Target className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={activeThread.goal.objective}>
                <span className="font-semibold text-[var(--text-primary)]">
                  Goal · {activeThread.goal.status}
                  {activeThread.goal.status === 'active'
                    ? ` · checkpoint ${activeThread.goal.steps}/${MAX_GOAL_STEPS}`
                    : ''}
                </span>
                {' — '}
                {activeThread.goal.objective}
                {activeThread.goal.note ? ` · ${activeThread.goal.note}` : ''}
              </span>
            </div>
          )}

          {/* Auto-expanding textarea */}
          <textarea name="composerbar-composer-input"
            id="composer-input"
            data-no-focus-ring
            aria-label="Message NexusAgent"
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => {
              const pastedFiles = Array.from(e.clipboardData.files ?? []);
              if (pastedFiles.length > 0) {
                e.preventDefault();
                void handleBrowserFiles(pastedFiles);
              }
            }}
            placeholder={
              isRunning
                ? compactPlaceholder
                  ? 'Queue a follow-up…'
                  : 'Queue a follow-up — it runs when this turn finishes…'
                : currentIsCli && currentCliConnection?.key === 'connected'
                  ? compactPlaceholder
                    ? `Message ${currentProvider.shortName}…`
                    : `Message ${currentProvider.shortName} inside your workspace…`
                  : compactPlaceholder
                    ? 'Message NexusAgent…'
                    : settings.promptMode === 'chat'
                      ? 'Ask NexusAgent to explain or discuss…'
                      : 'Ask NexusAgent to code, explain, or propose edits…'
            }
            className="block max-h-[180px] min-h-[42px] w-full resize-none bg-transparent px-4 pt-3 pb-1.5 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          {/* Bottom controls bar — one clean row: attach, permissions and subagents on the left; effort, model and send on the right. */}
          <ComposerControls ctx={ctx} />
        </div>

        {/* Footer: one quiet status line under the composer — folder & context on the left, hints & Compact on the right. */}
        <ComposerFooter ctx={ctx} />
      </div>
    </div>
  );
}
