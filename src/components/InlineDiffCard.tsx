import { useMemo } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  FileDiff,
  GitCompareArrows,
  X,
} from 'lucide-react';
import { computeDiffStats, computeLineDiffPreview } from '../lib/diffUtils';
import { artifactTypeForPath } from '../lib/preview';
import { useAppStore } from '../store/useAppStore';
import type { FileEditStatus } from '../types';

interface InlineDiffCardProps {
  messageId: string;
  editId: string;
  path: string;
  proposedContent: string;
  status: FileEditStatus;
  originalContent?: string;
  errorMessage?: string;
  isStreaming?: boolean;
  isCliModified?: boolean;
  alreadyOnDisk?: boolean;
  isNew?: boolean;
  isDeleted?: boolean;
}

export function InlineDiffCard({
  messageId,
  editId,
  path,
  proposedContent,
  status,
  originalContent,
  errorMessage,
  isStreaming,
  isCliModified,
  alreadyOnDisk,
  isNew,
  isDeleted,
}: InlineDiffCardProps) {
  const openDiffInInspector = useAppStore((s) => s.openDiffInInspector);
  const openArtifact = useAppStore((s) => s.openArtifact);
  const acceptFileEdit = useAppStore((s) => s.acceptFileEdit);
  const rejectFileEdit = useAppStore((s) => s.rejectFileEdit);
  const previewType = isDeleted ? null : artifactTypeForPath(path);

  const hasExplicitOriginal = originalContent !== undefined;
  const baseOriginal = originalContent ?? '';
  const stats = useMemo(
    () => computeDiffStats(baseOriginal, proposedContent),
    [baseOriginal, proposedContent],
  );
  const preview = useMemo(
    () => computeLineDiffPreview(baseOriginal, proposedContent, 30),
    [baseOriginal, proposedContent],
  );

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--bg-canvas)] text-[var(--accent)]">
            <FileDiff className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate font-mono text-[12.5px] font-medium text-[var(--text-primary)]">
                {path}
              </span>
              {isStreaming && (
                <span className="text-[11px] text-[var(--text-muted)]">writing…</span>
              )}
              {isNew && (
                <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[var(--success)]">
                  New
                </span>
              )}
              {isDeleted && (
                <span className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[var(--danger)]">
                  Deleted
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px]">
              <span className="text-[var(--success)]">+{stats.additions}</span>
              <span className="text-[var(--danger)]">-{stats.deletions}</span>
              {status === 'accepted' && (
                <span className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--success-soft)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-[var(--success)]">
                  <Check className="h-2.5 w-2.5" /> {alreadyOnDisk ? 'Kept' : 'Applied'}
                </span>
              )}
              {status === 'rejected' && (
                <span className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--danger-soft)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-[var(--danger)]">
                  <X className="h-2.5 w-2.5" /> {alreadyOnDisk ? 'Undone' : 'Rejected'}
                </span>
              )}
              {status === 'error' && (
                <span className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--danger-soft)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-[var(--danger)]">
                  <AlertCircle className="h-2.5 w-2.5" /> Failed
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {previewType && (
            <button
              type="button"
              disabled={isStreaming}
              onClick={() =>
                openArtifact({
                  id: `file-preview:${messageId}:${path}`,
                  title: path,
                  type: previewType,
                  content: proposedContent,
                  messageId,
                  createdAt: Date.now(),
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
              title="Open a live preview of this file"
            >
              <Eye className="h-3.5 w-3.5" />
              Preview
            </button>
          )}
          <button
            type="button"
            disabled={isStreaming}
            onClick={() =>
              void openDiffInInspector({
                messageId,
                editId,
                relativePath: path,
                proposedContent,
                fallbackOriginal: baseOriginal,
                preferDiskOriginal: !isCliModified && !hasExplicitOriginal,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            View Diff
          </button>

          {status === 'pending' && (
            <button
              type="button"
              disabled={isStreaming}
              onClick={() =>
                void acceptFileEdit(messageId, editId, path, proposedContent)
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {alreadyOnDisk ? 'Done' : 'Apply & write to disk'}
            </button>
          )}

          {status === 'pending' && (
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => void rejectFileEdit(messageId, editId)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--danger)]/40 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              {alreadyOnDisk ? 'Undo file' : 'Reject'}
            </button>
          )}
        </div>
      </div>

      {preview.lines.length > 0 && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2">
          <div className="max-h-64 overflow-auto font-mono text-[11.5px] leading-[1.55]">
            {preview.lines.map((line, i) => (
              <div
                key={i}
                className={
                  line.type === '+'
                    ? 'whitespace-pre-wrap break-words text-[var(--success)]'
                    : line.type === '-'
                      ? 'whitespace-pre-wrap break-words text-[var(--danger)]'
                      : 'whitespace-pre-wrap break-words text-[var(--text-muted)]'
                }
              >
                {line.type} {line.text}
              </div>
            ))}
          </div>
          {preview.truncated && (
            <div className="pt-1 text-[10.5px] text-[var(--text-muted)]">
              Preview truncated — open View Diff for the full change.
            </div>
          )}
        </div>
      )}

      {errorMessage && (
        <div className="border-t border-[var(--danger)]/20 bg-[var(--danger-soft)] px-3.5 py-2 text-[12px] text-[var(--danger)]">
          {errorMessage}
        </div>
      )}
    </div>
  );
}
