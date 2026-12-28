import {
  getCliToolKey,
  isCliProvider,
  isConnectionConfigured,
} from '../providers/registry';
import type { ApiProviderId, AppSettings, CliStatus, ProviderId } from '../types';

/**
 * Whether a thread's provider can actually run a turn right now: an API
 * connection needs its key (or a local endpoint), and a local CLI must be
 * installed and not reported as signed out / broken.
 */
export function isProviderUsable(
  providerId: ProviderId,
  settings: Pick<AppSettings, 'providers'>,
  cliStatuses: CliStatus[],
): boolean {
  if (isCliProvider(providerId)) {
    const toolKey = getCliToolKey(providerId);
    const status = cliStatuses.find((item) => item.provider === toolKey);
    return Boolean(
      status?.installed && status.auth !== 'signed_out' && status.auth !== 'error',
    );
  }
  return isConnectionConfigured(providerId as ApiProviderId, settings.providers);
}
