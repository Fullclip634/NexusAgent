import { describe, expect, it } from 'vitest';
import {
  mcpEnvAccount,
  mcpHeaderAccount,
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
      gemini: { binaryPath: '', customArgs: '' },      kilo: { binaryPath: '', customArgs: '' },
      pi: { binaryPath: '', customArgs: '' },
      hermes: { binaryPath: '', customArgs: '' },
      cursor: { binaryPath: '', customArgs: '' },
      grok: { binaryPath: '', customArgs: '' },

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

  it('strips MCP env and header values while keeping their key names', () => {
    const input = makeSettings();
    input.mcpServers = [
      {
        id: 'mcp-1',
        name: 'remote',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.example.com/mcp',
        headers: { Authorization: 'Bearer secret', 'X-Key': 'abc' },
        headerKeys: ['Authorization'],
        env: { TOKEN: 'env-secret' },
        enabled: true,
      },
    ];
    const sanitized = sanitizeSettingsForPersistence(input);
    const server = sanitized.mcpServers[0];
    expect(server.headers).toBeUndefined();
    expect(server.env).toBeUndefined();
    expect(server.headerKeys?.slice().sort()).toEqual(['Authorization', 'X-Key']);
    expect(server.envKeys).toEqual(['TOKEN']);
    expect(server.url).toBe('https://mcp.example.com/mcp');
    expect(server.transport).toBe('http');
    // In-memory input keeps values for the active session.
    expect(input.mcpServers[0].headers?.Authorization).toBe('Bearer secret');
  });

  it('keeps MCP header and env keychain accounts distinct', () => {
    expect(mcpHeaderAccount('mcp-1', 'Authorization')).not.toBe(
      mcpEnvAccount('mcp-1', 'Authorization'),
    );
    expect(mcpHeaderAccount('mcp-1', 'Authorization')).toContain(':header:');
  });
});
