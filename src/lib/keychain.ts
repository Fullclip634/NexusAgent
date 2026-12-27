import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './tauriBridge';
import { toErrorMessage } from './errors';
import type { ApiProviderId, AppSettings, McpServerConfig } from '../types';

const BROWSER_KEY_PREFIX = 'nexus-agent-api-key:';

export const API_PROVIDER_IDS: ApiProviderId[] = [
  'anthropic',
  'openai',
  'gemini',
];

/**
 * Strips API keys AND MCP env secret values before persisting settings to
 * `plugin-store` or `localStorage` so plaintext secrets never hit disk.
 * Only env variable names (`envKeys`) are persisted alongside server config.
 * Strips every provider entry, including dynamically created
 * `openai-compatible:*` connections and legacy `custom` settings.
 */
export function sanitizeSettingsForPersistence(
  settings: AppSettings,
): AppSettings {
  const providers: AppSettings['providers'] = { ...settings.providers };
  for (const [providerId, cfg] of Object.entries(providers)) {
    if (!cfg) continue;
    providers[providerId] = { ...cfg, apiKey: '' };
  }
  return {
    ...settings,
    providers: {
      ...providers,
      anthropic: { ...settings.providers.anthropic, apiKey: '' },
      openai: { ...settings.providers.openai, apiKey: '' },
      gemini: { ...settings.providers.gemini, apiKey: '' },
    },
    mcpServers: settings.mcpServers.map((server) => {
      const { env, headers, ...rest } = server;
      const envKeys = Array.from(
        new Set([...(server.envKeys ?? []), ...Object.keys(env ?? {})]),
      ).filter((k) => k.trim().length > 0);
      const headerKeys = Array.from(
        new Set([...(server.headerKeys ?? []), ...Object.keys(headers ?? {})]),
      ).filter((k) => k.trim().length > 0);
      return {
        ...rest,
        ...(envKeys.length > 0 ? { envKeys } : {}),
        ...(headerKeys.length > 0 ? { headerKeys } : {}),
      };
    }),
  };
}

function cleanAccountPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
}

export function mcpEnvAccount(serverId: string, envKey: string): string {
  return `mcp:${cleanAccountPart(serverId)}:${cleanAccountPart(envKey)}`;
}

export function mcpHeaderAccount(serverId: string, headerName: string): string {
  return `mcp:${cleanAccountPart(serverId)}:header:${cleanAccountPart(headerName)}`;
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

export async function loadSecretAccount(account: string): Promise<string | null> {
  try {
    return await loadSecretAccountStrict(account);
  } catch {
    return null;
  }
}

/**
 * Like `loadSecretAccount`, but propagates keychain read errors (locked vault,
 * permission denied, backend failure) instead of silently returning `null`.
 * Settings editors must use this so a failed read cannot wipe a saved secret.
 */
export async function loadSecretAccountStrict(account: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    return window.localStorage.getItem(`${BROWSER_KEY_PREFIX}${account}`);
  }
  return await invoke<string | null>('get_api_key', { account });
}

export async function deleteSecretAccount(account: string): Promise<void> {
  if (!isTauriRuntime()) {
    try {
      window.localStorage.removeItem(`${BROWSER_KEY_PREFIX}${account}`);
    } catch {
      // Ignore storage errors in preview mode.
    }
    return;
  }
  await invoke('delete_api_key', { account });
}

export async function persistSecretAccount(
  account: string,
  secret: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    try {
      if (secret) {
        window.localStorage.setItem(`${BROWSER_KEY_PREFIX}${account}`, secret);
      } else {
        window.localStorage.removeItem(`${BROWSER_KEY_PREFIX}${account}`);
      }
    } catch {
      // Ignore browser storage quota errors in preview mode
    }
    return;
  }
  await invoke('set_api_key', { account, secret });
}

export async function loadStoredApiKey(
  providerId: ApiProviderId,
): Promise<string | null> {
  return loadSecretAccount(providerId);
}

export async function persistApiKey(
  providerId: ApiProviderId,
  apiKey: string,
): Promise<void> {
  return persistSecretAccount(providerId, apiKey);
}

/**
 * Persists MCP env values into the OS keychain and returns cleaned metadata.
 * `preserveEmptyKeys` lists keys whose previous keychain value could NOT be
 * loaded during editing: an empty `KEY=` line for such a key leaves the stored
 * secret untouched instead of deleting it. Removing a key's line still deletes
 * it (unless the line was never loaded — removal of a failed-load row also keeps
 * the secret unless explicitly confirmed by the caller via `removeKeys`).
 */
