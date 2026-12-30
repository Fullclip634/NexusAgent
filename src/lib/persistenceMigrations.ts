/**
 * Versioned schema for the data NexusAgent persists (settings, threads,
 * workspace, CLI usage/context caches).
 *
 * The storage keys keep their historical `_v1` suffix, but the *format* is
 * tracked by a dedicated `schema_version` entry so a future change can ship a
 * migration instead of guessing what an old payload means. Migrations run in
 * order (N → N+1) during hydrate, before any persisted value is interpreted.
 *
 * Rules for future migrations:
 * - Never mutate the incoming bundle in place; return a new object.
 * - Only handle data shapes that the previous version could have produced.
 * - Bump `CURRENT_SCHEMA_VERSION` and append one entry per version step.
 */

import type { AppSettings, CliToolKey, CliUsageSnapshot, Thread } from '../types';

export const CURRENT_SCHEMA_VERSION = 1;
export const SCHEMA_VERSION_KEY = 'schema_version';

export interface PersistedThreadsPayload {
  threads: Thread[];
  activeThreadId: string | null;
}

export interface PersistedStateBundle {
  settings: Partial<AppSettings> | null;
  threads: PersistedThreadsPayload | null;
  workspace: string | null;
  cliUsage: Partial<Record<CliToolKey, CliUsageSnapshot>> | null;
  cliContextWindows: Record<string, string> | null;
}

interface StateMigration {
  /** Schema version this migration produces. */
  to: number;
  migrate: (bundle: PersistedStateBundle) => PersistedStateBundle;
}

/**
 * Ordered migrations. Version 1 is the baseline: the original `_v1` key
 * payloads, so the 0 → 1 step is a pass-through that only stamps the version.
 */
export const STATE_MIGRATIONS: StateMigration[] = [
  { to: 1, migrate: (bundle) => bundle },
];

/** Coerces whatever was stored under `schema_version` to a usable integer. */
export function normalizeStoredSchemaVersion(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

export interface MigrationResult {
  bundle: PersistedStateBundle;
  fromVersion: number;
  toVersion: number;
  /** Versions migrated through, in order (empty when already current). */
  applied: number[];
  /** True when the data was written by a newer app version than this build knows. */
  newerThanSupported: boolean;
}

/**
 * Runs every pending migration from `storedVersion` up to
 * `CURRENT_SCHEMA_VERSION`. Data produced by a newer build is left untouched
 * and flagged, never rewritten with older semantics.
 */
export function migratePersistedState(
  bundle: PersistedStateBundle,
  storedVersion: unknown,
): MigrationResult {
  const from = normalizeStoredSchemaVersion(storedVersion);
  if (from > CURRENT_SCHEMA_VERSION) {
    return {
      bundle,
      fromVersion: from,
      toVersion: from,
      applied: [],
      newerThanSupported: true,
    };
  }
  let current = bundle;
  let version = from;
  const applied: number[] = [];
  for (const migration of STATE_MIGRATIONS) {
    if (migration.to <= version) continue;
    if (migration.to > CURRENT_SCHEMA_VERSION) break;
    current = migration.migrate(current);
    version = migration.to;
    applied.push(migration.to);
  }
  return {
    bundle: current,
    fromVersion: from,
    toVersion: version,
    applied,
    newerThanSupported: false,
  };
}
