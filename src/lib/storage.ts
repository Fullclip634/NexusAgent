import { load, type Store } from '@tauri-apps/plugin-store';
import { isTauriRuntime } from './tauriBridge';

const STORE_FILE = 'nexus-agent-state.json';
const STORAGE_PREFIX = 'nexus-agent:';

let tauriStorePromise: Promise<Store | null> | null = null;
const writeChains = new Map<string, Promise<void>>();

async function getTauriStore(): Promise<Store | null> {
  if (!isTauriRuntime()) return null;
  if (!tauriStorePromise) {
    tauriStorePromise = load(STORE_FILE, { autoSave: false }).catch((err) => {
      console.warn('Failed to open Tauri store; using localStorage fallback.', err);
      tauriStorePromise = null;
      return null;
    });
  }
  return tauriStorePromise;
}

export async function readPersistedValue<T>(key: string): Promise<T | null> {
  const store = await getTauriStore();
  if (store) {
    try {
      const value = await store.get<T>(key);
      return value ?? null;
    } catch (err) {
      console.warn(`Failed to read persisted key "${key}" from Tauri store.`, err);
      return null;
    }
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (err) {
    console.warn(`Failed to read persisted key "${key}" from localStorage.`, err);
    return null;
  }
}

function notifyPersistenceError(key: string, message: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('nexus:persistence-error', { detail: { key, message } }),
  );
}

async function writePersistedValueNow<T>(key: string, value: T): Promise<void> {
  const store = await getTauriStore();
  if (store) {
    try {
      await store.set(key, value);
      await store.save();
      return;
    } catch (err) {
      console.warn(`Tauri store write failed for "${key}"; falling back to localStorage.`, err);
      notifyPersistenceError(
        key,
        'Could not write to the app data store — changes are saved in browser storage for now.',
      );
    }
  }
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
  } catch (err) {
    console.warn(`localStorage write failed for "${key}" (quota exceeded or unavailable).`, err);
    notifyPersistenceError(
      key,
      'Could not save changes — storage may be full or unavailable.',
    );
  }
}

/**
 * Serializes writes per key in submission order so overlapping async
 * `store.set` + `store.save()` calls can never complete out of order and
 * overwrite newer state with an older snapshot.
 */
export function writePersistedValue<T>(key: string, value: T): Promise<void> {
  const prev = writeChains.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => writePersistedValueNow(key, value));
  writeChains.set(key, next);
  void next.finally(() => {
    if (writeChains.get(key) === next) writeChains.delete(key);
  });
  return next;
}

/** Test helper: flushes all queued persistence writes. */
export async function flushPersistedWritesForTests(): Promise<void> {
  await Promise.all([...writeChains.values()]);
}
