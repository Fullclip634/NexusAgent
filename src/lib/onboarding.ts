import { isCliStatusConnected } from './cliStatus';
import type { CliStatus, ProviderSettingsMap } from '../types';

export const ONBOARDING_DISMISSED_KEY = 'nexusagent:onboarding-dismissed:v1';

export interface OnboardingStatus {
  workspaceReady: boolean;
  installedClis: number;
  connectedClis: number;
  totalClis: number;
  apiKeysConfigured: number;
  modelReady: boolean;
  /** Number of completed setup steps (0–2). The third step is sending a message. */
  readyCount: number;
  allReady: boolean;
}

/**
 * Derives the first-run checklist state from live app state. A "model" counts
 * as connected when at least one local CLI is installed or at least one direct
 * API provider has a non-empty key.
 */
export function getOnboardingStatus(input: {
  workspacePath: string | null;
  cliStatuses: Array<Pick<CliStatus, 'installed' | 'auth'>>;
  providers: ProviderSettingsMap;
}): OnboardingStatus {
  const workspaceReady = Boolean(input.workspacePath?.trim());
  const installedClis = input.cliStatuses.filter((status) => status.installed).length;
  // Same definition as the sidebar's "connected" count: only a probe that
  // confirmed an installed CLI is signed in counts ("unknown" does not).
  const connectedClis = input.cliStatuses.filter((status) =>
    isCliStatusConnected(status),
  ).length;
  const apiKeysConfigured = Object.values(input.providers).filter((config) =>
    Boolean(config?.apiKey?.trim()),
  ).length;
  const modelReady = connectedClis > 0 || apiKeysConfigured > 0;
  const readyCount = Number(workspaceReady) + Number(modelReady);
  return {
    workspaceReady,
    installedClis,
    connectedClis,
    totalClis: input.cliStatuses.length,
    apiKeysConfigured,
    modelReady,
    readyCount,
    allReady: workspaceReady && modelReady,
  };
}

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function isOnboardingDismissed(): boolean {
  try {
    return storage()?.getItem(ONBOARDING_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Hides the checklist permanently (explicit dismiss or after the first message). */
export function dismissOnboarding(): void {
  try {
    storage()?.setItem(ONBOARDING_DISMISSED_KEY, '1');
  } catch {
    // Storage can be unavailable (private mode / quota); the checklist just
    // reappears next launch, which is harmless.
  }
}
