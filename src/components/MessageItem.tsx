import { isValidElement, memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { announce } from '../lib/announcer';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  GitFork,
  Layers,
  MessageSquare,
  Paperclip,
  Pencil,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { stripControlTags } from '../lib/controlTags';
import { formatUsd } from '../lib/cost';
import {
  friendlyErrorMessage,
  isModelSelectionError,
  isRateLimitError,
} from '../lib/errors';
import { parseAssistantContent } from '../lib/parser';
import { EMPTY_REPLY_MESSAGE, isBlankAssistantReply } from '../lib/replyStatus';
import { openExternalUrlSafe } from '../lib/tauriBridge';
import { getConnectionPreset, getPresetLabel, getProvider, isCliProvider } from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { ApiProviderId, ChatMessage, TokenUsageInfo } from '../types';
import { ActivityTimeline } from './ActivityTimeline';
import { CodeBlock } from './CodeBlock';
import { InlineDiffCard } from './InlineDiffCard';
import { TaskChecklist } from './TaskChecklist';
import { ProviderBadge } from './ProviderIcon';
import { ThinkingBlock } from './ThinkingBlock';

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return '';
}

const MarkdownView = memo(function MarkdownView({ content }: { content: string }) {
  return (
    <div className="nexus-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          pre({ children }) {
            return <>{children}</>;
          },
          a({ href, children }) {
            const targetUrl = href ?? '';
            const isExternal = /^https?:\/\//i.test(targetUrl) || targetUrl.startsWith('mailto:');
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
                  void openExternalUrlSafe(targetUrl).catch(() => {
                    useAppStore
                      .getState()
                      .pushToast('error', 'Could not open that link in your browser.');
                  });
                }}
                className="text-[var(--accent-text)] underline underline-offset-2"
              >
                {children}
              </a>
            );
          },
          code({ className, children, ...rest }) {
            const match = /language-([\w-]+)/.exec(className ?? '');
            const raw = extractNodeText(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || raw.includes('\n');
            if (!isBlock) {
              return (
                <code className="nexus-inline-code" {...rest}>
                  {children}
                </code>
              );
            }
            return (
              <CodeBlock language={match?.[1]} rawCode={raw}>
                <code className={className} {...rest}>
                  {children}
                </code>
              </CodeBlock>
            );
          },
        }}
      >
        {stripControlTags(content)}
      </ReactMarkdown>
    </div>
  );
});

/** Copies a prompt or reply to the clipboard and shows a brief check-mark confirmation. */
function CopyMessageButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const handleCopy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setCopied(true);
      announce('Copied to clipboard');
    } catch {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('Copy command failed');
        setCopied(true);
        announce('Copied to clipboard');
      } catch {
        useAppStore
          .getState()
          .pushToast('error', 'Could not copy to the clipboard.');
      }
    }
  };
  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={label}
      title={copied ? 'Copied' : label}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-opacity hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        copied
          ? 'opacity-100'
          : 'opacity-0 group-hover/msg:opacity-100 [@media(hover:none)]:opacity-100'
      }`}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </button>
  );
}

function MessageActionButton({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-elevated)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] group-hover/msg:opacity-100 [@media(hover:none)]:opacity-100 ${
        danger
          ? 'hover:text-[var(--danger)]'
          : 'hover:text-[var(--text-primary)]'
      }`}
    >
      {icon}
    </button>
  );
}

interface MessageItemProps {
  message: ChatMessage;
}

function hasTokenUsage(usage: TokenUsageInfo): boolean {
  return Boolean(
    usage.inputTokens || usage.outputTokens || usage.totalTokens || usage.cachedTokens,
  );
}

function formatTokenCount(count: number | undefined): string {
  if (count === undefined || count === null || Number.isNaN(count)) return '—';
  return count.toLocaleString();
}

function tokenUsageTitle(usage: TokenUsageInfo): string {
  const parts = [
    `Input: ${formatTokenCount(usage.inputTokens)} tokens`,
    `Output: ${formatTokenCount(usage.outputTokens)} tokens`,
  ];
  if (usage.cachedTokens) parts.push(`Cached: ${formatTokenCount(usage.cachedTokens)} tokens`);
  if (usage.totalTokens) {
    parts.push(
      `Turn total: ${formatTokenCount(usage.totalTokens)} tokens (sum across tool rounds)`,
    );
  }
  if (usage.contextTokens) {
    parts.push(`Context now (last request): ${formatTokenCount(usage.contextTokens)} tokens`);
  }
  return parts.join('\n');
}

