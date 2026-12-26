import { useEffect, useRef } from 'react';

import { Code2, Eye, FileDiff, FolderOpen, Play } from 'lucide-react';
import { createSampleArtifact } from '../lib/demoWorkspace';
import { useAppStore } from '../store/useAppStore';
import { ComposerBar } from './ComposerBar';
import { MessageItem } from './MessageItem';
import { OnboardingChecklist } from './OnboardingChecklist';
import { ProviderIcon } from './ProviderIcon';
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

const PROVIDER_SHOWCASE = [
  { providerId: 'claude-cli', label: 'Claude Code' },
  { providerId: 'codex-cli', label: 'OpenAI Codex' },
  { providerId: 'antigravity-cli', label: 'Google Antigravity' },
  { providerId: 'opencode-cli', label: 'OpenCode' },
  { providerId: 'copilot-cli', label: 'GitHub Copilot' },
  { providerId: 'codebuddy-cli', label: 'CodeBuddy / WorkBuddy' },
  { providerId: 'cline-cli', label: 'Cline' },
  { providerId: 'anthropic', label: 'Claude API' },
  { providerId: 'gemini', label: 'Google Gemini API' },
  { providerId: 'openai-compatible:deepseek', label: 'DeepSeek API' },
] as const;

export function CenterPane() {
  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const sendMessage = useAppStore((s) => s.sendMessage);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const openArtifact = useAppStore((s) => s.openArtifact);
  const isTerminalOpen = useAppStore((s) => s.isTerminalOpen);

  const scrollEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const prevThreadIdRef = useRef(activeThread?.id);
  const messages = activeThread?.messages ?? [];
  const lastContentLen = messages[messages.length - 1]?.content.length ?? 0;
  const prevCountRef = useRef(messages.length);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      nearBottomRef.current = distance < 96;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (prevThreadIdRef.current !== activeThread?.id) {
      prevThreadIdRef.current = activeThread?.id;
      nearBottomRef.current = true;
      scrollEndRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [activeThread?.id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: lastContentLen intentionally re-triggers auto-scroll while a message streams
  useEffect(() => {
    const grew = messages.length !== prevCountRef.current;
    prevCountRef.current = messages.length;
    // Never yank the viewport down while the user is reading earlier messages.
    if (!nearBottomRef.current) return;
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

            <div
              className="mt-5 flex flex-col items-center gap-2"
              role="group"
              aria-label="Supported providers and CLIs"
            >
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Works with
              </span>
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {PROVIDER_SHOWCASE.map((item) => (
                  <span
                    key={item.providerId}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
                    title={item.label}
                  >
                    <ProviderIcon providerId={item.providerId} size={14} />
                    <span>{item.label}</span>
                  </span>
                ))}
              </div>
            </div>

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
              <button
                type="button"
                onClick={() => openArtifact(createSampleArtifact())}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                title="Open a small sample artifact in the Preview panel"
              >
                <Eye className="h-3.5 w-3.5" />
                Try a sample preview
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
