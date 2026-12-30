import { describe, expect, it } from 'vitest';
import { parseGeminiModelCatalog } from '../providers/gemini';
import { parseCompatibleModelCatalog } from '../providers/openai';
import {
  formatContextWindowSize,
  getApiConnectionPreset,
  getApiModelOptions,
  getEffortOptions,
  normalizeDeepSeekModelId,
  resolveApiModelId,
  resolveApiReasoningEffort,
  resolveCliReasoningEffort,
  resolveContextWindow,
  splitCliModelEffort,
} from '../providers/registry';
import {
  filterModelOptions,
  isExpiredModel,
  isFreeModel,
  isGroupCollapsed,
  matchesModelQuery,
  sortApiProviderIds,
} from '../lib/modelPicker';
import { describeContextUsage } from '../lib/slashCommands';
import type { ProviderSettings, ProviderSettingsMap } from '../types';

const emptyCli = {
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
};

function provider(overrides: Partial<ProviderSettings> = {}): ProviderSettings {
  return {
    apiKey: 'sk-test',
    baseUrl: 'https://openrouter.ai/api/v1',
    customModel: 'openrouter/free',
    preset: 'openrouter',
    ...overrides,
  };
}

function settingsWith(providers: ProviderSettingsMap) {
  return { providers, cliProviders: emptyCli } as unknown as Parameters<
    typeof resolveContextWindow
  >[2];
}

