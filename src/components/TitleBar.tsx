import {
  Bot,
  FolderOpen,
  GitBranch,
  History,
  ListChecks,
  Loader2,
  MessageSquare,
  Moon,
  PanelLeft,
  PanelRight,
  Settings,
  Boxes,
  Sun,
  TerminalSquare,
} from 'lucide-react';
import { getCliConnectionState } from '../lib/cliStatus';
import { modKeyLabel } from '../lib/platform';
import {
  getConnectionLabel,
  getConnectionPreset,
  getModelLabel,
  getProvider,
  isCliProvider,
  isOpenAiCompatibleProviderId,
} from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { ApiProviderId } from '../types';
import { ProviderIcon } from './ProviderIcon';

export function TitleBar() {
  const modKey = modKeyLabel();
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen);
  const isDrawerOpen = useAppStore((s) => s.isDrawerOpen);
  const isTerminalOpen = useAppStore((s) => s.isTerminalOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const setTerminalOpen = useAppStore((s) => s.setTerminalOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setCheckpointsOpen = useAppStore((s) => s.setCheckpointsOpen);
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
  const backgroundTasks = useAppStore((s) => s.backgroundTasks);
  const runningTaskCount = backgroundTasks.filter((task) => task.status === 'running').length;
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const workspacePath = useAppStore((s) => s.workspacePath);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);

  const folderName = workspacePath?.split(/[\\/]/).filter(Boolean).pop();
  const providerUnset = Boolean(activeThread?.providerUnset);
  const provider = activeThread ? getProvider(activeThread.providerId) : null;
  const usingCli = activeThread ? isCliProvider(activeThread.providerId) : false;
  const cliConnection =
    usingCli && activeThread
      ? getCliConnectionState(
          cliStatuses.find(
            (item) =>
              item.provider === getProvider(activeThread.providerId).capabilities.cliToolKey,
          ),
          isDetectingClis,
        )
      : null;
  const cliDotClass =
    cliConnection?.tone === 'success'
      ? 'bg-[var(--success)]'
      : cliConnection?.tone === 'warning'
        ? 'bg-[var(--warning)]'
        : cliConnection?.tone === 'danger'
          ? 'bg-[var(--danger)]'
          : 'bg-[var(--text-muted)]';
  const providerLabel = activeThread
    ? isOpenAiCompatibleProviderId(activeThread.providerId) ||
      activeThread.providerId === 'custom'
      ? getConnectionLabel(activeThread.providerId, settings.providers)
      : provider?.shortName
    : null;

  return (
    <header
      id="nexus-titlebar"
      className="@container flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 select-none"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <button
          id="toggle-sidebar-btn"
          type="button"
          onClick={() => setSidebarOpen(!isSidebarOpen)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title={`${isSidebarOpen ? 'Hide sidebar' : 'Show sidebar'} (${modKey}+Shift+L)`}
          aria-label={isSidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          aria-pressed={isSidebarOpen}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2 pl-0.5">
          <div className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--bg-elevated)] ring-1 ring-[var(--border-strong)]">
            <img src="/nexus-icon.svg" alt="" className="h-4 w-4 rounded-md" />
          </div>
          <span className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] @max-[760px]:hidden">
            NexusAgent
          </span>
        </div>

        <span className="text-[var(--text-muted)] @max-[760px]:hidden">/</span>

        <span
          // flex-1: on a phone the title keeps whatever width the remaining
          // controls leave instead of collapsing to a few unreadable pixels.
          className="min-w-0 flex-1 truncate text-[13px] text-[var(--text-secondary)] max-w-[260px] @max-[1100px]:max-w-[160px]"
          title={activeThread?.title ?? 'Untitled'}
        >
          {activeThread?.title ?? 'Untitled'}
        </span>

        {/* Always-visible workspace indicator, like Codex/Claude/Cursor title bars:
            shows which folder the active thread works in, and doubles as the
            folder switcher. Never hidden at narrow widths. */}
        <button
          type="button"
          id="workspace-chip"
          onClick={() => void selectWorkspaceFolder()}
          title={
            workspacePath
              ? `Workspace: ${workspacePath} — click to switch folder`
              : 'No project folder open — file tools are off until you open one. Click to choose a folder.'
          }
          aria-label={
            workspacePath
              ? `Workspace folder: ${folderName ?? workspacePath}. Click to switch folder.`
              : 'No folder — no project folder open. Click to open a folder.'
          }
          className={`inline-flex h-8 min-w-[24px] max-w-[150px] shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium transition-colors @max-[600px]:max-w-[88px] ${
            workspacePath
              ? 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              : 'border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]'
          }`}
        >
          <FolderOpen className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          {/* Folder name yields to the thread title on phones (icon + aria-label remain). */}
          <span className="truncate @max-[600px]:hidden">{folderName ?? 'No folder'}</span>
        </button>

        {activeThread?.worktreeBranch && (
          <span
            className="hidden shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-[var(--accent-text)] sm:inline-flex @max-[1000px]:hidden"
            title={`Git worktree: ${activeThread.worktreePath ?? ''}`}
          >
            <GitBranch className="h-3 w-3" aria-hidden="true" />
            {activeThread.worktreeBranch}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {activeThread && providerUnset && (
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(new CustomEvent('nexus:open-model-picker'))
            }
            title="Choose a model to start chatting"
            className="hidden h-9 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-secondary)] md:inline-flex @max-[1120px]:hidden"
          >
            <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
            Choose a model
          </button>
        )}
        {provider && activeThread && !providerUnset && (
          <span
            className="hidden min-w-0 max-w-[320px] items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] md:inline-flex @max-[1120px]:hidden"
            title={
              cliConnection
                ? `${cliConnection.label} — ${cliConnection.detail}`
                : undefined
            }
          >
            <ProviderIcon
              providerId={activeThread.providerId}
              preset={
                isCliProvider(activeThread.providerId)
                  ? undefined
                  : getConnectionPreset(
                      activeThread.providerId as ApiProviderId,
                      settings.providers[activeThread.providerId],
                    )?.key
              }
              model={activeThread.model}
              size={14}
            />
            {cliConnection && (
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${cliDotClass}`}
                aria-hidden="true"
              />
            )}
            <span className="text-[var(--text-secondary)]">{providerLabel}</span>
            {!usingCli && (
              <>
                <span>·</span>
                <span className="min-w-0 truncate font-mono text-[11px]">
                  {getModelLabel(activeThread.providerId, activeThread.model, settings, cliStatuses)}
                </span>
              </>
            )}
          </span>
        )}

        <button
          id="mode-indicator-btn"
          type="button"
          onClick={() => {
            const next = settings.promptMode === 'agentic' ? 'chat' : 'agentic';
            updateSettings({ promptMode: next });
            // Direct API Chat mode shows a persistent notice above the composer;
            // only surface a toast for local CLIs where that banner is hidden.
            if (usingCli) {
              useAppStore
                .getState()
                .pushToast(
                  'info',
                  next === 'chat'
                    ? 'Chat mode: answers without reading files, editing, or running commands.'
                    : 'Agent mode: can read files, edit the workspace, and run commands (subject to Permissions).',
                );
            }
          }}
          aria-label={
            settings.promptMode === 'agentic'
              ? 'Mode: Agent. Click to switch to Chat.'
              : 'Mode: Chat. Click to switch to Agent.'
          }
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:w-auto sm:justify-start sm:px-2.5"
          title={
            settings.promptMode === 'agentic'
              ? 'Mode: Agent — can read files, edit the workspace and run commands. What it may do without asking is set by Permissions in the composer. Click to switch to Chat.'
              : 'Mode: Chat — answers without touching files or running commands; Permissions are ignored until you switch back to Agent. Click to switch.'
          }
        >
          {settings.promptMode === 'agentic' ? (
            <Bot className="h-3.5 w-3.5 sm:hidden" aria-hidden="true" />
          ) : (
            <MessageSquare className="h-3.5 w-3.5 sm:hidden" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">
            {settings.promptMode === 'agentic' ? 'Mode: Agent' : 'Mode: Chat'}
          </span>
        </button>

        {backgroundTasks.length > 0 && (
          <button
            id="background-tasks-btn"
            type="button"
            onClick={() => setDrawerTab('tasks')}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            title={
              runningTaskCount > 0
                ? `${runningTaskCount} background task${runningTaskCount === 1 ? '' : 's'} running`
                : `${backgroundTasks.length} background task${backgroundTasks.length === 1 ? '' : 's'}`
            }
            aria-label={
              runningTaskCount > 0
                ? `${runningTaskCount} background task${runningTaskCount === 1 ? '' : 's'} running — open tasks`
                : 'Open background tasks'
            }
          >
            {runningTaskCount > 0 ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" aria-hidden="true" />
            ) : (
              <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="font-mono text-[11px]">
              {runningTaskCount > 0 ? runningTaskCount : backgroundTasks.length}
            </span>
          </button>
        )}

        <button
          id="checkpoints-btn"
          type="button"
          onClick={() => setCheckpointsOpen(true)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title={`Checkpoints & rewind (${modKey}+Shift+H)`}
          aria-label="Checkpoints and rewind"
        >
          <History className="h-3.5 w-3.5" />
        </button>

        <button
          id="toggle-theme-btn"
          type="button"
          onClick={toggleTheme}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title={settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={settings.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {settings.theme === 'dark' ? (
            <Sun className="h-3.5 w-3.5" />
          ) : (
            <Moon className="h-3.5 w-3.5" />
          )}
        </button>

        <button
          id="header-settings-btn"
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title={`Settings (${modKey}+,)`}
          aria-label="Settings"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <button
          id="toggle-terminal-btn"
          type="button"
          onClick={() => setTerminalOpen(!isTerminalOpen)}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors ${
            isTerminalOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
          }`}
          title={
            isTerminalOpen
              ? `Hide terminal (${modKey}+\`)`
              : `Show terminal (${modKey}+\`)`
          }
          aria-label={isTerminalOpen ? 'Hide terminal' : 'Show terminal'}
        >
          <TerminalSquare className="h-4 w-4" />
        </button>

        <button
          id="toggle-drawer-btn"
          type="button"
          onClick={() => setDrawerOpen(!isDrawerOpen)}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors ${
            isDrawerOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
          }`}
          title={`${isDrawerOpen ? 'Hide right panel' : 'Show right panel'} (${modKey}+Shift+B)`}
          aria-label={isDrawerOpen ? 'Hide right panel' : 'Show right panel'}
          aria-pressed={isDrawerOpen}
        >
          <PanelRight className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
