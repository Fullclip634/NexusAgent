import { describe, expect, it } from 'vitest';
import {
  budgetState,
  budgetStateLabel,
  estimateCostUsd,
  formatUsd,
  getModelPricing,
  monthStart,
  monthlySpendUsd,
  threadCostUsd,
} from '../lib/cost';
import type { AppSettings, ChatMessage, Thread } from '../types';

function settingsWithCatalog(modelCatalog: Record<string, unknown>): Pick<AppSettings, 'providers'> {
  return {
    providers: {
      'openai-compatible:or1': {
        apiKey: 'sk-test',
        baseUrl: 'https://openrouter.ai/api/v1',
        customModel: '',
        modelCatalog,
      },
    },
  } as unknown as Pick<AppSettings, 'providers'>;
}

function message(id: string, createdAt: number, costUsd?: number): ChatMessage {
  return { id, role: 'assistant', content: 'ok', createdAt, costUsd };
}

function thread(messages: ChatMessage[]): Pick<Thread, 'messages'> {
  return { messages };
}

describe('model pricing', () => {
  it('reads paid per-token prices from the catalog', () => {
    const pricing = getModelPricing(
      settingsWithCatalog({
        'deepseek/deepseek-chat': {
          promptPricePerToken: 0.0000002,
          completionPricePerToken: 0.0000006,
          free: false,
        },
      }),
      'openai-compatible:or1',
      'deepseek/deepseek-chat',
    );
    expect(pricing).toEqual({
      promptPerToken: 0.0000002,
      completionPerToken: 0.0000006,
      free: false,
    });
  });

  it('treats catalog-free and :free models as free', () => {
    const settings = settingsWithCatalog({
      'openrouter/free': { free: true },
    });
    expect(getModelPricing(settings, 'openai-compatible:or1', 'openrouter/free')).toEqual({
      promptPerToken: 0,
      completionPerToken: 0,
      free: true,
    });
    expect(getModelPricing(settings, 'openai-compatible:or1', 'acme/model:free')).toEqual({
      promptPerToken: 0,
      completionPerToken: 0,
      free: true,
    });
  });

  it('returns undefined for local CLI providers and unknown models', () => {
    const settings = settingsWithCatalog({});
    expect(getModelPricing(settings, 'claude-cli', 'sonnet')).toBeUndefined();
    expect(getModelPricing(settings, 'openai-compatible:or1', 'unknown/model')).toBeUndefined();
  });

  it('estimates cost from input and output tokens', () => {
    const pricing = {
      promptPerToken: 0.000001,
      completionPerToken: 0.000002,
      free: false,
    };
    expect(
      estimateCostUsd({ inputTokens: 1000, outputTokens: 500 }, pricing),
    ).toBeCloseTo(0.002, 8);
    expect(estimateCostUsd({ inputTokens: 0, outputTokens: 0 }, pricing)).toBeUndefined();
    expect(estimateCostUsd({ inputTokens: 1000, outputTokens: 500 }, undefined)).toBeUndefined();
  });

  it('returns zero for free models even when tokens were used', () => {
    const free = { promptPerToken: 0, completionPerToken: 0, free: true };
    expect(estimateCostUsd({ inputTokens: 5000, outputTokens: 1000 }, free)).toBe(0);
  });

  it('formats small and large USD amounts', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(undefined)).toBe('—');
    expect(formatUsd(0.00001)).toBe('<$0.0001');
    expect(formatUsd(0.0012)).toBe('$0.0012');
    expect(formatUsd(0.1234)).toBe('$0.123');
    expect(formatUsd(12.345)).toBe('$12.35');
  });
});

describe('thread and monthly cost', () => {
  it('sums only messages with a recorded cost', () => {
    expect(threadCostUsd([message('a', 0), message('b', 0)])).toBeUndefined();
    expect(threadCostUsd([message('a', 0, 0.01), message('b', 0, 0.02), message('c', 0)])).toBeCloseTo(
      0.03,
      8,
    );
  });

  it('counts only messages from the current calendar month', () => {
    const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
    const thisMonth = new Date(2026, 5, 2, 9, 0, 0).getTime();
    const lastMonth = new Date(2026, 4, 31, 23, 59, 0).getTime();
    expect(monthStart(now)).toBe(new Date(2026, 5, 1, 0, 0, 0).getTime());
    const spend = monthlySpendUsd(
      [
        thread([message('a', thisMonth, 0.02), message('b', lastMonth, 5)]),
        thread([message('c', now, 0.01)]),
      ],
      now,
    );
    expect(spend).toBeCloseTo(0.03, 8);
  });

  it('classifies budget states at 80% and 100%', () => {
    expect(budgetState(5, 0)).toBe('off');
    expect(budgetState(5, undefined)).toBe('off');
    expect(budgetState(1, 10)).toBe('ok');
    expect(budgetState(8, 10)).toBe('near');
    expect(budgetState(10, 10)).toBe('over');
    expect(budgetStateLabel('near', 10)).toContain('80%');
    expect(budgetStateLabel('over', 10)).toContain('$10.00');
    expect(budgetStateLabel('ok', 10)).toBeNull();
  });
});
