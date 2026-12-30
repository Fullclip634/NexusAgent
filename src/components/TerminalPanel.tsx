import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { isTauriRuntime } from '../lib/tauriBridge';
import { ChevronDown, Plus, RotateCcw, SquareTerminal, X } from 'lucide-react';
import type { IDisposable, ITheme, Terminal as XTerm } from '@xterm/xterm';
import type { FitAddon as FitAddonType } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  decodeTerminalChunk,
  killTerminal,
  listenTerminalExit,
  listenTerminalOutput,
  nextTerminalTitle,
  resizeTerminal,
  spawnTerminal,
  writeTerminal,
  type TerminalInfo,
} from '../lib/terminal';
import { openExternalUrlSafe } from '../lib/tauriBridge';
import { modKeyLabel } from '../lib/platform';
import { toErrorMessage } from '../lib/errors';
import { useAppStore } from '../store/useAppStore';
import { readThemeToken } from '../lib/themeTokens';

interface TerminalTab {
  key: string;
  title: string;
  sessionId: string | null;
  shell: string | null;
  exited: boolean;
}

interface SessionHandlers {
  write: (bytes: Uint8Array) => void;
  exit: (code: number | null, error: string | null) => void;
}

function readTerminalTheme(): ITheme {
  const background = readThemeToken('--bg-code');
  return {
    background,
    foreground: readThemeToken('--text-primary'),
    cursor: readThemeToken('--accent'),
    cursorAccent: background,
    selectionBackground: readThemeToken('--accent-soft'),
    red: readThemeToken('--danger'),
    green: readThemeToken('--success'),
  };
}

interface TerminalSessionViewProps {
  tabKey: string;
  workspacePath: string;
  active: boolean;
  visible: boolean;
  registerSession: (sessionId: string, handlers: SessionHandlers) => void;
  unregisterSession: (sessionId: string) => void;
  registerTerm: (sessionId: string, term: XTerm) => void;
  waitForListeners: () => Promise<void>;
  onSessionStarted: (tabKey: string, info: TerminalInfo) => void;
  onSessionExited: (tabKey: string, code: number | null, error: string | null) => void;
}

/**
 * One xterm.js instance wired to one Rust PTY session. xterm is imported
 * dynamically so the terminal stays out of the initial bundle and static
 * rendering tests do not need a DOM.
 */
