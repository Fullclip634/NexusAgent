import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import { ArrowDown, Code2, FileDiff, FolderOpen, Play } from 'lucide-react';
import { createBadgeState, updateBadgeState } from '../lib/newMessageBadge';
import { getOnboardingStatus, isOnboardingDismissed } from '../lib/onboarding';
import { useAppStore } from '../store/useAppStore';
import { ComposerBar } from './ComposerBar';
import { MessageItem } from './MessageItem';
import { OnboardingChecklist } from './OnboardingChecklist';
import { TerminalPanel } from './TerminalPanel';

const STARTER_PROMPTS = [
  {
    icon: Code2,
    label: 'Explain this project',
    text: 'Explain the structure and architecture of this project. Point out the main entry points, core modules, and where I should start reading.',
  },
  {
    icon: FileDiff,
    label: 'Review for bugs & security',
    text: 'Review the most important source files in this workspace for correctness bugs, security issues, and edge cases. Cite specific file paths and propose concrete fixes.',
  },
  {
    icon: Play,
    label: 'Run tests and fix failures',
    text: 'Inspect the test setup in this project, run the existing test suite, and investigate any failures or gaps. Propose and apply fixes using workspace tools.',
  },
];

const TERMINAL_HEIGHT_KEY = 'nexus-terminal-height';
const MIN_TERMINAL_HEIGHT = 160;
const MAX_TERMINAL_RATIO = 0.7;
const DEFAULT_TERMINAL_RATIO = 0.28;
/** Programmatic scrolling is suppressed this long after real user input. */
const SCROLL_COOLDOWN_MS = 150;

function readStoredTerminalHeight(): number {
  // Server rendering (smoke tests) has no window; any sane default works there
  // because the real height is applied on the client.
  if (typeof window === 'undefined') return 240;
  try {
    const raw = Number(window.localStorage.getItem(TERMINAL_HEIGHT_KEY));
    if (Number.isFinite(raw) && raw >= MIN_TERMINAL_HEIGHT) return Math.round(raw);
  } catch {
    // Private mode / quota: fall back to the default ratio.
  }
  return Math.round(window.innerHeight * DEFAULT_TERMINAL_RATIO);
}

function maxTerminalHeight(): number {
  return typeof window === 'undefined'
    ? 600
    : Math.round(window.innerHeight * MAX_TERMINAL_RATIO);
}

function clampTerminalHeight(height: number): number {
  return Math.max(MIN_TERMINAL_HEIGHT, Math.min(maxTerminalHeight(), Math.round(height)));
}

function isNearBottom(el: HTMLElement | null): boolean {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 96;
}

