import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  apiFetch: apiFetchMock,
  isTauriRuntime: () => false,
}));

import { friendlyErrorMessage } from '../lib/errors';
import {
  verifyOpenAiCompatibleConnection,
  withOpenRouterAttributionHeaders,
} from '../providers/openai';

const OPENROUTER_KEY_LIMIT_ERROR =
  'HTTP 403: {"error":{"message":"Key limit exceeded (total limit). Manage it using https://openrouter.ai/workspaces/default/keys/abc $0.00 of $0.00 used; does not reset. Limit: Per-API key limit.","code":403,"metadata":{"limit_source":"openrouter_key_limit","remedy_hint":"Raise or remove this API key\'s usage limit at https://openrouter.ai/workspaces/default/keys/abc, or use a key without a limit.","manage_url":"https://openrouter.ai/workspaces/default/keys/abc"}}}';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('audit fixes: provider error reporting', () => {
  it('reports an exhausted OpenRouter key limit with the provider remedy, not "denied access"', () => {
    const message = friendlyErrorMessage(OPENROUTER_KEY_LIMIT_ERROR);
    expect(message).not.toMatch(/denied access/i);
    expect(message).toMatch(/no remaining spend, credit or quota/i);
    expect(message).toContain('Raise or remove this API key');
    expect(message).toContain('https://openrouter.ai/workspaces/default/keys/abc');
  });

  it('keeps the provider message on a plain 403', () => {
    const message = friendlyErrorMessage(
      'HTTP 403: {"error":{"message":"forbidden: model not enabled for this workspace"}}',
    );
    expect(message).toMatch(/denied access/i);
    expect(message).toContain('model not enabled for this workspace');
  });

  it('still maps quota errors without claiming access was denied', () => {
    const quota = friendlyErrorMessage(
      'HTTP 403: {"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}',
    );
    expect(quota).toMatch(/rate-limiting|quota/i);
    expect(quota).not.toMatch(/denied access/i);
  });
});

describe('audit fixes: OpenRouter attribution', () => {
  it('never registers a public app listing for a user request', () => {
    const headers = withOpenRouterAttributionHeaders('https://openrouter.ai/api/v1', {});
    expect(headers['HTTP-Referer']).toBe('https://github.com/Fullclip634/NexusAgent');
    expect(headers['X-OpenRouter-Title']).toBe('NexusAgent');
    expect(headers['X-OpenRouter-App-Visibility']).toBe('hidden');
  });

  it('leaves other endpoints untouched', () => {
    expect(withOpenRouterAttributionHeaders('https://api.deepseek.com/v1', {})).toEqual({});
  });
});

describe('audit fixes: honest connection verification', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it('fails the check when an OpenRouter key has a limit with nothing left', async () => {
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ data: { limit: 0, limit_remaining: 0, usage: 0 } }),
    );
    const result = await verifyOpenAiCompatibleConnection(
      'https://openrouter.ai/api/v1',
      'sk-test',
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/cannot spend/i);
  });

  it('passes when the key still has budget', async () => {
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ data: { limit: 10, limit_remaining: 4, usage: 6 } }),
    );
    const result = await verifyOpenAiCompatibleConnection(
      'https://openrouter.ai/api/v1',
      'sk-test',
    );
    expect(result.ok).toBe(true);
  });

  it('passes for an unlimited key', async () => {
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ data: { limit: null, limit_remaining: null, usage: 12 } }),
    );
    const result = await verifyOpenAiCompatibleConnection(
      'https://openrouter.ai/api/v1',
      'sk-test',
    );
    expect(result.ok).toBe(true);
  });

  it('does not fail on an unrecognised payload shape', async () => {
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ unexpected: true }));
    const result = await verifyOpenAiCompatibleConnection(
      'https://openrouter.ai/api/v1',
      'sk-test',
    );
    expect(result.ok).toBe(true);
  });
});
