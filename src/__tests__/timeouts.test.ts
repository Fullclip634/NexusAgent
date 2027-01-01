import { afterEach, describe, expect, it, vi } from 'vitest';

const hangs = vi.hoisted(() => ({ tree: false }));

vi.mock('../lib/tauriBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tauriBridge')>();
  return {
    ...actual,
    isTauriRuntime: () => true,
    loadWorkspaceTree: () => (hangs.tree ? new Promise(() => {}) : Promise.resolve([])),
    listCustomAgents: async () => [],
    loadWorkspaceSkills: async () => [],
    syncAllowedApiOrigins: async () => {},
  };
});

import { withTimeout } from '../lib/timeout';
import { useAppStore } from '../store/useAppStore';

afterEach(() => {
  vi.useRealTimers();
  hangs.tree = false;
});

describe('withTimeout', () => {
  it('resolves with the value when it settles in time and rejects with the message on timeout', async () => {
    await expect(withTimeout(Promise.resolve(7), 50, 'too slow')).resolves.toBe(7);
    vi.useFakeTimers();
    const pending = withTimeout(new Promise<string>(() => {}), 1000, 'the scan timed out');
    const expectation = expect(pending).rejects.toThrow('the scan timed out');
    await vi.advanceTimersByTimeAsync(1000);
    await expectation;
    // A late rejection after the timeout is ignored (no unhandled rejection).
    await expect(withTimeout(Promise.reject(new Error('late')), 50, 'x')).rejects.toThrow('late');
  });
});

describe('workspace tree scan timeout', () => {
  it('stops the loading state and reports an error when the scan never returns', async () => {
    vi.useFakeTimers();
    hangs.tree = true;
    useAppStore.setState({ workspacePath: 'C:/ws', fileTree: [], isLoadingTree: false, toasts: [] });
    const scan = useAppStore.getState().refreshWorkspaceTree();
    expect(useAppStore.getState().isLoadingTree).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    await scan;
    const state = useAppStore.getState();
    expect(state.isLoadingTree).toBe(false);
    expect(state.toasts.some((toast) => toast.kind === 'error')).toBe(true);
  });
});