describe('model catalog parsing', () => {
  it('reads context_length, context_window and zero-price models from OpenAI-compatible payloads', () => {
    const catalog = parseCompatibleModelCatalog({
      data: [
        {
          id: 'deepseek/deepseek-chat',
          context_length: 163_840,
          pricing: { prompt: '0.0000002', completion: '0.0000006' },
        },
        {
          id: 'openrouter/free',
          context_length: 200_000,
          pricing: { prompt: '0', completion: '0' },
        },
        { id: 'groq/llama-3.3-70b', context_window: 131_072 },
        { id: 'acme/model:free' },
        { id: 'no-metadata' },
      ],
    });

    expect(catalog.ids).toEqual([
      'deepseek/deepseek-chat',
      'openrouter/free',
      'groq/llama-3.3-70b',
      'acme/model:free',
      'no-metadata',
    ]);
    expect(catalog.entries['deepseek/deepseek-chat']).toEqual({
      contextLength: 163_840,
      free: false,
      promptPricePerToken: 0.0000002,
      completionPricePerToken: 0.0000006,
    });
    expect(catalog.entries['openrouter/free']).toEqual({
      contextLength: 200_000,
      free: true,
      promptPricePerToken: 0,
      completionPricePerToken: 0,
    });
    expect(catalog.entries['groq/llama-3.3-70b']).toEqual({ contextLength: 131_072 });
    expect(catalog.entries['acme/model:free']).toEqual({
      free: true,
      promptPricePerToken: 0,
      completionPricePerToken: 0,
    });
    expect(catalog.entries['no-metadata']).toBeUndefined();
  });

  it('does not treat missing or null pricing as free', () => {
    const catalog = parseCompatibleModelCatalog({
      data: [{ id: 'paid', pricing: { prompt: null, completion: null } }],
    });
    expect(catalog.entries.paid).toBeUndefined();
  });

  it('reads reasoning effort tiers advertised by the catalog', () => {
    const catalog = parseCompatibleModelCatalog({
      data: [
        {
          id: 'anthropic/claude-opus-5.6',
          reasoning: {
            supported_efforts: ['max', 'high', 'low', 'high', ' ', 7],
            default_effort: 'high',
          },
        },
        { id: 'openai/gpt-6.2-cyber', reasoning: { mandatory: false } },
        { id: 'weird', reasoning: { supported_efforts: 'high', default_effort: 3 } },
        { id: 'only-default', reasoning: { default_effort: 'medium' } },
      ],
    });
    expect(catalog.entries['anthropic/claude-opus-5.6']).toEqual({
      effortLevels: ['max', 'high', 'low'],
      defaultEffort: 'high',
    });
    expect(catalog.entries['openai/gpt-6.2-cyber']).toBeUndefined();
    expect(catalog.entries.weird).toBeUndefined();
    expect(catalog.entries['only-default']).toEqual({ defaultEffort: 'medium' });
  });

  it('reads OpenRouter expiration_date, reasoning.mandatory and reasoning.default_enabled', () => {
    const catalog = parseCompatibleModelCatalog({
      data: [
        {
          id: 'google/gemini-3.5-flash',
          expiration_date: '2027-01-15T00:00:00Z',
          reasoning: {
            mandatory: true,
            default_enabled: true,
            supported_efforts: ['high', 'low', 'none'],
            default_effort: 'low',
          },
        },
        {
          id: 'anthropic/claude-sonnet-4.5',
          expiration_date: 'not-a-date',
          reasoning: { mandatory: false, default_enabled: false },
        },
        { id: 'acme/epoch', expiration_date: 1790000000 },
      ],
    });
    expect(catalog.entries['google/gemini-3.5-flash']).toEqual({
      effortLevels: ['high', 'low', 'none'],
      defaultEffort: 'low',
      reasoningMandatory: true,
      reasoningDefaultEnabled: true,
      expiresAt: Date.parse('2027-01-15T00:00:00Z'),
    });
    expect(catalog.entries['anthropic/claude-sonnet-4.5']).toEqual({
      reasoningDefaultEnabled: false,
    });
    expect(catalog.entries['acme/epoch']).toEqual({ expiresAt: 1790000000 * 1000 });
  });

  it('skips non-text output models (audio/image/video) from chat catalogs', () => {
    const catalog = parseCompatibleModelCatalog({
      data: [
        {
          id: 'google/lyria-4',
          architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
        },
        {
          id: 'google/gemini-omni',
          architecture: { input_modalities: ['text', 'audio'], output_modalities: ['text', 'audio'] },
        },
        { id: 'legacy-no-architecture' },
        { id: 'anthropic/claude-opus-5.6:batch' },
      ],
    });
    // text+audio (music/audio generation) and async :batch variants are not chat models.
    expect(catalog.ids).toEqual(['legacy-no-architecture']);
    expect(catalog.entries['google/lyria-4']).toBeUndefined();
    expect(catalog.entries['google/gemini-omni']).toBeUndefined();
  });

  it('defaults the Groq preset to the current GPT-OSS 120B model', () => {
    expect(getApiConnectionPreset('groq')?.model).toBe('openai/gpt-oss-120b');
  });

  it('reads inputTokenLimit from Gemini model lists', () => {
    const catalog = parseGeminiModelCatalog({
      models: [
        { name: 'models/gemini-2.5-pro', inputTokenLimit: 1_048_576 },
        { name: 'models/gemini-2.5-flash', inputTokenLimit: 1_048_576 },
        { name: 'models/no-limit' },
      ],
    });
    expect(catalog.ids).toEqual([
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'no-limit',
    ]);
    expect(catalog.entries['gemini-2.5-pro']).toEqual({ contextLength: 1_048_576 });
  });
});

