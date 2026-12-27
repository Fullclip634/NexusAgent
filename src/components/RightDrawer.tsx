import { Suspense, lazy } from 'react';
import { Code2, Eye, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { ArtifactPreview } from './ArtifactPreview';

const CodeDiffInspector = lazy(() =>
  import('./CodeDiffInspector').then((m) => ({ default: m.CodeDiffInspector })),
);

export function RightDrawer() {
  const drawerTab = useAppStore((s) => s.drawerTab);
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const hasArtifact = useAppStore((s) => Boolean(s.activeArtifact));
  const hasInspector = useAppStore((s) => Boolean(s.inspector));

  return (
    <aside
      id="right-drawer"
      className="flex h-full w-full min-w-0 flex-col bg-[var(--bg-drawer)]"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2">
        <button
          id="drawer-tab-preview"
          type="button"
          onClick={() => setDrawerTab('preview')}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'preview'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <Eye className="h-3.5 w-3.5" />
          Artifact / Preview
          {hasArtifact && (
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          )}
        </button>

        <button
          id="drawer-tab-inspector"
          type="button"
          onClick={() => setDrawerTab('inspector')}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
            drawerTab === 'inspector'
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}
        >
          <Code2 className="h-3.5 w-3.5" />
          Code / Diff
          {hasInspector && (
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close panel"
          title="Close panel (Ctrl+Shift+C)"
          className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="min-h-0 flex-1">
        {drawerTab === 'preview' ? (
          <ArtifactPreview />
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
