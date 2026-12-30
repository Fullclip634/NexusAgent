import { useCallback, useRef } from 'react';
import { BookOpen, ExternalLink, MessageCircleQuestion, X } from 'lucide-react';
import { APP_HELP_SECTIONS } from '../lib/appHelp';
import { openExternalUrlSafe } from '../lib/tauriBridge';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { useAppStore } from '../store/useAppStore';
import { ModalBackdrop } from './ModalBackdrop';

const README_URL = 'https://github.com/Fullclip634/NexusAgent#readme';

/**
 * Static Help & getting-started guide. It needs no model or network access, so
 * a new user can read it before connecting a provider or CLI.
 */
export function HelpModal() {
  const isOpen = useAppStore((s) => s.isHelpOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setHelpOpen(false), [setHelpOpen]);
  useDialogA11y(dialogRef, close, isOpen);

  if (!isOpen) return null;

  return (
    <ModalBackdrop
      id="help-modal-backdrop"
      layer="modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        id="help-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-modal-title"
        tabIndex={-1}
        data-autofocus
        className="flex h-[calc(100vh-2rem)] max-h-[680px] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <div className="min-w-0">
              <h2
                id="help-modal-title"
                className="text-[15px] font-semibold text-[var(--text-primary)]"
              >
                Help &amp; getting started
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                How NexusAgent works — readable before you connect a model.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close help"
            title="Close"
            onClick={close}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative min-h-0 flex-1">
        <div
          role="region"
          aria-label="Help content"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable guide must be keyboard-scrollable
          tabIndex={0}
          className="h-full overflow-y-auto px-5 py-4 focus-visible:outline-none"
        >
          <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5">
            <MessageCircleQuestion
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              You can also ask in chat once a model is connected — for example{' '}
              <span className="font-medium text-[var(--text-primary)]">
                “How do I add an OpenRouter key?”
              </span>{' '}
              or{' '}
              <span className="font-medium text-[var(--text-primary)]">
                “What does Plan mode do?”
              </span>
              . The assistant can look this guide up with its get_app_help tool.
            </p>
          </div>

          <div className="space-y-5">
            {APP_HELP_SECTIONS.map((section) => (
              <section key={section.id} aria-labelledby={`help-section-${section.id}`}>
                <h3
                  id={`help-section-${section.id}`}
                  className="text-[13px] font-semibold text-[var(--text-primary)]"
                >
                  {section.title}
                </h3>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{section.summary}</p>
                <ul className="mt-2 space-y-1.5">
                  {section.points.map((point) => (
                    <li
                      key={point}
                      className="flex gap-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]"
                    >
                      <span
                        className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 break-words">{point}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--bg-elevated)] via-[var(--bg-elevated)]/70 to-transparent"
        />
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={() => void openExternalUrlSafe(README_URL).catch(() => undefined)}
            className="inline-flex min-h-7 items-center gap-1.5 py-1 text-[12px] font-medium text-[var(--accent-text)] hover:underline"
          >
            Read the full README on GitHub
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </button>
          <span className="text-[11px] text-[var(--text-muted)]">
            Press Esc to close
          </span>
        </div>
      </div>
    </ModalBackdrop>
  );
}
