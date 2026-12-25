import type {
  ApiProviderId,
  CliProviderSettings,
  CliToolKey,
  ModelPreset,
  ProviderId,
  ProviderSettings,
} from '../types';
import { anthropicProvider } from './anthropic';
import { antigravityCliProvider } from './antigravityCli';
import { claudeCliProvider } from './claudeCli';
import { codexCliProvider } from './codexCli';
import { geminiProvider } from './gemini';
import { customOpenAiProvider, openaiProvider } from './openai';
import type { AgentProvider } from './types';

export const PROVIDER_REGISTRY: Record<ProviderId, AgentProvider> = {
  'claude-cli': claudeCliProvider,
  'codex-cli': codexCliProvider,
  'antigravity-cli': antigravityCliProvider,
  anthropic: anthropicProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  custom: customOpenAiProvider,
};

export const CLI_TOOL_KEYS: CliToolKey[] = ['claude', 'codex', 'antigravity'];

export const CLI_PROVIDER_ORDER: ProviderId[] = [
  'claude-cli',
  'codex-cli',
  'antigravity-cli',
];

export const API_PROVIDER_ORDER: ApiProviderId[] = [
  'anthropic',
  'openai',
  'gemini',
  'custom',
];

export const DEFAULT_CLI_SETTINGS: Record<CliToolKey, CliProviderSettings> = {
  claude: {
    binaryPath: '',
    customArgs: '',
  },
  codex: {
    binaryPath: '',
    customArgs: '',
  },
  antigravity: {
    binaryPath: '',
    customArgs: '',
  },
};

export const DEFAULT_PROVIDER_SETTINGS: Record<ApiProviderId, ProviderSettings> = {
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
  },
};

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
    supportsThinking: false,
    isCli: true,
  },

  // Direct API / Local Ollama (Optional)
  {
    id: 'claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5 (API)',
    providerId: 'anthropic',
    supportsThinking: true,
    contextWindow: '200k',
  },
  {
    id: 'claude-opus-4-1',
    label: 'Claude Opus 4.1 (API)',
    providerId: 'anthropic',
    supportsThinking: true,
    contextWindow: '200k',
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
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro (API)',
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
  {
    id: 'qwen2.5-coder:7b',
    label: 'Ollama · qwen2.5-coder:7b',
    providerId: 'custom',
    defaultApiStyle: 'chat_completions',
  },
  {
    id: 'deepseek-r1:8b',
    label: 'Ollama · deepseek-r1:8b',
    providerId: 'custom',
    supportsThinking: true,
    defaultApiStyle: 'chat_completions',
  },
];

export function isCliProvider(providerId: ProviderId): boolean {
  return (
    providerId === 'claude-cli' ||
    providerId === 'codex-cli' ||
    providerId === 'antigravity-cli'
  );
}

export function getCliToolKey(providerId: ProviderId): CliToolKey | null {
  if (providerId === 'claude-cli') return 'claude';
  if (providerId === 'codex-cli') return 'codex';
  if (providerId === 'antigravity-cli') return 'antigravity';
  return null;
}

export function getProvider(providerId: ProviderId): AgentProvider {
  return PROVIDER_REGISTRY[providerId];
}

export function getPresetLabel(providerId: ProviderId, model: string): string {
  const match = MODEL_PRESETS.find(
    (p) => p.providerId === providerId && p.id === model,
  );
  return match ? match.label : model;
}