describe('context window resolution uses the catalog', () => {
  it('prefers catalog context_length over a family name guess', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: '' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:or1': provider({
        models: ['deepseek/deepseek-chat', 'openrouter/free'],
        modelCatalog: {
          'deepseek/deepseek-chat': { contextLength: 163_840 },
          'openrouter/free': { contextLength: 200_000 },
        },
      }),
    };

    expect(
      resolveContextWindow(
        'openai-compatible:or1',
        'deepseek/deepseek-chat',
        settingsWith(providers),
      ),
    ).toEqual({ value: '164k', source: 'catalog' });

    expect(
      resolveContextWindow('openai-compatible:or1', 'openrouter/free', settingsWith(providers)),
    ).toEqual({ value: '200k', source: 'catalog' });

    // Without a catalog entry the family estimate still applies.
    expect(
      resolveContextWindow(
        'openai-compatible:or1',
        'deepseek/deepseek-r1',
        settingsWith(providers),
      ),
    ).toEqual({ value: '128k', source: 'family' });
  });

  it('lets an explicit Settings override win over the catalog', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: '' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:or1': provider({
        contextWindow: '100k',
        models: ['openrouter/free'],
        modelCatalog: { 'openrouter/free': { contextLength: 200_000 } },
      }),
    };
    expect(
      resolveContextWindow('openai-compatible:or1', 'openrouter/free', settingsWith(providers)),
    ).toEqual({ value: '100k', source: 'settings' });
  });

  it('formats token counts compactly', () => {
    expect(formatContextWindowSize(200_000)).toBe('200k');
    expect(formatContextWindowSize(1_048_576)).toBe('1.05M');
    expect(formatContextWindowSize(1_000_000)).toBe('1M');
    expect(formatContextWindowSize(163_840)).toBe('164k');
    expect(formatContextWindowSize(0)).toBe('');
  });
});

describe('model options carry catalog metadata', () => {
  it('exposes free and context window per model', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: '' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:or1': provider({
        models: ['openrouter/free', 'deepseek/deepseek-chat'],
        modelCatalog: {
          'openrouter/free': { contextLength: 200_000, free: true },
          'deepseek/deepseek-chat': { contextLength: 163_840, free: false },
        },
      }),
    };
    const options = getApiModelOptions('openai-compatible:or1', {
      providers,
    } as unknown as { providers: ProviderSettingsMap });
    const free = options.find((o) => o.id === 'openrouter/free');
    const paid = options.find((o) => o.id === 'deepseek/deepseek-chat');
    expect(free?.free).toBe(true);
    expect(free?.contextWindow).toBe('200k');
    expect(paid?.free).toBe(false);
    expect(paid?.contextWindow).toBe('164k');
  });

  it('passes advertised effort tiers and default onto model options', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: '' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:or1': provider({
        models: ['anthropic/claude-opus-5.6', 'openai/gpt-6.2-cyber'],
        modelCatalog: {
          'anthropic/claude-opus-5.6': {
            effortLevels: ['max', 'high', 'low'],
            defaultEffort: 'high',
          },
        },
      }),
    };
    const options = getApiModelOptions('openai-compatible:or1', {
      providers,
    } as unknown as { providers: ProviderSettingsMap });
    const tiered = options.find((o) => o.id === 'anthropic/claude-opus-5.6');
    const plain = options.find((o) => o.id === 'openai/gpt-6.2-cyber');
    expect(tiered?.effortLevels).toEqual(['max', 'high', 'low']);
    expect(tiered?.defaultEffort).toBe('high');
    expect(plain?.effortLevels).toBeUndefined();
    expect(plain?.defaultEffort).toBeUndefined();
  });
});

