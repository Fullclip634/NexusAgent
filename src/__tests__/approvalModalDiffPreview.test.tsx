import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  pendingApproval: {
    toolName: 'write_file',
    title: 'Overwrite src/a.ts?',
    detail: 'src/a.ts\nOverwrite existing file',
    diffPreview: {
      path: 'src/a.ts',
      original: 'const a = 1;\nconst b = 2;\n',
      proposed: 'const a = 1;\nconst b = 3;\n',
      isNew: false,
    },
    grantScopeLabel: 'Allow edits for this session',
    threadLabel: 'Thread 1',
  },
  resolveApproval: vi.fn(),
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector: (state: typeof mockState) => unknown) =>
    selector(mockState);
  useAppStore.getState = () => mockState;
  useAppStore.setState = vi.fn();
  return { useAppStore };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));

import { ApprovalModal } from '../components/ApprovalModal';

describe('write_file approval diff preview', () => {
  it('shows old/new content, overwrite badge, stats, and size', () => {
    const html = renderToStaticMarkup(<ApprovalModal />);
    expect(html).toContain('Overwrite');
    expect(html).toContain('src/a.ts');
    expect(html).toContain('const b = 2;');
    expect(html).toContain('const b = 3;');
    expect(html).toContain('+1');
    expect(html).toContain('-1');
    expect(html).toContain('chars');
  });

  it('keeps the secret-file warning visible above the diff', () => {
    const warning =
      'Writing to secret/credential files always requires explicit per-call consent (bypasses Auto-edit, session grants, and Full auto).';
    Object.assign(mockState.pendingApproval, { warning });
    try {
      const html = renderToStaticMarkup(<ApprovalModal />);
      expect(html).toContain('explicit per-call consent');
      expect(html).toContain('const b = 3;');
      expect(html).toContain('role="note"');
    } finally {
      delete (mockState.pendingApproval as { warning?: string }).warning;
    }
  });
});
