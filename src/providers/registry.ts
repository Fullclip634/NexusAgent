import type {
  ContextWindowSource,
  ApiProviderId,
  ModelCatalogEntry,
  CliProviderSettings,
  CliProviderId,
  CliStatus,
  CliToolKey,
  OpenAIApiStyle,
  ProviderId,
  ProviderSettings,
  ProviderSettingsMap,
  StaticApiProviderId,
} from '../types';
import { anthropicProvider } from './anthropic';
import { antigravityCliProvider } from './antigravityCli';
import { claudeCliProvider } from './claudeCli';
import { clineCliProvider } from './clineCli';
import { codebuddyCliProvider } from './codebuddyCli';
import { codexCliProvider } from './codexCli';
import { copilotCliProvider } from './copilotCli';
import { cursorCliProvider } from './cursorCli';
import { geminiCliProvider } from './geminiCli';
import { grokCliProvider } from './grokCli';
import { hermesCliProvider } from './hermesCli';
import { kiloCliProvider } from './kiloCli';
import { piCliProvider } from './piCli';
import { geminiProvider } from './gemini';
import { opencodeCliProvider } from './opencodeCli';
import { createOpenAICompatibleProvider, customOpenAiProvider, openaiProvider } from './openai';
import type { AgentProvider, ConnectionVerification } from './types';

export const OPENAI_COMPATIBLE_PREFIX = 'openai-compatible:';
export const DEFAULT_DEEPSEEK_CONNECTION_ID = 'openai-compatible:deepseek';

export function isOpenAiCompatibleProviderId(
  providerId: string,
): providerId is `openai-compatible:${string}` {
  return providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
}

export const CLI_PROVIDER_BY_TOOL: Record<CliToolKey, CliProviderId> = {
  claude: 'claude-cli',
  codex: 'codex-cli',
  antigravity: 'antigravity-cli',
  opencode: 'opencode-cli',
  copilot: 'copilot-cli',
  codebuddy: 'codebuddy-cli',
  cline: 'cline-cli',
  gemini: 'gemini-cli',
  kilo: 'kilo-cli',
  pi: 'pi-cli',
  hermes: 'hermes-cli',
  cursor: 'cursor-cli',
  grok: 'grok-cli',
};

export const CLI_TOOL_BY_PROVIDER: Record<CliProviderId, CliToolKey> = {
  'claude-cli': 'claude',
  'codex-cli': 'codex',
  'antigravity-cli': 'antigravity',
  'opencode-cli': 'opencode',
  'copilot-cli': 'copilot',
  'codebuddy-cli': 'codebuddy',
  'cline-cli': 'cline',
  'gemini-cli': 'gemini',
  'kilo-cli': 'kilo',
  'pi-cli': 'pi',
  'hermes-cli': 'hermes',
  'cursor-cli': 'cursor',
  'grok-cli': 'grok',
};

const CLI_PROVIDERS: Record<string, AgentProvider> = {
  'claude-cli': claudeCliProvider,
  'codex-cli': codexCliProvider,
  'antigravity-cli': antigravityCliProvider,
  'opencode-cli': opencodeCliProvider,
  'copilot-cli': copilotCliProvider,
  'codebuddy-cli': codebuddyCliProvider,
  'cline-cli': clineCliProvider,
  'gemini-cli': geminiCliProvider,
  'kilo-cli': kiloCliProvider,
  'pi-cli': piCliProvider,
  'hermes-cli': hermesCliProvider,
  'cursor-cli': cursorCliProvider,
  'grok-cli': grokCliProvider,
};

export const PROVIDER_REGISTRY: Record<string, AgentProvider> = {
  ...CLI_PROVIDERS,
  anthropic: anthropicProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  custom: customOpenAiProvider,
};

export const CLI_TOOL_KEYS: CliToolKey[] = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'copilot',
  'codebuddy',
  'cline',
  'gemini',
  'kilo',
  'pi',
  'hermes',
  'cursor',
  'grok',
];

export const CLI_PROVIDER_ORDER: ProviderId[] = [
  'claude-cli',
  'codex-cli',
  'antigravity-cli',
  'opencode-cli',
  'copilot-cli',
  'codebuddy-cli',
  'cline-cli',
  'gemini-cli',
  'kilo-cli',
  'pi-cli',
  'hermes-cli',
  'cursor-cli',
  'grok-cli',
];