function TerminalSessionView({
  tabKey,
  workspacePath,
  active,
  visible,
  registerSession,
  unregisterSession,
  registerTerm,
  waitForListeners,
  onSessionStarted,
  onSessionExited,
}: TerminalSessionViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddonType | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const callbacksRef = useRef({
    registerSession,
    unregisterSession,
    registerTerm,
    waitForListeners,
    onSessionStarted,
    onSessionExited,
  });
  callbacksRef.current = {
    registerSession,
    unregisterSession,
    registerTerm,
    waitForListeners,
    onSessionStarted,
    onSessionExited,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let term: XTerm | null = null;
    let fit: FitAddonType | null = null;
    let dataDisposable: IDisposable | null = null;
    let resizeDisposable: IDisposable | null = null;
    let observer: ResizeObserver | null = null;

    const fitNow = () => {
      if (!fit || !container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 24) return;
      try {
        fit.fit();
      } catch {
        // The panel is hidden or not laid out yet.
      }
    };

    const boot = async () => {
      try {
        const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/addon-web-links'),
        ]);
        if (disposed) return;

        term = new Terminal({
          fontFamily:
            '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 12.5,
          lineHeight: 1.25,
          cursorBlink: true,
          scrollback: 5000,
          theme: readTerminalTheme(),
        });
        fit = new FitAddon();
        term.loadAddon(fit);
        term.loadAddon(
          new WebLinksAddon((_event, uri) => {
            void openExternalUrlSafe(uri).catch(() => undefined);
          }),
        );
        term.open(container);
        termRef.current = term;
        fitRef.current = fit;

        // Ctrl+Shift+C (Cmd+C on macOS) copies the selection instead of
        // sending SIGINT / a literal character to the shell.
        term.attachCustomKeyEventHandler((event) => {
          if (event.type !== 'keydown') return true;
          const key = event.key.toLowerCase();
          const copyCombo =
            (event.ctrlKey && event.shiftKey && key === 'c') ||
            (event.metaKey && !event.ctrlKey && !event.shiftKey && key === 'c');
          if (copyCombo && term?.hasSelection()) {
            const selection = term.getSelection();
            if (selection && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(selection).catch(() => undefined);
              return false;
            }
          }
          return true;
        });

        fitNow();

        dataDisposable = term.onData((data) => {
          const id = sessionIdRef.current;
          if (id) void writeTerminal(id, data).catch(() => undefined);
        });
        resizeDisposable = term.onResize(({ cols, rows }) => {
          const id = sessionIdRef.current;
          if (id) void resizeTerminal(id, cols, rows).catch(() => undefined);
        });

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => fitNow());
          observer.observe(container);
        }

        // Make sure the output/exit listeners are attached before the shell
        // starts printing its prompt.
        await callbacksRef.current.waitForListeners();
        if (disposed) return;
        const info = await spawnTerminal(
          workspacePath,
          Math.max(term.cols, 2),
          Math.max(term.rows, 2),
        );
        if (disposed) {
          void killTerminal(info.id);
          return;
        }
        sessionIdRef.current = info.id;
        callbacksRef.current.registerSession(info.id, {
          write: (bytes) => term?.write(bytes),
          exit: (code, error) => {
            if (error) {
              term?.write(`\r\n\x1b[31m${error}\x1b[0m\r\n`);
            } else if (code !== null) {
              term?.write(`\r\n\x1b[90m[process exited with code ${code}]\x1b[0m\r\n`);
            }
            callbacksRef.current.onSessionExited(tabKey, code, error);
          },
        });
        callbacksRef.current.registerTerm(info.id, term);
        callbacksRef.current.onSessionStarted(tabKey, info);
        // The shell may have started while the panel was still settling.
        fitNow();
      } catch (err) {
        if (disposed) return;
        const message = toErrorMessage(err);
        term?.write(`\x1b[31m${message}\x1b[0m\r\n`);
        callbacksRef.current.onSessionExited(tabKey, null, message);
      }
    };
    void boot();

    return () => {
      disposed = true;
      observer?.disconnect();
      dataDisposable?.dispose();
      resizeDisposable?.dispose();
      const id = sessionIdRef.current;
      if (id) {
        callbacksRef.current.unregisterSession(id);
        void killTerminal(id);
      }
      term?.dispose();
      termRef.current = null;
      fitRef.current = null;
      sessionIdRef.current = null;
    };
  }, [tabKey, workspacePath]);

  // Refit and focus when the tab becomes active or the panel is reopened.
  useEffect(() => {
    if (!active || !visible) return;
    const raf = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {
        // Container is not laid out yet.
      }
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active, visible]);

  return <div ref={containerRef} className="terminal-host h-full w-full" />;
}