export function CenterPane() {
  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const sendMessage = useAppStore((s) => s.sendMessage);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const isTerminalOpen = useAppStore((s) => s.isTerminalOpen);
  const hasAnyMessage = useAppStore((s) => s.threads.some((t) => t.messages.length > 0));
  const workspacePath = useAppStore((s) => s.workspacePath);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const providers = useAppStore((s) => s.settings.providers);
  const activeProviderUnset = useAppStore((s) => {
    const thread = s.threads.find((t) => t.id === s.activeThreadId);
    return thread ? Boolean(thread.providerUnset) : true;
  });
  const onboarding = getOnboardingStatus({ workspacePath, cliStatuses, providers });
  const modelReady = !activeProviderUnset || onboarding.modelReady;
  const workspaceFolderName = workspacePath?.split(/[\\/]/).filter(Boolean).pop();
  const workspaceLabel = workspaceFolderName ?? 'your project folder';
  // Name the active folder right in the empty state so the user always knows
  // where the thread works (or that no folder is open and file tools are off).
  // Chat mode is explained once, by the persistent notice above the composer
  // (which also carries the Switch to Agent mode button) — not repeated here.
  const emptySubtitle =
    onboarding.workspaceReady && modelReady
      ? `Working in ${workspaceLabel} — describe what you need.`
      : onboarding.workspaceReady
        ? `Working in ${workspaceLabel}. Pick a model, then describe what you need.`
        : modelReady
          ? 'No project folder open — chat works, file tools are off. Open a folder to give NexusAgent workspace access.'
          : 'Open a project folder, pick a model, and describe what you need.';
  const [onboardingDismissed, setOnboardingDismissed] = useState(() =>
    isOnboardingDismissed(),
  );
  const handleOnboardingDismissed = useCallback(
    () => setOnboardingDismissed(true),
    [],
  );

  const scrollEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastUserInputAtRef = useRef(0);
  const [terminalHeight, setTerminalHeight] = useState(readStoredTerminalHeight);
  const terminalDragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  const applyTerminalHeight = useCallback((next: number) => {
    const clamped = clampTerminalHeight(next);
    setTerminalHeight(clamped);
    try {
      window.localStorage.setItem(TERMINAL_HEIGHT_KEY, String(clamped));
    } catch {
      // Height still applies for this session.
    }
  }, []);

  const onTerminalPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      terminalDragRef.current = { startY: event.clientY, startHeight: terminalHeight };
    },
    [terminalHeight],
  );

  const onTerminalPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = terminalDragRef.current;
      if (!drag) return;
      applyTerminalHeight(drag.startHeight + (drag.startY - event.clientY));
    },
    [applyTerminalHeight],
  );

  const onTerminalPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    terminalDragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture already released.
    }
  }, []);

  const onTerminalKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      applyTerminalHeight(terminalHeight + (event.key === 'ArrowUp' ? 24 : -24));
    },
    [applyTerminalHeight, terminalHeight],
  );
  const prevThreadIdRef = useRef(activeThread?.id);
  const [showJump, setShowJump] = useState(false);
  const [newSinceScroll, setNewSinceScroll] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const messages = activeThread?.messages ?? [];
  const lastMessage = messages[messages.length - 1];
  const lastIsStreaming = Boolean(lastMessage?.isStreaming);
  const streamStateRef = useRef({
    threadId: activeThread?.id,
    streaming: lastIsStreaming,
  });
  const lastContentLen = messages[messages.length - 1]?.content.length ?? 0;
  const prevMessagesRef = useRef(messages);
  const badgeRef = useRef(createBadgeState(messages));

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const clearBadge = () => {
      nearBottomRef.current = true;
      badgeRef.current.showJump = false;
      badgeRef.current.newSinceScroll = 0;
      setShowJump(false);
      setNewSinceScroll(0);
    };
    const onScroll = () => {
      const top = el.scrollTop;
      const near = isNearBottom(el);
      if (near) {
        clearBadge();
      } else if (top < lastScrollTopRef.current - 2) {
        // Only an upward scroll means the reader intentionally left the bottom.
        // Content growing under a pinned view (tool steps, diffs) must not
        // unpin it, otherwise the final answer lands below the fold.
        nearBottomRef.current = false;
      }
      lastScrollTopRef.current = top;
    };
    // Real user input must win over programmatic scrolling: remember when it
    // happened (cooldown) and release the pin for wheel/touch scrolling so a
    // reader is never dragged back to the bottom mid-gesture.
    const onUserInput = (event: Event) => {
      lastUserInputAtRef.current = performance.now();
      if (event.type === 'wheel' || event.type === 'touchmove') {
        nearBottomRef.current = false;
      }
    };
    el.addEventListener('wheel', onUserInput, { passive: true });
    el.addEventListener('touchmove', onUserInput, { passive: true });
    el.addEventListener('mousedown', onUserInput, { passive: true });
    el.addEventListener('keydown', onUserInput, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    // A viewport change (terminal, drawer, window resize) can make the whole
    // thread fit again; never leave a "Latest" chip with nothing below it.
    const resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (isNearBottom(el)) clearBadge();
          });
    resizeObserver?.observe(el);
    onScroll();
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onUserInput);
      el.removeEventListener('touchmove', onUserInput);
      el.removeEventListener('mousedown', onUserInput);
      el.removeEventListener('keydown', onUserInput);
      resizeObserver?.disconnect();
    };
  }, []);

  // Announce turn completion once (never per-token) so screen-reader users know
  // when a reply has finished or failed without flooding them while it streams.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the streaming transition and thread identity matter
  useEffect(() => {
    const prev = streamStateRef.current;
    if (
      prev.threadId === activeThread?.id &&
      prev.streaming &&
      !lastIsStreaming &&
      lastMessage
    ) {
      setAnnouncement(lastMessage.error ? 'Reply failed.' : 'Reply finished.');
    }
    streamStateRef.current = {
      threadId: activeThread?.id,
      streaming: lastIsStreaming,
    };
  }, [activeThread?.id, lastIsStreaming]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset counters to the newly selected thread's size only on thread change
  useEffect(() => {
    if (prevThreadIdRef.current !== activeThread?.id) {
      prevThreadIdRef.current = activeThread?.id;
      nearBottomRef.current = true;
      prevMessagesRef.current = messages;
      updateBadgeState(badgeRef.current, { messages, prevMessages: messages, atBottom: true, threadChanged: true });
      setShowJump(false);
      setNewSinceScroll(0);
      scrollEndRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [activeThread?.id]);

  // Opening or closing the terminal resizes the message viewport; keep a
  // reader pinned to the bottom there instead of leaving the last line clipped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: terminal toggle is the resize trigger
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (nearBottomRef.current || isNearBottom(scrollContainerRef.current)) {
        scrollEndRef.current?.scrollIntoView({ block: 'end' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [isTerminalOpen]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: lastContentLen intentionally re-triggers auto-scroll while a message streams
  useEffect(() => {
    // Measure the live DOM as well as the scroll listener's cached value so a
    // short thread (no scrollbar) is never mistaken for "scrolled away".
    if (nearBottomRef.current || isNearBottom(scrollContainerRef.current)) {
      nearBottomRef.current = true;
    }
    const { scrollToBottom } = updateBadgeState(badgeRef.current, {
      messages,
      prevMessages: prevMessagesRef.current,
      atBottom: nearBottomRef.current,
    });
    // The badge is only meaningful when there is actually content below the
    // fold; a short thread (or one that just shrank) must not show "Latest".
    const el = scrollContainerRef.current;
    if (el && isNearBottom(el)) {
      badgeRef.current.showJump = false;
      badgeRef.current.newSinceScroll = 0;
    }
    prevMessagesRef.current = messages;
    setShowJump(badgeRef.current.showJump);
    setNewSinceScroll(badgeRef.current.newSinceScroll);
    // Never fight a gesture that is still in flight, and never animate while
    // tokens are streaming (smooth scrolling during growth is what produces
    // visible jitter).
    const coolingDown =
      performance.now() - lastUserInputAtRef.current <= SCROLL_COOLDOWN_MS;
    if (scrollToBottom && !coolingDown) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
    }
  }, [messages.length, lastContentLen]);

  return (
    <main
      id="center-pane"
      className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]"
    >
      <h1 className="sr-only">
        {activeThread?.title?.trim() || 'NexusAgent conversation'}
      </h1>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {announcement}
      </div>
      <div
        ref={scrollContainerRef}
        role="region"
        aria-label="Conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable conversation must be keyboard-scrollable
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-6 focus-visible:outline-none"
      >
        {messages.length === 0 ? (
          <div className="mx-auto flex min-h-full max-w-3xl @container flex-col items-center justify-center py-8 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--bg-elevated)] ring-1 ring-[var(--border-strong)]">
              <img src="/nexus-icon.svg" alt="" className="h-8 w-8 rounded-md" />
            </div>
            <h2 className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)]">
              Start a new thread
            </h2>
            <p className="mt-2 max-w-lg text-balance text-[14px] leading-relaxed text-[var(--text-secondary)]">
              {emptySubtitle}
            </p>

            <OnboardingChecklist onDismiss={handleOnboardingDismissed} />

            {modelReady && onboarding.workspaceReady && (
            <div className="mt-6 flex w-full flex-wrap items-center justify-center gap-2">
              {STARTER_PROMPTS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => void sendMessage(item.text)}
                    className="inline-flex min-h-9 items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                    <span className="leading-snug">{item.label}</span>
                  </button>
                );
              })}
            </div>
            )}

            {(onboardingDismissed || hasAnyMessage) && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3 text-[12px]">
                <button
                  type="button"
                  onClick={() => void selectWorkspaceFolder()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                  {workspacePath ? 'Switch project folder' : 'Open project folder'}
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Configure providers &amp; keys
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-4">
            {messages.map((msg) => (
              <MessageItem key={msg.id} message={msg} />
            ))}
            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      <div className="relative">
        {showJump && messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              nearBottomRef.current = true;
              badgeRef.current.showJump = false;
              badgeRef.current.newSinceScroll = 0;
              setShowJump(false);
              setNewSinceScroll(0);
              scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
            }}
            aria-label={
              newSinceScroll > 0
                ? `Jump to latest reply, ${newSinceScroll} new`
                : 'Jump to latest'
            }
            title="Jump to latest"
            className="absolute -top-11 left-1/2 z-[var(--z-sticky)] inline-flex -translate-x-1/2 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] transition-colors hover:bg-[var(--bg-elevated-hover)]"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            {newSinceScroll > 0 ? `${newSinceScroll} new` : 'Latest'}
          </button>
        )}
      </div>

      <ComposerBar />

      {/* Kept mounted while hidden so running shells survive toggling the panel. */}
      <div
        className={isTerminalOpen ? 'flex shrink-0 flex-col' : 'hidden'}
        style={isTerminalOpen ? { height: `${terminalHeight}px` } : undefined}
      >
        {isTerminalOpen && (
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize terminal"
            aria-valuenow={terminalHeight}
            aria-valuemin={MIN_TERMINAL_HEIGHT}
            aria-valuemax={maxTerminalHeight()}
            tabIndex={0}
            onPointerDown={onTerminalPointerDown}
            onPointerMove={onTerminalPointerMove}
            onPointerUp={onTerminalPointerUp}
            onPointerCancel={onTerminalPointerUp}
            onKeyDown={onTerminalKeyDown}
            className="h-3 shrink-0 cursor-row-resize bg-transparent transition-colors hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)]"
          />
        )}
        <div className="min-h-0 flex-1">
          <TerminalPanel />
        </div>
      </div>
    </main>
  );
}
