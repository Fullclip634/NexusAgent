import type {
  ApiProviderId,
  CliProviderSettings,
  CliProviderId,
  CliToolKey,
  ModelPreset,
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
import { geminiProvider } from './gemini';
import { opencodeCliProvider } from './opencodeCli';
import { createOpenAICompatibleProvider, customOpenAiProvider, openaiProvider } from './openai';
import type { AgentProvider } from './types';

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
};

export const CLI_TOOL_BY_PROVIDER: Record<CliProviderId, CliToolKey> = {
  'claude-cli': 'claude',
  'codex-cli': 'codex',
  'antigravity-cli': 'antigravity',
  'opencode-cli': 'opencode',
  'copilot-cli': 'copilot',
  'codebuddy-cli': 'codebuddy',
  'cline-cli': 'cline',
};

const CLI_PROVIDERS: Record<string, AgentProvider> = {
  'claude-cli': claudeCliProvider,
  'codex-cli': codexCliProvider,
  'antigravity-cli': antigravityCliProvider,
  'opencode-cli': opencodeCliProvider,
  'copilot-cli': copilotCliProvider,
  'codebuddy-cli': codebuddyCliProvider,
  'cline-cli': clineCliProvider,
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
];

export const CLI_PROVIDER_ORDER: ProviderId[] = [
  'claude-cli',
  'codex-cli',
  'antigravity-cli',
  'opencode-cli',
  'copilot-cli',
  'codebuddy-cli',
  'cline-cli',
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
    model: 'deepseek-chat',
    apiStyle: 'chat_completions',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-chat',
    apiStyle: 'chat_completions',
    requiresKey: true,
    keyPlaceholder: 'sk-or-...',
  },
  {
    key: 'groq',
    label: 'Groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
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
    customModel: 'deepseek-chat',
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

export const MODEL_PRESETS: ModelPreset[] = [
  // Subscription CLI Adapters
  {
    id: 'claude-cli',
    label: 'Claude (Subscription CLI)',
    providerId: 'claude-cli',
    supportsThinking: true,
    isCli: true,
  },
  {
    id: 'codex-cli',
    label: 'Codex (Subscription CLI)',
    providerId: 'codex-cli',
    supportsThinking: true,
    isCli: true,
  },
  {
    id: 'antigravity-cli',
    label: 'Antigravity (Subscription CLI)',
    providerId: 'antigravity-cli',
    supportsThinking: true,
    isCli: true,
  },
  {
    id: 'opencode-cli',
    label: 'OpenCode (Subscription CLI)',
    providerId: 'opencode-cli',
    supportsThinking: true,
    isCli: true,
  },
  {
    id: 'copilot-cli',
    label: 'GitHub Copilot (Subscription CLI)',
    providerId: 'copilot-cli',
    supportsThinking: true,
    isCli: true,
  },
  {
    id: 'codebuddy-cli',
    label: 'CodeBuddy / WorkBuddy (Subscription CLI)',
    providerId: 'codebuddy-cli',
    supportsThinking: true,
    isCli: true,
  },
  {
    id: 'cline-cli',
    label: 'Cline (Subscription CLI)',
    providerId: 'cline-cli',
    supportsThinking: true,
    isCli: true,
  },

  // Direct API
  {
    id: 'claude-sonnet-4-6',
    label: 'Claude Sonnet 4.6 (API)',
    providerId: 'anthropic',
    supportsThinking: true,
    contextWindow: '200k',
  },
  {
    id: 'claude-opus-4-6',
    label: 'Claude Opus 4.6 (API)',
    providerId: 'anthropic',
    supportsThinking: true,
    contextWindow: '200k',
  },
  {
    id: 'claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5 (API)',
    providerId: 'anthropic',
    supportsThinking: true,
    contextWindow: '200k',
  },
  {
    id: 'gpt-5.4',
    label: 'GPT-5.4 (Responses API)',
    providerId: 'openai',
    supportsThinking: true,
    contextWindow: '1M',
    defaultApiStyle: 'responses',
  },
  {
    id: 'gpt-4.1',
    label: 'GPT-4.1 (API)',
    providerId: 'openai',
    contextWindow: '1M',
    defaultApiStyle: 'chat_completions',
  },
  {
    id: 'o4-mini',
    label: 'o4-mini (Responses API)',
    providerId: 'openai',
    supportsThinking: true,
    contextWindow: '200k',
    defaultApiStyle: 'responses',
  },
  {
    id: 'gemini-3-pro-preview',
    label: 'Gemini 3 Pro (Preview)',
    providerId: 'gemini',
    supportsThinking: true,
    contextWindow: '1M',
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash (API)',
    providerId: 'gemini',
    supportsThinking: true,
    contextWindow: '1M',
  },

  // Default DeepSeek connection (OpenAI-compatible)
  {
    id: 'deepseek-chat',
    label: 'DeepSeek V3 · deepseek-chat',
    providerId: DEFAULT_DEEPSEEK_CONNECTION_ID,
    contextWindow: '128k',
    defaultApiStyle: 'chat_completions',
  },
  {
    id: 'deepseek-reasoner',
    label: 'DeepSeek R1 · deepseek-reasoner',
    providerId: DEFAULT_DEEPSEEK_CONNECTION_ID,
    supportsThinking: true,
    contextWindow: '128k',
    defaultApiStyle: 'chat_completions',
  },
];

export function getPresetLabel(providerId: ProviderId, model: string): string {
  const match = MODEL_PRESETS.find(
    (p) => p.providerId === providerId && p.id === model,
  );
  return match ? match.label : model;
}