describe('OpenRouter reasoning metadata behavior', () => {
  const settingsFor = (cfg: Partial<ProviderSettings>) =>
    ({
      providers: {
        anthropic: provider({ apiKey: '' }),
        openai: provider({ apiKey: '' }),
        gemini: provider({ apiKey: '' }),
        'openai-compatible:or1': provider(cfg),
      },
      cliProviders: emptyCli,
    }) as unknown as Parameters<typeof getEffortOptions>[2];

  it('hides invalid none/off choices when reasoning is mandatory', () => {
    const settings = settingsFor({
      models: ['google/gemini-3.5-flash'],
      modelCatalog: {
        'google/gemini-3.5-flash': {
          effortLevels: ['high', 'low', 'none', 'off'],
          reasoningMandatory: true,
          defaultEffort: 'low',
        },
      },
    });
    expect(
      getEffortOptions('openai-compatible:or1', 'google/gemini-3.5-flash', settings, []),
    ).toEqual(['high', 'low']);
  });

  it('respects default_enabled=false unless the user explicitly picks an effort', () => {
    const settings = settingsFor({
      models: ['anthropic/claude-sonnet-4.5'],
      modelCatalog: {
        'anthropic/claude-sonnet-4.5': {
          effortLevels: ['high', 'low'],
          defaultEffort: 'high',
          reasoningDefaultEnabled: false,
        },
      },
    });
    expect(
      resolveApiReasoningEffort('openai-compatible:or1', 'anthropic/claude-sonnet-4.5', undefined, settings),
    ).toBeUndefined();
    expect(
      resolveApiReasoningEffort('openai-compatible:or1', 'anthropic/claude-sonnet-4.5', 'low', settings),
    ).toBe('low');
    // Mandatory reasoning stays on even if default_enabled was false.
    const mandatory = settingsFor({
      models: ['m'],
      modelCatalog: { m: { reasoningMandatory: true, reasoningDefaultEnabled: false, defaultEffort: 'low' } },
    });
    expect(resolveApiReasoningEffort('openai-compatible:or1', 'm', undefined, mandatory)).toBe('low');
  });

  it('exposes expiry and reasoning flags on model options and marks expired models', () => {
    const expired = Date.now() - 86_400_000;
    const future = Date.now() + 86_400_000;
    const settings = settingsFor({
      models: ['old/model', 'new/model'],
      modelCatalog: {
        'old/model': { expiresAt: expired, reasoningMandatory: true, reasoningDefaultEnabled: false },
        'new/model': { expiresAt: future },
      },
    });
    const options = getApiModelOptions(
      'openai-compatible:or1',
      settings as unknown as { providers: ProviderSettingsMap },
    );
    const oldModel = options.find((o) => o.id === 'old/model');
    const newModel = options.find((o) => o.id === 'new/model');
    expect(oldModel).toMatchObject({ expiresAt: expired, reasoningMandatory: true, reasoningDefaultEnabled: false });
    expect(isExpiredModel(oldModel ?? {})).toBe(true);
    expect(isExpiredModel(newModel ?? {})).toBe(false);
    expect(isExpiredModel({ expiresAt: 0 })).toBe(false);
  });
});