export async function persistMcpServerEnvSecrets(
  server: McpServerConfig,
  oldEnv?: Record<string, string>,
  options?: { preserveEmptyKeys?: Iterable<string> },
): Promise<{ env?: Record<string, string>; envKeys?: string[] }> {
  const preserveEmpty = new Set(options?.preserveEmptyKeys ?? []);
  const nextEnv = server.env ?? {};
  const oldKeys = new Set([
    ...(server.envKeys ?? []),
    ...Object.keys(oldEnv ?? {}),
  ]);
  for (const oldKey of oldKeys) {
    if (!(oldKey in nextEnv) && !preserveEmpty.has(oldKey)) {
      await persistSecretAccount(mcpEnvAccount(server.id, oldKey), '').catch(
        () => undefined,
      );
    }
  }
  const liveEnv: Record<string, string> = {};
  const envKeys: string[] = [];
  for (const k of oldKeys) {
    if (preserveEmpty.has(k) && !(k in nextEnv)) envKeys.push(k);
  }
  for (const [k, v] of Object.entries(nextEnv)) {
    if (!k.trim()) continue;
    if (!envKeys.includes(k)) envKeys.push(k);
    if (v) {
      await persistSecretAccount(mcpEnvAccount(server.id, k), v);
      liveEnv[k] = v;
    } else if (!preserveEmpty.has(k)) {
      await persistSecretAccount(mcpEnvAccount(server.id, k), '');
    }
  }
  return {
    ...(Object.keys(liveEnv).length > 0 ? { env: liveEnv } : {}),
    ...(envKeys.length > 0 ? { envKeys } : {}),
  };
}

/** Deletes all keychain env secrets belonging to an MCP server (on server removal). */
export async function deleteMcpServerEnvSecrets(server: McpServerConfig): Promise<void> {
  const keys = new Set([
    ...(server.envKeys ?? []),
    ...Object.keys(server.env ?? {}),
  ]);
  for (const key of keys) {
    if (!key.trim()) continue;
    await persistSecretAccount(mcpEnvAccount(server.id, key), '');
  }
}

/** Loads MCP env secret values from the OS keychain into memory for a run. */
export async function loadMcpServerEnvSecrets(
  server: McpServerConfig,
): Promise<Record<string, string>> {
  const env: Record<string, string> = { ...(server.env ?? {}) };
  for (const key of server.envKeys ?? []) {
    if (env[key] !== undefined && env[key] !== '') continue;
    const value = await loadSecretAccount(mcpEnvAccount(server.id, key));
    if (value !== null && value !== '') env[key] = value;
  }
  return env;
}

/** Persists MCP HTTP header values into the OS keychain and returns cleaned metadata. */
export async function persistMcpServerHeaderSecrets(
  server: McpServerConfig,
  oldHeaders?: Record<string, string>,
  options?: { preserveEmptyKeys?: Iterable<string> },
): Promise<{ headers?: Record<string, string>; headerKeys?: string[] }> {
  const preserveEmpty = new Set(options?.preserveEmptyKeys ?? []);
  const nextHeaders = server.headers ?? {};
  const oldKeys = new Set([
    ...(server.headerKeys ?? []),
    ...Object.keys(oldHeaders ?? {}),
  ]);
  for (const oldKey of oldKeys) {
    if (!(oldKey in nextHeaders) && !preserveEmpty.has(oldKey)) {
      await persistSecretAccount(mcpHeaderAccount(server.id, oldKey), '').catch(
        () => undefined,
      );
    }
  }
  const liveHeaders: Record<string, string> = {};
  const headerKeys: string[] = [];
  for (const k of oldKeys) {
    if (preserveEmpty.has(k) && !(k in nextHeaders)) headerKeys.push(k);
  }
  for (const [k, v] of Object.entries(nextHeaders)) {
    if (!k.trim()) continue;
    if (!headerKeys.includes(k)) headerKeys.push(k);
    if (v) {
      await persistSecretAccount(mcpHeaderAccount(server.id, k), v);
      liveHeaders[k] = v;
    } else if (!preserveEmpty.has(k)) {
      await persistSecretAccount(mcpHeaderAccount(server.id, k), '');
    }
  }
  return {
    ...(Object.keys(liveHeaders).length > 0 ? { headers: liveHeaders } : {}),
    ...(headerKeys.length > 0 ? { headerKeys } : {}),
  };
}

/** Deletes all keychain header secrets belonging to an MCP server. */
export async function deleteMcpServerHeaderSecrets(server: McpServerConfig): Promise<void> {
  const keys = new Set([
    ...(server.headerKeys ?? []),
    ...Object.keys(server.headers ?? {}),
  ]);
  for (const key of keys) {
    if (!key.trim()) continue;
    await persistSecretAccount(mcpHeaderAccount(server.id, key), '');
  }
}

/** Loads MCP HTTP header values from the OS keychain into memory for a run. */
export async function loadMcpServerHeaderSecrets(
  server: McpServerConfig,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...(server.headers ?? {}) };
  for (const key of server.headerKeys ?? []) {
    if (headers[key] !== undefined && headers[key] !== '') continue;
    const value = await loadSecretAccount(mcpHeaderAccount(server.id, key));
    if (value !== null && value !== '') headers[key] = value;
  }
  return headers;
}

export async function getKeychainBackend(): Promise<{
  available: boolean;
  backend: string;
}> {
  if (!isTauriRuntime()) {
    return { available: false, backend: 'Browser storage (not encrypted)' };
  }
  try {
    return await invoke<{ available: boolean; backend: string }>(
      'get_keychain_status',
    );
  } catch (err) {
    return {
      available: false,
      backend: toErrorMessage(err, 'Keychain unavailable'),
    };
  }
}