export const API_PROVIDER_ORDER: StaticApiProviderId[] = [
  'anthropic',
  'openai',
  'gemini',
];

export const DEFAULT_CLI_SETTINGS: Record<CliToolKey, CliProviderSettings> = {
  claude: { binaryPath: '', customArgs: '' },
  codex: { binaryPath: '', customArgs: '' },
  antigravity: { binaryPath: '', customArgs: '' },
  opencode: { binaryPath: '', customArgs: '' },
  copilot: { binaryPath: '', customArgs: '' },
  codebuddy: { binaryPath: '', customArgs: '' },
  cline: { binaryPath: '', customArgs: '' },
  gemini: { binaryPath: '', customArgs: '' },
  kilo: { binaryPath: '', customArgs: '' },
  pi: { binaryPath: '', customArgs: '' },
  hermes: { binaryPath: '', customArgs: '' },
  cursor: { binaryPath: '', customArgs: '' },
  grok: { binaryPath: '', customArgs: '' },
};

export interface ApiConnectionPreset {
  key: string;
  label: string;
  name: string;
  baseUrl: string;
  model: string;
  apiStyle: OpenAIApiStyle;
  requiresKey: boolean;
  keyPlaceholder: string;
}

export const API_CONNECTION_PRESETS: ApiConnectionPreset[] = [
  {
    key: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    apiStyle: 'chat_completions',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
    apiStyle: 'chat_completions',
    requiresKey: true,
    keyPlaceholder: 'sk-or-...',
  },
  {
    key: 'groq',
    label: 'Groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    apiStyle: 'chat_completions',
    requiresKey: true,
    keyPlaceholder: 'gsk_...',
  },
  {
    key: 'ollama',
    label: 'Ollama (Local)',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-coder:7b',
    apiStyle: 'chat_completions',
    requiresKey: false,
    keyPlaceholder: 'Leave blank for Ollama',
  },
  {
    key: 'lmstudio',
    label: 'LM Studio (Local)',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
    apiStyle: 'chat_completions',
    requiresKey: false,
    keyPlaceholder: 'Leave blank for LM Studio',
  },
  {
    key: 'custom',
    label: 'Custom Endpoint',
    name: 'Custom API',
    baseUrl: 'https://api.example.com/v1',
    model: '',
    apiStyle: 'chat_completions',
    requiresKey: true,
    keyPlaceholder: 'Bearer token',
  },
];

export function getApiConnectionPreset(key: string): ApiConnectionPreset | undefined {
  return API_CONNECTION_PRESETS.find((p) => p.key === key);
}

export function getConnectionPreset(
  connectionId: ApiProviderId,
  cfg?: ProviderSettings,
): ApiConnectionPreset | undefined {
  if (cfg?.preset) return getApiConnectionPreset(cfg.preset);
  if (connectionId === DEFAULT_DEEPSEEK_CONNECTION_ID) {
    return getApiConnectionPreset('deepseek');
  }
  if (connectionId === 'custom') return getApiConnectionPreset('custom');
  return undefined;
}

export function getConnectionLabel(
  connectionId: ApiProviderId,
  providers: ProviderSettingsMap,
): string {
  const cfg = providers[connectionId];
  if (cfg?.name?.trim()) return cfg.name.trim();
  const preset = getConnectionPreset(connectionId, cfg);
  if (preset) return preset.label;
  if (connectionId === 'anthropic') return 'Anthropic';
  if (connectionId === 'openai') return 'OpenAI';
  if (connectionId === 'gemini') return 'Google Gemini';
  return 'OpenAI-Compatible';
}

export function isConnectionConfigured(
  connectionId: ApiProviderId,
  providers: ProviderSettingsMap,
): boolean {
  const cfg = providers[connectionId];
  if (!cfg) return false;
  const preset = getConnectionPreset(connectionId, cfg);
  if (preset) return !preset.requiresKey || Boolean(cfg.apiKey.trim());
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(cfg.baseUrl.trim())) {
    return true;
  }
  return Boolean(cfg.apiKey.trim());
}

