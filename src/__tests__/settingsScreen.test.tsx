import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  isSettingsOpen: true,
  setSettingsOpen: vi.fn(),
  setHelpOpen: vi.fn(),
  settings: {
    theme: 'dark',
    promptMode: 'agentic',
    temperature: 0.2,
    maxTokens: 16384,
    customSystemPrompt: '',
    permissionMode: 'auto_edit',
    cliApprovalBridge: true,
    mcpServers: [],
    cliProviders: {
      claude: { binaryPath: '', customArgs: '' },
      codex: { binaryPath: '', customArgs: '' },
      antigravity: { binaryPath: '', customArgs: '' },
      opencode: { binaryPath: '', customArgs: '' },
      copilot: { binaryPath: '', customArgs: '' },
      codebuddy: { binaryPath: '', customArgs: '' },
      cline: { binaryPath: '', customArgs: '' },
      gemini: { binaryPath: '', customArgs: '' },      kilo: { binaryPath: '', customArgs: '' },
      pi: { binaryPath: '', customArgs: '' },
      hermes: { binaryPath: '', customArgs: '' },
      cursor: { binaryPath: '', customArgs: '' },
      grok: { binaryPath: '', customArgs: '' },

    },
    providers: {
      anthropic: { apiKey: '', baseUrl: '', customModel: '' },
      openai: { apiKey: '', baseUrl: '', customModel: '' },
      gemini: { apiKey: '', baseUrl: '', customModel: '' },
    },
  },
  keychainBackend: 'OS Keychain',
  keychainAvailable: true,
  apiKeyErrors: {},
  workspacePath: null,
  cliStatuses: [],
  isDetectingClis: false,
  cliInstallPlans: {},
  cliInstall: null,
  updateSettings: vi.fn(),
  updateProviderSettings: vi.fn(),
  persistApiKeyNow: vi.fn(),
  removeApiConnection: vi.fn(),
  requestConfirm: vi.fn(),
  updateCliSettings: vi.fn(),
  setThreadModel: vi.fn(),
  detectClis: vi.fn(),
  loadCliInstallPlans: vi.fn(),
  startCliInstall: vi.fn(),
  cancelCliInstall: vi.fn(),
  clearCliInstall: vi.fn(),
  launchLogin: vi.fn(),
  pushToast: vi.fn(),
  skills: [],
  refreshSkills: vi.fn(),
  toggleSkillDisabled: vi.fn(),
  revealWorkspaceEntry: vi.fn(),
  activeThreadProviderId: undefined,
  threads: [],
  activeThreadId: null,
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector: (state: typeof mockState) => unknown) => selector(mockState);
  useAppStore.getState = () => mockState;
  useAppStore.setState = vi.fn();
  return { useAppStore };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));

import { SettingsModal } from '../components/SettingsModal';

describe('settings screen smoke test', () => {
  it('uses plain-language labels and keeps raw flags in technical details', () => {
    // CLI cards are desktop-only; simulate the Tauri runtime for this markup check.
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    let html = '';
    try {
      html = renderToStaticMarkup(<SettingsModal initialTab="clis" />);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(html).toContain('Local AI apps');
    expect(html).toContain('Program path (optional)');
    expect(html).toContain('Extra launch options (optional)');
    expect(html).toContain('Detected automatically');
    expect(html).toContain('Technical details');
    expect(html).toContain('Local AI apps');
    expect(html).toContain('AI providers');
    expect(html).toContain('How to install');
    expect(html).toContain('npm install -g @anthropic-ai/claude-code');
    expect(html).toContain('Advanced');
    expect(html).not.toContain('Local Subscription CLI Wrappers');
    expect(html).not.toContain('Custom Args Override');
    expect(html).not.toContain('Custom Binary Path');
  });

  it('shows a plain-language starting point until a model is connected', () => {
    // The primer is the chooser on the landing tab (Local AI apps in the desktop app).
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    let html = '';
    try {
      html = renderToStaticMarkup(<SettingsModal />);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(html).toContain('id="settings-start-here"');
    expect(html).toContain('No model connected yet');
    expect(html).toContain('Use a local AI app');
    expect(html).toContain('Use an API key');
    expect(html).toContain('Open the setup guide');
  });

  it('does not put the starting point above an API key form', () => {
    const html = renderToStaticMarkup(<SettingsModal initialTab="openai" />);
    expect(html).toContain('aria-label="API key"');
    expect(html).not.toContain('id="settings-start-here"');
  });

  it('hides the starting point once an API key is configured', () => {
    mockState.settings.providers.anthropic.apiKey = 'sk-test';
    try {
      const html = renderToStaticMarkup(<SettingsModal />);
      expect(html).not.toContain('id="settings-start-here"');
    } finally {
      mockState.settings.providers.anthropic.apiKey = '';
    }
  });

  it('exposes labelled navigation, fields, and status indicators for assistive tech', () => {
    const html = renderToStaticMarkup(<SettingsModal initialTab="general" />);
    expect(html).toContain('aria-label="Settings sections"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-label="Temperature"');
    expect(html).toContain('aria-label="Max output tokens"');
    expect(html).toContain('aria-label="Default reasoning effort"');
    expect(html).toContain('aria-label="Max tool rounds per turn"');
    expect(html).toContain('aria-label="Additional system instructions"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    const providerHtml = renderToStaticMarkup(<SettingsModal initialTab="openai" />);
    expect(providerHtml).toContain('aria-label="API key"');
    expect(providerHtml).toContain('aria-label="Base URL"');
    expect(providerHtml).toContain('aria-label="Default model ID"');
    expect(providerHtml).toContain('aria-label="Show API key"');
  });

  it('explains the jargon fields in Agent & Behavior', () => {
    const html = renderToStaticMarkup(<SettingsModal initialTab="general" />);
    expect(html).toContain('response style, notifications, and updates');
    expect(html).toContain('0 = focused and repeatable');
    expect(html).toContain('Longest reply the model may return');
    expect(html).toContain('Safety cap on tool steps per reply');
    expect(html).toContain('Added to every conversation');
  });
});
