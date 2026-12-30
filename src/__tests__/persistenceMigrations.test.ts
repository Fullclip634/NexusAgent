import { describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  migratePersistedState,
  normalizeStoredSchemaVersion,
  type PersistedStateBundle,
} from '../lib/persistenceMigrations';

function makeBundle(): PersistedStateBundle {
  return {
    settings: { theme: 'dark', temperature: 0.2 },
    threads: { threads: [], activeThreadId: 't-1' },
    workspace: '/tmp/ws',
    cliUsage: { claude: { fetchedAt: 1 } as never },
    cliContextWindows: { 'claude-cli': '200k' },
  };
}

describe('persisted-state schema versioning', () => {
  it('treats missing or garbage versions as legacy (0)', () => {
    expect(normalizeStoredSchemaVersion(null)).toBe(0);
    expect(normalizeStoredSchemaVersion(undefined)).toBe(0);
    expect(normalizeStoredSchemaVersion('not-a-number')).toBe(0);
    expect(normalizeStoredSchemaVersion(-3)).toBe(0);
    expect(normalizeStoredSchemaVersion(Number.NaN)).toBe(0);
    expect(normalizeStoredSchemaVersion(1)).toBe(1);
    expect(normalizeStoredSchemaVersion(1.9)).toBe(1);
    expect(normalizeStoredSchemaVersion('2')).toBe(2);
  });

  it('migrates legacy (unversioned) data to the current version without changing it', () => {
    const bundle = makeBundle();
    const snapshot = JSON.parse(JSON.stringify(bundle));
    const result = migratePersistedState(bundle, undefined);
    expect(result.fromVersion).toBe(0);
    expect(result.toVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.applied).toEqual([1]);
    expect(result.newerThanSupported).toBe(false);
    expect(result.bundle).toEqual(snapshot);
  });

  it('is a no-op for data already at the current version', () => {
    const bundle = makeBundle();
    const result = migratePersistedState(bundle, CURRENT_SCHEMA_VERSION);
    expect(result.applied).toEqual([]);
    expect(result.bundle).toBe(bundle);
    expect(result.toVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('never rewrites data written by a newer build', () => {
    const bundle = makeBundle();
    const result = migratePersistedState(bundle, CURRENT_SCHEMA_VERSION + 4);
    expect(result.newerThanSupported).toBe(true);
    expect(result.applied).toEqual([]);
    expect(result.bundle).toBe(bundle);
    expect(result.fromVersion).toBe(CURRENT_SCHEMA_VERSION + 4);
    expect(result.toVersion).toBe(CURRENT_SCHEMA_VERSION + 4);
  });
});
