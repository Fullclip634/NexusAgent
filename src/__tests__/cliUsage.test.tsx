import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UsagePanel } from '../components/UsagePanel';
import {
  clampPercent,
  contextWindowSourceLabel,
  formatRelativeTime,
  formatResetTime,
  mergeRateLimitWindows,
  rateLimitLabel,
  rateLimitLabelFromMinutes,
  summarizeThreadUsage,
} from '../lib/cliUsage';
import {
  createClaudeStreamState,
  handleClaudeJsonLine,
  parseClaudeRateLimits,
} from '../providers/claudeCli';
import { handleCodexStreamLine, parseCodexRateLimits } from '../providers/codexCli';
import {
  createAntigravityStreamState,
  findAgyContextWindow,
  handleAntigravityStreamLine,
} from '../providers/antigravityCli';
import { resolveContextWindow } from '../providers/registry';
import type { ChatMessage, CliStatus } from '../types';
import type { StreamChunk } from '../providers/types';

function settingsWith(overrides: {
  cli?: Record<string, { contextWindow?: string }>;
  api?: Record<string, { contextWindow?: string }>;
}) {
  return {
    providers: overrides.api ?? {},
    cliProviders: overrides.cli ?? {},
  } as unknown as Parameters<typeof resolveContextWindow>[2];
}

function cliStatus(provider: CliStatus['provider'], models: CliStatus['models']): CliStatus {
  return {
    provider,
    binaryName: provider,
    resolvedPath: `/usr/bin/${provider}`,
    installed: true,
    version: '1.0.0',
    loginCommand: `${provider} login`,
    authHint: '',
    auth: 'signed_in',
    models,
    capabilities: {
      modelFlag: null,
      effortFlag: null,
      effortValues: [],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
  };
}

describe('CLI rate-limit parsing', () => {
  it('reads Claude unified windows and top-level rate_limit_info', () => {
    const windows = parseClaudeRateLimits({
      unifiedWindows: [
        { window: 'five_hour', utilization: 0.42, resets_at: 1_800_000_000 },
        { window: 'seven_day', utilization: 0.85, resets_at: 1_800_500_000 },
      ],
      rateLimitType: 'seven_day_opus',
      utilization: 0.2,
    });
    expect(windows.map((w) => w.label)).toEqual([
      '5-hour limit',
      'Weekly limit',
      'Weekly limit (Opus)',
    ]);
    expect(windows[0].usedPercent).toBe(42);
    expect(windows[0].resetsAt).toBe(1_800_000_000);
    expect(windows[1].usedPercent).toBe(85);
  });

  it('treats Claude utilization above 2 as an already-percent value and dedupes ids', () => {
    const windows = parseClaudeRateLimits({
      unifiedWindows: {
        five_hour: { utilization: 73 },
        primary: { utilization: 0.5 },
      },
      rate_limit_type: 'primary',
      utilization: 0.5,
    });
    expect(windows).toHaveLength(2);
    expect(windows[0]).toMatchObject({ id: 'five_hour', usedPercent: 73 });
    expect(windows[1]).toMatchObject({ id: 'primary', usedPercent: 50 });
  });

  it('reads Codex primary/secondary windows in camelCase and snake_case', () => {
    const camel = parseCodexRateLimits({
      rateLimits: {
        limitName: 'Codex',
        planType: 'plus',
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 60, windowDurationMins: 10_080, resetsAt: 1_800_600_000 },
      },
    });
    expect(camel).toHaveLength(2);
    expect(camel[0]).toMatchObject({
      id: 'primary',
      label: 'Codex · 5-hour limit',
      usedPercent: 25,
      windowMinutes: 300,
    });
    expect(camel[1].label).toBe('Codex · Weekly limit');

    const snake = parseCodexRateLimits({
      primary_limit: { used_percent: 10, window_minutes: 1440, resets_at: 1_800_000_000 },
    });
    expect(snake).toEqual([
      expect.objectContaining({ id: 'primary', label: 'Daily limit', usedPercent: 10 }),
    ]);
  });

  it('emits live rate-limit chunks from Claude stream events', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'rate_limit_event',
        rate_limit_info: {
          rateLimitType: 'five_hour',
          utilization: 0.12,
          resetsAt: 1_800_000_000,
        },
      }),
      state,
      (chunk) => chunks.push(chunk),
      () => undefined,
    );
    expect(chunks).toContainEqual({
      type: 'rate_limit',
      rateLimits: [
        {
          id: 'five_hour',
          label: '5-hour limit',
          usedPercent: 12,
          resetsAt: 1_800_000_000,
        },
      ],
    });
  });
});