export function createConnectionSettings(
  preset: ApiConnectionPreset,
  name?: string,
): ProviderSettings {
  return {
    apiKey: '',
    baseUrl: preset.baseUrl,
    customModel: preset.model,
    openAiApiStyle: preset.apiStyle,
    name: name?.trim() || preset.name,
    preset: preset.key,
  };
}

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettingsMap = {
  anthropic: {
    apiKey: '',
    baseUrl: 'https://api.anthropic.com',
    customModel: '',
  },
  openai: {
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    customModel: '',
    openAiApiStyle: 'chat_completions',
  },
  gemini: {
    apiKey: '',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    customModel: '',
  },
  custom: {
    apiKey: '',
    baseUrl: 'http://localhost:11434/v1',
    customModel: 'qwen2.5-coder:7b',
    openAiApiStyle: 'chat_completions',
    name: 'Custom / Local',
    preset: 'ollama',
  },
  [DEFAULT_DEEPSEEK_CONNECTION_ID]: {
    apiKey: '',
    baseUrl: 'https://api.deepseek.com/v1',
    customModel: 'deepseek-flash',
    openAiApiStyle: 'chat_completions',
    name: 'DeepSeek',
    preset: 'deepseek',
  },
};

export interface ApiConnectionEntry {
  id: string;
  settings: ProviderSettings;
}

export function listApiConnections(
  providers: ProviderSettingsMap,
): ApiConnectionEntry[] {
  return Object.entries(providers)
    .filter(
      (entry): entry is [string, ProviderSettings] =>
        isOpenAiCompatibleProviderId(entry[0]) && Boolean(entry[1]),
    )
    .map(([id, settings]) => ({ id, settings }));
}

export function isCliProvider(providerId: ProviderId): boolean {
  return providerId in CLI_TOOL_BY_PROVIDER;
}

export function getCliToolKey(providerId: ProviderId): CliToolKey | null {
  return CLI_TOOL_BY_PROVIDER[providerId as CliProviderId] ?? null;
}

const dynamicOpenAiProviders = new Map<string, AgentProvider>();

export function getProvider(providerId: ProviderId): AgentProvider {
  const direct = PROVIDER_REGISTRY[providerId];
  if (direct) return direct;
  if (isOpenAiCompatibleProviderId(providerId)) {
    let adapter = dynamicOpenAiProviders.get(providerId);
    if (!adapter) {
      // Build a real adapter via the factory so its closures use this provider's
      // capabilities (vision + usage streaming) instead of customOpenAiProvider's.
      adapter = createOpenAICompatibleProvider({
        id: providerId,
        displayName: providerId.slice(OPENAI_COMPATIBLE_PREFIX.length) || 'OpenAI-Compatible',
        shortName: 'OpenAI-Compatible',
        defaultBaseUrl: 'https://api.openai.com/v1',
        requireApiKey: false,
        includeUsageStream: true,
        supportsVision: true,
        nativeThinking: true,
      });
      dynamicOpenAiProviders.set(providerId, adapter);
    }
    return adapter;
  }
  throw new Error(`Unknown provider: ${providerId}`);
}

/** Model id to probe with when testing an API connection. */
export function connectionProbeModel(
  providerId: ApiProviderId,
  cfg: ProviderSettings,
): string {
  const raw =
    cfg.customModel.trim() ||
    cfg.models?.[0] ||
    getConnectionPreset(providerId, cfg)?.model ||
    '';
  const normalized = normalizeDeepSeekModelId(raw, cfg.baseUrl);
  return resolveCatalogModelId(normalized, cfg.modelCatalog);
}

/**
 * Authenticated check used by Settings → "Test connection". Falls back to the
 * provider's model list only when the adapter has no dedicated auth probe.
 */
