import { useState } from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';

interface ThinkingBlockProps {
  content: string;
  isStreaming?: boolean;
}

export function ThinkingBlock({ content, isStreaming }: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(false);

  if (!content.trim() && !isStreaming) return null;

  return (
    <div className="mb-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        )}
        <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
        <span>{isStreaming ? 'Thinking / Running tools…' : 'Thinking / Tool Execution'}</span>
        {!expanded && content.trim() && (
          <span className="ml-auto truncate pl-4 text-[11px] font-normal text-[var(--text-muted)] max-w-[260px]">
            {content.trim().split('\n')[0]}
          </span>
        )}
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap font-sans">
          {content}
        </div>
      )}
    </div>
  );
}
