import { isCliProvider } from '../providers';
import type { AppSettings, ChatMessage, ProviderId, Thread, TokenUsageInfo } from '../types';

/** USD prices per token for one model, as advertised by the provider catalog. */
export interface ModelPricing {
  promptPerToken: number;
  completionPerToken: number;
  free: boolean;
}

const FREE_PRICING: ModelPricing = {
  promptPerToken: 0,
  completionPerToken: 0,
  free: true,
};

/**
 * Resolves per-token pricing for a thread's model. Local CLI providers bill
 * through their own plan, so they have no per-token price here.
 */
export function getModelPricing(
  settings: Pick<AppSettings, 'providers'>,
  providerId: ProviderId,
  model: string,
): ModelPricing | undefined {
  if (isCliProvider(providerId)) return undefined;
  const id = model.trim();
  if (!id) return undefined;
  const entry = settings.providers[providerId]?.modelCatalog?.[id];
  if (entry?.free) return FREE_PRICING;
  if (
    entry &&
    typeof entry.promptPricePerToken === 'number' &&
    typeof entry.completionPricePerToken === 'number'
  ) {
    return {
      promptPerToken: entry.promptPricePerToken,
      completionPerToken: entry.completionPricePerToken,
      free: false,
    };
  }
  if (id.endsWith(':free')) return FREE_PRICING;
  return undefined;
}

/**
 * Estimates the USD cost of one turn from reported token usage. Returns
 * `undefined` when pricing or usage is unavailable so the UI can say
 * "unknown" instead of showing a misleading $0.
 */
export function estimateCostUsd(
  usage: TokenUsageInfo | undefined,
  pricing: ModelPricing | undefined,
): number | undefined {
  if (!pricing) return undefined;
  if (pricing.free) return 0;
  const input = usage?.inputTokens ?? 0;
  const output = usage?.outputTokens ?? 0;
  if (input <= 0 && output <= 0) return undefined;
  return Math.max(0, input) * pricing.promptPerToken + Math.max(0, output) * pricing.completionPerToken;
}

/** Formats a per-token catalog price as "$0.30/M" (or undefined when unknown). */
export function formatPricePerMillion(pricePerToken: number | undefined): string | undefined {
  if (typeof pricePerToken !== 'number' || !Number.isFinite(pricePerToken) || pricePerToken < 0) {
    return undefined;
  }
  const perM = pricePerToken * 1_000_000;
  const text =
    perM === 0
      ? '0'
      : perM < 0.01
        ? perM.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
        : perM.toFixed(2);
  return `$${text}/M`;
}

export function formatUsd(amount: number | undefined): string {
  if (amount === undefined || !Number.isFinite(amount)) return '—';
  if (amount === 0) return '$0.00';
  if (amount < 0.0001) return '<$0.0001';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
}

/** Total estimated cost recorded across a thread's replies, if any. */
export function threadCostUsd(messages: ChatMessage[]): number | undefined {
  let total = 0;
  let found = false;
  for (const message of messages) {
    if (typeof message.costUsd === 'number' && Number.isFinite(message.costUsd)) {
      total += message.costUsd;
      found = true;
    }
  }
  return found ? total : undefined;
}

/** Start of the current local calendar month, in epoch milliseconds. */
export function monthStart(now = Date.now()): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
}

/** Estimated spend across all threads for the current calendar month. */
export function monthlySpendUsd(
  threads: Array<Pick<Thread, 'messages'>>,
  now = Date.now(),
): number {
  const start = monthStart(now);
  let total = 0;
  for (const thread of threads) {
    for (const message of thread.messages) {
      if (
        typeof message.costUsd === 'number' &&
        Number.isFinite(message.costUsd) &&
        message.costUsd > 0 &&
        message.createdAt >= start &&
        message.createdAt <= now
      ) {
        total += message.costUsd;
      }
    }
  }
  return total;
}

export type BudgetState = 'off' | 'ok' | 'near' | 'over';

export function budgetState(spend: number, budgetUsd: number | undefined): BudgetState {
  if (!budgetUsd || !Number.isFinite(budgetUsd) || budgetUsd <= 0) return 'off';
  if (spend >= budgetUsd) return 'over';
  if (spend >= budgetUsd * 0.8) return 'near';
  return 'ok';
}

export function budgetStateLabel(state: BudgetState, budgetUsd: number | undefined): string | null {
  switch (state) {
    case 'near':
      return `You have used 80% of your ${formatUsd(budgetUsd)} monthly budget.`;
    case 'over':
      return `You have reached your ${formatUsd(budgetUsd)} monthly budget.`;
    default:
      return null;
  }
}
