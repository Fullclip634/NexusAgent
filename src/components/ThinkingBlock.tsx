import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Brain, ChevronRight, Loader2 } from 'lucide-react';

interface ThinkingBlockProps {
  content: string;
  isStreaming?: boolean;
  /** Wall-clock time spent reasoning; renders "Thought for Ns" when known. */
  durationMs?: number;
}

/** Bracketed agent/retry notices and tool-result lines, kept visually apart from reasoning. */
const NOTICE_LINE = /^\s*(?:\[(?:Agent|Retry|Info|MCP|CLI)\]|→\s)/;

export function formatThinkingDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 1) return 'Thought for <1s';
  if (seconds < 60) return `Thought for ${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return remainder > 0
    ? `Thought for ${minutes}m ${remainder}s`
    : `Thought for ${minutes}m`;
}

const INTERNAL_NOTICE_LINE = /^\s*\[Agent\] Native tool mode:/;

export function ThinkingBody({ content }: { content: string }) {
  const lines = content
    .split('\n')
    .filter((line) => !INTERNAL_NOTICE_LINE.test(line));
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={`${index}:${line}`}>
          {NOTICE_LINE.test(line) ? (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">{line}</span>
          ) : (
            line
          )}
          {index < lines.length - 1 ? '\n' : ''}
        </Fragment>
      ))}
    </>
  );
}

/**
 * Collapsible reasoning row, matching the disclosure pattern used by Claude,
 * Codex, and Antigravity: a single "Thinking" label with a state icon, an
 * optional duration, and a chevron that toggles the raw reasoning. The
 * collapsed row never previews the reasoning text, so streamed retry/agent
 * notices cannot reflow the header.
 */
export function ThinkingBlock({ content, isStreaming, durationMs }: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyId = useId();

  // Keep the newest reasoning in view while a reply is still streaming.
  useEffect(() => {
    if (!expanded || !isStreaming || !content) return;
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [expanded, isStreaming, content]);

  const hasContent = Boolean(content.trim());
  if (!hasContent && !isStreaming) return null;

  const durationLabel =
    !isStreaming && durationMs && durationMs > 0
      ? formatThinkingDuration(durationMs)
      : null;

  return (
    <div
      className="mb-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.stopPropagation();
          setExpanded(false);
        }
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        <ChevronRight
          aria-hidden="true"
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            expanded ? 'rotate-90' : ''
          }`}
        />
        {isStreaming ? (
          <Loader2
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]"
          />
        ) : (
          <Brain
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
          />
        )}
        <span className="shrink-0">{isStreaming ? 'Thinking…' : 'Thinking'}</span>
        {durationLabel && (
          <span className="ml-auto shrink-0 pl-4 text-[11px] font-normal text-[var(--text-muted)]">
            {durationLabel}
          </span>
        )}
      </button>

      {expanded && (
        <div
          id={bodyId}
          ref={bodyRef}
          className="max-h-72 overflow-y-auto border-t border-[var(--border-subtle)] px-3.5 py-2.5 font-sans text-[13px] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-secondary)]"
        >
          {hasContent ? <ThinkingBody content={content} /> : 'Waiting for reasoning…'}
        </div>
      )}
    </div>
  );
}
