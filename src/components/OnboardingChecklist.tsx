import { type ReactNode, useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  CircleHelp,
  FolderOpen,
  KeyRound,
  Lightbulb,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  dismissOnboarding,
  getOnboardingStatus,
  isOnboardingDismissed,
} from '../lib/onboarding';
import { isTauriRuntime } from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';

function StepRow({
  index,
  done,
  title,
  detail,
  children,
}: {
  /** Numbered setup step; omit for the follow-up "send a message" row. */
  index?: number;
  done: boolean;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5">
      <span
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
          done
            ? 'bg-[var(--primary-bg)] text-[var(--primary-fg)]'
            : 'border border-[var(--border-strong)] text-[var(--text-muted)]'
        }`}
        aria-hidden="true"
      >
        {done ? (
          <Check className="h-3 w-3" />
        ) : index !== undefined ? (
          index
        ) : (
          <ArrowRight className="h-3 w-3" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={`text-[12px] font-medium ${
              done
                ? 'text-[var(--text-secondary)] line-through decoration-[var(--text-muted)]/60'
                : 'text-[var(--text-primary)]'
            }`}
          >
            {title}
          </span>
          {done && (
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Done
            </span>
          )}
        </div>
        <p className="mt-0.5 break-words text-[11px] leading-relaxed text-[var(--text-muted)]">
          {detail}
        </p>
        {children && <div className="mt-1.5 flex flex-wrap gap-1.5">{children}</div>}
      </div>
    </li>
  );
}

/**
 * First-run checklist shown on an empty thread until the user has a workspace,
 * a model (local CLI or API key), and sends their first message. Dismissible;
 * the dismissal is remembered locally.
 */
export function OnboardingChecklist({
  onDismiss,
}: {
  onDismiss?: () => void;
}) {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const providers = useAppStore((s) => s.settings.providers);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const detectClis = useAppStore((s) => s.detectClis);
  const pushToast = useAppStore((s) => s.pushToast);
  const hasAnyMessage = useAppStore((s) => s.threads.some((t) => t.messages.length > 0));
  const [dismissed, setDismissed] = useState(() => isOnboardingDismissed());

  // Once the user has sent a message anywhere, the checklist has served its
  // purpose and should not return on future empty threads.
  useEffect(() => {
    if (hasAnyMessage && !isOnboardingDismissed()) {
      dismissOnboarding();
      onDismiss?.();
    }
  }, [hasAnyMessage, onDismiss]);

  if (dismissed || hasAnyMessage) return null;

  const status = getOnboardingStatus({ workspacePath, cliStatuses, providers });
  const cliLabel = `${status.connectedClis} of ${status.totalClis} local AI app${
    status.totalClis === 1 ? '' : 's'
  } connected`;
  const keyLabel = `${status.apiKeysConfigured} API key${
    status.apiKeysConfigured === 1 ? '' : 's'
  } added`;
  const modelDetail = status.modelReady
    ? [status.connectedClis > 0 ? cliLabel : null, status.apiKeysConfigured > 0 ? keyLabel : null]
        .filter(Boolean)
        .join(' · ')
    : 'Use a local AI app subscription you already have, or add an API key.';

  return (
    <section
      id="onboarding-checklist"
      aria-label="Getting started"
      className="mt-6 w-full max-w-xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-5 text-left"
    >
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            Get started
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            {status.allReady
              ? 'Everything is connected — send your first message below.'
              : `${status.readyCount} of 2 setup steps done · then send your first message`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            dismissOnboarding();
            setDismissed(true);
            onDismiss?.();
          }}
          aria-label="Dismiss getting started checklist"
          title="Dismiss"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      <ol className="mt-4 space-y-3">
        <StepRow
          index={1}
          done={status.workspaceReady}
          title="Open a project folder"
          detail={workspacePath ?? 'Choose the folder NexusAgent may read and edit.'}
        >
          {!status.workspaceReady && (
            <button
              type="button"
              onClick={() => void selectWorkspaceFolder()}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-[12px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors hover:decoration-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
              Open project folder
            </button>
          )}
        </StepRow>

        <StepRow index={2} done={status.modelReady} title="Connect a model" detail={modelDetail}>
          {!status.modelReady && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-[12px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors hover:decoration-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
              Add a key or CLI
            </button>
          )}
          {!status.modelReady && (
            <span aria-hidden="true" className="text-[11px] text-[var(--text-muted)]">
              ·
            </span>
          )}
          <button
            type="button"
            disabled={isDetectingClis}
            onClick={() => {
              if (!isTauriRuntime()) {
                pushToast(
                  'info',
                  'Local AI apps are detected in the NexusAgent desktop app.',
                );
                return;
              }
              void detectClis();
            }}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-[12px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors hover:decoration-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[var(--text-secondary)] ${isDetectingClis ? 'animate-spin' : ''}`} aria-hidden="true" />
            {isDetectingClis ? 'Detecting…' : 'Detect local AI apps'}
          </button>
        </StepRow>
      </ol>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-[var(--text-primary)]">
            Then send your first message
          </p>
          <p className="mt-0.5 break-words text-[11px] leading-relaxed text-[var(--text-muted)]">
            Pick a provider in the composer and describe what you need.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-[12px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors hover:decoration-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CircleHelp className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
            Help
          </button>
          <span aria-hidden="true" className="text-[11px] text-[var(--text-muted)]">
            ·
          </span>
          <button
            type="button"
            onClick={() => {
              const input = document.getElementById('composer-input');
              if (input instanceof HTMLTextAreaElement) input.focus();
            }}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-[12px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors hover:decoration-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Lightbulb className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
            Focus composer
          </button>
        </div>
      </div>
    </section>
  );
}