describe('effort level precedence', () => {
  const settingsFor = (
    cfg: Partial<ProviderSettings>,
    openaiCfg: Partial<ProviderSettings> = {},
  ) =>
    ({
      providers: {
        anthropic: provider({ apiKey: '' }),
        openai: provider({ apiKey: '', ...openaiCfg }),
        gemini: provider({ apiKey: '' }),
        'openai-compatible:or1': provider(cfg),
      },
      cliProviders: emptyCli,
    }) as unknown as Parameters<typeof getEffortOptions>[2];

  it('keeps declared effort tiers for native providers and catalog-only for compatible endpoints', () => {
    const settings = settingsFor({ models: ['acme/plain'] });
    // Unknown OpenAI-compatible/custom endpoints show no guessing dropdown.
    expect(getEffortOptions('openai-compatible:or1', 'acme/plain', settings, [])).toEqual([]);
    // Anthropic, OpenAI and Google are native providers whose request builders
    // send effort (output_config.effort / reasoning_effort / thinkingLevel).
    expect(getEffortOptions('anthropic', 'claude-opus-5.6', settings, [])).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(getEffortOptions('openai', 'gpt-6.1-sol', settings, [])).toEqual([
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(getEffortOptions('gemini', 'gemini-4-pro', settings, [])).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    // A Settings override is still honored, including for compatible endpoints.
    const custom = settingsFor({ models: ['acme/plain'], effortLevels: ['quick', 'deep'] });
    expect(getEffortOptions('openai-compatible:or1', 'acme/plain', custom, [])).toEqual([
      'quick',
      'deep',
    ]);
    const nativeOverride = {
      ...settings,
      providers: {
        ...settings.providers,
        anthropic: { ...settings.providers.anthropic, effortLevels: ['quick', 'deep'] },
      },
    } as unknown as Parameters<typeof getEffortOptions>[2];
    expect(getEffortOptions('anthropic', 'claude-opus-5.6', nativeOverride, [])).toEqual([
      'quick',
      'deep',
    ]);
  });

  it('prefers catalog tiers over family defaults for the selected model', () => {
    const settings = settingsFor({
      models: ['anthropic/claude-opus-5.6', 'acme/plain'],
      modelCatalog: {
        'anthropic/claude-opus-5.6': {
          effortLevels: ['max', 'high', 'low'],
          defaultEffort: 'high',
        },
      },
    });
    expect(
      getEffortOptions('openai-compatible:or1', 'anthropic/claude-opus-5.6', settings, []),
    ).toEqual(['max', 'high', 'low']);
    // A model the catalog does not describe gets no guessing dropdown.
    expect(getEffortOptions('openai-compatible:or1', 'acme/plain', settings, [])).toEqual([]);
  });

  it('applies catalog tiers to native providers too', () => {
    const settings = settingsFor({}, {
      models: ['gpt-x'],
      modelCatalog: { 'gpt-x': { effortLevels: ['low', 'high'] } },
    });
    expect(getEffortOptions('openai', 'gpt-x', settings, [])).toEqual(['low', 'high']);
  });

  it('applies the catalog default effort when nothing is chosen', () => {
    const settings = settingsFor({
      models: ['anthropic/claude-opus-5.6'],
      modelCatalog: {
        'anthropic/claude-opus-5.6': {
          effortLevels: ['low', 'high', 'max'],
          defaultEffort: 'high',
        },
      },
    });
    expect(
      resolveApiReasoningEffort(
        'openai-compatible:or1',
        'anthropic/claude-opus-5.6',
        undefined,
        settings,
      ),
    ).toBe('high');
    // Explicit thread choice wins; unsupported explicit value is still passed as chosen.
    expect(
      resolveApiReasoningEffort('openai-compatible:or1', 'anthropic/claude-opus-5.6', 'low', settings),
    ).toBe('low');
    // Global default wins over the catalog default.
    expect(
      resolveApiReasoningEffort('openai-compatible:or1', 'anthropic/claude-opus-5.6', undefined, {
        ...settings,
        reasoningEffort: 'max',
      }),
    ).toBe('max');
  });

  it('lets the Settings override win over catalog tiers', () => {
    const settings = settingsFor({
      models: ['anthropic/claude-opus-5.6'],
      effortLevels: ['high', 'xhigh'],
      modelCatalog: {
        'anthropic/claude-opus-5.6': {
          effortLevels: ['max', 'high', 'low'],
          defaultEffort: 'high',
        },
      },
    });
    expect(
      getEffortOptions('openai-compatible:or1', 'anthropic/claude-opus-5.6', settings, []),
    ).toEqual(['high', 'xhigh']);
  });
});

describe('model picker filters', () => {
  const options = [
    { id: 'openrouter/free', label: 'openrouter/free', free: true, contextLength: 200_000 },
    { id: 'deepseek/deepseek-chat', label: 'deepseek/deepseek-chat', free: false },
    { id: 'acme/model:free', label: 'acme/model:free' },
    { id: 'gpt-4o', label: 'gpt-4o' },
  ];

  it('treats :free ids as free even without catalog pricing', () => {
    expect(isFreeModel(options[2])).toBe(true);
    expect(isFreeModel(options[1])).toBe(false);
  });

  it('searching "free" narrows to free models', () => {
    const result = filterModelOptions(options, 'free', false);
    expect(result.map((o) => o.id)).toEqual(['openrouter/free', 'acme/model:free']);
  });

  it('the free-only toggle hides paid models', () => {
    const result = filterModelOptions(options, '', true);
    expect(result.map((o) => o.id)).toEqual(['openrouter/free', 'acme/model:free']);
  });

  it('matches by id substring and ignores case', () => {
    expect(filterModelOptions(options, 'DEEPSEEK', false).map((o) => o.id)).toEqual([
      'deepseek/deepseek-chat',
    ]);
    expect(matchesModelQuery(options[3], '  gpt ')).toBe(true);
    expect(matchesModelQuery(options[3], 'claude')).toBe(false);
  });

  it('sorts configured API providers first and keeps the rest in order', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: 'sk-live' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:or1': provider({ apiKey: 'sk-or' }),
    };
    expect(
      sortApiProviderIds(['anthropic', 'openai', 'gemini', 'openai-compatible:or1'], providers),
    ).toEqual(['openai', 'openai-compatible:or1', 'anthropic', 'gemini']);
  });

  it('groups start collapsed unless they hold the selection', () => {
    expect(isGroupCollapsed({}, 'api:openai', false)).toBe(true);
    expect(isGroupCollapsed({}, 'api:openai', true)).toBe(false);
    expect(isGroupCollapsed({ 'api:openai': false }, 'api:openai', false)).toBe(false);
    expect(isGroupCollapsed({ 'api:openai': true }, 'api:openai', true)).toBe(true);
  });
});

