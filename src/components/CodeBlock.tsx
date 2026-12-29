import { useState, type ReactNode } from 'react';
import { Check, Copy, Eye } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

interface CodeBlockProps {
  language?: string;
  rawCode: string;
  children: ReactNode;
}

export function CodeBlock({ language, rawCode, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const openArtifact = useAppStore((s) => s.openArtifact);

  const normalizedLang = (language ?? '').toLowerCase();
  const isPreviewable =
    normalizedLang === 'html' || normalizedLang === 'svg' || normalizedLang === 'xml';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handlePreview = () => {
    const looksLikeSvg =
      normalizedLang === 'svg' || rawCode.trimStart().startsWith('<svg');
    openArtifact({
      id: `code-preview-${Date.now()}`,
      title: looksLikeSvg
        ? 'SVG Preview'
        : normalizedLang === 'xml'
          ? 'XML Preview'
          : 'HTML Preview',
      type: looksLikeSvg ? 'svg' : 'html',
      content: rawCode,
      messageId: 'code-block',
      createdAt: Date.now(),
    });
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-code)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-1.5 text-[11px]">
        <span className="font-mono font-medium uppercase tracking-wide text-[var(--text-muted)]">
          {language || 'text'}
        </span>
        <div className="flex items-center gap-1">
          {isPreviewable && (
            <button
              type="button"
              onClick={handlePreview}
              className="inline-flex min-h-7 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-soft)]"
              title="Open in Preview panel"
            >
              <Eye className="h-3 w-3" />
              Preview
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label="Copy code"
            title={copied ? 'Copied' : 'Copy code'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span role="status" aria-live="polite" className="sr-only">
              {copied ? 'Copied' : ''}
            </span>
          </button>
        </div>
      </div>
      <div className="overflow-x-auto px-3.5 py-3 font-mono text-[13px] leading-relaxed">
        <pre className="m-0 whitespace-pre break-normal font-mono [overflow-wrap:normal]">
          {children}
        </pre>
      </div>
    </div>
  );
}