export async function verifyProviderConnection(
  providerId: ApiProviderId,
  cfg: ProviderSettings,
): Promise<ConnectionVerification> {
  const adapter = getProvider(providerId);
  const model = connectionProbeModel(providerId, cfg);
  if (adapter.verifyConnection) {
    return adapter.verifyConnection(cfg.baseUrl, cfg.apiKey, model);
  }
  if (adapter.listModels) {
    try {
      await adapter.listModels(cfg.baseUrl, cfg.apiKey);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: true };
}

export function getProviderLabel(
  providerId: ProviderId,
  providers?: ProviderSettingsMap,
): string {
  if (isCliProvider(providerId)) {
    return getProvider(providerId).shortName;
  }
  if (isOpenAiCompatibleProviderId(providerId)) {
    const cfg = providers?.[providerId];
    return cfg?.name?.trim() || 'OpenAI-Compatible';
  }
  if (providerId === 'custom') {
    return providers?.custom?.name?.trim() || 'Custom / Local';
  }
  return getProvider(providerId).shortName;
}

export interface ModelOption {
  id: string;
  label: string;
  effortLevels?: string[];
  defaultEffort?: string | null;
  contextWindow?: string;
  defaultApiStyle?: OpenAIApiStyle;
  /** Context window reported by the provider's model catalog. */
  contextLength?: number;
  /** True when the provider lists the model at zero price. */
  free?: boolean;
  /** Advertised input price in USD per token (OpenRouter reports per-token prices). */
  promptPricePerToken?: number;
  /** Advertised output price in USD per token. */
  completionPricePerToken?: number;
  /** Catalog expiration timestamp in epoch ms (OpenRouter `expiration_date`). */
  expiresAt?: number;
  /** True when the catalog says reasoning cannot be disabled. */
  reasoningMandatory?: boolean;
  /** Catalog default reasoning-enabled state, when advertised. */
  reasoningDefaultEnabled?: boolean;
}

/** Splits a user-editable comma/newline separated list into unique values. */
export function parseCustomList(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const value = part.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Loose comparison key for model ids and display names ("DeepSeek-V4.1 Flash" → "deepseekv41flash"). */
function modelKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Maps a typed model name onto the provider's catalog id. Provider catalogs
 * often serve a marketing name and a shorter API id (DeepSeek: name
 * "DeepSeek-V4.1-Flash" → id "deepseek-flash"), so a user who pastes the
 * display name or an OpenRouter-style id should still hit the listed model
 * instead of sending an id the API rejects. Only unambiguous matches are used.
 */
export function resolveCatalogModelId(
  rawId: string,
  catalog?: Record<string, ModelCatalogEntry>,
): string {
  const id = rawId.trim();
  if (!id || !catalog) return id;
  if (catalog[id]) return id;
  const key = modelKey(id);
  if (!key) return id;
  const entries = Object.entries(catalog);
  // Exact matches on catalog id or advertised display name.
  const direct: string[] = [];
  for (const [catalogId, entry] of entries) {
    if (modelKey(catalogId) === key || (entry.displayName && modelKey(entry.displayName) === key)) {
      if (!direct.includes(catalogId)) direct.push(catalogId);
    }
  }
  if (direct.length === 1) return direct[0];
  // Unique prefix match either way (e.g. "DeepSeek-V4.1-Flash-1214" → "deepseek-flash").
  if (key.length >= 5) {
    const prefixed: string[] = [];
    for (const [catalogId, entry] of entries) {
      const nameKey = entry.displayName ? modelKey(entry.displayName) : '';
      if (!nameKey || nameKey.length < 5) continue;
      if (nameKey.startsWith(key) || key.startsWith(nameKey)) {
        if (!prefixed.includes(catalogId)) prefixed.push(catalogId);
      }
    }
    if (prefixed.length === 1) return prefixed[0];
  }
  return id;
}

/** Models discovered from the provider endpoint plus user-added models. */
export function getApiModelOptions(
  providerId: ApiProviderId,
  settings: { providers: ProviderSettingsMap },
): ModelOption[] {
  const cfg = settings.providers[providerId];
  if (!cfg) return [];
  const ids: string[] = [];
  const push = (id?: string) => {
    const clean = id?.trim();
    if (!clean) return;
    const normalized = normalizeDeepSeekModelId(clean, cfg.baseUrl ?? '');
    const resolved = resolveCatalogModelId(normalized, cfg.modelCatalog);
    if (!ids.includes(resolved)) ids.push(resolved);
  };
  push(cfg.customModel);
  for (const id of cfg.customModels ?? []) push(id);
  for (const id of cfg.models ?? []) push(id);
  return ids.map((id) => {
    const entry = cfg.modelCatalog?.[id];
    const option: ModelOption = {
      id,
      label: entry?.displayName?.trim() || id,
      defaultApiStyle: cfg.openAiApiStyle,
    };
    if (entry?.contextLength && entry.contextLength > 0) {
      option.contextLength = entry.contextLength;
      option.contextWindow = formatContextWindowSize(entry.contextLength);
    }
    if (entry?.free !== undefined) option.free = entry.free;
    else if (id.endsWith(':free')) option.free = true;
    if (typeof entry?.promptPricePerToken === 'number') {
      option.promptPricePerToken = entry.promptPricePerToken;
    }
    if (typeof entry?.completionPricePerToken === 'number') {
      option.completionPricePerToken = entry.completionPricePerToken;
    }
    if (entry?.effortLevels?.length) option.effortLevels = entry.effortLevels;
    if (entry?.defaultEffort) option.defaultEffort = entry.defaultEffort;
    if (typeof entry?.expiresAt === 'number') option.expiresAt = entry.expiresAt;
    if (entry?.reasoningMandatory) option.reasoningMandatory = true;
    if (typeof entry?.reasoningDefaultEnabled === 'boolean') {
      option.reasoningDefaultEnabled = entry.reasoningDefaultEnabled;
    }
    return option;
  });
}

/** True only for the official DeepSeek endpoint (OpenRouter/other hosts keep their own ids). */
export function isDeepSeekOfficialBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return host === 'api.deepseek.com' || host.endsWith('.api.deepseek.com');
  } catch {
    return /^https?:\/\/api\.deepseek\.com(\/|$)/i.test(trimmed);
  }
}

