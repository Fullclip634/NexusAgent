import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Code2, Copy, Eye, Sparkles } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export function ArtifactPreview() {
  const artifact = useAppStore((s) => s.activeArtifact);
  const theme = useAppStore((s) => s.settings.theme);
  const [view, setView] = useState<'preview' | 'source'>('preview');
  const [copied, setCopied] = useState(false);

  const previewBg = theme === 'light' ? '#faf9f5' : '#171715';

  const srcDoc = useMemo(() => {
    if (!artifact) return '';
    if (artifact.type === 'svg') {
      return `<!doctype html><html><head><meta charset="utf-8"/><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${previewBg};padding:24px;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${artifact.content}</body></html>`;
    }
    return artifact.content;
  }, [artifact, previewBg]);

  if (!artifact) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <Sparkles className="h-4 w-4" />
        </div>
        <h3 className="text-[13.5px] font-medium text-[var(--text-primary)]">
          No active artifact
        </h3>
        <p className="mt-1.5 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-muted)]">
          Generated HTML, SVG, or Markdown artifacts and HTML code blocks open
          here for live side-by-side preview.
        </p>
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
          <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
            {artifact.title}
          </div>
          <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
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

      <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)]">
        {view === 'source' ? (
          <pre className="m-0 min-h-full p-4 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
            {artifact.content}
          </pre>
        ) : artifact.type === 'markdown' ? (
          <div className="nexus-prose p-5">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {artifact.content}
            </ReactMarkdown>
          </div>
        ) : (
          <iframe
            title={artifact.title}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            style={{ backgroundColor: previewBg }}
            className="h-full w-full border-0"
          />
        )}
      </div>
    </div>
  );
}
