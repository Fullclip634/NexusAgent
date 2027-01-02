import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
import {
  Activity,
  CircleHelp,
  Command,
  Copy,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Plug,
  RefreshCw,
  SlidersHorizontal,
  History,
  ListChecks,
  MessageSquare,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  SquareTerminal,
  StickyNote,
  QrCode,
} from 'lucide-react';
import {
  filterCommands,
  groupSearchMatches,
  rankWorkspaceFiles,
  threadMatchesQuery,
  type SearchGroup,
} from '../lib/palette';
import { invoke } from '@tauri-apps/api/core';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import { searchWorkspaceFiles, isTauriRuntime } from '../lib/tauriBridge';
import { toErrorMessage } from '../lib/errors';
import { copyTextToClipboard } from '../lib/clipboard';
import { buildThreadMarkdown, suggestMarkdownFilename } from '../lib/exportMarkdown';
import { modKeyLabel } from '../lib/platform';
import { useAppStore } from '../store/useAppStore';
import type { WorkspaceNode } from '../types';

function collectFiles(nodes: WorkspaceNode[], out: WorkspaceNode[]): void {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) collectFiles(node.children, out);
    } else {
      out.push(node);
    }
  }
}

interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  /** Keyboard shortcut shown as a keycap on the row, when one exists. */
  shortcut?: string;
  icon: ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const mode = useAppStore((s) => s.paletteMode);
  const setPaletteMode = useAppStore((s) => s.setPaletteMode);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const fileTree = useAppStore((s) => s.fileTree);
  const threads = useAppStore((s) => s.threads);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const openFileInInspector = useAppStore((s) => s.openFileInInspector);
  const openFileAtLine = useAppStore((s) => s.openFileAtLine);
  const selectThread = useAppStore((s) => s.selectThread);
  const createThread = useAppStore((s) => s.createThread);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const detectClis = useAppStore((s) => s.detectClis);
  const setTerminalOpen = useAppStore((s) => s.setTerminalOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  const modKey = modKeyLabel();
  const promptMode = useAppStore((s) => s.settings.promptMode);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [searchGroups, setSearchGroups] = useState<SearchGroup[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const paletteOpen = mode !== null;

  // Remember what had focus before the palette opened and hand it back on
  // close. Keyed on open/closed (not mode) so switching palette modes keeps
  // the original trigger instead of the palette's own search input.
  useEffect(() => {
    if (!paletteOpen) return;
    const previous = document.activeElement;
    previousFocusRef.current =
      previous instanceof HTMLElement && previous !== document.body ? previous : null;
    return () => {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (!target || !target.isConnected) return;
      // If an action opened another dialog (e.g. Settings), let that dialog
      // keep focus instead of pulling it back to the old trigger.
      const active = document.activeElement;
      if (active && active !== document.body) return;
      target.focus({ preventScroll: true });
    };
  }, [paletteOpen]);

  useEffect(() => {
    if (!mode) return;
    setQuery('');
    setIndex(0);
    setSearchGroups([]);
    setSearchError(null);
    // The dialog is already committed when this effect runs; focus the search
    // field immediately (no timer race) so typing right after Ctrl+K works.
    const input = inputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [mode]);

  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPaletteMode(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, setPaletteMode]);

  useEffect(() => {
    if (mode !== 'search') return;
    const needle = query.trim();
    if (!needle || !workspacePath) {
      setSearchGroups([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchWorkspaceFiles(workspacePath, needle, 120)
        .then((matches) => {
          if (cancelled) return;
          setSearchGroups(groupSearchMatches(matches));
          setSearchError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setSearchGroups([]);
          setSearchError(err instanceof Error ? err.message : 'Search failed.');
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, query, workspacePath]);

  const files = useMemo(() => {
    const out: WorkspaceNode[] = [];
    collectFiles(fileTree, out);
    return out;
  }, [fileTree]);

  const close = () => setPaletteMode(null);

  const copyActiveThreadMarkdown = useCallback(async () => {
    const state = useAppStore.getState();
    const thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (!thread || thread.messages.length === 0) {
      state.pushToast('info', 'Nothing to copy — this thread has no messages yet.');
      return;
    }
    const ok = await copyTextToClipboard(buildThreadMarkdown(thread));
    state.pushToast(
      ok ? 'success' : 'error',
      ok ? 'Conversation copied as Markdown.' : 'Could not copy the conversation.',
    );
  }, []);

  const exportActiveThreadMarkdown = useCallback(async () => {
    const state = useAppStore.getState();
    const thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (!thread || thread.messages.length === 0) {
      state.pushToast('info', 'Nothing to export — this thread has no messages yet.');
      return;
    }
    if (!isTauriRuntime()) {
      state.pushToast(
        'info',
        'Saving a file needs the NexusAgent desktop app. Use "Copy conversation as Markdown" instead.',
      );
      return;
    }
    try {
      const path = await saveDialog({
        defaultPath: suggestMarkdownFilename(thread.title),
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!path) return;
      await invoke('write_export_file', { path, content: buildThreadMarkdown(thread) });
      const savedName = path.split(/[\\/]/).pop() || path;
      state.pushToast('success', `Conversation saved to ${savedName}.`);
    } catch (err) {
      state.pushToast('error', toErrorMessage(err, 'Could not save the Markdown export.'));
    }
  }, []);

  const items: PaletteItem[] = useMemo(() => {
    if (mode === 'commands') {
      const commandList: PaletteItem[] = [
        {
          id: 'cmd-new-thread',
          label: 'New thread',
          hint: 'Start a fresh conversation',
          icon: <MessageSquare className="h-3.5 w-3.5" />,
          run: () => void createThread(),
        },
        {
          id: 'cmd-open-folder',
          label: workspacePath ? 'Switch project folder…' : 'Open project folder…',
          hint: 'Choose the workspace folder NexusAgent may read and edit',
          icon: <FolderOpen className="h-3.5 w-3.5" />,
          run: () => void selectWorkspaceFolder(),
        },
        {
          id: 'cmd-detect-clis',
          label: 'Detect local AI apps',
          hint: 'Scan for installed AI CLI tools and sign-in status',
          icon: <RefreshCw className="h-3.5 w-3.5" />,
          run: () => void detectClis(),
        },
        {
          id: 'cmd-search-workspace',
          label: 'Search in workspace…',
          hint: 'Find text across files',
          shortcut: `${modKey}+Shift+F`,
          icon: <Search className="h-3.5 w-3.5" />,
          run: () => setPaletteMode('search'),
        },
        {
          id: 'cmd-copy-markdown',
          label: 'Copy conversation as Markdown',
          hint: 'Paste this thread into docs, issues or another chat',
          icon: <Copy className="h-3.5 w-3.5" />,
          run: () => void copyActiveThreadMarkdown(),
        },
        {
          id: 'cmd-export-markdown-file',
          label: 'Export conversation to Markdown file…',
          hint: 'Save this thread as a .md file (desktop app)',
          icon: <Download className="h-3.5 w-3.5" />,
          run: () => void exportActiveThreadMarkdown(),
        },
        {
          id: 'cmd-search-threads',
          label: 'Search threads…',
          hint: 'Jump to an earlier conversation',
          icon: <StickyNote className="h-3.5 w-3.5" />,
          run: () => setPaletteMode('threads'),
        },
        {
          id: 'cmd-quick-open',
          label: 'Quick open file…',
          hint: 'Browse workspace files',
          shortcut: `${modKey}+P`,
          icon: <FileText className="h-3.5 w-3.5" />,
          run: () => setPaletteMode('files'),
        },
        {
          id: 'cmd-git',
          label: 'Open Git panel',
          hint: 'Changes, staging and commits',
          shortcut: `${modKey}+Shift+G`,
          icon: <GitBranch className="h-3.5 w-3.5" />,
          run: () => setDrawerTab('git'),
        },
        {
          id: 'cmd-github',
          label: 'Open GitHub panel',
          hint: 'Fetch, push and pull requests',
          icon: <GitPullRequest className="h-3.5 w-3.5" />,
          run: () => setDrawerTab('github'),
        },
        {
          id: 'cmd-checkpoints',
          label: 'Checkpoints & rewind…',
          hint: 'Restore any reply that changed files',
          shortcut: `${modKey}+Shift+H`,
          icon: <History className="h-3.5 w-3.5" />,
          run: () => useAppStore.getState().setCheckpointsOpen(true),
        },
        {
          id: 'cmd-tasks',
          label: 'Background tasks',
          hint: 'Watch or stop long-running commands',
          icon: <ListChecks className="h-3.5 w-3.5" />,
          run: () => setDrawerTab('tasks'),
        },
        {
          id: 'cmd-mode',
          label: promptMode === 'agentic' ? 'Switch to Chat mode' : 'Switch to Agent mode',
          hint:
            promptMode === 'agentic'
              ? 'Chat without file, web or shell tools'
              : 'Enable workspace tools (subject to Permissions)',
          icon: <MessageSquare className="h-3.5 w-3.5" />,
          run: () => {
            const store = useAppStore.getState();
            store.updateSettings({
              promptMode: store.settings.promptMode === 'agentic' ? 'chat' : 'agentic',
            });
          },
        },
        {
          id: 'cmd-settings',
          label: 'Open settings',
          hint: 'Providers, local apps and behavior',
          shortcut: `${modKey}+,`,
          icon: <Settings className="h-3.5 w-3.5" />,
          run: () => setSettingsOpen(true),
        },
        {
          id: 'cmd-help',
          label: 'Help & getting started',
          hint: 'Setup guide, features and shortcuts',
          icon: <CircleHelp className="h-3.5 w-3.5" />,
          run: () => setHelpOpen(true),
        },
        {
          id: 'cmd-diagnostics',
          label: 'Diagnostics',
          hint: 'App version, connections and recent errors',
          icon: <Activity className="h-3.5 w-3.5" />,
          run: () => setSettingsOpen(true, 'diagnostics'),
        },
        {
          id: 'cmd-automation',
          label: 'Remote control & scheduled tasks',
          hint: 'Automation settings',
          icon: <QrCode className="h-3.5 w-3.5" />,
          run: () => setSettingsOpen(true, 'automation'),
        },
        {
          id: 'cmd-skills',
          label: 'Skills, subagents & permissions',
          hint: 'Agent & Behavior settings',
          icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
          run: () => setSettingsOpen(true, 'general'),
        },
        {
          id: 'cmd-mcp',
          label: 'MCP servers',
          hint: 'Add, test and manage MCP tool servers',
          icon: <Plug className="h-3.5 w-3.5" />,
          run: () => setSettingsOpen(true, 'mcp'),
        },
        {
          id: 'cmd-terminal',
          label: 'Toggle terminal',
          hint: 'Built-in shell',
          shortcut: `${modKey}+\``,
          icon: <SquareTerminal className="h-3.5 w-3.5" />,
          run: () => {
            const state = useAppStore.getState();
            setTerminalOpen(!state.isTerminalOpen);
          },
        },
        {
          id: 'cmd-theme',
          label: 'Toggle light / dark theme',
          icon: <Moon className="h-3.5 w-3.5" />,
          run: () => toggleTheme(),
        },
        {
          id: 'cmd-sidebar',
          label: 'Toggle sidebar',
          shortcut: `${modKey}+Shift+L`,
          icon: <PanelLeft className="h-3.5 w-3.5" />,
          run: () => {
            const state = useAppStore.getState();
            setSidebarOpen(!state.isSidebarOpen);
          },
        },
        {
          id: 'cmd-drawer',
          label: 'Toggle right panel',
          shortcut: `${modKey}+Shift+B`,
          icon: <PanelRight className="h-3.5 w-3.5" />,
          run: () => {
            const state = useAppStore.getState();
            setDrawerOpen(!state.isDrawerOpen);
          },
        },
        {
          id: 'cmd-focus-composer',
          label: 'Focus message box',
          shortcut: `${modKey}+Shift+K`,
          icon: <Command className="h-3.5 w-3.5" />,
          run: () => {
            const input = document.getElementById('composer-input');
            if (input instanceof HTMLTextAreaElement) input.focus();
          },
        },
      ];
      const q = query.trim().toLowerCase();
      if (!q) return commandList;
      return filterCommands(commandList, query);
    }
    if (mode === 'threads') {
      return threads
        .filter((thread) => threadMatchesQuery(thread, query))
        .slice(0, 40)
        .map((thread) => ({
          id: `thread-${thread.id}`,
          label: thread.title || 'Untitled thread',
          hint:
            thread.id === activeThreadId
              ? 'Current thread'
              : `${thread.messages.length} message${thread.messages.length === 1 ? '' : 's'}`,
          icon: <MessageSquare className="h-3.5 w-3.5" />,
          run: () => void selectThread(thread.id),
        }));
    }
    if (mode === 'files') {
      return rankWorkspaceFiles(files, query).map((file) => ({
        id: `file-${file.relativePath}`,
        label: file.relativePath,
        hint: file.relativePath.split('/').slice(0, -1).join('/') || 'Workspace root',
        icon: <FileText className="h-3.5 w-3.5" />,
        run: () => void openFileInInspector(file),
      }));
    }
    return [];
  }, [
    mode,
    query,
    modKey,
    promptMode,
    threads,
    activeThreadId,
    files,
    createThread,
    copyActiveThreadMarkdown,
    exportActiveThreadMarkdown,
    setPaletteMode,
    setDrawerTab,
    setSettingsOpen,
    setHelpOpen,
    selectWorkspaceFolder,
    detectClis,
    workspacePath,
    setTerminalOpen,
    setSidebarOpen,
    setDrawerOpen,
    toggleTheme,
    selectThread,
    openFileInInspector,
  ]);

  const searchMatches = useMemo(
    () =>
      searchGroups.flatMap((group) =>
        group.matches.map((match) => ({
          ...match,
          key: `${match.relativePath}:${match.lineNumber}`,
        })),
      ),
    [searchGroups],
  );

  if (!mode) return null;

  const searchResultCount = searchMatches.length;
  const itemCount = mode === 'search' ? searchResultCount : items.length;
  const clampedIndex = itemCount === 0 ? 0 : Math.min(index, itemCount - 1);

  const runSelected = () => {
    if (mode === 'search') {
      const match = searchMatches[clampedIndex];
      if (match) {
        void openFileAtLine(match.relativePath, match.lineNumber);
        close();
      }
      return;
    }
    const item = items[clampedIndex];
    if (item) {
      item.run();
      if (item.id !== 'cmd-search-workspace' && item.id !== 'cmd-search-threads' && item.id !== 'cmd-quick-open') {
        close();
      }
    }
  };

  const title =
    mode === 'commands'
      ? 'Commands'
      : mode === 'threads'
        ? 'Search threads'
        : mode === 'search'
          ? 'Search workspace'
          : 'Quick open file';

  const placeholder =
    mode === 'commands'
      ? 'Type a command…'
      : mode === 'threads'
        ? 'Search thread titles and messages…'
        : mode === 'search'
          ? workspacePath
            ? 'Search text in workspace files…'
            : 'Open a workspace folder to search files'
          : 'Type a file name…';

  const activeOptionId =
    itemCount === 0
      ? undefined
      : mode === 'search'
        ? `palette-option-${clampedIndex}`
        : `palette-option-${items[clampedIndex]?.id}`;

  return (
    <ModalBackdrop
      layer="palette"
      align="start"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          // Only the search field is focusable; keep Tab inside the dialog.
          if (e.key === 'Tab') {
            e.preventDefault();
            inputRef.current?.focus();
          }
        }}
        className="flex max-h-[70vh] w-[620px] max-w-full flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5 focus-within:ring-1 focus-within:ring-inset focus-within:ring-[var(--border-strong)]">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
          <input name="commandpalette-field-422"
            ref={inputRef}
            data-no-focus-ring
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                close();
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => (itemCount === 0 ? 0 : (i + 1) % itemCount));
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => (itemCount === 0 ? 0 : (i - 1 + itemCount) % itemCount));
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                runSelected();
              }
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            role="combobox"
            aria-expanded={itemCount > 0}
            aria-controls={itemCount > 0 ? 'palette-listbox' : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            className="h-8 min-w-0 flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <span className="shrink-0 rounded-md border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
            {title}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {mode === 'search' ? (
            <>
              {!workspacePath && (
                <p className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                  Open a workspace folder first to search its files.
                </p>
              )}
              {workspacePath && query.trim() === '' && (
                <p className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                  Type a word or phrase to search every text file in the workspace.
                </p>
              )}
              {workspacePath && query.trim() !== '' && searching && searchResultCount === 0 && (
                <p className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                  Searching…
                </p>
              )}
              {searchError && (
                <p className="px-3 py-6 text-center text-[12px] text-[var(--danger)]">
                  {searchError}
                </p>
              )}
              {!searching && !searchError && query.trim() !== '' && searchResultCount === 0 && (
                <p className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                  No matches for “{query.trim()}”.
                </p>
              )}
              {searchGroups.length > 0 && (
                <>
                  <div className="px-2.5 pb-1 pt-1 text-[11px] text-[var(--text-muted)]">
                    {searchResultCount} hit{searchResultCount === 1 ? '' : 's'} in{' '}
                    {searchGroups.length} file{searchGroups.length === 1 ? '' : 's'}
                  </div>
                  <div
                    id="palette-listbox"
                    role="listbox"
                    aria-label={title}
                    tabIndex={-1}
                  >
                    {searchGroups.map((group) => (
                      <div
                        key={group.relativePath}
                        role="group"
                        aria-label={`${group.relativePath}, ${group.matches.length} ${
                          group.matches.length === 1 ? 'match' : 'matches'
                        }`}
                        className="mb-1.5"
                      >
                        <div
                          className="flex items-center justify-between gap-2 px-2.5 py-1"
                          aria-hidden="true"
                        >
                          <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                            {group.relativePath}
                          </span>
                          <span className="shrink-0 rounded-md bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                            {group.matches.length}
                          </span>
                        </div>
                        {group.matches.map((match) => {
                          const flatIndex = searchMatches.findIndex(
                            (m) =>
                              m.relativePath === match.relativePath &&
                              m.lineNumber === match.lineNumber,
                          );
                          return (
                            <button
                              key={`${match.relativePath}:${match.lineNumber}`}
                              id={`palette-option-${flatIndex}`}
                              type="button"
                              data-no-focus-ring
                              role="option"
                              aria-selected={flatIndex === clampedIndex}
                              onMouseEnter={() => setIndex(flatIndex)}
                              onClick={() => {
                                void openFileAtLine(match.relativePath, match.lineNumber);
                                close();
                              }}
                              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1 text-left text-[12px] ${
                                flatIndex === clampedIndex
                                  ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)]'
                              }`}
                            >
                              <span className="w-10 shrink-0 text-right font-mono text-[11px] text-[var(--text-muted)]">
                                {match.lineNumber}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-mono">
                                {match.lineText.trim() || ' '}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : items.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
              {mode === 'files' && files.length === 0
                ? 'No workspace files yet — open a folder to quick-open files.'
                : `No results for “${query.trim()}”.`}
            </p>
          ) : (
            <div
              id="palette-listbox"
              role="listbox"
              aria-label={title}
              tabIndex={-1}
            >
              {items.map((item, itemIndex) => (
                <button
                  key={item.id}
                  id={`palette-option-${item.id}`}
                  type="button"
                  data-no-focus-ring
                  role="option"
                  aria-selected={itemIndex === clampedIndex}
                  onMouseEnter={() => setIndex(itemIndex)}
                  onClick={() => {
                    item.run();
                    if (
                      item.id !== 'cmd-search-workspace' &&
                      item.id !== 'cmd-search-threads' &&
                      item.id !== 'cmd-quick-open'
                    ) {
                      close();
                    }
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] ${
                    itemIndex === clampedIndex
                      ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)]'
                  }`}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--bg-canvas)] text-[var(--accent)]">
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                  {item.hint && (
                    <span
                      className={`hidden shrink-0 truncate text-[11px] text-[var(--text-muted)] sm:inline ${
                        item.shortcut ? 'max-w-[34%]' : 'max-w-[45%]'
                      }`}
                    >
                      {item.hint}
                    </span>
                  )}
                  {item.shortcut && (
                    <kbd className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-muted)]">
                      {item.shortcut}
                    </kbd>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
          <span>↑↓ navigate · Enter open · Esc close</span>
          <span className="font-mono">
            {modKey}+K commands · {modKey}+P files · {modKey}+Shift+F search
          </span>
        </div>
      </div>
    </ModalBackdrop>
  );
}