describe('context usage label', () => {
  it('marks reported prompt tokens as a lower bound', () => {
    const reported = describeContextUsage(1_938, '200k', true);
    expect(reported.label).toBe('1.9k / 200.0k tokens (1%)');

    const estimated = describeContextUsage(1_938, '200k', false);
    expect(estimated.label).toBe('≈1.9k / 200.0k tokens (1%)');
  });
});

describe('DeepSeek-style model catalogs and model name aliases', () => {
  const deepseekCatalog = {
    'deepseek-flash': {
      displayName: 'DeepSeek-V4.1-Flash',
      contextLength: 1_048_576,
      effortLevels: ['low', 'high', 'max'],
      defaultEffort: 'high',
    },
    'deepseek-v4-pro': {
      displayName: 'DeepSeek-V4-Pro',
      contextLength: 1_048_576,
      effortLevels: ['low', 'high', 'max'],
      defaultEffort: 'high',
    },
  };

  it('reads display name, context window and effort tiers from DeepSeek /models', () => {
    const catalog = parseCompatibleModelCatalog({
      data: [
        {
          id: 'deepseek-flash',
          name: 'DeepSeek-V4.1-Flash',
          context_window: 1_048_576,
          effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
        },
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek-V4-Pro',
          context_window: 1_048_576,
          effort: { supported_levels: ['low', 'high', 'max'] },
        },
      ],
    });
    expect(catalog.ids).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(catalog.entries['deepseek-flash']).toMatchObject({
      displayName: 'DeepSeek-V4.1-Flash',
      contextLength: 1_048_576,
      effortLevels: ['low', 'high', 'max'],
      defaultEffort: 'high',
    });
    expect(catalog.entries['deepseek-v4-pro']?.defaultEffort).toBeUndefined();
  });

  it('labels models with their catalog display name and resolves typed aliases', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: '' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:deepseek': provider({
        preset: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        customModel: 'deepseek-flash',
        models: ['deepseek-flash', 'deepseek-v4-pro'],
        customModels: ['DeepSeek V4.1 Flash', 'deepseek-v4.1-flash'],
        modelCatalog: deepseekCatalog,
      }),
    };
    const options = getApiModelOptions('openai-compatible:deepseek', { providers });
    expect(options.map((o) => o.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(options[0]).toMatchObject({
      label: 'DeepSeek-V4.1-Flash',
      contextWindow: '1.05M',
      effortLevels: ['low', 'high', 'max'],
      defaultEffort: 'high',
    });
    expect(
      resolveApiModelId('openai-compatible:deepseek', 'DeepSeek V4.1 Flash', { providers }),
    ).toBe('deepseek-flash');
    expect(
      resolveApiModelId('openai-compatible:deepseek', 'deepseek-v4.1-flash', { providers }),
    ).toBe('deepseek-flash');
    expect(
      resolveApiModelId('openai-compatible:deepseek', 'DeepSeek-V4.1-Flash-1214', { providers }),
    ).toBe('deepseek-flash');
    expect(
      resolveApiModelId('openai-compatible:deepseek', 'some-unknown-model', { providers }),
    ).toBe('some-unknown-model');
  });

  it('normalizes DeepSeek aliases only for the official api.deepseek.com endpoint', () => {
    expect(normalizeDeepSeekModelId('deepseek-chat', 'https://api.deepseek.com/v1')).toBe(
      'deepseek-flash',
    );
    expect(normalizeDeepSeekModelId('deepseek-v4.1-flash', 'https://api.deepseek.com')).toBe(
      'deepseek-flash',
    );
    expect(normalizeDeepSeekModelId('deepseek-v4-flash', 'https://api.deepseek.com/v1')).toBe(
      'deepseek-flash',
    );
    expect(normalizeDeepSeekModelId('deepseek-v4', 'https://api.deepseek.com/v1')).toBe(
      'deepseek-v4-pro',
    );
    expect(normalizeDeepSeekModelId('deepseek-v4.1-pro', 'https://api.deepseek.com/v1')).toBe(
      'deepseek-v4-pro',
    );
    // Other hosts keep their own ids (OpenRouter uses vendor-prefixed model ids).
    expect(
      normalizeDeepSeekModelId('deepseek-v4.1-flash', 'https://openrouter.ai/api/v1'),
    ).toBe('deepseek-v4.1-flash');
    expect(normalizeDeepSeekModelId('deepseek-chat', '')).toBe('deepseek-chat');
  });

  it('resolves DeepSeek aliases through resolveApiModelId for the official endpoint', () => {
    const providers: ProviderSettingsMap = {
      anthropic: provider({ apiKey: '' }),
      openai: provider({ apiKey: '' }),
      gemini: provider({ apiKey: '' }),
      'openai-compatible:deepseek': provider({
        preset: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        customModel: 'deepseek-chat',
        modelCatalog: deepseekCatalog,
      }),
    };
    expect(resolveApiModelId('openai-compatible:deepseek', 'deepseek-chat', { providers })).toBe(
      'deepseek-flash',
    );
    expect(
      resolveApiModelId('openai-compatible:deepseek', 'deepseek-v4.1-flash', { providers }),
    ).toBe('deepseek-flash');
    expect(resolveApiModelId('openai-compatible:deepseek', 'deepseek-v4', { providers })).toBe(
      'deepseek-v4-pro',
    );
  });

  it('uses catalog effort tiers for DeepSeek models', () => {
    const settings = {
      providers: {
        anthropic: provider({ apiKey: '' }),
        openai: provider({ apiKey: '' }),
        gemini: provider({ apiKey: '' }),
        'openai-compatible:deepseek': provider({
          preset: 'deepseek',
          customModel: 'deepseek-flash',
          models: ['deepseek-flash'],
          modelCatalog: deepseekCatalog,
        }),
      },
      cliProviders: emptyCli,
    } as unknown as Parameters<typeof getEffortOptions>[2];
    expect(
      getEffortOptions('openai-compatible:deepseek', 'deepseek-flash', settings, []),
    ).toEqual(['low', 'high', 'max']);
  });
});

