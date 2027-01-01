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

import type {
  AppSettings,
  CliToolKey,
  CliUsageSnapshot,
  ScheduledTask,
  Thread,
} from '../types';

export const CURRENT_SCHEMA_VERSION = 1;
export const SCHEMA_VERSION_KEY = 'schema_version';
/** One rolling snapshot of the persisted data from before the last migration. */
export const PRE_MIGRATION_BACKUP_KEY = 'backup_pre_migration';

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
  /** Scheduled tasks (`scheduled_tasks_v1`): part of the bundle so a migration
   * step or the pre-migration backup can never silently drop them. */
  scheduledTasks?: ScheduledTask[] | null;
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


export interface PreMigrationBackup {
  /** Schema version the data had when the snapshot was taken. */
  schemaVersion: number;
  createdAt: number;
  appVersion: string;
  settings: Partial<AppSettings> | null;
  threads: PersistedThreadsPayload | null;
  workspace: string | null;
  cliUsage: Partial<Record<CliToolKey, CliUsageSnapshot>> | null;
  cliContextWindows: Record<string, string> | null;
  scheduledTasks?: ScheduledTask[] | null;
}

/** True when persisted data exists and its schema is older than this build's. */
export function shouldBackUpBeforeMigration(
  bundle: PersistedStateBundle,
  storedVersion: unknown,
): boolean {
  const from = normalizeStoredSchemaVersion(storedVersion);
  if (from >= CURRENT_SCHEMA_VERSION) return false;
  return Boolean(
    bundle.settings ||
      bundle.threads ||
      bundle.workspace ||
      bundle.cliUsage ||
      bundle.cliContextWindows ||
      (Array.isArray(bundle.scheduledTasks) && bundle.scheduledTasks.length > 0),
  );
}

/**
 * Raw pre-migration snapshot, written before migrations run so an upgrade can
 * never lose chats/settings. `settings` must already be stripped of API keys by
 * the caller (keys live in the OS keychain, never in the persisted store).
 */
export function createPreMigrationBackup(
  bundle: PersistedStateBundle,
  storedVersion: unknown,
  appVersion: string,
  now: number = Date.now(),
): PreMigrationBackup {
  return {
    schemaVersion: normalizeStoredSchemaVersion(storedVersion),
    createdAt: now,
    appVersion,
    settings: bundle.settings,
    threads: bundle.threads,
    workspace: bundle.workspace,
    cliUsage: bundle.cliUsage,
    cliContextWindows: bundle.cliContextWindows,
    scheduledTasks: bundle.scheduledTasks ?? null,
  };
}
