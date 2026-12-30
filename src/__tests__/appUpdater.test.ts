import { beforeEach, describe, expect, it, vi } from 'vitest';

const checkMock = vi.fn();
const relaunchMock = vi.fn();
const isTauriRuntimeMock = vi.fn();

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => checkMock(...args),
}));
vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: (...args: unknown[]) => relaunchMock(...args),
}));
vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  isTauriRuntime: () => isTauriRuntimeMock(),
}));

import { checkForAppUpdate, type UpdateInstallEvent } from '../lib/appUpdater';
import { computeUpdateProgress, describeUpdateError } from '../lib/updateCheck';

interface FakeUpdate {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  close: ReturnType<typeof vi.fn>;
  downloadAndInstall: ReturnType<typeof vi.fn>;
}

function makeUpdate(overrides: Partial<FakeUpdate> = {}): FakeUpdate {
  return {
    version: '0.4.0',
    currentVersion: '0.3.7',
    date: '2026-12-26T12:00:00Z',
    body: 'Release notes',
    close: vi.fn().mockResolvedValue(undefined),
    downloadAndInstall: vi.fn(async (onEvent?: (event: unknown) => void) => {
      onEvent?.({ event: 'Started', data: { contentLength: 200 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 50 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 150 } });
      onEvent?.({ event: 'Finished' });
    }),
    ...overrides,
  };
}

beforeEach(() => {
  checkMock.mockReset();
  relaunchMock.mockReset().mockResolvedValue(undefined);
  isTauriRuntimeMock.mockReset().mockReturnValue(true);
});

describe('computeUpdateProgress', () => {
  it('computes rounded percentages and clamps them to 0-100', () => {
    expect(computeUpdateProgress(0, 200)).toEqual({
      downloadedBytes: 0,
      totalBytes: 200,
      percent: 0,
    });
    expect(computeUpdateProgress(50, 200).percent).toBe(25);
    expect(computeUpdateProgress(500, 200).percent).toBe(100);
  });

  it('returns a null percent when the total is unknown or invalid', () => {
    expect(computeUpdateProgress(42, null).percent).toBeNull();
    expect(computeUpdateProgress(42, undefined).percent).toBeNull();
    expect(computeUpdateProgress(42, 0).percent).toBeNull();
    expect(computeUpdateProgress(42, Number.NaN).percent).toBeNull();
    expect(computeUpdateProgress(-10, 200).downloadedBytes).toBe(0);
  });
});

describe('checkForAppUpdate', () => {
  it('rejects outside the Tauri desktop runtime', async () => {
    isTauriRuntimeMock.mockReturnValue(false);
    await expect(checkForAppUpdate()).rejects.toThrow(/desktop app/);
    expect(checkMock).not.toHaveBeenCalled();
  });

  it('returns null when no update is available', async () => {
    checkMock.mockResolvedValue(null);
    await expect(checkForAppUpdate()).resolves.toBeNull();
  });

  it('exposes update metadata and closes the pending handle', async () => {
    const update = makeUpdate();
    checkMock.mockResolvedValue(update);
    const handle = await checkForAppUpdate();
    expect(handle?.info).toEqual({
      version: '0.4.0',
      currentVersion: '0.3.7',
      date: '2026-12-26T12:00:00Z',
      body: 'Release notes',
    });
    await handle?.close();
    expect(update.close).toHaveBeenCalledTimes(1);
  });

  it('streams download, install, and restart stages then relaunches', async () => {
    const update = makeUpdate();
    checkMock.mockResolvedValue(update);
    const handle = await checkForAppUpdate();
    const events: UpdateInstallEvent[] = [];
    await handle?.downloadAndInstall((event) => events.push(event));

    expect(events.map((e) => e.stage)).toEqual([
      'downloading',
      'downloading',
      'downloading',
      'installing',
      'restarting',
    ]);
    expect(events[0]).toMatchObject({ downloadedBytes: 0, totalBytes: 200, percent: 0 });
    expect(events[1]).toMatchObject({ downloadedBytes: 50, totalBytes: 200, percent: 25 });
    expect(events[2]).toMatchObject({ downloadedBytes: 200, totalBytes: 200, percent: 100 });
    expect(events[3]).toMatchObject({ stage: 'installing', percent: 100 });
    expect(events[4]).toMatchObject({ stage: 'restarting', percent: 100 });
    expect(relaunchMock).toHaveBeenCalledTimes(1);
  });

  it('reports an unknown total as an indeterminate download', async () => {
    const update = makeUpdate({
      downloadAndInstall: vi.fn(async (onEvent?: (event: unknown) => void) => {
        onEvent?.({ event: 'Started', data: {} });
        onEvent?.({ event: 'Progress', data: { chunkLength: 10 } });
      }),
    });
    checkMock.mockResolvedValue(update);
    const handle = await checkForAppUpdate();
    const events: UpdateInstallEvent[] = [];
    await handle?.downloadAndInstall((event) => events.push(event));
    expect(events[0]).toMatchObject({ stage: 'downloading', totalBytes: null, percent: null });
    expect(events[1]).toMatchObject({ stage: 'downloading', percent: null });
    expect(relaunchMock).toHaveBeenCalledTimes(1);
  });

  it('does not relaunch when installation fails', async () => {
    const update = makeUpdate({
      downloadAndInstall: vi.fn().mockRejectedValue(new Error('signature mismatch')),
    });
    checkMock.mockResolvedValue(update);
    const handle = await checkForAppUpdate();
    await expect(handle?.downloadAndInstall(() => undefined)).rejects.toThrow(
      /signature mismatch/,
    );
    expect(relaunchMock).not.toHaveBeenCalled();
  });
});

describe('describeUpdateError', () => {
  it('explains offline and connectivity failures', () => {
    expect(describeUpdateError(new Error('nope'), 'check', false)).toMatch(/appear to be offline/i);
    expect(describeUpdateError(new Error('Failed to fetch'), 'check', true)).toMatch(
      /appear to be offline/i,
    );
    expect(describeUpdateError(new Error('ETIMEDOUT'), 'install', true)).toMatch(
      /appear to be offline/i,
    );
  });

  it('reports signature failures for installs without losing the current version message', () => {
    const msg = describeUpdateError(new Error('signature mismatch'), 'install');
    expect(msg).toMatch(/could not be verified/i);
    expect(msg).toContain('current version is unchanged');
    expect(msg).toContain('signature mismatch');
    const other = describeUpdateError(new Error('disk full'), 'install');
    expect(other).toMatch(/could not be installed/i);
    expect(other).toContain('current version is unchanged');
  });

  it('keeps the check error detail for non-network failures', () => {
    expect(describeUpdateError(new Error('HTTP 403: rate limit'), 'check')).toBe(
      'Could not check for updates. HTTP 403: rate limit',
    );
  });
});
