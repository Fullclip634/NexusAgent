import { describe, expect, it } from 'vitest';
import {
  buildDiagnosticsReport,
  redactSecrets,
  type DiagnosticsInput,
} from '../lib/diagnostics';

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

function baseInput(overrides: Partial<DiagnosticsInput> = {}): DiagnosticsInput {
  return {
    appVersion: '0.21.7',
    runtime: {
      desktop: true,
      os: 'linux',
      arch: 'x86_64',
      runtimeVersion: '0.21.7',
      mcpSupported: true,
    },
    keychain: { available: false, backend: 'Unavailable (install libsecret-tools)' },
    workspacePath: '/home/user/project',
    providers: [
      {
        id: 'openai-compatible:connection-1',
        label: 'OpenRouter',
        kind: 'api',
        configured: true,
        check: {
          state: 'ok',
          checkedAt: NOW - 60_000,
          detail: 'Key accepted.',
        },
        model: 'openrouter/free',
      },
      {
        id: 'anthropic',
        label: 'Claude',
        kind: 'api',
        configured: false,
        check: null,
        model: null,
      },
    ],
    clis: [
      { label: 'Claude Code CLI', installed: true, auth: 'signed_in', version: '2.1.0' },
      { label: 'Codex CLI', installed: false, auth: 'unknown', version: null },
    ],
    activeModel: { provider: 'openai-compatible:connection-1', model: 'openrouter/free' },
    recentErrors: [
      { at: NOW - 5_000, message: 'Could not reach the provider. Check your connection.' },
    ],
    now: NOW,
    ...overrides,
  };
}

describe('diagnostics report', () => {
  it('redacts API keys, GitHub/OpenAI/Google tokens, bearer headers and key query params', () => {
    expect(redactSecrets('token is sk-or-v1-abcdef1234567890 thanks')).toBe(
      'token is [redacted-key] thanks',
    );
    expect(redactSecrets('ghp_ABCDEFGH12345678')).toBe('[redacted-token]');
    expect(redactSecrets('AIzaSyA1234567890abcdefghijklmnop')).toBe('[redacted-key]');
    expect(redactSecrets('Authorization: Bearer eyJhbGciOi.payload.sig')).toBe(
      'Authorization: Bearer [redacted]',
    );
    expect(redactSecrets('https://x.test/v1?api_key=supersecret&x=1')).toBe(
      'https://x.test/v1?api_key=[redacted]&x=1',
    );
    // Ordinary text is untouched.
    expect(redactSecrets('Could not reach the provider.')).toBe(
      'Could not reach the provider.',
    );
  });

  it('summarises version, runtime, keychain, connections, CLIs and errors', () => {
    const report = buildDiagnosticsReport(baseInput());
    expect(report).toContain('NexusAgent diagnostics');
    expect(report).toContain('App version: 0.21.7');
    expect(report).toContain('Runtime: Desktop (Tauri)');
    expect(report).toContain('Platform: linux/x86_64 · runtime 0.21.7 · MCP bridge: supported');
    expect(report).toContain('Workspace: /home/user/project');
    expect(report).toContain('Keychain: unavailable (Unavailable (install libsecret-tools))');
    expect(report).toContain('Active model: openai-compatible:connection-1 · openrouter/free');
    expect(report).toContain(
      '- [API] OpenRouter — key: present — check: verified 2026-12-30T11:59:00.000Z — Key accepted. · model: openrouter/free',
    );
    expect(report).toContain('- [API] Claude — key: missing — check: not checked');
    expect(report).toContain('- Claude Code CLI: installed (2.1.0) · auth: signed_in');
    expect(report).toContain('- Codex CLI: not installed · auth: unknown');
    expect(report).toContain(
      '- 2026-12-30T11:59:55.000Z Could not reach the provider. Check your connection.',
    );
  });

  it('reports empty sections clearly', () => {
    const report = buildDiagnosticsReport(
      baseInput({ providers: [], clis: [], recentErrors: [], activeModel: null, workspacePath: null }),
    );
    expect(report).toContain('AI connections (0):\n- (none configured)');
    expect(report).toContain('Local AI apps (0):\n- (none detected)');
    expect(report).toContain('Recent errors (0):\n- (none)');
    expect(report).toContain('Workspace: (none)');
    expect(report).toContain('Active model: (none)');
  });

  it('redacts secrets that appear inside labels or error messages', () => {
    const report = buildDiagnosticsReport(
      baseInput({
        providers: [
          {
            id: 'openai-compatible:connection-2',
            label: 'sk-or-v1-LEAKED1234567890',
            kind: 'api',
            configured: true,
            check: {
              state: 'error',
              checkedAt: NOW,
              detail: 'Key rejected (401): Bearer ghp_ABCDEFGH12345678',
            },
            model: null,
          },
        ],
        recentErrors: [
          { at: NOW, message: 'Failed with key sk-ant-api03-abcdefgh12345678' },
        ],
      }),
    );
    expect(report).not.toContain('sk-or-v1-LEAKED1234567890');
    expect(report).not.toContain('ghp_ABCDEFGH12345678');
    expect(report).not.toContain('sk-ant-api03-abcdefgh12345678');
    expect(report).toContain('[redacted-key]');
    expect(report).toContain('[redacted-token]');
  });
});
