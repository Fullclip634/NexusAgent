import { Suspense, lazy } from 'react';
import { Code2, GitBranch, GitPullRequest, Layers, ListChecks, X } from 'lucide-react';
import { modKeyLabel } from '../lib/platform';
import { useAppStore } from '../store/useAppStore';
import { ArtifactPreview } from './ArtifactPreview';
import { BackgroundTasksPanel } from './BackgroundTasksPanel';
import { GitPanel } from './GitPanel';
import { GithubPanel } from './GithubPanel';

const CodeDiffInspector = lazy(() =>
  import('./CodeDiffInspector').then((m) => ({ default: m.CodeDiffInspector })),
);

export function RightDrawer() {
  const modKey = modKeyLabel();
  const drawerTab = useAppStore((s) => s.drawerTab);
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const hasArtifact = useAppStore((s) => Boolean(s.activeArtifact));
  const hasInspector = useAppStore((s) => Boolean(s.inspector));
  const runningTasks = useAppStore(
    (s) => s.backgroundTasks.filter((task) => task.status === 'running').length,
  );
  const hasTasks = useAppStore((s) => s.backgroundTasks.length > 0);
  const tabOrder = ['preview', 'inspector', 'git', 'github', 'tasks'] as const;
  const activeTabId = `drawer-tab-${drawerTab}`;

  return (
    <aside
      id="right-drawer"
      aria-label="Right panel"
      className="flex h-full w-full min-w-0 flex-col bg-[var(--bg-drawer)]"
    >
      <h2 className="sr-only">Workspace tools</h2>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2">
        <div
          role="tablist"
          aria-label="Right panel views"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const index = tabOrder.indexOf(drawerTab);
            const delta = e.key === 'ArrowRight' ? 1 : -1;
            const next = tabOrder[(index + delta + tabOrder.length) % tabOrder.length];
            setDrawerTab(next);
            document.getElementById(`drawer-tab-${next}`)?.focus();
          }}
          className="tab-scroll-fade flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
        >
        <button
          id="drawer-tab-preview"
          type="button"
          role="tab"
          tabIndex={drawerTab === 'preview' ? 0 : -1}
          aria-selected={drawerTab === 'preview'}
          aria-controls="right-drawer-body"
          onClick={() => setDrawerTab('preview')}
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'preview'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          Artifacts
          {hasArtifact && (
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          )}
        </button>

        <button
          id="drawer-tab-inspector"
          type="button"
          role="tab"
          tabIndex={drawerTab === 'inspector' ? 0 : -1}
          aria-selected={drawerTab === 'inspector'}
          aria-controls="right-drawer-body"
          onClick={() => setDrawerTab('inspector')}
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'inspector'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <Code2 className="h-3.5 w-3.5" />
          Code
          {hasInspector && (
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
          )}
        </button>

        <button
          id="drawer-tab-git"
          type="button"
          role="tab"
          tabIndex={drawerTab === 'git' ? 0 : -1}
          aria-selected={drawerTab === 'git'}
          aria-controls="right-drawer-body"
          onClick={() => setDrawerTab('git')}
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'git'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <GitBranch className="h-3.5 w-3.5" />
          Git
        </button>
        <button
          id="drawer-tab-github"
          type="button"
          role="tab"
          tabIndex={drawerTab === 'github' ? 0 : -1}
          aria-selected={drawerTab === 'github'}
          aria-controls="right-drawer-body"
          onClick={() => setDrawerTab('github')}
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'github'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <GitPullRequest className="h-3.5 w-3.5" />
          GitHub
        </button>

        <button
          id="drawer-tab-tasks"
          type="button"
          role="tab"
          tabIndex={drawerTab === 'tasks' ? 0 : -1}
          aria-selected={drawerTab === 'tasks'}
          aria-controls="right-drawer-body"
          onClick={() => setDrawerTab('tasks')}
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'tasks'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <ListChecks className="h-3.5 w-3.5" />
          Tasks
          {runningTasks > 0 ? (
            <span className="text-[11px] font-semibold tabular-nums text-[var(--accent-text)]">
              {runningTasks}
              <span className="sr-only"> running</span>
            </span>
          ) : hasTasks ? (
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]" aria-hidden="true" />
          ) : null}
        </button>
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close panel"
          title={`Close panel (${modKey}+Shift+B)`}
          className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div
        id="right-drawer-body"
        role="tabpanel"
        aria-labelledby={activeTabId}
        className="min-h-0 flex-1"
      >
        {drawerTab === 'preview' ? (
          <ArtifactPreview />
        ) : drawerTab === 'git' ? (
          <GitPanel />
        ) : drawerTab === 'github' ? (
          <GithubPanel />
        ) : drawerTab === 'tasks' ? (
          <BackgroundTasksPanel />
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                Loading editor…
              </div>
            }
          >
            <CodeDiffInspector />
          </Suspense>
        )}
      </div>
    </aside>
  );
}
