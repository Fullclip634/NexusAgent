import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { CenterPane } from './components/CenterPane';
import { CheckpointsModal } from './components/CheckpointsModal';
import { CommandPalette } from './components/CommandPalette';
import { LeftSidebar } from './components/LeftSidebar';
import { RightDrawer } from './components/RightDrawer';
import { SettingsModal } from './components/SettingsModal';
import { HelpModal } from './components/HelpModal';
import { ApprovalModal } from './components/ApprovalModal';
import { ConfirmModal } from './components/ConfirmModal';
import { TitleBar } from './components/TitleBar';
import { ToastStack } from './components/ToastStack';
import { listenCliApprovalRequests } from './lib/cliApprovals';
import { takeNotificationTarget } from './lib/notifications';
import { useRemoteAccessBridge } from './hooks/useRemoteAccessBridge';
import { useRemoteClient } from './hooks/useRemoteClient';
import { RemoteConnectionBanner } from './components/RemoteConnectionBanner';
import { LiveAnnouncer } from './components/LiveAnnouncer';
import { RemoteSettingsNotice } from './components/RemoteSettingsNotice';
import { useScheduledTasks } from './hooks/useScheduledTasks';
import { isTauriRuntime, setBackgroundMode } from './lib/tauriBridge';
import { toErrorMessage } from './lib/errors';
import { useAppStore } from './store/useAppStore';

/**
 * Below this width the resizable three-pane layout gets too cramped, so the
 * sidebar and drawer become dismissible overlays and the center pane gets the
 * full window width. Tauri's minimum window width (960px) falls into this mode.
 */
const NARROW_BREAKPOINT = 1024;

function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < NARROW_BREAKPOINT : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(`(max-width: ${NARROW_BREAKPOINT - 1}px)`);
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

const UI_ZOOM_KEY = 'nexus-ui-zoom';
const UI_ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
let uiZoomIndex = 2;

/** Applies a UI zoom step (-1 out, +1 in, 0 reset) to the whole webview. */
function applyUiZoom(direction: -1 | 0 | 1) {
  if (direction === 0) uiZoomIndex = 2;
  else uiZoomIndex = Math.min(UI_ZOOM_STEPS.length - 1, Math.max(0, uiZoomIndex + direction));
  const zoom = UI_ZOOM_STEPS[uiZoomIndex];
  document.documentElement.style.setProperty('zoom', String(zoom));
  try {
    window.localStorage.setItem(UI_ZOOM_KEY, String(zoom));
  } catch {
    // Private mode / quota: zoom still applies for this session.
  }
  useAppStore
    .getState()
    .pushToast('info', `Zoom ${Math.round(zoom * 100)}% (Ctrl/Cmd + 0 resets)`);
}

/** Restores the zoom level saved by an earlier session, if any. */
function restoreUiZoom() {
  try {
    const saved = Number(window.localStorage.getItem(UI_ZOOM_KEY));
    const index = UI_ZOOM_STEPS.findIndex((step) => Math.abs(step - saved) < 0.001);
    if (index >= 0 && index !== uiZoomIndex) {
      uiZoomIndex = index;
      document.documentElement.style.setProperty('zoom', String(UI_ZOOM_STEPS[index]));
    }
  } catch {
    // No stored zoom (first run) — keep 100%.
  }
}

