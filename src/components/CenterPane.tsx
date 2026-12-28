import { useEffect, useRef, useState } from 'react';

import { ArrowDown, Code2, FileDiff, FolderOpen, Play } from 'lucide-react';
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

export function CenterPane() {
  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const sendMessage = useAppStore((s) => s.sendMessage);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const isTerminalOpen = useAppStore((s) => s.isTerminalOpen);

  const scrollEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const prevThreadIdRef = useRef(activeThread?.id);
  const [showJump, setShowJump] = useState(false);
  const [newSinceScroll, setNewSinceScroll] = useState(0);
  const messages = activeThread?.messages ?? [];
  const lastContentLen = messages[messages.length - 1]?.content.length ?? 0;
  const replyCount = messages.filter((m) => m.role === 'assistant' && !m.localOnly).length;
  const prevCountRef = useRef(messages.length);
  const prevReplyCountRef = useRef(replyCount);
  // Retry/undo removes a message before adding a fresh assistant placeholder;
  // that replacement must not be counted as a new incoming reply.
  const suppressNextReplyRef = useRef(false);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      nearBottomRef.current = distance < 96;
      if (nearBottomRef.current) {
        setShowJump(false);
        setNewSinceScroll(0);
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset counters to the newly selected thread's size only on thread change
  useEffect(() => {
    if (prevThreadIdRef.current !== activeThread?.id) {
      prevThreadIdRef.current = activeThread?.id;
      nearBottomRef.current = true;
      setShowJump(false);
      setNewSinceScroll(0);
      prevCountRef.current = messages.length;
      prevReplyCountRef.current = replyCount;
      suppressNextReplyRef.current = false;
      scrollEndRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [activeThread?.id]);

  // Opening or closing the terminal resizes the message viewport; keep a
  // reader pinned to the bottom there instead of leaving the last line clipped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: terminal toggle is the resize trigger
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (nearBottomRef.current) {
        scrollEndRef.current?.scrollIntoView({ block: 'end' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [isTerminalOpen]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: lastContentLen intentionally re-triggers auto-scroll while a message streams
  useEffect(() => {
    const grew = messages.length !== prevCountRef.current;
    const delta = messages.length - prevCountRef.current;
    const replyDelta = replyCount - prevReplyCountRef.current;
    prevCountRef.current = messages.length;
    prevReplyCountRef.current = replyCount;
    const lastMessage = messages[messages.length - 1];
    // Sending always returns to the bottom.
    if (grew && lastMessage?.role === 'user') {
      nearBottomRef.current = true;
      setShowJump(false);
      setNewSinceScroll(0);
      suppressNextReplyRef.current = false;
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      return;
    }
    // Never yank the viewport down while the user is reading earlier messages —
    // surface a down-arrow button instead so a new reply is never missed.
    if (!nearBottomRef.current) {
      if (delta < 0) {
        // A retry, undo, or clear removed older messages. Reset the badge and
        // ignore the replacement assistant placeholder about to be appended.
        setNewSinceScroll(0);
        suppressNextReplyRef.current = true;
        if (lastMessage?.isStreaming) setShowJump(true);
        return;
      }
      if (replyDelta > 0) {
        if (suppressNextReplyRef.current) {
          suppressNextReplyRef.current = false;
        } else {
          setNewSinceScroll((count) => count + replyDelta);
        }
        setShowJump(true);
        return;
      }
      if (lastMessage?.isStreaming) {
        setShowJump(true);
      }
      return;
    }
    suppressNextReplyRef.current = false;
    setShowJump(false);
    setNewSinceScroll(0);
    scrollEndRef.current?.scrollIntoView({
      behavior: grew ? 'smooth' : 'auto',
      block: 'end',
    });
  }, [messages.length, lastContentLen]);

  return (
    <main
      id="center-pane"
      className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]"
    >
      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        {messages.length === 0 ? (
          <div className="mx-auto flex h-full max-w-3xl @container flex-col items-center justify-center py-8 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] ring-1 ring-[var(--border-strong)]">
              <img src="/nexus-icon.svg" alt="NexusAgent" className="h-8 w-8 rounded" />
            </div>
            <h1 className="text-[26px] font-semibold tracking-tight text-[var(--text-primary)]">
              Start a new thread
            </h1>
            <p className="mt-2 max-w-lg text-balance text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              Open a project folder, pick a model, and describe what you need.
            </p>

            <OnboardingChecklist />

            <div className="mt-6 grid w-full gap-2.5 @lg:grid-cols-3">
              {STARTER_PROMPTS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => void sendMessage(item.text)}
                    className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated-hover)]"
                  >
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                    <span className="text-[12.5px] font-medium leading-snug text-[var(--text-primary)]">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3 text-[12px]">
              <button
                type="button"
                onClick={() => void selectWorkspaceFolder()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                Open workspace folder
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                Configure providers &amp; keys
              </button>
            </div>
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
        {showJump && (
          <button
            type="button"
            onClick={() => {
              nearBottomRef.current = true;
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
            className="absolute -top-11 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] transition-colors hover:bg-[var(--bg-elevated-hover)]"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            {newSinceScroll > 0 ? `${newSinceScroll} new` : 'Latest'}
          </button>
        )}
      </div>

      <ComposerBar />

      {/* Kept mounted while hidden so running shells survive toggling the panel. */}
      <div
        className={
          isTerminalOpen
            ? 'h-[38%] min-h-[180px] shrink-0'
            : 'hidden'
        }
      >
        <TerminalPanel />
      </div>
    </main>
  );
}
