import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  isTauriRuntime: () => false,
  resolveWorkspacePath: (root: string, rel: string) => `${root}/${rel}`,
  readWorkspaceFileByRelative: async () => null,
  readWorkspaceFileBytesBase64: async () => null,
  writeWorkspaceFile: async () => '',
  deleteWorkspaceFile: async () => {},
  revertWorkspaceFile: async () => {},
  loadWorkspaceTree: async () => [],
  flattenTreePaths: () => [],
  listDirectoryChildren: async () => [],
}));

import { useAppStore } from '../store/useAppStore';
import type { ApiProviderId, ConnectionCheck } from '../types';

describe('settings deep link and connection-check bookkeeping', () => {
  it('setSettingsOpen carries a requested tab while open and clears it on close', () => {
    const store = useAppStore.getState();
    store.setSettingsOpen(true, 'openai-compatible:connection-qa');
    expect(useAppStore.getState().isSettingsOpen).toBe(true);
    expect(useAppStore.getState().settingsTab).toBe('openai-compatible:connection-qa');

    // Opening without a tab clears any previous deep link.
    store.setSettingsOpen(false);
    expect(useAppStore.getState().isSettingsOpen).toBe(false);
    expect(useAppStore.getState().settingsTab).toBeNull();
    store.setSettingsOpen(true);
    expect(useAppStore.getState().settingsTab).toBeNull();

    // Closing always clears the tab, even if one was passed alongside.
    store.setSettingsOpen(true, 'mcp');
    store.setSettingsOpen(false, 'mcp');
    expect(useAppStore.getState().isSettingsOpen).toBe(false);
    expect(useAppStore.getState().settingsTab).toBeNull();
  });

  it('recordConnectionCheck stores a check for a connection without touching other entries', () => {
    const id = 'openai-compatible:connection-new-qa' as ApiProviderId;
    const check: ConnectionCheck = {
      state: 'ok',
      checkedAt: 1700000000000,
      detail: 'Key accepted.',
    };
    const other = 'anthropic' as ApiProviderId;
    const otherCheck: ConnectionCheck = { state: 'ok', checkedAt: 1, detail: 'Earlier check' };
    useAppStore.setState({
      connectionChecks: { [other]: otherCheck },
    });
    useAppStore.getState().recordConnectionCheck(id, check);
    expect(useAppStore.getState().connectionChecks[id]).toEqual(check);
    expect(useAppStore.getState().connectionChecks[other]).toEqual(otherCheck);
    // A later failing check replaces the previous result for the same connection.
    const failed: ConnectionCheck = { state: 'error', checkedAt: 2, detail: 'Key rejected (401)' };
    useAppStore.getState().recordConnectionCheck(id, failed);
    expect(useAppStore.getState().connectionChecks[id]).toEqual(failed);
  });
});
