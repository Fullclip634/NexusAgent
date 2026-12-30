import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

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

import { ComposerBar } from '../components/ComposerBar';
import { RightDrawer } from '../components/RightDrawer';
import { TitleBar } from '../components/TitleBar';

describe('accessibility smoke', () => {
  it('gives the composer, title bar, and drawer accessible names for their controls', () => {
    const titleBar = renderToStaticMarkup(<TitleBar />);
    expect(titleBar).toContain('aria-label="Hide sidebar"');
    expect(titleBar).toContain('aria-pressed="true"');
    expect(titleBar).toContain('aria-label="Mode: Agent. Click to switch to Chat."');

    const composer = renderToStaticMarkup(<ComposerBar />);
    expect(composer).toContain('aria-label="Permissions"');
    expect(composer).toContain('aria-haspopup="dialog"');
    expect(composer).toContain('aria-label="Attach files"');
    // Mode is switched from the title bar (and Settings); the title bar owns the
    // always-visible workspace chip ("No folder") while the composer exposes
    // permissions, attachments and the model picker.
    expect(titleBar).toContain(
      'aria-label="No folder — no project folder open. Click to open a folder."',
    );
    expect(composer).not.toContain('aria-label="Mode: Agent. Click to switch to Chat."');
    expect(composer).toContain('title="Choose a model to start chatting"');

    const drawer = renderToStaticMarkup(<RightDrawer />);
    expect(drawer).toContain('role="tablist"');
    expect(drawer).toContain('aria-label="Right panel views"');
    expect(drawer).toContain('aria-selected="true"');
    expect(drawer).toContain('aria-label="Close panel"');
    expect(drawer).toContain('role="tabpanel"');
  });
});
