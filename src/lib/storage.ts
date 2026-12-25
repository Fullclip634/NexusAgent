import { load, type Store } from '@tauri-apps/plugin-store';
import { isTauriRuntime } from './tauriBridge';

const STORE_FILE = 'nexus-agent-state.json';
const STORAGE_PREFIX = 'nexus-agent:';

let tauriStorePromise: Promise<Store | null> | null = null;

async function getTauriStore(): Promise<Store | null> {
  if (!isTauriRuntime()) return null;
  if (!tauriStorePromise) {
    tauriStorePromise = load(STORE_FILE, { autoSave: true }).catch(() => null);
  }
  return tauriStorePromise;
}

export async function readPersistedValue<T>(key: string): Promise<T | null> {
  const store = await getTauriStore();
  if (store) {
    try {
      const value = await store.get<T>(key);
      return value ?? null;
    } catch {
      // Fall through to localStorage
    }
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function writePersistedValue<T>(key: string, value: T): Promise<void> {
  const store = await getTauriStore();
  if (store) {
    try {
      await store.set(key, value);
      await store.save();
      return;
    } catch {
      // Fall through to localStorage
    }
  }
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}