/**
 * DeepSeek serves its V4.1 Flash / V4 Pro models under short API ids
 * (`deepseek-flash`, `deepseek-v4-pro`), while users often type older or
 * vendor-prefixed names (`deepseek-chat`, `deepseek-v4.1-flash`, ...). Map
 * those onto the official ids for the official endpoint only.
 */
const DEEPSEEK_MODEL_ALIASES: Record<string, string> = {
  'deepseek-chat': 'deepseek-flash',
  'deepseek-v4.1-flash': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4': 'deepseek-v4-pro',
  'deepseek-v4.1-pro': 'deepseek-v4-pro',
};

export function normalizeDeepSeekModelId(model: string, baseUrl: string): string {
  const clean = model.trim();
  if (!clean || !isDeepSeekOfficialBaseUrl(baseUrl)) return clean;
  return DEEPSEEK_MODEL_ALIASES[clean.toLowerCase()] ?? clean;
}

/** Resolves a stored API model name to the provider catalog id (display-name aliases included). */
export function resolveApiModelId(
  providerId: ApiProviderId,
  model: string,
  settings: { providers: ProviderSettingsMap },
): string {
  const cfg = settings.providers[providerId];
  const clean = model.trim() || cfg?.customModel?.trim() || '';
  const normalized = normalizeDeepSeekModelId(clean, cfg?.baseUrl ?? '');
  return resolveCatalogModelId(normalized, cfg?.modelCatalog);
}

/** Effort tiers Antigravity CLI appends to model slugs (`<model>-<effort>`). */
const CLI_EFFORT_SUFFIXES = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * Splits a CLI model selection that embeds its effort tier (Antigravity lists
 * `<model>-<effort>` slugs like `gemini-4-neon-high`) into base model + effort.
 * Only Antigravity uses this convention, so real model names such as Codex's
 * `gpt-5.1-codex-max` are left untouched.
 */
export function splitCliModelEffort(
  providerId: ProviderId,
  model: string,
): { model: string; effort?: string } {
  const trimmed = model.trim();
  if (providerId !== 'antigravity-cli' || !trimmed) return { model: trimmed };
  const match = /^(.*)-([a-z]+)$/i.exec(trimmed);
  if (match && match[1] && CLI_EFFORT_SUFFIXES.includes(match[2].toLowerCase())) {
    return { model: match[1], effort: match[2].toLowerCase() };
  }
  return { model: trimmed };
}

/**
 * Effort to send for this CLI turn. Honours an explicit thread choice, then an
 * effort embedded in the model slug, then the global default — but never sends
 * a level the selected model does not offer (which CLIs reject at launch).
 */
export function resolveCliReasoningEffort(
  providerId: ProviderId,
  model: string,
  explicitEffort: string | undefined,
  settings: {
    providers: ProviderSettingsMap;
    cliProviders: Record<CliToolKey, CliProviderSettings>;
    reasoningEffort?: string;
  },
  cliStatuses: CliStatus[],
): string | undefined {
  if (!isCliProvider(providerId)) return explicitEffort?.trim() || undefined;
  const toolKey = getCliToolKey(providerId);
  if (!toolKey) return explicitEffort?.trim() || undefined;
  const split = splitCliModelEffort(providerId, model);
  const explicit = explicitEffort?.trim();
  const fallback = settings.reasoningEffort?.trim();
  const status = cliStatuses.find((item) => item.provider === toolKey);
  const modelInfo = status?.models?.find((item) => item.id === split.model);
  const options = getEffortOptions(providerId, split.model, settings, cliStatuses);
  if (options.length > 0) {
    if (explicit) return options.includes(explicit) ? explicit : undefined;
    if (split.effort && options.includes(split.effort)) return split.effort;
    if (fallback) return options.includes(fallback) ? fallback : undefined;
    // Nothing chosen: apply the model's catalog default (e.g. Antigravity's
    // High tier) when the CLI advertises one.
    const modelDefault = modelInfo?.defaultEffort?.trim();
    if (modelDefault && options.includes(modelDefault)) return modelDefault;
    return undefined;
  }
  return explicit || split.effort || fallback || undefined;
}

