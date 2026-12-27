import type {
  ChatMessage,
  CliToolKey,
  ContextWindowSource,
  RateLimitWindowInfo,
} from '../types';

/** Maps CLI rate-limit window identifiers to friendly labels. */
export function rateLimitLabel(id: string): string {
  const clean = id.trim().toLowerCase();
  if (!clean) return 'Usage limit';
  if (clean === 'five_hour' || clean === 'fivehour' || clean === '5h' || clean.includes('5-hour')) {
    return '5-hour limit';
  }
  if (clean === 'seven_day' || clean === 'sevenday' || clean === 'weekly' || clean === '7d') {
    return 'Weekly limit';
  }
  if (clean === 'seven_day_opus' || clean.includes('opus')) {
    return 'Weekly limit (Opus)';
  }
  if (clean === 'seven_day_sonnet' || clean.includes('sonnet')) {
    return 'Weekly limit (Sonnet)';
  }
  if (clean === 'primary' || clean === 'primary_limit') return 'Primary limit';
  if (clean === 'secondary' || clean === 'secondary_limit') return 'Secondary limit';
  if (clean.includes('overage') || clean.includes('extra')) return 'Extra usage';
  if (clean.includes('daily') || clean.includes('day')) return 'Daily limit';
  return id
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Labels a rolling rate-limit window from its duration in minutes. */
export function rateLimitLabelFromMinutes(minutes?: number): string | undefined {
  if (!minutes || !Number.isFinite(minutes) || minutes <= 0) return undefined;
  if (Math.abs(minutes - 300) <= 30) return '5-hour limit';
  if (Math.abs(minutes - 10_080) <= 720) return 'Weekly limit';
  if (Math.abs(minutes - 1440) <= 120) return 'Daily limit';
  if (minutes >= 60) {
    const hours = Math.round((minutes / 60) * 10) / 10;
    return `${hours % 1 === 0 ? hours.toFixed(0) : hours.toFixed(1)}-hour limit`;
  }
  return `${Math.round(minutes)}-minute limit`;
}

/** Clamps a percentage into a bar-friendly 0-100 range. */
export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** Merges live windows into an existing list, replacing matching ids in place. */
export function mergeRateLimitWindows(
  prev: RateLimitWindowInfo[],
  incoming: RateLimitWindowInfo[],
): RateLimitWindowInfo[] {
  const next = [...prev];
  for (const window of incoming) {
    const index = next.findIndex((item) => item.id === window.id);
    if (index < 0) {
      next.push(window);
      continue;
    }
    // Keep previously known fields (for example a reset time) when a later
    // live update omits them instead of overwriting them with undefined.
    const merged: RateLimitWindowInfo = { ...next[index] };
    for (const [key, value] of Object.entries(window)) {
      if (value !== undefined && value !== null) {
        (merged as unknown as Record<string, unknown>)[key] = value;
      }
    }
    next[index] = merged;
  }
  return next;
}

/**
 * Formats a rate-limit reset time as a short relative/absolute label.
 * Accepts epoch seconds/milliseconds or an ISO/date string from the CLI.
 */
export function formatResetTime(
  resetsAt?: number | string | null,
  resetsAtText?: string | null,
  now = Date.now(),
): string | null {
  let ms: number | null = null;
  if (typeof resetsAt === 'number' && Number.isFinite(resetsAt)) {
    ms = resetsAt < 100_000_000_000 ? resetsAt * 1000 : resetsAt;
  } else if (typeof resetsAt === 'string' && resetsAt.trim()) {
    const parsed = Date.parse(resetsAt);
    if (Number.isFinite(parsed)) ms = parsed;
  }
  if (ms === null && resetsAtText) {
    const parsed = Date.parse(resetsAtText);
    if (Number.isFinite(parsed)) ms = parsed;
    else return resetsAtText.trim() || null;
  }
  if (ms === null) return null;
  const diff = ms - now;
  if (diff <= 0) return 'reset passed';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return 'resets in <1m';
  if (minutes < 60) return `resets in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) {
    return restMinutes > 0
      ? `resets in ${hours}h ${restMinutes}m`
      : `resets in ${hours}h`;
  }
  const date = new Date(ms);
  const days = Math.floor(hours / 24);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (days <= 7) {
    const weekday = date.toLocaleDateString([], { weekday: 'short' });
    return `resets ${weekday} ${time}`;
  }
  const day = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `resets ${day} ${time}`;
}

/** Short relative "updated" label for snapshots. */
export function formatRelativeTime(timestamp?: number | null, now = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return 'never';
  const diff = Math.max(0, now - timestamp);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} d ago`;
}

export interface ThreadUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  /** True when at least one message carried token usage. */
  hasUsage: boolean;
}

/** Sums per-message token usage across a thread. */
export function summarizeThreadUsage(messages: ChatMessage[]): ThreadUsageTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let totalTokens = 0;
  let hasUsage = false;
  for (const message of messages) {
    const usage = message.tokenUsage;
    if (!usage) continue;
    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;
    const cached = usage.cachedTokens ?? 0;
    const total = usage.totalTokens ?? input + output;
    if (!input && !output && !cached && !total) continue;
    hasUsage = true;
    inputTokens += input;
    outputTokens += output;
    cachedTokens += cached;
    totalTokens += total;
  }
  return { inputTokens, outputTokens, cachedTokens, totalTokens, hasUsage };
}

export function contextWindowSourceLabel(
  source: ContextWindowSource,
  cliLabel?: string,
): string {
  switch (source) {
    case 'settings':
      return 'From your Settings override';
    case 'runtime':
      return cliLabel ? `Reported by ${cliLabel}` : 'Reported by the CLI';
    case 'catalog':
      return 'From the CLI model catalog';
    case 'family':
      return 'Estimated for this model family — set an override in Settings';
    default:
      return 'Unknown — set a context window in Settings';
  }
}

export const USAGE_CAPABLE_CLI_TOOLS: CliToolKey[] = ['claude', 'codex', 'antigravity'];
