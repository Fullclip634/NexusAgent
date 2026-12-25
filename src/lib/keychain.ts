import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './tauriBridge';
import type { ApiProviderId, AppSettings } from '../types';

const BROWSER_KEY_PREFIX = 'nexus-agent-api-key:';

export const API_PROVIDER_IDS: ApiProviderId[] = [
  'anthropic',
  'openai',
  'gemini',
  'custom',
];

/**
 * Strips API keys before persisting settings to `plugin-store` or `localStorage`
 * so plaintext secrets are never written to `nexus-agent-state.json`.
 */
export function sanitizeSettingsForPersistence(
  settings: AppSettings,
): AppSettings {
  return {
    ...settings,
    providers: {
      anthropic: { ...settings.providers.anthropic, apiKey: '' },
      openai: { ...settings.providers.openai, apiKey: '' },
      gemini: { ...settings.providers.gemini, apiKey: '' },
      custom: { ...settings.providers.custom, apiKey: '' },
    },
  };
}

/**
 * Decides what key to use for a provider on startup and whether a legacy
 * plaintext key should be migrated into the OS keychain.
 */
export function resolveInitialApiKey(
  legacyPlaintext: string | undefined,
  keychainValue: string | null,
): { apiKey: string; needsMigration: boolean } {
  if (keychainValue !== null && keychainValue !== '') {
    return { apiKey: keychainValue, needsMigration: Boolean(legacyPlaintext) };
  }
  if (legacyPlaintext && legacyPlaintext.trim()) {
    return { apiKey: legacyPlaintext, needsMigration: true };
  }
  return { apiKey: '', needsMigration: Boolean(legacyPlaintext) };
}

export async function loadStoredApiKey(
  providerId: ApiProviderId,
): Promise<string | null> {
  if (!isTauriRuntime()) {
    try {
      return window.localStorage.getItem(`${BROWSER_KEY_PREFIX}${providerId}`);
    } catch {
      return null;
    }
  }
  try {
    return await invoke<string | null>('get_api_key', { account: providerId });
  } catch {
    return null;
  }
}

export async function persistApiKey(
  providerId: ApiProviderId,
  apiKey: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    try {
      if (apiKey) {
        window.localStorage.setItem(`${BROWSER_KEY_PREFIX}${providerId}`, apiKey);
      } else {
        window.localStorage.removeItem(`${BROWSER_KEY_PREFIX}${providerId}`);
      }
    } catch {
      // Ignore browser storage quota errors in preview mode
    }
    return;
  }
  await invoke('set_api_key', { account: providerId, secret: apiKey });
}

export async function getKeychainBackend(): Promise<{
  available: boolean;
  backend: string;
}> {
  if (!isTauriRuntime()) {
    return { available: false, backend: 'Browser preview storage (non-persistent OS keyring unavailable)' };
  }
  try {
    return await invoke<{ available: boolean; backend: string }>(
      'get_keychain_status',
    );
  } catch (err) {
    return {
      available: false,
      backend: err instanceof Error ? err.message : 'Keychain unavailable',
    };
  }
}