export function App() {
  const hydrate = useAppStore((s) => s.hydrate);
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen);
  const isDrawerOpen = useAppStore((s) => s.isDrawerOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const modalOpen = useAppStore(
    (s) =>
      s.isSettingsOpen ||
      s.isHelpOpen ||
      s.isCheckpointsOpen ||
      s.paletteMode !== null ||
      Boolean(s.pendingApproval) ||
      Boolean(s.pendingConfirm),
  );
  const narrow = useNarrowViewport();
  const remoteClient = useRemoteClient();
  useScheduledTasks();
  useRemoteAccessBridge();
  const centerPanelDefaultSize =
    100 - (isSidebarOpen ? 20 : 0) - (isDrawerOpen ? 32 : 0);

  useEffect(() => {
    // The mirrored LAN page hydrates from the desktop snapshot instead of this device's storage.
    if (!remoteClient) void hydrate();
  }, [hydrate, remoteClient]);

  useEffect(() => {
    restoreUiZoom();
  }, []);

  useEffect(() => {
    const onPersistenceError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      useAppStore
        .getState()
        .pushToast('error', detail?.message ?? 'Could not save changes to disk.');
    };
    window.addEventListener('nexus:persistence-error', onPersistenceError);
    return () => window.removeEventListener('nexus:persistence-error', onPersistenceError);
  }, []);

  // The app keeps native window decorations (so OS snap, resize and window
  // controls work everywhere). The native title stays constant: the in-app
  // title bar already shows the thread name, and mirroring it here duplicated
  // the same label in two bars at once on Linux and Windows.
  useEffect(() => {
    document.title = 'NexusAgent';
    if (!isTauriRuntime()) return;
    void getCurrentWindow()
      .setTitle('NexusAgent')
      .catch(() => undefined);
  }, []);

  // Background mode lives in the Rust process (tray icon + close handling), so
  // re-apply the saved setting on every start and whenever it changes.
  const keepRunningInBackground = useAppStore(
    (s) => s.settings.keepRunningInBackground ?? false,
  );
  useEffect(() => {
    void setBackgroundMode(keepRunningInBackground).catch((err) => {
      // Without a tray icon the window could not be reopened, so background
      // mode stays off — say so instead of failing silently.
      useAppStore
        .getState()
        .pushToast(
          'error',
          toErrorMessage(err, 'Background mode could not be enabled.'),
        );
    });
  }, [keepRunningInBackground]);

  // Local CLI permission prompts arrive from the Rust approval bridge; queue
  // them into the same approval dialog used for Direct API tool calls.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listenCliApprovalRequests((event) => {
      useAppStore.getState().receiveCliApproval(event);
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Returning from an external sign-in terminal or browser should refresh CLI
  // connection state, so a completed login never keeps showing "Sign in needed".
  useEffect(() => {
    let lastCheck = 0;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastCheck < 10_000) return;
      const state = useAppStore.getState();
      if (!state.cliStatuses.some((s) => s.installed && s.auth !== 'signed_in')) return;
      lastCheck = now;
      void state.detectClis();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // Clicking a desktop notification focuses the window; switch to the thread
  // that produced it when the window regains focus shortly afterwards.
  useEffect(() => {
    const onFocus = () => {
      const target = takeNotificationTarget();
      if (!target) return;
      const state = useAppStore.getState();
      if (state.activeThreadId === target) return;
      if (!state.threads.some((t) => t.id === target)) return;
      void state.selectThread(target);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Panels start open for desktop widths; when the window is narrow they would
  // cover the conversation as overlays, so start them closed. Remember which
  // panels the narrow breakpoint closed and restore them when it widens again.
  const autoClosedRef = useRef({ sidebar: false, drawer: false });
  useEffect(() => {
    const state = useAppStore.getState();
    if (narrow) {
      if (state.isSidebarOpen) {
        state.setSidebarOpen(false);
        autoClosedRef.current.sidebar = true;
      }
      if (state.isDrawerOpen) {
        state.setDrawerOpen(false);
        autoClosedRef.current.drawer = true;
      }
      return;
    }
    if (autoClosedRef.current.sidebar) state.setSidebarOpen(true);
    if (autoClosedRef.current.drawer) state.setDrawerOpen(true);
    autoClosedRef.current = { sidebar: false, drawer: false };
  }, [narrow]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      // Never act on the app behind an open dialog: the content is inert, so a
      // shortcut fired here would mutate state the user cannot see (a new
      // thread, a toggled drawer) until the dialog closes.
      if (useAppStore.getState().isSettingsOpen) return;
      if (useAppStore.getState().isHelpOpen) return;
      if (useAppStore.getState().isCheckpointsOpen) return;
      if (useAppStore.getState().paletteMode !== null) return;
      if (useAppStore.getState().pendingApproval) return;
      if (useAppStore.getState().pendingConfirm) return;
      const key = e.key.toLowerCase();
      if (key === ',' && !e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setSettingsOpen(true);
        return;
      }
      // WCAG 1.4.4 (resize text): Ctrl/Cmd + "+", "-" and "0" scale the whole
      // webview. The level is remembered locally so it survives a restart.
      if (key === '=' || key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') {
        e.preventDefault();
        applyUiZoom(1);
        return;
      }
      if (key === '-' || key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        applyUiZoom(-1);
        return;
      }
      if (key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') {
        e.preventDefault();
        applyUiZoom(0);
        return;
      }
      if (key === 'n' && !e.shiftKey) {
        if (e.repeat) return;
        e.preventDefault();
        void useAppStore.getState().createThread();
        return;
      }
      if (key === 'k' && !e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setPaletteMode('commands');
        return;
      }
      if (key === 'k' && e.shiftKey) {
        e.preventDefault();
        const input = document.getElementById('composer-input');
        if (input instanceof HTMLTextAreaElement) {
          input.focus();
          const len = input.value.length;
          input.setSelectionRange(len, len);
        }
        return;
      }
      if (key === 'p' && !e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setPaletteMode('files');
        return;
      }
      if (key === 'p' && e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setPaletteMode('commands');
        return;
      }
      if (key === 'f' && e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setPaletteMode('search');
        return;
      }
      // Shift+B toggles the right panel; Shift+C is intentionally left alone so
      // it keeps its terminal/browser "copy" meaning.
      if (key === 'b' && e.shiftKey) {
        e.preventDefault();
        const state = useAppStore.getState();
        state.setDrawerOpen(!state.isDrawerOpen);
        return;
      }
      if (key === 'g' && e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setDrawerTab('git');
        return;
      }
      if (key === 'h' && e.shiftKey) {
        e.preventDefault();
        useAppStore.getState().setCheckpointsOpen(true);
        return;
      }
      if (key === 'w' && !e.shiftKey) {
        const state = useAppStore.getState();
        if (state.inspector) {
          e.preventDefault();
          void state.closeEditorTab(state.inspector.relativePath);
          return;
        }
      }
      if ((key === '`' || e.code === 'Backquote') && !e.shiftKey) {
        e.preventDefault();
        const state = useAppStore.getState();
        state.setTerminalOpen(!state.isTerminalOpen);
        return;
      }
      if (key === 'l' && e.shiftKey) {
        e.preventDefault();
        const state = useAppStore.getState();
        state.setSidebarOpen(!state.isSidebarOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Escape dismisses narrow-screen overlays.
  useEffect(() => {
    if (!narrow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const state = useAppStore.getState();
      if (state.isDrawerOpen) state.setDrawerOpen(false);
      else if (state.isSidebarOpen) state.setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [narrow]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <LiveAnnouncer />
      {remoteClient && <RemoteConnectionBanner />}
      <div
        aria-hidden={modalOpen || undefined}
        inert={modalOpen ? true : undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
      <TitleBar />

      {narrow ? (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div className="flex h-full min-w-0 flex-1">
            <CenterPane />
          </div>

          {isSidebarOpen && (
            <>
              <button
                type="button"
                aria-label="Close sidebar"
                className="absolute inset-0 z-[var(--z-overlay)] cursor-default bg-black/40"
                onClick={() => setSidebarOpen(false)}
              />
              <div
                id="sidebar-overlay"
                role="dialog"
                aria-label="Threads and workspace"
                className="absolute inset-y-0 left-0 z-[var(--z-drawer)] flex w-72 max-w-[85vw] shadow-[var(--shadow-popover)] animate-fade-in"
              >
                <LeftSidebar />
              </div>
            </>
          )}

          {isDrawerOpen && (
            // Narrow layout docks the drawer beside the chat; below 640px it
            // becomes a full-screen sheet so neither pane is squeezed.
            <div
              id="drawer-overlay"
              role="dialog"
              aria-label="Right panel"
              className="flex w-[min(460px,46vw)] shrink-0 border-l border-[var(--border-subtle)] shadow-[var(--shadow-popover)] animate-fade-in max-sm:absolute max-sm:inset-0 max-sm:z-[var(--z-drawer)] max-sm:w-full max-sm:border-l-0 max-sm:shadow-none"
            >
              <RightDrawer />
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          <PanelGroup direction="horizontal" autoSaveId="nexus-agent-layout">
            {isSidebarOpen && (
              <>
                <Panel
                  id="sidebar-panel"
                  order={1}
                  defaultSize={20}
                  minSize={16}
                  maxSize={32}
                >
                  <LeftSidebar />
                </Panel>
                <PanelResizeHandle className="panel-resize-handle" />
              </>
            )}

            <Panel id="center-panel" order={2} defaultSize={centerPanelDefaultSize} minSize={36}>
              <CenterPane />
            </Panel>

            {isDrawerOpen && (
              <>
                <PanelResizeHandle className="panel-resize-handle" />
                <Panel
                  id="drawer-panel"
                  order={3}
                  defaultSize={32}
                  minSize={22}
                  maxSize={50}
                >
                  <RightDrawer />
                </Panel>
              </>
            )}
          </PanelGroup>
        </div>
      )}
      </div>

      {remoteClient ? <RemoteSettingsNotice /> : <SettingsModal />}
      <HelpModal />
      <CheckpointsModal />
      <CommandPalette />
      <ApprovalModal />
      <ConfirmModal />
      <ToastStack />
    </div>
  );
}

export default App;