describe('CLI token usage parsing', () => {
  it('reports Claude context tokens as input plus cache read/write', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 100,
              output_tokens: 0,
              cache_read_input_tokens: 50,
              cache_creation_input_tokens: 25,
            },
          },
        },
      }),
      state,
      (chunk) => chunks.push(chunk),
      () => undefined,
    );
    expect(chunks.find((c) => c.type === 'usage')?.usage).toEqual({
      inputTokens: 100,
      outputTokens: 0,
      cachedTokens: 75,
      contextTokens: 175,
      totalTokens: 100,
    });
  });

  it('reports Codex turn.completed usage as context tokens', () => {
    const state = { sawText: false } as Parameters<typeof handleCodexStreamLine>[1];
    const chunks: StreamChunk[] = [];
    handleCodexStreamLine(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 50, output_tokens: 10, cached_input_tokens: 20 },
      }),
      state,
      (chunk) => chunks.push(chunk),
    );
    expect(chunks.find((c) => c.type === 'usage')?.usage).toEqual({
      inputTokens: 50,
      outputTokens: 10,
      cachedTokens: 20,
      contextTokens: 50,
      totalTokens: 60,
    });
  });

  it('reports Antigravity usage and finds nested context windows', () => {
    const state = createAntigravityStreamState();
    const chunks: StreamChunk[] = [];
    handleAntigravityStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          text_delta: 'hi',
          usage: {
            input_tokens: 10,
            output_tokens: 4,
            cache_read_tokens: 3,
            cache_write_tokens: 2,
            total_tokens: 19,
          },
        },
      }),
      state,
      (chunk) => chunks.push(chunk),
    );
    expect(chunks.find((c) => c.type === 'usage')?.usage).toEqual({
      inputTokens: 10,
      outputTokens: 4,
      cachedTokens: 5,
      contextTokens: 15,
      totalTokens: 19,
    });
    expect(
      findAgyContextWindow({ result: { modelConfig: { context_window: 1_000_000, model: 'gemini' } } }),
    ).toEqual({ size: 1_000_000, model: 'gemini' });
  });
});

describe('usage helpers', () => {
  it('merges live windows without erasing known reset times', () => {
    const merged = mergeRateLimitWindows(
      [
        {
          id: 'five_hour',
          label: '5-hour limit',
          usedPercent: 20,
          resetsAt: 1_800_000_000,
        },
      ],
      [{ id: 'five_hour', label: '5-hour limit', usedPercent: 35, resetsAt: undefined }],
    );
    expect(merged).toEqual([
      {
        id: 'five_hour',
        label: '5-hour limit',
        usedPercent: 35,
        resetsAt: 1_800_000_000,
      },
    ]);
  });

  it('sums thread token usage and ignores empty records', () => {
    const messages = [
      { role: 'assistant', tokenUsage: { inputTokens: 100, outputTokens: 20, cachedTokens: 10 } },
      { role: 'assistant', tokenUsage: { inputTokens: 50, outputTokens: 5, totalTokens: 55 } },
      { role: 'assistant', tokenUsage: { inputTokens: 0, outputTokens: 0 } },
      { role: 'user' },
    ] as unknown as ChatMessage[];
    expect(summarizeThreadUsage(messages)).toEqual({
      inputTokens: 150,
      outputTokens: 25,
      cachedTokens: 10,
      totalTokens: 175,
      hasUsage: true,
    });
    expect(summarizeThreadUsage([]).hasUsage).toBe(false);
  });

  it('formats labels, percentages, reset times and relative times', () => {
    expect(rateLimitLabel('five_hour')).toBe('5-hour limit');
    expect(rateLimitLabel('seven_day_sonnet')).toBe('Weekly limit (Sonnet)');
    expect(rateLimitLabel('custom_window')).toBe('Custom Window');
    expect(rateLimitLabelFromMinutes(300)).toBe('5-hour limit');
    expect(rateLimitLabelFromMinutes(10_080)).toBe('Weekly limit');
    expect(rateLimitLabelFromMinutes(90)).toBe('1.5-hour limit');
    expect(clampPercent(150)).toBe(100);
    expect(clampPercent(Number.NaN)).toBe(0);

    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(formatResetTime(now / 1000 + 7200, undefined, now)).toBe('resets in 2h');
    expect(formatResetTime(now / 1000 - 5, undefined, now)).toBe('reset passed');
    expect(formatResetTime(undefined, 'soon', now)).toBe('soon');
    expect(formatRelativeTime(now - 90_000, now)).toBe('1 min ago');
    expect(formatRelativeTime(0, now)).toBe('never');
    expect(contextWindowSourceLabel('runtime', 'Codex CLI')).toBe(
      'Reported by Codex CLI',
    );
  });
});

