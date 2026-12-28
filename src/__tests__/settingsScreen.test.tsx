import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  isSettingsOpen: true,
  setSettingsOpen: vi.fn(),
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
    const html = renderToStaticMarkup(<SettingsModal />);
    expect(html).toContain('Local CLI assistants');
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
});
