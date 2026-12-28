import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  isHelpOpen: true,
  setHelpOpen: vi.fn(),
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector: (state: typeof mockState) => unknown) => selector(mockState);
  useAppStore.getState = () => mockState;
  useAppStore.setState = vi.fn();
  return { useAppStore };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

import { HelpModal } from '../components/HelpModal';
import { APP_HELP_SECTIONS } from '../lib/appHelp';

describe('help dialog', () => {
  beforeEach(() => {
    mockState.isHelpOpen = true;
  });

  it('renders a labelled modal with the full guide and no model required', () => {
    const html = renderToStaticMarkup(<HelpModal />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="help-modal-title"');
    expect(html).toContain('Help &amp; getting started');
    expect(html).toContain('readable before you connect a model');
    expect(html).toContain('aria-label="Close help"');
    for (const section of APP_HELP_SECTIONS) {
      expect(html).toContain(`id="help-section-${section.id}"`);
      expect(html).toContain(section.title.replace(/&/g, '&amp;'));
    }
    expect(html).toContain('Read the full README on GitHub');
    // The scrollable guide is reachable by keyboard as a labelled region.
    expect(html).toContain('aria-label="Help content"');
    expect(html).toContain('tabindex="0"');
  });

  it('renders nothing while closed', () => {
    mockState.isHelpOpen = false;
    expect(renderToStaticMarkup(<HelpModal />)).toBe('');
  });
});
