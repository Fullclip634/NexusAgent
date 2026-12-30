import { useEffect, useMemo, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { Check, Code2, Copy, Eye, Layers } from 'lucide-react';
import { isTauriRuntime, openExternalUrlSafe } from '../lib/tauriBridge';
import { readThemeToken } from '../lib/themeTokens';
import { injectArtifactCspMeta } from '../lib/preview';
import { useAppStore } from '../store/useAppStore';
import type { ArtifactItem } from '../types';

/**
 * Renders the preview/source body for an artifact. Shared by the Preview tab
 * and the file inspector so an agent-written HTML/SVG/Markdown file previews
 * without leaving the file view.
 */
export function ArtifactPreviewBody({
  artifact,
  view = 'preview',
}: {
  artifact: ArtifactItem;
  view?: 'preview' | 'source';
}) {
  // Subscribe to theme changes so the preview background is re-read on toggle.
  useAppStore((s) => s.settings.theme);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);

  const previewBg = readThemeToken('--bg-canvas');

  const srcDoc = useMemo(() => {
    if (artifact.type === 'svg') {
      return injectArtifactCspMeta(
        `<!doctype html><html><head><meta charset="utf-8"/><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${previewBg};padding:24px;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${artifact.content}</body></html>`,
      );
    }
    return injectArtifactCspMeta(artifact.content);
  }, [artifact, previewBg]);

  // Serve HTML/SVG previews from the dedicated `artifact:` protocol so they get
  // their own CSP (inline scripts run) while staying in a sandboxed opaque-origin
  // iframe. `srcDoc` would inherit the main window CSP, which blocks inline JS.
  useEffect(() => {
    let cancelled = false;
    setPreviewFailed(false);
    if (artifact.type === 'markdown' || !isTauriRuntime()) {
      setPreviewUrl(null);
      return;
    }
    setPreviewUrl(null);
    void invoke<string>('publish_artifact_preview', { html: srcDoc })
      .then((token) => {
        if (!cancelled) setPreviewUrl(convertFileSrc(token, 'artifact'));
      })
      .catch(() => {
        if (!cancelled) setPreviewFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [artifact, srcDoc]);

  return (
    <div className="h-full min-h-0 overflow-auto bg-[var(--bg-canvas)]">
      {view === 'source' ? (
        <pre className="m-0 min-h-full p-4 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
          {artifact.content}
        </pre>
      ) : artifact.type === 'markdown' ? (
        <div className="nexus-prose p-5">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeHighlight]}
            components={{
              a({ href, children }) {
                const targetUrl = href ?? '';
                const isExternal =
                  /^https?:\/\//i.test(targetUrl) || targetUrl.startsWith('mailto:');
                if (!isExternal) {
                  return <span className="text-[var(--accent-text)]">{children}</span>;
                }
                return (
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void openExternalUrlSafe(targetUrl).catch(() => undefined);
                    }}
                    className="text-[var(--accent-text)] underline underline-offset-2"
                  >
                    {children}
                  </a>
                );
              },
            }}
          >
            {artifact.content}
          </ReactMarkdown>
        </div>
      ) : isTauriRuntime() && previewUrl ? (
        <iframe
          title={artifact.title}
          sandbox="allow-scripts"
          src={previewUrl}
          referrerPolicy="no-referrer"
          style={{ backgroundColor: previewBg }}
          className="h-full w-full border-0"
        />
      ) : isTauriRuntime() && previewFailed ? (
        <div className="flex h-full items-center justify-center px-6 text-center text-[12px] text-[var(--text-muted)]">
          Preview could not be prepared. Switch to Source to inspect the artifact.
        </div>
      ) : isTauriRuntime() ? (
        <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
          Preparing isolated preview…
        </div>
      ) : (
        <iframe
          title={artifact.title}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          style={{ backgroundColor: previewBg }}
          className="h-full w-full border-0"
        />
      )}
    </div>
  );
}

export function ArtifactPreview() {
  const artifact = useAppStore((s) => s.activeArtifact);
  const hasInspector = useAppStore((s) => Boolean(s.inspector));
  const inspectorName = useAppStore(
    (s) => s.inspector?.relativePath.split(/[\\/]/).pop() ?? '',
  );
  const hasWorkspace = useAppStore((s) => Boolean(s.workspacePath));
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
  const [view, setView] = useState<'preview' | 'source'>('preview');
  const [copied, setCopied] = useState(false);

  if (!artifact) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <Layers className="h-4 w-4" aria-hidden="true" />
        </div>
        <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
          No artifacts yet
        </h3>
        <p className="mt-1.5 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-muted)]">
          HTML, SVG, and Markdown the agent writes — or embeds as HTML code
          blocks — open here for live preview.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setDrawerTab('inspector')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <Code2 className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            {hasInspector && inspectorName
              ? `Open ${inspectorName}`
              : 'Open the Code panel'}
          </button>
          {hasWorkspace && (
            <button
              type="button"
              onClick={() => setDrawerTab('git')}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              View Git changes
            </button>
          )}
        </div>
      </div>
    );
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
            {artifact.title}
          </div>
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            {artifact.type}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <div className="flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setView('preview')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                view === 'preview'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Eye className="h-3 w-3" />
              Preview
            </button>
            <button
              type="button"
              onClick={() => setView('source')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                view === 'source'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Code2 className="h-3 w-3" />
              Source
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            title="Copy source"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-[var(--success)]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <ArtifactPreviewBody artifact={artifact} view={view} />
      </div>
    </div>
  );
}
