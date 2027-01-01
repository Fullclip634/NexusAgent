import { afterEach, describe, expect, it } from 'vitest';
import {
  dismissOnboarding,
  getOnboardingStatus,
  isOnboardingDismissed,
  ONBOARDING_DISMISSED_KEY,
} from '../lib/onboarding';
import type { ProviderSettingsMap } from '../types';

const EMPTY_PROVIDERS: ProviderSettingsMap = {
  anthropic: { apiKey: '', baseUrl: '', customModel: '' },
  openai: { apiKey: '', baseUrl: '', customModel: '' },
  gemini: { apiKey: '', baseUrl: '', customModel: '' },
};

describe('first-run onboarding status', () => {
  it('starts with nothing connected on a fresh install', () => {
    const status = getOnboardingStatus({
      workspacePath: null,
      cliStatuses: [{ installed: false }, { installed: false }],
      providers: EMPTY_PROVIDERS,
    });
    expect(status.workspaceReady).toBe(false);
    expect(status.modelReady).toBe(false);
    expect(status.installedClis).toBe(0);
    expect(status.apiKeysConfigured).toBe(0);
    expect(status.readyCount).toBe(0);
    expect(status.allReady).toBe(false);
  });

  it('counts only a signed-in CLI as connected, matching the sidebar count', () => {
    // Installed but auth unknown: the sidebar shows "0 connected", so the
    // checklist must not claim a connected model either.
    const unknown = getOnboardingStatus({
      workspacePath: '  /home/me/project  ',
      cliStatuses: [{ installed: true }, { installed: false }, { installed: false }],
      providers: EMPTY_PROVIDERS,
    });
    expect(unknown.installedClis).toBe(1);
    expect(unknown.connectedClis).toBe(0);
    expect(unknown.modelReady).toBe(false);

    const status = getOnboardingStatus({
      workspacePath: '  /home/me/project  ',
      cliStatuses: [
        { installed: true, auth: 'signed_in' },
        { installed: false },
        { installed: false },
      ],
      providers: EMPTY_PROVIDERS,
    });
    expect(status.workspaceReady).toBe(true);
    expect(status.installedClis).toBe(1);
    expect(status.connectedClis).toBe(1);
    expect(status.modelReady).toBe(true);
    expect(status.readyCount).toBe(2);
    expect(status.allReady).toBe(true);
  });

  it('counts a non-empty API key as a connected model', () => {
    const status = getOnboardingStatus({
      workspacePath: null,
      cliStatuses: [{ installed: false }],
      providers: {
        ...EMPTY_PROVIDERS,
        anthropic: { apiKey: 'sk-ant-test', baseUrl: '', customModel: '' },
        openai: { apiKey: '   ', baseUrl: '', customModel: '' },
      },
    });
    expect(status.apiKeysConfigured).toBe(1);
    expect(status.modelReady).toBe(true);
    expect(status.workspaceReady).toBe(false);
    expect(status.allReady).toBe(false);
  });
});

describe('onboarding dismissal storage', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('remembers dismissal in localStorage', () => {
    const values = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          values.set(key, value);
        },
      },
    };
    expect(isOnboardingDismissed()).toBe(false);
    dismissOnboarding();
    expect(values.get(ONBOARDING_DISMISSED_KEY)).toBe('1');
    expect(isOnboardingDismissed()).toBe(true);
  });

  it('treats unavailable storage as not dismissed instead of throwing', () => {
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
    };
    expect(isOnboardingDismissed()).toBe(false);
    expect(() => dismissOnboarding()).not.toThrow();
  });
});
