import { beforeEach, describe, expect, it, vi } from 'vitest';

const { cancelMock, detectMock, installMock, listenMock, planMock } = vi.hoisted(() => ({
  cancelMock: vi.fn(),
  detectMock: vi.fn(),
  installMock: vi.fn(),
  listenMock: vi.fn(),
  planMock: vi.fn(),
}));

vi.mock('../providers/cliBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../providers/cliBridge')>();
  return {
    ...actual,
    cancelCliInstall: cancelMock,
    detectCliTools: detectMock,
    installCliTool: installMock,
    listenCliInstallProgress: listenMock,
    planCliInstalls: planMock,
  };
});

vi.mock('../lib/storage', () => ({
  readPersistedValue: vi.fn(async () => null),
  writePersistedValue: vi.fn(async () => undefined),
}));

import { useAppStore } from '../store/useAppStore';
import type { CliInstallResult, CliStatus, CliToolKey } from '../types';

const initialStatuses = useAppStore.getState().cliStatuses;

function statusesWith(installed: CliToolKey[]): CliStatus[] {
  return initialStatuses.map((status) =>
    installed.includes(status.provider)
      ? {
          ...status,
          installed: true,
          resolvedPath: `/usr/local/bin/${status.binaryName}`,
          version: '1.2.3',
          checkedAt: Date.now(),
        }
      : status,
  );
}

function installResult(
  provider: CliToolKey,
  installId: string,
  overrides: Partial<CliInstallResult> = {},
): CliInstallResult {
  return {
    provider,
    installId,
    success: true,
    exitCode: 0,
    cancelled: false,
    timedOut: false,
    command: 'npm install -g @anthropic-ai/claude-code',
    message: 'Installed @anthropic-ai/claude-code with npm.',
    outputTail: ['added 1 package in 4s'],
    durationMs: 4200,
    ...overrides,
  };
}

describe('CLI one-click install store', () => {
  beforeEach(() => {
    cancelMock.mockReset();
    detectMock.mockReset();
    installMock.mockReset();
    listenMock.mockReset();
    planMock.mockReset();
    useAppStore.setState({
      cliInstall: null,
      cliInstallPlans: {},
      cliStatuses: initialStatuses,
      toasts: [],
      isDetectingClis: false,
    });
  });

  it('streams npm output, re-detects and clears state after a successful install', async () => {
    let listener:
      | ((event: {
          installId: string;
          provider: CliToolKey;
          stream: 'stdout' | 'stderr';
          line: string;
        }) => void)
      | null = null;
    listenMock.mockImplementation(async (callback) => {
      listener = callback;
      return () => undefined;
    });
    installMock.mockImplementation(async (provider: CliToolKey, installId: string) => {
      listener?.({ installId, provider, stream: 'stdout', line: 'added 1 package' });
      return installResult(provider, installId);
    });
    detectMock.mockResolvedValue(statusesWith(['claude']));

    const pending = useAppStore.getState().startCliInstall('claude');
    expect(useAppStore.getState().cliInstall?.phase).toBe('running');
    expect(useAppStore.getState().cliInstall?.provider).toBe('claude');
    await pending;

    expect(useAppStore.getState().cliInstall).toBeNull();
    expect(
      useAppStore.getState().cliStatuses.find((s) => s.provider === 'claude')?.installed,
    ).toBe(true);
    expect(
      useAppStore
        .getState()
        .toasts.some((t) => t.kind === 'success' && t.message.includes('Claude Code CLI')),
    ).toBe(true);
  });

  it('keeps the npm output and explanation when the install fails', async () => {
    listenMock.mockResolvedValue(() => undefined);
    installMock.mockImplementation(async (provider: CliToolKey, installId: string) =>
      installResult(provider, installId, {
        success: false,
        exitCode: 1,
        message: 'npm exited with code 1. npm could not reach the registry.',
        outputTail: ['npm ERR! code ENOTFOUND'],
      }),
    );

    await useAppStore.getState().startCliInstall('gemini');

    const install = useAppStore.getState().cliInstall;
    expect(install?.phase).toBe('failed');
    expect(install?.message).toContain('could not reach the registry');
    expect(install?.lines).toEqual(['npm ERR! code ENOTFOUND']);
    expect(useAppStore.getState().toasts.some((t) => t.kind === 'error')).toBe(true);
    expect(detectMock).not.toHaveBeenCalled();
  });

  it('keeps the card honest when npm succeeds but the CLI is still not detected', async () => {
    listenMock.mockResolvedValue(() => undefined);
    installMock.mockImplementation(async (provider: CliToolKey, installId: string) =>
      installResult(provider, installId),
    );
    detectMock.mockResolvedValue(statusesWith([]));

    await useAppStore.getState().startCliInstall('claude');

    const install = useAppStore.getState().cliInstall;
    expect(install?.phase).toBe('done');
    expect(install?.message).toContain('still cannot find this CLI');
  });

  it('cancels the running install through the backend', async () => {
    listenMock.mockResolvedValue(() => undefined);
    cancelMock.mockResolvedValue(true);
    const deferred: { resolve?: (result: CliInstallResult) => void } = {};
    installMock.mockImplementation(
      (provider: CliToolKey, installId: string) =>
        new Promise<CliInstallResult>((resolve) => {
          deferred.resolve = resolve;
          void provider;
          void installId;
        }),
    );

    const pending = useAppStore.getState().startCliInstall('codex');
    await vi.waitFor(() => expect(installMock).toHaveBeenCalled());
    const installId = useAppStore.getState().cliInstall?.installId;
    expect(installId).toBeTruthy();

    await useAppStore.getState().cancelCliInstall();
    expect(cancelMock).toHaveBeenCalledWith(installId);

    deferred.resolve?.(
      installResult('codex', installId ?? '', {
        success: false,
        exitCode: null,
        cancelled: true,
        message: 'Installation cancelled.',
      }),
    );
    await pending;
    expect(useAppStore.getState().cliInstall?.phase).toBe('cancelled');
  });

  it('reports a rejected install request and refreshes the install plan', async () => {
    listenMock.mockResolvedValue(() => undefined);
    installMock.mockRejectedValue(
      new Error('npm was not found on this computer. Install Node.js 18 or newer.'),
    );
    planMock.mockResolvedValue([]);

    await useAppStore.getState().startCliInstall('cline');

    const install = useAppStore.getState().cliInstall;
    expect(install?.phase).toBe('failed');
    expect(install?.message).toContain('npm was not found');
    expect(planMock).toHaveBeenCalled();
  });

  it('stores install plans per provider', async () => {
    planMock.mockResolvedValue([
      {
        provider: 'claude',
        method: 'npm',
        command: 'npm install -g @anthropic-ai/claude-code',
        available: true,
        packageManager: 'npm',
        packageManagerVersion: '10.9.0',
        reason: null,
      },
      {
        provider: 'antigravity',
        method: 'manual',
        command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        available: false,
        packageManager: null,
        packageManagerVersion: null,
        reason: 'This CLI installs from a vendor script.',
      },
    ]);

    await useAppStore.getState().loadCliInstallPlans();

    const plans = useAppStore.getState().cliInstallPlans;
    expect(plans.claude?.available).toBe(true);
    expect(plans.claude?.packageManagerVersion).toBe('10.9.0');
    expect(plans.antigravity?.method).toBe('manual');
    expect(plans.gemini).toBeUndefined();
  });
});