/**
 * Models for a local CLI: the CLI's own default, whatever the installed
 * version reports (never a hardcoded catalog), and the user's custom entries.
 */
export function getCliModelOptions(
  providerId: ProviderId,
  settings: { cliProviders: Record<CliToolKey, CliProviderSettings> },
  cliStatuses: CliStatus[],
): ModelOption[] {
  const toolKey = getCliToolKey(providerId);
  if (!toolKey) return [];
  const status = cliStatuses.find((item) => item.provider === toolKey);
  const cfg = settings.cliProviders[toolKey];
  const options: ModelOption[] = [{ id: '', label: 'Default (CLI setting)' }];
  for (const model of status?.models ?? []) {
    if (options.some((option) => option.id === model.id)) continue;
    options.push({
      id: model.id,
      label: model.label?.trim() || model.id,
      effortLevels: model.effortLevels,
      defaultEffort: model.defaultEffort,
      contextWindow: model.contextWindow ?? undefined,
    });
  }
  for (const id of parseCustomList(cfg?.customModels)) {
    if (options.some((option) => option.id === id)) continue;
    options.push({ id, label: id });
  }
  return options;
}

/** Effort choices for the active provider/model; empty means unsupported. */
export function getEffortOptions(
  providerId: ProviderId,
  model: string,
  settings: { providers: ProviderSettingsMap; cliProviders: Record<CliToolKey, CliProviderSettings> },
  cliStatuses: CliStatus[],
): string[] {
  if (isCliProvider(providerId)) {
    const toolKey = getCliToolKey(providerId);
    if (!toolKey) return [];
    const cfg = settings.cliProviders[toolKey];
    const configured = parseCustomList(cfg?.effortValues);
    if (configured.length > 0) return configured;
    const status = cliStatuses.find((item) => item.provider === toolKey);
    if (!status) return [];
    const caps = status.capabilities;
    const split = splitCliModelEffort(providerId, model);
    const modelInfo =
      status.models?.find((item) => item.id === model) ??
      status.models?.find((item) => item.id === split.model);
    // A model catalog that advertises tiers is authoritative even when the
    // help text has no dedicated effort flag (e.g. Codex's config override).
    if (modelInfo?.effortLevels?.length) return modelInfo.effortLevels;
    // No per-model tiers: fall back to the effort values the CLI's own help
    // reports before giving up.
    if (caps?.rawHelpAvailable && !caps.effortFlag) return [];
    if (caps?.effortValues?.length) return caps.effortValues;
    const union: string[] = [];
    for (const item of status.models ?? []) {
      for (const level of item.effortLevels ?? []) {
        if (!union.includes(level)) union.push(level);
      }
    }
    return union;
  }
  const cfg = settings.providers[providerId as ApiProviderId];
  // API effort options come from (in order): a Settings override, the live
  // model catalog (OpenRouter `reasoning.supported_efforts`, DeepSeek
  // `effort.supported_levels`), or a declared list for the three native
  // providers whose request builders actually send an effort parameter.
  // Unknown OpenAI-compatible/custom endpoints stay catalog-only so they never
  // show an effort dropdown they cannot honor.
  const resolvedModel = model
    ? resolveCatalogModelId(
        normalizeDeepSeekModelId(model, cfg?.baseUrl ?? ''),
        cfg?.modelCatalog,
      )
    : '';
  const entry = resolvedModel ? cfg?.modelCatalog?.[resolvedModel] : undefined;
  let options: string[];
  if (cfg?.effortLevels?.length) options = [...cfg.effortLevels];
  else if (entry?.effortLevels?.length) options = [...entry.effortLevels];
  else {
    const declared = NATIVE_API_EFFORT_LEVELS[providerId as ApiProviderId];
    options = declared ? [...declared] : [];
  }
  // OpenRouter `reasoning.mandatory`: disable/none choices are invalid.
  if (entry?.reasoningMandatory) {
    options = options.filter((level) => {
      const normalized = level.trim().toLowerCase();
      return normalized !== 'none' && normalized !== 'off';
    });
  }
  return options;
}