export function TerminalPanel() {
  const modKey = modKeyLabel();
  const workspacePath = useAppStore((s) => s.workspacePath);
  const isTerminalOpen = useAppStore((s) => s.isTerminalOpen);
  const setTerminalOpen = useAppStore((s) => s.setTerminalOpen);
  const theme = useAppStore((s) => s.settings.theme);

  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const nextKeyRef = useRef(1);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  const handlersRef = useRef(new Map<string, SessionHandlers>());
  const pendingOutputRef = useRef(new Map<string, Uint8Array[]>());
  const pendingExitRef = useRef(
    new Map<string, { code: number | null; error: string | null }>(),
  );
  const termsRef = useRef(new Map<string, XTerm>());
  const listenersReadyRef = useRef<Promise<void>>(Promise.resolve());

  // A single pair of listeners receives PTY output/exit for every tab. Chunks
  // that arrive before the tab registers its xterm instance are buffered, so
  // the shell prompt is never lost to the spawn/listen race.
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const ready = Promise.all([
      listenTerminalOutput((event) => {
        const bytes = decodeTerminalChunk(event.data);
        const handler = handlersRef.current.get(event.id);
        if (handler) {
          handler.write(bytes);
        } else {
          const pending = pendingOutputRef.current.get(event.id) ?? [];
          pending.push(bytes);
          pendingOutputRef.current.set(event.id, pending);
        }
      }),
      listenTerminalExit((event) => {
        const handler = handlersRef.current.get(event.id);
        if (handler) {
          handler.exit(event.code, event.error);
        } else {
          pendingExitRef.current.set(event.id, { code: event.code, error: event.error });
        }
      }),
    ]).then((registered) => {
      if (disposed) {
        for (const unlisten of registered) unlisten();
      } else {
        unlisteners.push(...registered);
      }
    });
    listenersReadyRef.current = ready;
    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  const waitForListeners = useCallback(() => listenersReadyRef.current, []);

  // Keep every open terminal on the current theme colors.
  // biome-ignore lint/correctness/useExhaustiveDependencies: theme change re-reads CSS variables for xterm
  useEffect(() => {
    const apply = () => {
      const next = readTerminalTheme();
      for (const term of termsRef.current.values()) {
        term.options.theme = next;
      }
    };
    apply();
    const raf = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(raf);
  }, [theme]);

  const registerSession = useCallback((sessionId: string, handlers: SessionHandlers) => {
    handlersRef.current.set(sessionId, handlers);
    const pending = pendingOutputRef.current.get(sessionId);
    if (pending) {
      pendingOutputRef.current.delete(sessionId);
      for (const chunk of pending) handlers.write(chunk);
    }
    const exit = pendingExitRef.current.get(sessionId);
    if (exit) {
      pendingExitRef.current.delete(sessionId);
      handlers.exit(exit.code, exit.error);
    }
  }, []);

  const unregisterSession = useCallback((sessionId: string) => {
    handlersRef.current.delete(sessionId);
    termsRef.current.delete(sessionId);
    pendingOutputRef.current.delete(sessionId);
    pendingExitRef.current.delete(sessionId);
  }, []);

  const registerTerm = useCallback((sessionId: string, term: XTerm) => {
    termsRef.current.set(sessionId, term);
  }, []);

  const addTab = useCallback(() => {
    const key = `tab-${nextKeyRef.current}`;
    nextKeyRef.current += 1;
    setTabs((prev) => {
      const title = nextTerminalTitle(prev.map((tab) => tab.title));
      return [
        ...prev,
        { key, title, sessionId: null, shell: null, exited: false },
      ];
    });
    setActiveKey(key);
  }, []);

  const closeTab = useCallback((tabKey: string) => {
    const prev = tabsRef.current;
    const target = prev.find((tab) => tab.key === tabKey);
    if (target?.sessionId) void killTerminal(target.sessionId);
    const next = prev.filter((tab) => tab.key !== tabKey);
    setTabs(next);
    if (activeKeyRef.current === tabKey) {
      setActiveKey(next.length ? next[next.length - 1].key : null);
    }
    if (next.length === 0) setTerminalOpen(false);
  }, [setTerminalOpen]);

  const restartTab = useCallback((tabKey: string) => {
    const prev = tabsRef.current;
    const target = prev.find((tab) => tab.key === tabKey);
    if (target?.sessionId) void killTerminal(target.sessionId);
    const key = `tab-${nextKeyRef.current}`;
    nextKeyRef.current += 1;
    setTabs(
      prev.map((tab) =>
        tab.key === tabKey
          ? { ...tab, key, sessionId: null, shell: null, exited: false }
          : tab,
      ),
    );
    setActiveKey(key);
  }, []);

  const handleSessionStarted = useCallback((tabKey: string, info: TerminalInfo) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.key === tabKey ? { ...tab, sessionId: info.id, shell: info.shell } : tab,
      ),
    );
  }, []);

  const handleSessionExited = useCallback(
    (tabKey: string, _code: number | null, _error: string | null) => {
      setTabs((prev) =>
        prev.map((tab) => (tab.key === tabKey ? { ...tab, exited: true } : tab)),
      );
    },
    [],
  );

  // Opening the panel with a workspace starts a shell right away.
  useEffect(() => {
    if (!isTerminalOpen || !workspacePath) return;
    if (tabs.length === 0) addTab();
  }, [isTerminalOpen, workspacePath, tabs.length, addTab]);

  // Switching or clearing the workspace ends the old shells; each tab's
  // unmount kills its PTY.
  const prevWorkspaceRef = useRef(workspacePath);
  useEffect(() => {
    if (prevWorkspaceRef.current === workspacePath) return;
    prevWorkspaceRef.current = workspacePath;
    setTabs([]);
    setActiveKey(null);
  }, [workspacePath]);

  const activeTab = tabs.find((tab) => tab.key === activeKey) ?? tabs[0] ?? null;

  let body: ReactNode;
  if (!isTauriRuntime()) {
    body = (
      <div className="flex h-full items-center justify-center px-4 text-center text-[12px] text-[var(--text-muted)]">
        The terminal runs in the NexusAgent desktop app.
      </div>
    );
  } else if (!workspacePath) {
    body = (
      <div className="flex h-full items-center justify-center px-4 text-center text-[12px] text-[var(--text-muted)]">
        Open a project folder to start a terminal in it.
      </div>
    );
  } else if (tabs.length === 0) {
    body = (
      <div className="flex h-full items-center justify-center">
        <button
          type="button"
          onClick={addTab}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          <Plus className="h-3.5 w-3.5" />
          New terminal
        </button>
      </div>
    );
  } else {
    body = tabs.map((tab) => (
      <div
        key={tab.key}
        className={`absolute inset-0 ${tab.key === activeTab?.key ? 'block' : 'hidden'}`}
      >
        <TerminalSessionView
          tabKey={tab.key}
          workspacePath={workspacePath}
          active={tab.key === activeTab?.key}
          visible={isTerminalOpen}
          registerSession={registerSession}
          unregisterSession={unregisterSession}
          registerTerm={registerTerm}
          waitForListeners={waitForListeners}
          onSessionStarted={handleSessionStarted}
          onSessionExited={handleSessionExited}
        />
      </div>
    ));
  }

  return (
    <section
      id="terminal-panel"
      aria-label="Terminal"
      className="flex h-full min-h-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-code)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-drawer)] px-2">
        <div
          role="tablist"
          aria-label="Terminal tabs"
          className="flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          <SquareTerminal
            className="ml-1 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
            aria-hidden="true"
          />
          {tabs.map((tab) => {
            const isActive = tab.key === activeTab?.key;
            return (
              <div
                key={tab.key}
                className={`flex shrink-0 items-center rounded-md transition-colors ${
                  isActive
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={tab.shell ? `${tab.title} — ${tab.shell}` : tab.title}
                  onClick={() => setActiveKey(tab.key)}
                  className="flex items-center gap-1 py-1 pl-2 pr-1 text-[12px] font-medium"
                >
                  {tab.title}
                  {tab.shell && (
                    <span className="font-mono text-[11px] font-normal text-[var(--text-muted)]">
                      {tab.shell}
                    </span>
                  )}
                  {tab.exited && (
                    <span className="text-[11px] font-normal text-[var(--text-muted)]">
                      exited
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={() => closeTab(tab.key)}
                  className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          {workspacePath && (
            <button
              type="button"
              id="new-terminal-btn"
              aria-label="New terminal"
              title="New terminal"
              onClick={addTab}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {activeTab?.exited && (
            <button
              type="button"
              onClick={() => restartTab(activeTab.key)}
              className="inline-flex min-h-7 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
              Restart
            </button>
          )}
          <button
            type="button"
            aria-label="Hide terminal panel"
            title={`Hide terminal panel (${modKey}+\`)`}
            onClick={() => setTerminalOpen(false)}
            className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border-l border-[var(--border-subtle)] pl-2 pr-2 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Hide</span>
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">{body}</div>
    </section>
  );
}