describe('CLI model/effort normalization', () => {
  const cliStatus = (overrides: Record<string, unknown>) =>
    ({
      provider: 'antigravity',
      installed: true,
      checkedAt: 1,
      auth: 'signed_in',
      models: [],
      capabilities: {
        modelFlag: '--model',
        effortFlag: '--effort',
        effortValues: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        supportsStreamJson: true,
        supportsModelListing: true,
        rawHelpAvailable: true,
      },
      ...overrides,
    }) as never;

  const settingsWithCli = (reasoningEffort?: string) =>
    ({
      providers: {
        anthropic: provider({ apiKey: '' }),
        openai: provider({ apiKey: '' }),
        gemini: provider({ apiKey: '' }),
      },
      cliProviders: emptyCli,
      reasoningEffort,
    }) as unknown as Parameters<typeof getEffortOptions>[2];

  it('splits only Antigravity effort-suffixed slugs into base model + effort', () => {
    expect(splitCliModelEffort('antigravity-cli', 'gemini-4-neon-high')).toEqual({
      model: 'gemini-4-neon',
      effort: 'high',
    });
    expect(splitCliModelEffort('antigravity-cli', 'gemini-pro-orchestrator')).toEqual({
      model: 'gemini-pro-orchestrator',
    });
    expect(splitCliModelEffort('codex-cli', 'gpt-5.1-codex-max')).toEqual({
      model: 'gpt-5.1-codex-max',
    });
  });

  it('exposes catalog effort tiers even when the help text has no effort flag', () => {
    const statuses = [
      cliStatus({
        provider: 'codex',
        models: [
          {
            id: 'gpt-6.1-sol',
            label: 'GPT-6.1 Sol',
            effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
            defaultEffort: 'low',
          },
        ],
        capabilities: {
          modelFlag: '--model',
          effortFlag: '-c model_reasoning_effort={value}',
          effortValues: [],
          supportsStreamJson: true,
          supportsModelListing: true,
          rawHelpAvailable: true,
        },
      }),
      cliStatus({
        provider: 'antigravity',
        models: [
          {
            id: 'gemini-4-neon',
            label: 'Gemini 4 Neon',
            effortLevels: ['low', 'medium', 'high', 'xhigh'],
          },
          { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Neon)', effortLevels: [] },
        ],
      }),
    ];
    expect(getEffortOptions('codex-cli', 'gpt-6.1-sol', settingsWithCli(), statuses)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    // Legacy threads may still store a suffixed Antigravity slug.
    expect(getEffortOptions('antigravity-cli', 'gemini-4-neon-high', settingsWithCli(), statuses)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
  });

  it('falls back to capabilities effort values and applies the model default', () => {
    const statuses = [
      cliStatus({
        models: [
          {
            id: 'gemini-4-neon',
            effortLevels: ['low', 'medium', 'high', 'xhigh'],
            defaultEffort: 'high',
          },
          { id: 'gemini-pro-orchestrator', effortLevels: [] },
        ],
      }),
    ];
    // No effort chosen -> the model's catalog default (High) is applied.
    expect(
      resolveCliReasoningEffort(
        'antigravity-cli',
        'gemini-4-neon',
        undefined,
        settingsWithCli(),
        statuses,
      ),
    ).toBe('high');
    // A global default in the list wins over the model default.
    expect(
      resolveCliReasoningEffort(
        'antigravity-cli',
        'gemini-4-neon',
        undefined,
        settingsWithCli('low'),
        statuses,
      ),
    ).toBe('low');
    // Explicit supported choice is kept; an unsupported explicit choice is dropped.
    expect(
      resolveCliReasoningEffort(
        'antigravity-cli',
        'gemini-4-neon',
        'medium',
        settingsWithCli(),
        statuses,
      ),
    ).toBe('medium');
    expect(
      resolveCliReasoningEffort(
        'antigravity-cli',
        'gemini-4-neon',
        'max',
        settingsWithCli(),
        statuses,
      ),
    ).toBeUndefined();
    // A model without per-model tiers falls back to capabilities.effortValues.
    expect(
      getEffortOptions('antigravity-cli', 'gemini-pro-orchestrator', settingsWithCli(), statuses),
    ).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  });
});
