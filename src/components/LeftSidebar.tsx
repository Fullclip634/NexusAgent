import { useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Boxes,
  Check,
  Clock,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  Loader2,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { formatRelativeTime } from '../lib/diffUtils';
import { isTauriRuntime } from '../lib/tauriBridge';
import { getModelLabel, getPresetLabel, getProvider, isCliProvider } from '../providers';
import { useAppStore } from '../store/useAppStore';
import { getConnectionPreset } from '../providers';
import type { ApiProviderId, ProviderId } from '../types';
import { CliStatusPanel } from './CliStatusPanel';
import { FileTree } from './FileTree';
import { ProviderIcon } from './ProviderIcon';
import { WorktreeDialog } from './WorktreeDialog';

function formatThreadModel(
  providerId: ProviderId,
  model: string,
  settings: import('../types').AppSettings,
  cliStatuses: import('../types').CliStatus[],
): string {
  if (isCliProvider(providerId)) {
    const short = getProvider(providerId).shortName;
    return model.trim() ? `${short} · ${model.trim()}` : short;
  }
  if (model.trim() && (providerId === 'custom' || providerId.startsWith('openai-compatible:'))) {
    return getModelLabel(providerId, model, settings, cliStatuses);
  }
  return getPresetLabel(providerId, model).replace(/ \((?:API|Responses API)\)$/, '');
}

export function LeftSidebar() {
  const threads = useAppStore((s) => s.threads);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const fileTree = useAppStore((s) => s.fileTree);
  const isLoadingTree = useAppStore((s) => s.isLoadingTree);
  const runningThreadIds = useAppStore((s) => s.runningThreadIds);
  const runStates = useAppStore((s) => s.runStates);
  const threadQueues = useAppStore((s) => s.threadQueues);
  const isCompacting = useAppStore((s) => s.isCompacting);
  const settings = useAppStore((s) => s.settings);
  const providers = settings.providers;
  const cliStatuses = useAppStore((s) => s.cliStatuses);

  const createThread = useAppStore((s) => s.createThread);
  const createThreadInWorktree = useAppStore((s) => s.createThreadInWorktree);
  const selectThread = useAppStore((s) => s.selectThread);
  const renameThread = useAppStore((s) => s.renameThread);
  const toggleThreadMuted = useAppStore((s) => s.toggleThreadMuted);
  const deleteThread = useAppStore((s) => s.deleteThread);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const refreshWorkspaceTree = useAppStore((s) => s.refreshWorkspaceTree);
  const clearWorkspace = useAppStore((s) => s.clearWorkspace);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [worktreeDialogOpen, setWorktreeDialogOpen] = useState(false);
  useEffect(() => {
    if (!confirmDeleteId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDeleteId]);
  const [activeSection, setActiveSection] = useState<'threads' | 'workspace'>('threads');

  const folderName = workspacePath?.split(/[\\/]/).filter(Boolean).pop();
  const workspaceLocked =
    runningThreadIds.includes(activeThreadId) || isCompacting;
  const workspaceLockedHint = workspaceLocked
    ? 'Stop the active run before switching or clearing this workspace.'
    : undefined;

  const beginRename = (id: string, currentTitle: string) => {
    setEditingId(id);
    setDraftTitle(currentTitle);
  };

  const commitRename = () => {
    if (editingId && draftTitle.trim()) {
      renameThread(editingId, draftTitle.trim());
    }
    setEditingId(null);
    setDraftTitle('');
  };

  return (
    <aside
      id="left-sidebar"
      aria-label="Threads and workspace"
      className="@container flex h-full w-full flex-col bg-[var(--bg-sidebar)] text-[var(--text-primary)]"
    >
      {/* Primary action */}
      <div className="flex shrink-0 items-stretch gap-1.5 p-2.5 pb-2">
        <button
          id="new-thread-btn"
          type="button"
          onClick={() => void createThread()}
          title="Create a new thread (other threads keep running in the background)"
          className="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated-hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="truncate">New Thread</span>
        </button>
        <button
          id="new-worktree-thread-btn"
          type="button"
          disabled={!workspacePath}
          onClick={() => setWorktreeDialogOpen(true)}
          title={
            workspacePath
              ? 'New thread in a Git worktree (isolated branch and folder)'
              : 'Open a project folder first to create a worktree'
          }
          aria-label="New thread in a Git worktree"
          className="flex w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--accent)] transition-colors hover:bg-[var(--bg-elevated-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <GitBranchPlus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Live local CLI detection & login panel */}
      <CliStatusPanel />

      {/* Compact section switch */}
      <div className="shrink-0 px-2.5 pb-2">
        <div
          role="tablist"
          aria-label="Sidebar sections"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const next = activeSection === 'threads' ? 'workspace' : 'threads';
            setActiveSection(next);
            document
              .getElementById(`sidebar-tab-${next}`)
              ?.focus();
          }}
          className="grid grid-cols-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
        >
          <button
            id="sidebar-tab-threads"
            type="button"
            role="tab"
            tabIndex={activeSection === 'threads' ? 0 : -1}
            aria-selected={activeSection === 'threads'}
            aria-controls="sidebar-panel-threads"
            onClick={() => setActiveSection('threads')}
            className={`rounded-md py-1 font-medium transition-colors ${
              activeSection === 'threads'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            }`}
          >
            Threads ({threads.length})
          </button>
          <button
            id="sidebar-tab-workspace"
            type="button"
            role="tab"
            tabIndex={activeSection === 'workspace' ? 0 : -1}
            aria-selected={activeSection === 'workspace'}
            aria-controls="sidebar-panel-workspace"
            onClick={() => setActiveSection('workspace')}
            className={`rounded-md py-1 font-medium transition-colors ${
              activeSection === 'workspace'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            }`}
          >
            Workspace
          </button>
        </div>
      </div>

      {/* Main scroll area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {activeSection === 'threads' ? (
          <div
            id="sidebar-panel-threads"
            role="tabpanel"
            aria-labelledby="sidebar-tab-threads"
            className="space-y-0.5"
          >
            {threads.map((thread) => {
              const isActive = thread.id === activeThreadId;
              const isEditing = editingId === thread.id;

              return (
                <div
                  key={thread.id}
                  className={`group relative rounded-lg transition-colors ${
                    isActive
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                  }`}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1 px-2 py-1.5">
                      <input name="leftsidebar-thread-title"
                        // biome-ignore lint/a11y/noAutofocus: inline rename input is revealed by an explicit user action
                        autoFocus
                        aria-label="Thread title"
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename();
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className="min-w-0 flex-1 rounded-md bg-[var(--bg-input)] px-1.5 py-0.5 text-[13px] text-[var(--text-primary)] outline-none ring-1 ring-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={commitRename}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--success)] hover:bg-[var(--bg-canvas)]"
                        title="Save title"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)]"
                        title="Cancel"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="relative flex items-center justify-between py-1.5 pl-2.5 pr-1.5">
                      <button
                        type="button"
                        onClick={() => void selectThread(thread.id)}
                        onDoubleClick={() => beginRename(thread.id, thread.title)}
                        onKeyDown={(e) => {
                          if (e.key === 'F2') {
                            e.preventDefault();
                            beginRename(thread.id, thread.title);
                          }
                        }}
                        title="Open this thread (double-click or F2 to rename)"
                        className="min-w-0 flex-1 text-left"
                      >
                        <div
                          className="truncate text-[13px] font-medium leading-tight"
                          title={thread.title}
                        >
                          {thread.title}
                        </div>
                        {thread.worktreeBranch && (
                          <div
                            className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)]"
                            title={`Git worktree branch: ${thread.worktreeBranch}`}
                          >
                            <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{thread.worktreeBranch}</span>
                          </div>
                        )}
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          {thread.providerUnset ? (
                            <>
                              <Boxes
                                className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 truncate">No model selected</span>
                            </>
                          ) : (
                            <>
                              <ProviderIcon
                                providerId={thread.providerId}
                                preset={
                                  isCliProvider(thread.providerId)
                                    ? undefined
                                    : getConnectionPreset(
                                        thread.providerId as ApiProviderId,
                                        providers[thread.providerId as ApiProviderId],
                                      )?.key
                                }
                                model={thread.model}
                                size={12}
                              />
                              <span className="min-w-0 truncate">
                                {formatThreadModel(thread.providerId, thread.model, settings, cliStatuses)}
                              </span>
                            </>
                          )}
                          <span className="hidden shrink-0 @[250px]:inline">·</span>
                          <span className="hidden shrink-0 @[250px]:inline">
                            {formatRelativeTime(thread.updatedAt)}
                          </span>
                          {thread.muted && (
                            <BellOff
                              className="h-3 w-3 shrink-0"
                              aria-label="Desktop notifications muted"
                            />
                          )}
                          {runningThreadIds.includes(thread.id) && (
                            <span className="inline-flex shrink-0 items-center gap-1 text-[var(--accent-text)]">
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              <span>
                                {runStates[thread.id]?.status === 'waiting_approval'
                                  ? 'Approval'
                                  : runStates[thread.id]?.status === 'stopping'
                                    ? 'Stopping'
                                    : runStates[thread.id]?.activity?.label ?? 'Working'}
                              </span>
                            </span>
                          )}
                          {(threadQueues[thread.id]?.length ?? 0) > 0 && (
                            <span className="inline-flex shrink-0 items-center gap-1 text-[var(--text-muted)]">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              <span>{threadQueues[thread.id]!.length} queued</span>
                            </span>
                          )}
                        </div>
                        {thread.workspacePath && thread.workspacePath !== workspacePath && (
                          <div
                            className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-[var(--text-muted)]"
                            title={`Workspace folder: ${thread.workspacePath}`}
                          >
                            <FolderOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              {thread.workspacePath.split(/[\\/]/).filter(Boolean).pop()}
                            </span>
                          </div>
                        )}
                      </button>

                      <div
                        className="absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-md bg-[var(--bg-elevated)]/95 px-0.5 shadow-sm opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleThreadMuted(thread.id);
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          title={
                            thread.muted
                              ? 'Unmute desktop notifications for this thread'
                              : 'Mute desktop notifications for this thread'
                          }
                          aria-label={
                            thread.muted
                              ? `Unmute desktop notifications for ${thread.title}`
                              : `Mute desktop notifications for ${thread.title}`
                          }
                          aria-pressed={Boolean(thread.muted)}
                        >
                          {thread.muted ? (
                            <BellOff className="h-3.5 w-3.5" />
                          ) : (
                            <Bell className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            beginRename(thread.id, thread.title);
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          title="Rename thread"
                          aria-label={`Rename ${thread.title}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        {confirmDeleteId === thread.id ? (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void deleteThread(thread.id);
                                setConfirmDeleteId(null);
                              }}
                              className="rounded-md bg-[var(--danger-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--danger)]"
                              title="Confirm delete thread"
                            >
                              Delete?
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(null);
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                              title="Cancel delete"
                              aria-label="Cancel delete"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            title={
                              thread.worktreeBranch
                                ? `Delete thread (removes its worktree when clean; branch ${thread.worktreeBranch} is kept)`
                                : 'Delete thread (stops its run if active)'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(thread.id);
                            }}
                            onBlur={() => {
                              setConfirmDeleteId((current) =>
                                current === thread.id ? null : current,
                              );
                            }}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
                            aria-label={`Delete ${thread.title}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div
            id="sidebar-panel-workspace"
            role="tabpanel"
            aria-labelledby="sidebar-tab-workspace"
            className="flex flex-col"
          >
            <div className="flex items-center gap-1.5 px-0.5 pb-2">
              <button
                id="pick-workspace-btn"
                type="button"
                disabled={workspaceLocked}
                title={
                  workspaceLockedHint ??
                  (folderName ? (workspacePath ?? folderName) : 'Open project folder')
                }
                onClick={() => void selectWorkspaceFolder()}
                className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate">
                  {folderName ? `Switch: ${folderName}` : 'Open project folder'}
                </span>
              </button>
              {workspacePath && (
                <>
                  <button
                    type="button"
                    onClick={() => void refreshWorkspaceTree()}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                    title="Refresh file tree"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isLoadingTree ? 'animate-spin' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    disabled={workspaceLocked}
                    onClick={() => void clearWorkspace()}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50"
                    title={workspaceLockedHint ?? 'Close workspace'}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>

            {workspacePath ? (
              <>
                <div
                  className="mb-1 truncate px-1.5 font-mono text-[11px] text-[var(--text-muted)]"
                  title={workspacePath}
                >
                  {workspacePath}
                </div>
                <FileTree nodes={fileTree} />
              </>
            ) : (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[12px] leading-relaxed text-[var(--text-muted)]">
                {isTauriRuntime() ? (
                  <p>
                    Pick a local repository folder to browse files, view them,
                    attach files, and apply AI edits directly to disk.
                  </p>
                ) : (
                  <p>
                    Running in browser preview mode. The folder picker and disk
                    writes are available in the NexusAgent desktop app.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Settings trigger */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] p-2">
        <button
          id="sidebar-settings-btn"
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <Settings className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <span>Settings</span>
        </button>
      </div>

      <WorktreeDialog
        open={worktreeDialogOpen}
        onClose={() => setWorktreeDialogOpen(false)}
        onCreate={createThreadInWorktree}
      />
    </aside>
  );
}
