import { } from 'react-dom';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  CircleHelp,
  Clock,
  FileCode2,
  FileText,
  FolderOpen,
  Film,
  Loader2,
  MessageSquare,
  Paperclip,
  Plug,
  Boxes,
  Shield,
  SlidersHorizontal,
  Square,
  Upload,
  X,
} from 'lucide-react';
import {
  getPermissionModeDescription,
  getPermissionModeLabel,
  getPermissionModeSummary,
  getShortPermissionModeLabel,
  PERMISSION_MODE_LABELS,
} from '../lib/permissions';
import { } from '../lib/providerReadiness';
import { } from '../lib/base64';
import type { PermissionMode } from '../types';
import { } from '../lib/projectContext';
import { } from '../lib/cliUsage';
import { } from '../lib/errors';
import { effortLevelLabel, sortEffortLevels } from '../lib/effort';
import { } from '../store/useAppStore';
import { ProviderIcon } from './ProviderIcon';
import { UsagePanel } from './UsagePanel';
import { useComposerController } from './composer/useComposerController';
import { ComposerSlashMenu } from './composer/ComposerSlashMenu';
import { ComposerMentionMenu } from './composer/ComposerMentionMenu';
import { ComposerModelMenu } from './composer/ComposerModelMenu';

export function ComposerBar() {
  const ctx = useComposerController();
  const {
    draft,
    modelMenuOpen,
    setModelMenuOpen,
    attachMenuOpen,
    setAttachMenuOpen,
    attachSearch,
    setAttachSearch,
    usagePanelOpen,
    setUsagePanelOpen,
    moreMenuOpen,
    setMoreMenuOpen,
    textareaRef,
    modelMenuRef,
    attachMenuRef,
    usagePanelRef,
    moreMenuRef,
    modelButtonRef,
    attachButtonRef,
    fileInputRef,
    isDraggingFiles,
    previewAttachment,
    setPreviewAttachment,
    compactPlaceholder,
    activeThread,
    settings,
    threadPricing,
    monthlySpend,
    activeThreadId,
    isRunning,
    runState,
    queuedMessages,
    refreshCliUsage,
    workspacePath,
    workspaceFolderName,
    stopSubagent,
    attachedFiles,
    pendingImages,
    pendingDocuments,
    stopStreaming,
    setThreadEffort,
    removeQueuedMessage,
    attachFileFromTree,
    removeAttachment,
    removePendingImage,
    removePendingDocument,
    selectWorkspaceFolder,
    updateSettings,
    compactActiveThread,
    isCompacting,
    mcpStatus,
    redoStack,
    redoLastUndo,
    setSettingsOpen,
    setHelpOpen,
    currentProviderId,
    providerUnset,
    currentProvider,
    currentIsCli,
    currentCliToolKey,
    providerChecking,
    needsProviderSetup,
    runningSubagents,
    formatSubagentElapsed,
    effectiveSubagentsEnabled,
    toggleThreadSubagents,
    filteredFiles,
    updateDraft,
    canSend,
    handlePermissionChange,
    handleSubmit,
    handleKeyDown,
    handleMenuArrowNav,
    currentModel,
    currentCliConnection,
    handleBrowserFiles,
    handleUploadFiles,
    currentConnectionLabel,
    currentPresetKey,
    currentModelLabel,
    currentLabel,
    modelButtonLabel,
    effortOptions,
    currentEffort,
    antigravityEffortRequired,
    effortSelectionMissing,
    effectivePermissionMode,
    permissionCliKey,
    permissionsLocked,
    hasMessages,
    contextWindowResolution,
    contextStats,
    activeCliUsage,
    activeCliUsageLoading,
    mentionMatch,
    mentionSuggestions,
    unresolvedMentions,
  } = ctx;

  return (
    <div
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
          <div className="flex items-center gap-2 px-2.5 pb-2.5 pt-1 @max-[620px]:gap-1.5">
            <div className="flex min-w-0 shrink-0 items-center gap-1.5 @max-[620px]:gap-1">
              {/* Attach files button */}
              <div className="relative" ref={attachMenuRef}>
                <button
                  id="attach-context-btn"
                  ref={attachButtonRef}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={attachMenuOpen}
                  aria-label="Attach files"
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  title="Attach workspace files to prompt"
                >
                  <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                {attachMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attach workspace files"
                    onKeyDown={(e) => handleMenuArrowNav(e, '[role="menuitem"]')}
                    className="absolute bottom-10 left-0 z-[var(--z-popover)] w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
                  >
                    <div className="border-b border-[var(--border-subtle)] p-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void handleUploadFiles()}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-canvas)]"
                      >
                        <Upload className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                            Upload files from computer…
                          </span>
                          <span className="block text-[11px] leading-snug text-[var(--text-muted)]">
                            Text, images (PNG, JPEG, WebP, GIF · up to 1.8 MB each),
                            PDFs and Office files (Word, Excel, PowerPoint · up to
                            10 MB each) are sent with the message. Video and audio
                            are passed to local CLI agents by path.
                          </span>
                        </span>
                      </button>
                    </div>
                    {!workspacePath ? (
                      <div className="p-3 text-[12px] text-[var(--text-secondary)]">
                        <p className="mb-2 leading-relaxed">
                          Open a workspace folder to also attach project files by path.
                        </p>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            void selectWorkspaceFolder();
                          }}
                          className="w-full rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                        >
                          Select Folder
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="border-b border-[var(--border-subtle)] p-2">
                          <input name="composerbar-filter-workspace-files"
                            // biome-ignore lint/a11y/noAutofocus: the attach popover opens on demand; focus search immediately
                            autoFocus
                            aria-label="Filter workspace files"
                            value={attachSearch}
                            onChange={(e) => setAttachSearch(e.target.value)}
                            placeholder="Filter workspace files…"
                            className="w-full rounded-lg bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                          />
                        </div>
                        <div className="max-h-56 overflow-y-auto p-1">
                          {filteredFiles.length === 0 ? (
                            <p className="px-2.5 py-3 text-center text-[12px] text-[var(--text-muted)]">
                              No matching files
                            </p>
                          ) : (
                            filteredFiles.map((file) => {
                              const already = attachedFiles.some(
                                (a) => a.path === file.path,
                              );
                              return (
                                <button
                                  key={file.path}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    void attachFileFromTree(file);
                                    setAttachMenuOpen(false);
                                    setAttachSearch('');
                                  }}
                                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] focus:bg-[var(--bg-canvas)] focus:text-[var(--text-primary)] focus:outline-none"
                                >
                                  <span className="truncate font-mono">
                                    {file.relativePath}
                                  </span>
                                  {already && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                  )}
                                </button>
                              );
                            })
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              <input
                ref={fileInputRef}
                id="composer-file-input"
                name="composerFiles"
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void handleBrowserFiles(files);
                }}
              />

              {/* Permissions and Subagents pills. In compact mode they move into the More popover. */}
              <div className="flex items-center gap-1.5 @max-[620px]:gap-1 @max-[470px]:hidden">
                <span
                  aria-hidden="true"
                  className="mx-0.5 h-5 w-px shrink-0 bg-[var(--border-subtle)]"
                />
                <div
                  className={`relative flex h-8 shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-2 pr-1.5 transition-colors hover:border-[var(--border-strong)] ${
                    permissionsLocked ? 'cursor-not-allowed opacity-60' : ''
                  }`}
                  title={
                    permissionsLocked
                      ? 'Permissions are ignored in Chat mode. Switch to Agent mode to use them.'
                      : `${getPermissionModeSummary(
                          effectivePermissionMode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}\n${getPermissionModeDescription(
                          effectivePermissionMode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}`
                  }
                >
                  <Shield className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                  <select name="composerbar-permissions"
                    aria-label="Permissions"
                    disabled={permissionsLocked}
                    value={effectivePermissionMode}
                    onChange={(e) =>
                      void handlePermissionChange(e.target.value as PermissionMode)
                    }
                    className="h-8 max-w-[104px] cursor-pointer appearance-none bg-transparent pl-1.5 pr-4 text-[12px] font-medium text-[var(--text-primary)] outline-none disabled:cursor-not-allowed"
                  >
                    {(Object.keys(PERMISSION_MODE_LABELS) as PermissionMode[]).map((mode) => (
                      <option
                        key={mode}
                        value={mode}
                        title={getPermissionModeLabel(
                          mode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        {getShortPermissionModeLabel(
                          mode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                </div>
                {!currentIsCli && workspacePath && (
                  <button
                    type="button"
                    id="composer-subagents-chip"
                    onClick={toggleThreadSubagents}
                    aria-pressed={effectiveSubagentsEnabled}
                    aria-label={
                      settings.subagentsAuto
                        ? `Subagents: automatic via Settings. Thread override ${activeThread?.subagentsEnabled ? 'on' : 'off'}.`
                        : `Subagents: ${effectiveSubagentsEnabled ? 'on' : 'off'} for this thread. Click to ${effectiveSubagentsEnabled ? 'turn off' : 'turn on'}.`
                    }
                    title={
                      settings.subagentsAuto
                        ? 'Automatic subagent delegation is on in Settings → Agent & Behavior. This chip toggles the per-thread override.'
                        : 'Let the model spawn subagents on its own for this thread. Off by default: mention @explore, @plan, @general or @custom-agent in a message to allow subagents for that message only.'
                    }
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
                      effectiveSubagentsEnabled
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                    Subagents
                  </button>
                )}
              </div>
            </div>

            <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5 @max-[620px]:gap-1 @max-[470px]:gap-1.5">
              {effortOptions.length > 0 && (
                <div
                  className={`relative flex h-8 shrink-0 items-center rounded-lg border bg-[var(--bg-elevated)] pl-2 pr-1.5 transition-colors @max-[470px]:hidden ${
                    effortSelectionMissing
                      ? 'border-[var(--warning)]'
                      : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                  title={
                    effortSelectionMissing
                      ? 'Required: choose a reasoning effort for this Antigravity model before sending'
                      : 'Reasoning effort for this thread'
                  }
                >
                  <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)] @max-[620px]:hidden">
                    Effort{effortSelectionMissing ? ' *' : ''}
                  </span>
                  <select name="composerbar-field-1790"
                    aria-label={
                      antigravityEffortRequired
                        ? 'Reasoning effort (required)'
                        : 'Reasoning effort'
                    }
                    aria-required={effortSelectionMissing || undefined}
                    value={effortOptions.includes(currentEffort) ? currentEffort : ''}
                    onChange={(e) => setThreadEffort(e.target.value || undefined)}
                    className="h-8 max-w-[96px] cursor-pointer appearance-none bg-transparent pl-1.5 pr-4 text-[12px] font-medium text-[var(--text-primary)] outline-none"
                  >
                    {effortSelectionMissing ? (
                      <option
                        value=""
                        disabled
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        Choose effort…
                      </option>
                    ) : !antigravityEffortRequired ? (
                      <option
                        value=""
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        Default
                      </option>
                    ) : null}
                    {sortEffortLevels(effortOptions).map((level) => (
                      <option
                        key={level}
                        value={level}
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        {effortLevelLabel(level)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                </div>
              )}

              {/* Unified Agent & Auth Switcher */}
              <div className="relative min-w-0 shrink-0 max-w-[260px] @max-[620px]:min-w-[104px] @max-[620px]:flex-1 @max-[470px]:min-w-[72px]" ref={modelMenuRef}>
                <button
                  id="model-switcher-btn"
                  ref={modelButtonRef}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={modelMenuOpen}
                  onClick={() => setModelMenuOpen((v) => !v)}
                  title={
                    providerUnset
                      ? 'Choose a model to start chatting'
                      : needsProviderSetup
                        ? `${currentLabel} — not set up yet. Pick a connected model or finish setup.`
                        : isRunning
                          ? `${currentLabel} · changes apply to your next message`
                          : currentLabel
                  }
                  className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
                >
                  {providerUnset ? (
                    <Boxes
                      className="h-[15px] w-[15px] shrink-0 text-[var(--text-muted)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <ProviderIcon
                      providerId={currentProviderId}
                      preset={currentPresetKey}
                      model={currentModel}
                      size={15}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate text-left">{modelButtonLabel}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                </button>

                <ComposerModelMenu ctx={ctx} />
              </div>
              {/* Compact-mode overflow: permissions, subagents, reasoning effort. */}
              <div className="relative hidden shrink-0 @max-[470px]:block" ref={moreMenuRef}>
                <button
                  id="composer-more-btn"
                  type="button"
                  aria-label="More composer options"
                  aria-haspopup="dialog"
                  aria-expanded={moreMenuOpen}
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  title="Permissions, subagents and reasoning effort"
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                    moreMenuOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {moreMenuOpen && (
                  <div
                    role="dialog"
                    aria-label="More composer options"
                    className="absolute right-0 bottom-10 z-[var(--z-popover)] w-[300px] max-w-[calc(100vw-2rem)] space-y-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 shadow-[var(--shadow-popover)] animate-fade-in"
                  >
                    <div>
                      <label
                        htmlFor="composer-more-permissions"
                        className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                      >
                        Permissions
                      </label>
                      <select name="composerbar-composer-more-permissions"
                        id="composer-more-permissions"
                        aria-label="Permissions"
                        disabled={permissionsLocked}
                        value={effectivePermissionMode}
                        onChange={(e) => {
                          void handlePermissionChange(e.target.value as PermissionMode);
                          setMoreMenuOpen(false);
                        }}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {(Object.keys(PERMISSION_MODE_LABELS) as PermissionMode[]).map((mode) => (
                          <option key={mode} value={mode}>
                            {getShortPermissionModeLabel(
                              mode,
                              permissionCliKey,
                              settings.cliApprovalBridge !== false,
                            )}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                        {permissionsLocked
                          ? 'Permissions are ignored in Chat mode. Switch to Agent mode to use them.'
                          : getPermissionModeDescription(
                              effectivePermissionMode,
                              permissionCliKey,
                              settings.cliApprovalBridge !== false,
                            )}
                      </p>
                    </div>
                    {!currentIsCli && workspacePath && (
                      <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                        <div className="min-w-0">
                          <div
                            id="composer-more-subagents-label"
                            className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                          >
                            Subagents
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                            Let the model spawn subagents for this thread.
                          </p>
                        </div>
                        <button
                          type="button"
                          id="composer-more-subagents"
                          role="switch"
                          aria-checked={effectiveSubagentsEnabled}
                          aria-labelledby="composer-more-subagents-label"
                          onClick={toggleThreadSubagents}
                          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                            effectiveSubagentsEnabled
                              ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                              : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                          }`}
                        >
                          <span
                            className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                              effectiveSubagentsEnabled
                                ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                                : 'translate-x-0 bg-[var(--text-muted)]'
                            }`}
                          />
                        </button>
                      </div>
                    )}
                    {effortOptions.length > 0 && (
                      <div className="border-t border-[var(--border-subtle)] pt-3">
                        <label
                          htmlFor="composer-more-effort"
                          className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                        >
                          Reasoning effort{effortSelectionMissing ? ' *' : ''}
                        </label>
                        <select name="composerbar-composer-more-effort"
                          id="composer-more-effort"
                          aria-label={
                            antigravityEffortRequired
                              ? 'Reasoning effort (required)'
                              : 'Reasoning effort'
                          }
                          aria-required={effortSelectionMissing || undefined}
                          value={effortOptions.includes(currentEffort) ? currentEffort : ''}
                          onChange={(e) => {
                            setThreadEffort(e.target.value || undefined);
                            setMoreMenuOpen(false);
                          }}
                          className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                          {effortSelectionMissing ? (
                            <option value="" disabled>
                              Choose effort…
                            </option>
                          ) : !antigravityEffortRequired ? (
                            <option value="">Default</option>
                          ) : null}
                          {sortEffortLevels(effortOptions).map((level) => (
                            <option key={level} value={level}>
                              {effortLevelLabel(level)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                      Applies to this thread. Change the defaults in Settings → Agent &amp;
                      Behavior.
                    </p>
                  </div>
                )}
              </div>

              {/* Send / Stop buttons — high-contrast primary action */}
              <div className="flex shrink-0 items-center gap-1.5">
                {isRunning && (
                  <button
                    id="stop-stream-btn"
                    type="button"
                    onClick={() => stopStreaming(activeThreadId)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
                    title="Stop this run and clear queued messages"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                )}
                <button
                  id="send-message-btn"
                  type="button"
                  disabled={!draft.trim() || !canSend || effortSelectionMissing}
                  onClick={handleSubmit}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[var(--bg-elevated)] disabled:text-[var(--text-muted)] disabled:opacity-100"
                  title={
                    !canSend
                      ? providerChecking
                        ? 'Checking local AI apps…'
                        : providerUnset
                          ? 'Choose a model to send messages'
                          : 'Connect a model to send messages'
                      : isRunning
                        ? 'Queue message (runs after the current turn finishes)'
                        : 'Send message (Enter)'
                  }
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Footer: one quiet status line under the composer — folder & context on the left, hints & Compact on the right. */}
        <div className="mt-1.5 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-1 text-[11px] text-[var(--text-muted)]">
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
            <span className="hidden truncate sm:inline">
              @ file or subagent · / for commands
            </span>
            <span
              aria-hidden="true"
              className="hidden text-[var(--border-strong)] sm:inline"
            >
              ·
            </span>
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
              className="inline-flex min-h-7 items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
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
      </div>
    </div>
  );
}
