import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  Paperclip,
  Boxes,
  Shield,
  SlidersHorizontal,
  Square,
  Upload,
} from 'lucide-react';
import {
  getPermissionModeDescription,
  getPermissionModeLabel,
  getPermissionModeSummary,
  getShortPermissionModeLabel,
  PERMISSION_MODE_LABELS,
} from '../../lib/permissions';
import type { PermissionMode } from '../../types';
import { effortLevelLabel, sortEffortLevels } from '../../lib/effort';
import { ProviderIcon } from '../ProviderIcon';
import { ComposerModelMenu } from './ComposerModelMenu';
import type { ComposerController } from './useComposerController';

export function ComposerControls({ ctx }: { ctx: ComposerController }) {
  const {
    draft,
    modelMenuOpen,
    setModelMenuOpen,
    attachMenuOpen,
    setAttachMenuOpen,
    attachSearch,
    setAttachSearch,
    moreMenuOpen,
    setMoreMenuOpen,
    modelMenuRef,
    attachMenuRef,
    moreMenuRef,
    modelButtonRef,
    attachButtonRef,
    fileInputRef,
    activeThread,
    settings,
    activeThreadId,
    isRunning,
    workspacePath,
    attachedFiles,
    stopStreaming,
    setThreadEffort,
    attachFileFromTree,
    selectWorkspaceFolder,
    currentProviderId,
    providerUnset,
    currentIsCli,
    providerChecking,
    needsProviderSetup,
    effectiveSubagentsEnabled,
    toggleThreadSubagents,
    filteredFiles,
    canSend,
    handlePermissionChange,
    handleSubmit,
    handleMenuArrowNav,
    currentModel,
    handleBrowserFiles,
    handleUploadFiles,
    currentPresetKey,
    currentLabel,
    modelButtonLabel,
    effortOptions,
    currentEffort,
    antigravityEffortRequired,
    effortSelectionMissing,
    effectivePermissionMode,
    permissionCliKey,
    permissionsLocked,
  } = ctx;

  return (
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
                    aria-label="Stop this run and clear queued messages"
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
                  disabled={!draft.trim() || effortSelectionMissing}
                  onClick={handleSubmit}
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[var(--bg-elevated)] disabled:text-[var(--text-muted)] disabled:opacity-100 ${
                    canSend
                      ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)]'
                      : 'border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  }`}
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
  );
}