describe('context window resolution for CLIs', () => {
  it('prefers Settings, then runtime, then catalog, then family estimate', () => {
    const runtime = { 'claude-cli::claude-sonnet-4-5': '240000' };
    const catalog = [
      cliStatus('claude', [
        { id: 'claude-sonnet-4-5', contextWindow: '250000' },
      ]),
    ];

    expect(
      resolveContextWindow(
        'claude-cli',
        'claude-sonnet-4-5',
        settingsWith({ cli: { claude: { contextWindow: '180k' } } }),
        catalog,
        runtime,
      ),
    ).toEqual({ value: '180k', source: 'settings' });

    expect(
      resolveContextWindow(
        'claude-cli',
        'claude-sonnet-4-5',
        settingsWith({ cli: { claude: { contextWindow: '' } } }),
        catalog,
        runtime,
      ),
    ).toEqual({ value: '240000', source: 'runtime' });

    expect(
      resolveContextWindow(
        'claude-cli',
        'claude-sonnet-4-5',
        settingsWith({ cli: { claude: { contextWindow: '' } } }),
        catalog,
        {},
      ),
    ).toEqual({ value: '250000', source: 'catalog' });

    expect(
      resolveContextWindow(
        'claude-cli',
        'claude-sonnet-4-5',
        settingsWith({ cli: { claude: { contextWindow: '' } } }),
        [],
        {},
      ),
    ).toEqual({ value: '200k', source: 'family' });

    expect(
      resolveContextWindow(
        'claude-cli',
        'mystery-model',
        settingsWith({ cli: { claude: { contextWindow: '' } } }),
        [],
        {},
      ),
    ).toEqual({ source: 'none' });
  });
});


describe('UsagePanel', () => {
  const contextStats = {
    tokens: 42_000,
    windowSize: 200_000,
    pct: 21,
    label: '≈42.0k / 200.0k tokens (21%)',
  };

  it('renders context, thread totals and CLI limit windows', () => {
    const html = renderToStaticMarkup(
      <UsagePanel
        modelLabel="Claude Code CLI"
        isCli
        cliTool="claude"
        contextStats={contextStats}
        contextWindowSource="runtime"
        messages={
          [
            {
              role: 'assistant',
              tokenUsage: {
                inputTokens: 1200,
                outputTokens: 300,
                cachedTokens: 400,
                totalTokens: 1500,
                contextTokens: 1600,
              },
            },
          ] as unknown as ChatMessage[]
        }
        cliUsage={{
          provider: 'claude',
          windows: [
            {
              id: 'five_hour',
              label: '5-hour limit',
              usedPercent: 42,
              resetsAt: 1_800_000_000,
            },
          ],
          plan: null,
          summaryText: 'Session usage: 12%',
          error: null,
          source: 'live',
          fetchedAt: Date.now(),
        }}
        usageLoading={false}
        onRefresh={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Usage &amp; limits');
    expect(html).toContain('Reported by Claude Code CLI');
    expect(html).toContain('Context now (last request)');
    expect(html).toContain('5-hour limit');
    expect(html).toContain('42% used');
    expect(html).toContain('Latest CLI report');
    expect(html).toContain('Session usage: 12%');
  });

  it('explains how Claude limits appear when no snapshot exists yet', () => {
    const html = renderToStaticMarkup(
      <UsagePanel
        modelLabel="Claude Code CLI"
        isCli
        cliTool="claude"
        contextStats={{ tokens: 0, windowSize: null, pct: null, label: '≈0 tokens' }}
        contextWindowSource="family"
        messages={[]}
        usageLoading={false}
        onRefresh={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Claude Code reports 5-hour and weekly limits while it runs');
    expect(html).toContain('No token usage recorded in this thread yet.');
  });
});
