import type { ApiProviderId, ProviderSettingsMap } from '../types';
import type { ModelOption } from '../providers/registry';
import { isConnectionConfigured } from '../providers/registry';

/** Free = provider says zero price, or the OpenRouter `:free` suffix. */
export function isFreeModel(option: { id: string; free?: boolean }): boolean {
  return option.free === true || option.id.endsWith(':free');
}

/** True when the provider catalog's expiration_date has already passed. */
export function isExpiredModel(
  option: { expiresAt?: number },
  now = Date.now(),
): boolean {
  return typeof option.expiresAt === 'number' && option.expiresAt > 0 && option.expiresAt <= now;
}

/**
 * Matches a model against the picker's search box. `free` is treated as a
 * price filter as well as a substring so typing it surfaces free models even
 * when their ids do not contain the word.
 */
export function matchesModelQuery(option: ModelOption, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = `${option.id} ${option.label}`.toLowerCase();
  if (haystack.includes(q)) return true;
  return q === 'free' && isFreeModel(option);
}

export function filterModelOptions<T extends ModelOption>(
  options: T[],
  query: string,
  freeOnly: boolean,
): T[] {
  return options.filter((option) => {
    if (freeOnly && !isFreeModel(option)) return false;
    return matchesModelQuery(option, query);
  });
}

/** Configured API connections first, keeping the caller's order within each half. */
export function sortApiProviderIds(
  ids: ApiProviderId[],
  providers: ProviderSettingsMap,
): ApiProviderId[] {
  const configured: ApiProviderId[] = [];
  const rest: ApiProviderId[] = [];
  for (const id of ids) {
    if (isConnectionConfigured(id, providers)) configured.push(id);
    else rest.push(id);
  }
  return [...configured, ...rest];
}

/** Collapsed by default unless the group holds the active selection. */
export function isGroupCollapsed(
  collapsed: Record<string, boolean>,
  groupKey: string,
  isActive: boolean,
): boolean {
  return collapsed[groupKey] ?? !isActive;
}