/**
 * Reasoning effort sent to an API provider: explicit thread choice, then the
 * global default, then the catalog-declared default tier for the model.
 */
export function resolveApiReasoningEffort(
  providerId: ApiProviderId,
  model: string,
  explicitEffort: string | undefined,
  settings: { providers: ProviderSettingsMap; reasoningEffort?: string },
): string | undefined {
  const explicit = explicitEffort?.trim();
  if (explicit) return explicit;
  const globalDefault = settings.reasoningEffort?.trim();
  if (globalDefault) return globalDefault;
  const resolved = resolveApiModelId(providerId, model, settings);
  const entry = settings.providers[providerId]?.modelCatalog?.[resolved];
  const defaultEffort = entry?.defaultEffort?.trim();
  // Catalog default_enabled=false: stay off unless the user chose an effort
  // (or the model mandates reasoning, which cannot be disabled).
  if (entry?.reasoningDefaultEnabled === false && !entry.reasoningMandatory) return undefined;
  if (!defaultEffort || defaultEffort.toLowerCase() === 'none') return undefined;
  return defaultEffort;
}

/** Catalog metadata for the provider/model, using the same id resolution as requests. */
export function getApiCatalogEntry(
  providerId: ApiProviderId,
  model: string,
  settings: { providers: ProviderSettingsMap },
): ModelCatalogEntry | undefined {
  const cfg = settings.providers[providerId];
  if (!cfg) return undefined;
  const resolved = resolveApiModelId(providerId, model, settings);
  return cfg.modelCatalog?.[resolved];
}

/**
 * Declared effort tiers for the three native API providers whose request
 * builders actually send an effort parameter (Anthropic `output_config.effort`,
 * OpenAI `reasoning_effort`, Gemini `thinkingConfig.thinkingLevel`). Their
 * `/models` catalogs do not advertise tiers, so they are declared here.
 * OpenAI-compatible/custom endpoints stay catalog-only: no dropdown unless the
 * endpoint catalog or the user declares which tiers are valid.
 */
const NATIVE_API_EFFORT_LEVELS: Partial<Record<ApiProviderId, readonly string[]>> = {
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
  openai: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  gemini: ['minimal', 'low', 'medium', 'high', 'xhigh'],
};

