import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock('../providers/cliBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../providers/cliBridge')>();
  return { ...actual, fetchCliUsage: fetchMock };
});

vi.mock('../lib/storage', () => ({
  readPersistedValue: vi.fn(async () => null),
  writePersistedValue: vi.fn(async () => undefined),
}));

import { useAppStore } from '../store/useAppStore';

const liveWindow = {
  id: 'five_hour',
  label: '5-hour limit',
  usedPercent: 42,
  resetsAt: 1_800_000_000,
};

describe('CLI usage store', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    useAppStore.setState({ cliUsage: {}, cliUsageLoading: {} });
  });

  it('keeps live limit windows when a text-only refresh returns none', async () => {
    useAppStore.setState({
      cliUsage: {
        claude: {
          provider: 'claude',
          windows: [liveWindow],
          plan: null,
          summaryText: null,
          error: null,
          source: 'live',
          fetchedAt: 100,
        },
      },
    });
    fetchMock.mockResolvedValue({
      provider: 'claude',
      windows: [],
      plan: null,
      summaryText: 'Current session: 12% used',
      error: null,
      source: 'cli',
      fetchedAt: 200,
    });

    await useAppStore.getState().refreshCliUsage('claude');

    const snapshot = useAppStore.getState().cliUsage.claude;
    expect(snapshot?.windows).toEqual([liveWindow]);
    expect(snapshot?.summaryText).toBe('Current session: 12% used');
    expect(snapshot?.source).toBe('live');
    expect(snapshot?.fetchedAt).toBe(200);
    expect(useAppStore.getState().cliUsageLoading.claude).toBe(false);
  });

  it('merges refreshed windows by id and reports errors without dropping data', async () => {
    useAppStore.setState({
      cliUsage: {
        codex: {
          provider: 'codex',
          windows: [liveWindow],
          plan: 'plus',
          summaryText: null,
          error: null,
          source: 'live',
          fetchedAt: 100,
        },
      },
    });
    fetchMock.mockResolvedValue({
      provider: 'codex',
      windows: [{ id: 'five_hour', label: '5-hour limit', usedPercent: 55 }],
      plan: 'pro',
      summaryText: null,
      error: null,
      source: 'cli',
      fetchedAt: 300,
    });

    await useAppStore.getState().refreshCliUsage('codex');
    let snapshot = useAppStore.getState().cliUsage.codex;
    expect(snapshot?.windows).toEqual([
      { ...liveWindow, usedPercent: 55 },
    ]);
    expect(snapshot?.plan).toBe('pro');
    expect(snapshot?.source).toBe('cli');

    fetchMock.mockResolvedValue({
      provider: 'codex',
      windows: [],
      plan: null,
      summaryText: null,
      error: 'Sign in to Codex CLI to view account limits.',
      source: 'cli',
      fetchedAt: 400,
    });
    await useAppStore.getState().refreshCliUsage('codex');
    snapshot = useAppStore.getState().cliUsage.codex;
    expect(snapshot?.windows).toEqual([{ ...liveWindow, usedPercent: 55 }]);
    expect(snapshot?.error).toBe('Sign in to Codex CLI to view account limits.');
    expect(snapshot?.fetchedAt).toBe(400);
  });
});
