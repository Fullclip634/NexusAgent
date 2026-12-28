import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Resource: class Resource {},
  convertFileSrc: (path: string) => path,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));

import { App } from '../App';
import { CenterPane } from '../components/CenterPane';
import { TOAST_CONTAINER_CLASS } from '../components/ToastStack';
import { useAppStore } from '../store/useAppStore';

describe('main screen smoke tests', () => {
  beforeEach(() => {
    useAppStore.setState({
      isSettingsOpen: false,
      isSidebarOpen: true,
      isDrawerOpen: false,
      isTerminalOpen: false,
      toasts: [],
    });
  });

  it('renders the empty-thread welcome with the setup checklist and the sans heading', () => {
    const html = renderToStaticMarkup(<CenterPane />);
    expect(html).toContain('Start a new thread');
    expect(html).toContain('aria-label="Getting started"');
    expect(html).toContain('Open a project folder');
    expect(html).toContain('Connect a model');
    expect(html).toContain('Then send your first message');
    // The decorative provider badge cloud was removed: the checklist and the
    // composer switcher are the only places that list providers.
    expect(html).not.toContain('aria-label="Supported providers and CLIs"');
    expect(html).not.toContain('font-serif');
    // Screen-reader landmarks: one h1, a labelled scrollable conversation, and
    // a polite live region for turn-completion announcements.
    expect(html).toContain('<h1 class="sr-only"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Conversation"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    // The terminal panel stays mounted (hidden) so shells survive toggling.
    expect(html).toContain('id="terminal-panel"');
    expect(html).toContain('aria-label="Terminal"');
  });

  it('renders the full app shell with center pane and title bar', () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('id="center-pane"');
    expect(html).toContain('id="nexus-titlebar"');
    expect(html).toContain('Start a new thread');
    expect(html).toContain('id="toggle-terminal-btn"');
    expect(html).toContain('aria-label="Show terminal"');
    // Both asides are labelled complementary landmarks, and the sidebar tabs
    // expose roving tabindex with tabpanel associations.
    expect(html).toContain('aria-label="Threads and workspace"');
    expect(html).toContain('aria-controls="sidebar-panel-threads"');
    expect(html).toContain('id="sidebar-panel-threads"');
    expect(html).toContain('role="tabpanel"');
  });

  it('toggles the terminal panel through the store', () => {
    expect(useAppStore.getState().isTerminalOpen).toBe(false);
    useAppStore.getState().setTerminalOpen(true);
    expect(useAppStore.getState().isTerminalOpen).toBe(true);
    useAppStore.getState().setTerminalOpen(false);
    expect(useAppStore.getState().isTerminalOpen).toBe(false);
  });

  it('places toasts below the title bar and right-panel tabs, never over the composer', () => {
    expect(TOAST_CONTAINER_CLASS).toContain('top-24');
    expect(TOAST_CONTAINER_CLASS).not.toContain('bottom-4');
    expect(TOAST_CONTAINER_CLASS).toContain('right-4');
    expect(TOAST_CONTAINER_CLASS).toContain('left-4');
  });
});
