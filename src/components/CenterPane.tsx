import { useEffect, useRef } from 'react';

import { Code2, Eye, FileDiff, FolderOpen } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { ComposerBar } from './ComposerBar';
import { MessageItem } from './MessageItem';

const STARTER_PROMPTS = [
  {
    icon: FileDiff,
    label: 'Refactor with diff preview',
    text: 'Refactor the attached module for clarity and error handling, outputting the complete updated file inside a <file_edit> block.',
  },
  {
    icon: Eye,
    label: 'Build an interactive HTML artifact',
    text: 'Create a self-contained dark-mode Pomodoro timer HTML artifact with start/pause/reset controls inside an <artifact type="html"> block.',
  },
  {
    icon: Code2,
    label: 'Architect a clean interface',
    text: 'Design a minimal TypeScript plugin interface for registering local CLI coding agents and MCP servers with lifecycle hooks.',
  },
];

export function CenterPane() {
  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const sendMessage = useAppStore((s) => s.sendMessage);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);

  const scrollEndRef = useRef<HTMLDivElement>(null);
  const messages = activeThread?.messages ?? [];
  const lastContentLen = messages[messages.length - 1]?.content.length ?? 0;
  const prevCountRef = useRef(messages.length);

  useEffect(() => {
    const grew = messages.length !== prevCountRef.current;
    prevCountRef.current = messages.length;
    scrollEndRef.current?.scrollIntoView({
      behavior: grew ? 'smooth' : 'auto',
      block: 'end',
    });
  }, [messages.length, lastContentLen]);

  return (
    <main
      id="center-pane"
      className="flex h-full min-w-0 flex-col bg-[var(--bg-canvas)]"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        {messages.length === 0 ? (
          <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center py-8 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] ring-1 ring-[var(--border-strong)]">
              <img src="/nexus-icon.svg" alt="NexusAgent" className="h-8 w-8 rounded" />
            </div>
            <h1 className="font-serif text-[28px] font-normal tracking-tight text-[var(--text-primary)]">
              Where should we start?
            </h1>
            <p className="mt-2 max-w-md text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              Run Claude, Codex, and Antigravity via your existing CLI
              subscriptions, or switch seamlessly to optional API keys and local
              Ollama models.
            </p>

            <div className="mt-7 grid w-full gap-2.5 sm:grid-cols-3 text-left">
              {STARTER_PROMPTS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => void sendMessage(item.text)}
                    className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated-hover)]"
                  >
                    <Icon className="h-4 w-4 text-[var(--accent)]" />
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
                Configure API keys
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
    </main>
  );
}
