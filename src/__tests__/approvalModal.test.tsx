import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  pendingApproval: {
    toolName: 'mcp__mcp_my72paje_idn3s__qa_secret_probe',
    title: 'Run MCP tool qa_secret_probe on QA Echo',
    detail: '{}',
    grantScopeLabel:
      'MCP tool "qa_secret_probe" on server "QA Echo" (this session)',
    threadLabel: 'MCP probe',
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

describe('approval modal footer layout', () => {
  it('keeps a long session-grant label on one row and lets it truncate', () => {
    const html = renderToStaticMarkup(<ApprovalModal />);
    expect(html).toContain('Allow: MCP tool &quot;qa_secret_probe&quot; on server');
    // The session grant must not stretch to a full-width row above the primary
    // action on desktop; it truncates with the full text in `title`.
    expect(html).toContain('sm:max-w-[320px]');
    expect(html).toContain('truncate');
    expect(html).toContain('title="MCP tool &quot;qa_secret_probe&quot; on server');
    // Least-privilege action keeps focus and stays last in the tab order.
    expect(html).toMatch(/data-autofocus="true"[^>]*>Allow once/);
  });

  it('orders mobile buttons Deny, Allow once, then the full-width session grant', () => {
    const html = renderToStaticMarkup(<ApprovalModal />);
    expect(html).toMatch(/class="order-1 [^"]*"[^>]*>Deny \(Esc\)/);
    expect(html).toMatch(/class="order-2 [^"]*"[^>]*>Allow once/);
    expect(html).toMatch(/class="order-3 w-full [^"]*"[^>]*>Allow:/);
  });
});
