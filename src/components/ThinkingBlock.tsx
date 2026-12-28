import { useState } from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { thinkingPreview } from '../lib/thinkingPreview';

interface ThinkingBlockProps {
  content: string;
  isStreaming?: boolean;
}

export function ThinkingBlock({ content, isStreaming }: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(false);

  if (!content.trim() && !isStreaming) return null;

  const preview = thinkingPreview(content);

  return (
    <div className="mb-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
      <button
        type="button"
        aria-expanded={expanded}
        title={content.trim() || undefined}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        )}
        <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
        <span className="shrink-0">
          {isStreaming ? 'Thinking / Running tools…' : 'Thinking / Tool Execution'}
        </span>
        {!expanded && preview && (
          <span className="ml-auto line-clamp-3 min-w-0 break-words pl-4 text-right text-[11px] font-normal leading-snug text-[var(--text-muted)]">
            {preview}
          </span>
        )}
        {expanded && (
          <span className="ml-auto pl-4 text-[11px] font-normal text-[var(--text-muted)]">
            Hide
          </span>
        )}
      </button>

      {expanded && (
        <div className="max-h-72 overflow-y-auto border-t border-[var(--border-subtle)] px-3.5 py-2.5 font-sans text-[12.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-secondary)]">
          {content}
        </div>
      )}
    </div>
  );
}
