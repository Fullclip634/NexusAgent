import { describe, expect, it } from 'vitest';
import {
  resolveInitialApiKey,
  sanitizeSettingsForPersistence,
} from '../lib/keychain';
import type { AppSettings } from '../types';

function makeSettings(): AppSettings {
  return {
    theme: 'dark',
    promptMode: 'agentic',
    temperature: 0.2,
    maxTokens: 4096,
    customSystemPrompt: '',
    permissionMode: 'auto_edit',
    mcpServers: [],
    cliProviders: {
      claude: { binaryPath: '', customArgs: '' },
      codex: { binaryPath: '', customArgs: '' },
      antigravity: { binaryPath: '', customArgs: '' },
      opencode: { binaryPath: '', customArgs: '' },
      copilot: { binaryPath: '', customArgs: '' },
      codebuddy: { binaryPath: '', customArgs: '' },
      cline: { binaryPath: '', customArgs: '' },
    },
    providers: {
      anthropic: {
        apiKey: 'sk-ant-secret',
        baseUrl: 'https://api.anthropic.com',
        customModel: '',
      },
      openai: {
        apiKey: 'sk-openai-secret',
        baseUrl: 'https://api.openai.com/v1',
        customModel: '',
      },
      gemini: {
        apiKey: '',
        baseUrl: 'https://generativelanguage.googleapis.com',
        customModel: '',
      },
      custom: {
        apiKey: 'lan-token',
        baseUrl: 'http://192.168.1.50:11434/v1',
        customModel: 'qwen',
      },
    },
  };
}

describe('OS keychain settings helpers', () => {
  it('strips all API keys from persisted settings without mutating base URLs or input', () => {
    const input = makeSettings();
    const sanitized = sanitizeSettingsForPersistence(input);

    for (const p of Object.values(sanitized.providers)) {
      if (p) expect(p.apiKey).toBe('');
    }
    expect(sanitized.providers.anthropic.baseUrl).toBe(
      'https://api.anthropic.com',
    );
    expect(sanitized.providers.custom?.baseUrl).toBe(
      'http://192.168.1.50:11434/v1',
    );
    // Original in-memory object keeps keys for active requests.
    expect(input.providers.anthropic.apiKey).toBe('sk-ant-secret');
  });

  it('prefers keychain values over legacy plaintext and avoids redundant migration', () => {
    expect(resolveInitialApiKey('legacy-key', 'keychain-key')).toEqual({
      apiKey: 'keychain-key',
      needsMigration: true,
    });
    expect(resolveInitialApiKey(undefined, 'keychain-only')).toEqual({
      apiKey: 'keychain-only',
      needsMigration: false,
    });
  });

  it('falls back to legacy plaintext and requests migration when keychain is empty', () => {
    expect(resolveInitialApiKey('legacy-key', null)).toEqual({
      apiKey: 'legacy-key',
      needsMigration: true,
    });
    expect(resolveInitialApiKey('', null)).toEqual({
      apiKey: '',
      needsMigration: false,
    });
  });
});