/** Formats a catalog token count as a compact window size ("200k", "1M"). */
export function formatContextWindowSize(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : Number(millions.toFixed(2))}M`;
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000;
    return `${Number.isInteger(thousands) ? thousands : Math.round(thousands)}k`;
  }
  return String(Math.round(tokens));
}

function apiFamilyContextWindow(model: string): string | undefined {
  const clean = model.trim().toLowerCase().replace(/^.*\//, '');
  if (!clean) return undefined;
  if (clean.includes('claude')) return '200k';
  if (clean.includes('gemini')) return '1M';
  if (clean.includes('deepseek')) {
    return clean.includes('v4') || clean.includes('flash') ? '1M' : '128k';
  }
  if (/^(?:gpt-(?:4\.1|5)|o[3-9])/.test(clean)) return clean.startsWith('o') ? '200k' : '1M';
  if (clean.startsWith('qwen') || clean.includes('llama-3') || clean.includes('llama3')) {
    return '128k';
  }
  return undefined;
}

/**
 * Family-level fallback for local CLIs when neither the CLI catalog nor a
 * runtime report has told us the window yet. The panel labels these as
 * estimates so they are never mistaken for a measured limit.
 */
function cliFamilyContextWindow(providerId: ProviderId, model: string): string | undefined {
  const clean = model.trim().toLowerCase().replace(/^.*\//, '');
  if (providerId === 'claude-cli') {
    if (
      !clean ||
      clean.includes('claude') ||
      clean.includes('sonnet') ||
      clean.includes('opus') ||
      clean.includes('haiku')
    ) {
      return '200k';
    }
    return undefined;
  }
  if (providerId === 'antigravity-cli') {
    if (!clean || clean.includes('gemini')) return '1M';
    if (clean.includes('claude')) return '200k';
    return undefined;
  }
  if (providerId === 'codex-cli') {
    if (!clean || /^(?:gpt-|o[0-9])/.test(clean)) return '272k';
    return undefined;
  }
  return undefined;
}

export interface ResolvedContextWindow {
  value?: string;
  source: ContextWindowSource;
}

/**
 * Resolves the context window shown by the composer meter and explains where
 * the number came from. Priority: Settings override, CLI runtime report, CLI
 * model catalog, then a small model-family estimate.
 */
export function resolveContextWindow(
  providerId: ProviderId,
  model: string,
  settings: {
    providers: ProviderSettingsMap;
    cliProviders: Record<CliToolKey, CliProviderSettings>;
  },
  cliStatuses: CliStatus[] = [],
  runtimeContextWindows: Record<string, string> = {},
): ResolvedContextWindow {
  if (isCliProvider(providerId)) {
    const toolKey = getCliToolKey(providerId);
    if (!toolKey) return { source: 'none' };
    const configured = settings.cliProviders[toolKey]?.contextWindow?.trim();
    if (configured) return { value: configured, source: 'settings' };
    const runtime = runtimeContextWindows[`${providerId}::${model.trim()}`]?.trim();
    if (runtime) return { value: runtime, source: 'runtime' };
    const discovered = cliStatuses
      .find((item) => item.provider === toolKey)
      ?.models?.find((item) => item.id === model)?.contextWindow?.trim();
    if (discovered) return { value: discovered, source: 'catalog' };
    const fallback = cliFamilyContextWindow(providerId, model);
    if (fallback) return { value: fallback, source: 'family' };
    return { source: 'none' };
  }
  const cfg = settings.providers[providerId as ApiProviderId];
  const configured = cfg?.contextWindow?.trim();
  if (configured) return { value: configured, source: 'settings' };
  const catalogLength =
    cfg?.modelCatalog?.[model.trim()]?.contextLength ??
    cfg?.modelCatalog?.[resolveCatalogModelId(model.trim(), cfg?.modelCatalog)]?.contextLength;
  if (catalogLength && catalogLength > 0) {
    return { value: formatContextWindowSize(catalogLength), source: 'catalog' };
  }
  const family = apiFamilyContextWindow(model);
  if (family) return { value: family, source: 'family' };
  return { source: 'none' };
}

/** Context window shown by the composer meter. */
export function getContextWindow(
  providerId: ProviderId,
  model: string,
  settings: {
    providers: ProviderSettingsMap;
    cliProviders: Record<CliToolKey, CliProviderSettings>;
  },
  cliStatuses: CliStatus[] = [],
  runtimeContextWindows: Record<string, string> = {},
): string | undefined {
  return resolveContextWindow(providerId, model, settings, cliStatuses, runtimeContextWindows)
    .value;
}

/**
 * Whether this provider + API style can use server-side web search:
 * Anthropic's `web_search` server tool, OpenAI's Responses `web_search`, and
 * Gemini's Google Search grounding. Everything else uses the built-in tools.
 */
export function supportsNativeWebSearch(
  providerId: ProviderId,
  apiStyle?: OpenAIApiStyle,
): boolean {
  if (providerId === 'anthropic' || providerId === 'gemini') return true;
  if (providerId === 'openai') return apiStyle === 'responses';
  return false;
}

export function getPresetLabel(providerId: ProviderId, model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return 'Default model';
  if (isCliProvider(providerId)) {
    const toolKey = getCliToolKey(providerId);
    if (
      toolKey &&
      (trimmed === providerId || trimmed === toolKey || trimmed === `${toolKey}-cli`)
    ) {
      return 'Default model';
    }
  }
  return trimmed;
}

/** Human-readable label for a model, using discovered CLI labels when present. */
export function getModelLabel(
  providerId: ProviderId,
  model: string,
  settings: { providers: ProviderSettingsMap; cliProviders: Record<CliToolKey, CliProviderSettings> },
  cliStatuses: CliStatus[],
): string {
  if (isCliProvider(providerId)) {
    const split = splitCliModelEffort(providerId, model);
    const options = getCliModelOptions(providerId, settings, cliStatuses);
    const option =
      options.find((item) => item.id === model) ??
      options.find((item) => item.id === split.model);
    if (option) return option.label;
  } else {
    const cfg = settings.providers[providerId as ApiProviderId];
    const clean = resolveApiModelId(providerId as ApiProviderId, model, settings);
    if (clean) {
      const display = cfg?.modelCatalog?.[clean]?.displayName?.trim();
      return display || clean;
    }
  }
  return getPresetLabel(providerId, model);
}