export const MessageItem = memo(function MessageItem({ message }: MessageItemProps) {
  const openArtifact = useAppStore((s) => s.openArtifact);
  const acceptAllFileEdits = useAppStore((s) => s.acceptAllFileEdits);
  const rejectAllFileEdits = useAppStore((s) => s.rejectAllFileEdits);
  const rollbackTurn = useAppStore((s) => s.rollbackTurn);
  const retryMessage = useAppStore((s) => s.retryMessage);
  const editAndResendMessage = useAppStore((s) => s.editAndResendMessage);
  const deleteMessage = useAppStore((s) => s.deleteMessage);
  const forkThreadFromMessage = useAppStore((s) => s.forkThreadFromMessage);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);
  const [savingEdit, setSavingEdit] = useState(false);
  const providerSettings = useAppStore((s) =>
    message.providerId ? s.settings.providers[message.providerId] : undefined,
  );

  const segments = useMemo(
    () =>
      message.role === 'assistant'
        ? parseAssistantContent(message.content, message.id, message.isStreaming)
        : [],
    [message.content, message.id, message.role, message.isStreaming],
  );

  if (message.role === 'user' && message.isCompactSummary) {
    return (
      <details className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-4 py-2.5 text-[13px] text-[var(--text-secondary)]">
        <summary className="flex cursor-pointer items-center gap-2 font-medium text-[var(--text-primary)]">
          <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
          Compacted earlier messages (click to view summary)
        </summary>
        <div className="mt-2 leading-relaxed">
          <MarkdownView content={message.content} />
        </div>
      </details>
    );
  }

  if (message.role === 'user') {
    return (
      <div className="group/msg flex flex-col items-end gap-1 animate-fade-in">
        {message.skillName && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            Skill · {message.skillName}
          </span>
        )}
        {editing ? (
          <div className="w-full max-w-[82%] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-user-bubble)] p-3">
            <textarea name="messageitem-edit-message"
              // biome-ignore lint/a11y/noAutofocus: edit mode is opened by an explicit user action
              autoFocus
              aria-label="Edit message"
              value={editDraft}
              rows={Math.min(8, Math.max(2, editDraft.split('\n').length))}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(false);
                  setEditDraft(message.content);
                }
              }}
              className="w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setEditDraft(message.content);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Cancel
              </button>
              <button
                type="button"
                disabled={savingEdit || !editDraft.trim()}
                onClick={() => {
                  const next = editDraft.trim();
                  if (!next) return;
                  setSavingEdit(true);
                  setEditing(false);
                  void editAndResendMessage(message.id, next).finally(() =>
                    setSavingEdit(false),
                  );
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--primary-bg)] px-2.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Save &amp; resend
              </button>
            </div>
          </div>
        ) : (
        <div className="max-w-[82%] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-user-bubble)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--text-primary)]">
          <MarkdownView content={message.content} />
          {message.attachedImages && message.attachedImages.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {message.attachedImages.map((img, idx) => (
                <img
                  key={`${message.id}-img-${idx}`}
                  src={`data:${img.mimeType};base64,${img.data}`}
                  alt={`Attachment ${idx + 1}`}
                  className="max-h-40 max-w-[180px] rounded-lg border border-[var(--border-subtle)] object-cover"
                />
              ))}
            </div>
          )}
          {message.attachedDocuments && message.attachedDocuments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {message.attachedDocuments.map((doc, idx) => (
                <span
                  key={`${message.id}-pdf-${idx}`}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                >
                  <FileText className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                  {doc.name}
                  {doc.pages ? (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      · {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                    </span>
                  ) : null}
                </span>
              ))}
            </div>
          )}
          {message.attachments && message.attachments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-2">
              {message.attachments.map((file) => (
                <span
                  key={file.path}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                >
                  <Paperclip className="h-3 w-3 text-[var(--accent)]" />
                  {file.relativePath}
                </span>
              ))}
            </div>
          )}
        </div>
        )}
        <div className="flex items-center gap-0.5 pr-1">
          {message.content.trim().length > 0 && (
            <CopyMessageButton text={message.content} label="Copy message" />
          )}
          <MessageActionButton
            icon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
            label="Edit & resend"
            onClick={() => {
              setEditDraft(message.content);
              setEditing(true);
            }}
          />
          <MessageActionButton
            icon={<GitFork className="h-3.5 w-3.5" aria-hidden="true" />}
            label="Fork from this message"
            onClick={() => void forkThreadFromMessage(message.id)}
          />
          <MessageActionButton
            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
            label="Delete message"
            danger
            onClick={() => void deleteMessage(message.id)}
          />
        </div>
      </div>
    );
  }

  let pendingProposedCount = 0;
  for (const seg of segments) {
    if (seg.type !== 'file_edit') continue;
    const st = message.fileEditStatuses?.[seg.id]?.status;
    if (!st || st === 'pending') pendingProposedCount++;
  }
  let pendingCliCount = 0;
  (message.detectedFiles ?? []).forEach((_, idx) => {
    const st = message.fileEditStatuses?.[`${message.id}-cli-file-${idx}`]?.status;
    if (!st || st === 'pending') pendingCliCount++;
  });
  const pendingBatchCount = pendingProposedCount + pendingCliCount;

  const provider = message.providerId ? getProvider(message.providerId) : null;
  const providerIsCli = message.providerId ? isCliProvider(message.providerId) : false;
  const modelLabel =
    message.providerId && message.model
      ? getPresetLabel(message.providerId, message.model)
      : 'Assistant';

  return (
    <article className="group/msg flex flex-col gap-1 animate-fade-in">
      <div className="mb-1 flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
        {message.providerId ? (
          <ProviderBadge
            providerId={message.providerId}
            preset={
              providerIsCli
                ? undefined
                : getConnectionPreset(message.providerId as ApiProviderId, providerSettings)?.key
            }
            model={message.model}
            size={22}
          />
        ) : (
          <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
            <MessageSquare className="h-3 w-3" aria-hidden="true" />
          </span>
        )}
        <span className="font-medium text-[var(--text-secondary)]">
          {provider && providerIsCli ? provider.shortName : modelLabel}
        </span>
        {message.isStreaming && (
          <span role="status" className="text-[11px] text-[var(--text-muted)]">
            streaming…
          </span>
        )}
        {!message.isStreaming && !message.isCompactSummary && (
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {message.content.trim().length > 0 && (
              <CopyMessageButton
                text={stripControlTags(message.content)}
                label="Copy reply"
              />
            )}
            <MessageActionButton
              icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              label="Regenerate reply"
              onClick={() => void retryMessage(message.id)}
            />
            <MessageActionButton
              icon={<GitFork className="h-3.5 w-3.5" aria-hidden="true" />}
              label="Fork from this reply"
              onClick={() => void forkThreadFromMessage(message.id)}
            />
            <MessageActionButton
              icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
              label="Delete reply"
              danger
              onClick={() => void deleteMessage(message.id)}
            />
          </div>
        )}
      </div>

      <div className="pl-7">
        {message.thinking && (
          <ThinkingBlock
            content={message.thinking}
            isStreaming={message.isStreaming && !message.content}
            durationMs={message.thinkingMs}
          />
        )}

        {message.activities && message.activities.length > 0 && (
          <ActivityTimeline
            activities={message.activities}
            isStreaming={message.isStreaming}
          />
        )}

        {message.tasks && message.tasks.length > 0 && (
          <TaskChecklist tasks={message.tasks} />
        )}

        {!message.isStreaming && pendingBatchCount >= 2 && (
          <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
            <span>
              {pendingBatchCount} pending file{' '}
              {pendingBatchCount === 1 ? 'change' : 'changes'}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void acceptAllFileEdits(message.id)}
                className="min-h-6 rounded-md bg-[var(--primary-bg)] px-2 py-1 font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
              >
                {pendingCliCount === 0 ? 'Apply all' : 'Keep all'}
              </button>
              <button
                type="button"
                onClick={() => void rejectAllFileEdits(message.id)}
                className="min-h-6 rounded-md border border-[var(--border-strong)] px-2 py-1 font-medium hover:text-[var(--danger)]"
              >
                {pendingCliCount === 0 ? 'Reject all' : 'Undo all'}
              </button>
            </div>
          </div>
        )}

        {segments.map((segment, index) => {
          if (segment.type === 'thinking') {
            return (
              <ThinkingBlock
                key={`think-${index}`}
                content={segment.content}
                isStreaming={segment.isOpen && message.isStreaming}
                durationMs={message.thinking ? undefined : message.thinkingMs}
              />
            );
          }

          if (segment.type === 'file_edit') {
            const state = message.fileEditStatuses?.[segment.id];
            return (
              <InlineDiffCard
                key={segment.id}
                messageId={message.id}
                editId={segment.id}
                path={segment.path}
                proposedContent={segment.content}
                status={state?.status ?? 'pending'}
                originalContent={state?.originalContent}
                errorMessage={state?.errorMessage}
                isStreaming={segment.isOpen && message.isStreaming}
              />
            );
          }

          if (segment.type === 'artifact') {
            return (
              <button
                key={segment.id}
                type="button"
                onClick={() =>
                  openArtifact({
                    id: segment.id,
                    title: segment.title,
                    type: segment.artifactType,
                    content: segment.content,
                    messageId: message.id,
                    createdAt: message.createdAt,
                  })
                }
                className="my-3 flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--bg-elevated-hover)]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <FileCode2 className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {segment.title}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] uppercase tracking-wide">
                      {segment.artifactType} artifact ·{' '}
                      {segment.isOpen && message.isStreaming
                        ? 'generating…'
                        : 'click to preview'}
                    </div>
                  </div>
                </div>
                <ExternalLink className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>
            );
          }

          return <MarkdownView key={`md-${index}`} content={segment.content} />;
        })}

        {message.detectedFiles && message.detectedFiles.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {message.providerId && message.providerId.endsWith('-cli')
                ? 'Files changed by CLI'
                : 'Files changed by the agent'}
            </div>
            {message.detectedFiles.map((file, idx) => {
              const editId = `${message.id}-cli-file-${idx}`;
              const state = message.fileEditStatuses?.[editId];
              return (
                <InlineDiffCard
                  key={editId}
                  messageId={message.id}
                  editId={editId}
                  path={file.relativePath}
                  proposedContent={file.currentContent}
                  originalContent={file.originalContent}
                  status={state?.status ?? 'pending'}
                  errorMessage={state?.errorMessage}
                  isCliModified={Boolean(message.providerId?.endsWith('-cli'))}
                  alreadyOnDisk
                  isNew={file.isNew}
                  isDeleted={file.isDeleted}
                />
              );
            })}
          </div>
        )}

        {!message.isStreaming &&
          (message.detectedFiles?.length ?? 0) > 0 &&
          (() => {
            const rolled = new Set(message.rolledBackPaths ?? []);
            const remaining = (message.detectedFiles ?? []).filter(
              (f) => !rolled.has(f.relativePath),
            ).length;
            return (
              <div className="mt-2 flex items-center justify-end">
                {remaining > 0 ? (
                  <button
                    type="button"
                    onClick={() => void rollbackTurn(message.id)}
                    className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)]"
                    title="Undo all file changes made during this reply"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Undo all changes from this reply
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                    <RotateCcw className="h-3 w-3" />
                    Changes undone
                  </span>
                )}
              </div>
            );
          })()}

        {message.isStreaming &&
          !message.content &&
          !message.thinking &&
          !(message.activities?.length) && (
          <div className="flex items-center gap-1.5 py-1.5 text-[13px] text-[var(--text-muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
            <span>Running agent…</span>
          </div>
        )}

        {message.modifiedFilesTruncated && (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2 text-[12px] text-[var(--text-secondary)]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span className="leading-snug">
              This turn modified more files than can be tracked in one snapshot.
              Some changed files may be missing from the review list — check your
              workspace diff before undoing changes.
            </span>
          </div>
        )}

        {!message.isStreaming && (message.stopped || message.interrupted) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5">
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              <span>
                {message.interrupted
                  ? message.detectedFiles?.length
                    ? 'Interrupted — file changes were applied'
                    : 'Interrupted before finishing'
                  : message.content.trim()
                    ? 'Stopped before finishing'
                    : 'Stopped before any output'}
              </span>
            </span>
            {(message.interrupted || message.stopped) && (
              <button
                type="button"
                onClick={() => void retryMessage(message.id)}
                className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 py-1 font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Retry
              </button>
            )}
          </div>
        )}

        {isBlankAssistantReply(message) && (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-[13px] text-[var(--text-secondary)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <div className="min-w-0 flex-1">
              <span className="block break-words leading-snug">
                {EMPTY_REPLY_MESSAGE}
              </span>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => void retryMessage(message.id)}
                  className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 py-1 font-medium transition-colors hover:border-[var(--accent)]"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Try again
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined') {
                      window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
                    }
                  }}
                  className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 py-1 font-medium transition-colors hover:border-[var(--accent)]"
                >
                  <Settings className="h-3 w-3" aria-hidden="true" />
                  Choose another model
                </button>
              </div>
            </div>
          </div>
        )}

        {message.error && (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--danger)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="block break-words leading-snug [overflow-wrap:anywhere]">
                {friendlyErrorMessage(message.error)}
              </span>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => void retryMessage(message.id)}
                  className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--danger)]/40 px-2 py-1 font-medium transition-colors hover:bg-[var(--danger)]/10"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--danger)]/40 px-2 py-1 font-medium transition-colors hover:bg-[var(--danger)]/10"
                >
                  <Settings className="h-3 w-3" aria-hidden="true" />
                  Open Settings
                </button>
                {isRateLimitError(message.error) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(
                          new CustomEvent('nexus:open-model-picker', {
                            detail: { freeOnly: true },
                          }),
                        );
                      }
                    }}
                    className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[var(--danger)]/40 px-2 py-0.5 font-medium transition-colors hover:bg-[var(--danger)]/10"
                  >
                    Try another free model
                  </button>
                )}
                {isModelSelectionError(message.error) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
                      }
                    }}
                    className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[var(--danger)]/40 px-2 py-0.5 font-medium transition-colors hover:bg-[var(--danger)]/10"
                  >
                    Choose another model
                  </button>
                )}
                {message.error !== EMPTY_REPLY_MESSAGE && (
                  <button
                    type="button"
                    title="Copy the full error message from the provider — paste it into a bug report."
                    aria-label="Copy the full error message from the provider"
                    onClick={() => {
                      const text = message.error ?? '';
                      void navigator.clipboard
                        ?.writeText(text)
                        .then(() =>
                          useAppStore
                            .getState()
                            .pushToast('info', 'Copied error details.'),
                        )
                        .catch(() => undefined);
                    }}
                    className="inline-flex min-h-6 items-center gap-1 rounded-md border border-[var(--danger)]/40 px-2 py-1 font-medium transition-colors hover:bg-[var(--danger)]/10"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    Copy details
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {!message.isStreaming && message.tokenUsage && hasTokenUsage(message.tokenUsage) && (
          <div
            className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)]"
            title={tokenUsageTitle(message.tokenUsage)}
          >
            <span className="inline-flex items-center gap-1 font-mono">
              {formatTokenCount(message.tokenUsage.inputTokens)} in
              <span className="text-[var(--text-muted)]/60" aria-hidden="true">
                ·
              </span>
              {formatTokenCount(message.tokenUsage.outputTokens)} out
            </span>
            {message.tokenUsage.cachedTokens ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  {formatTokenCount(message.tokenUsage.cachedTokens)} cached
                </span>
              </>
            ) : null}
            {message.tokenUsage.totalTokens ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  {formatTokenCount(message.tokenUsage.totalTokens)} turn total
                </span>
              </>
            ) : null}
            {typeof message.costUsd === 'number' ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className="font-mono"
                  title="Estimated cost from the provider's catalog price × reported tokens"
                >
                  {formatUsd(message.costUsd)}
                </span>
              </>
            ) : null}
          </div>
        )}
      </div>
    </article>
  );
});
