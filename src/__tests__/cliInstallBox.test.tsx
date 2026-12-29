import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliInstallPlan, CliInstallState, CliToolKey } from '../types';

const state = vi.hoisted(() => ({
  cliInstallPlans: {} as Partial<Record<CliToolKey, CliInstallPlan>>,
  cliInstall: null as CliInstallState | null,
  startCliInstall: vi.fn(),
  cancelCliInstall: vi.fn(),
  clearCliInstall: vi.fn(),
  requestConfirm: vi.fn(),
  pushToast: vi.fn(),
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector: (s: typeof state) => unknown) => selector(state);
  return { useAppStore };
});

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  openExternalUrlSafe: vi.fn(async () => undefined),
  isTauriRuntime: () => false,
}));

import { CliInstallBox } from '../components/CliInstallBox';

describe('CliInstallBox', () => {
  beforeEach(() => {
    state.cliInstallPlans = {};
    state.cliInstall = null;
  });

  it('offers one-click installation when npm is available', () => {
    state.cliInstallPlans = {
      claude: {
        provider: 'claude',
        method: 'npm',
        command: 'npm install -g @anthropic-ai/claude-code',
        available: true,
        packageManager: 'npm',
        packageManagerVersion: '10.9.0',
        reason: null,
      },
    };

    const html = renderToStaticMarkup(
      <CliInstallBox tool="claude" title="Claude Code CLI" />,
    );

    expect(html).toContain('Install automatically');
    expect(html).toContain('npm install -g @anthropic-ai/claude-code');
    expect(html).not.toContain('Get Node.js');
  });

  it('explains how to get npm when it is missing', () => {
    state.cliInstallPlans = {
      gemini: {
        provider: 'gemini',
        method: 'npm',
        command: 'npm install -g @google/gemini-cli',
        available: false,
        packageManager: 'npm',
        packageManagerVersion: null,
        reason: 'npm was not found on this computer.',
      },
    };

    const html = renderToStaticMarkup(<CliInstallBox tool="gemini" title="Gemini CLI" />);

    expect(html).toContain('npm was not found on this computer.');
    expect(html).toContain('Get Node.js');
    expect(html).not.toContain('Install automatically');
  });

  it('does not offer auto-install for vendor script CLIs', () => {
    state.cliInstallPlans = {
      antigravity: {
        provider: 'antigravity',
        method: 'manual',
        command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        available: false,
        packageManager: null,
        packageManagerVersion: null,
        reason: 'This CLI installs from a vendor script.',
      },
    };

    const html = renderToStaticMarkup(
      <CliInstallBox tool="antigravity" title="Antigravity CLI" />,
    );

    expect(html).toContain('This CLI installs from a vendor script.');
    expect(html).toContain('Installation docs');
    expect(html).not.toContain('Install automatically');
    expect(html).not.toContain('Get Node.js');
  });

  it('shows streaming npm output and a cancel control while installing', () => {
    state.cliInstallPlans = {
      claude: {
        provider: 'claude',
        method: 'npm',
        command: 'npm install -g @anthropic-ai/claude-code',
        available: true,
        packageManager: 'npm',
        packageManagerVersion: '10.9.0',
        reason: null,
      },
    };
    state.cliInstall = {
      provider: 'claude',
      installId: 'cli-install-1',
      phase: 'running',
      lines: ['npm WARN deprecated inflight@1.0.6', 'added 1 package in 4s'],
      message: null,
    };

    const html = renderToStaticMarkup(
      <CliInstallBox tool="claude" title="Claude Code CLI" />,
    );

    expect(html).toContain('Installing with npm');
    expect(html).toContain('npm WARN deprecated inflight@1.0.6');
    expect(html).toContain('Cancel');
    expect(html).not.toContain('Dismiss');
  });

  it('shows the failure explanation with a dismiss control', () => {
    state.cliInstall = {
      provider: 'claude',
      installId: 'cli-install-2',
      phase: 'failed',
      lines: ['npm ERR! code EACCES'],
      message: 'npm exited with code 243.',
    };

    const html = renderToStaticMarkup(
      <CliInstallBox tool="claude" title="Claude Code CLI" />,
    );

    expect(html).toContain('Install failed');
    expect(html).toContain('npm exited with code 243.');
    expect(html).toContain('Dismiss');
    expect(html).not.toContain('Cancel');
  });

  it('ignores install state that belongs to another CLI', () => {
    state.cliInstall = {
      provider: 'codex',
      installId: 'cli-install-3',
      phase: 'running',
      lines: ['installing codex'],
      message: null,
    };

    const html = renderToStaticMarkup(
      <CliInstallBox tool="claude" title="Claude Code CLI" />,
    );

    expect(html).not.toContain('Installing with npm');
    expect(html).not.toContain('installing codex');
  });
});
