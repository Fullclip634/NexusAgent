import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/tauriBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tauriBridge')>();
  return {
    ...actual,
    isTauriRuntime: () => false,
    apiFetch: (...args: Parameters<typeof actual.apiFetch>) => apiFetchMock(...args),
  };
});

import { verifyOpenAiCompatibleConnection } from '../providers/openai';
import { verifyProviderConnection } from '../providers/registry';
import { useAppStore } from '../store/useAppStore';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('authenticated connection test', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it('rejects an invalid OpenRouter key through GET /key instead of trusting the public /models list', async () => {
    apiFetchMock.mockResolvedValue(
      jsonResponse({ error: { message: 'User not found.' } }, 401),
    );

    const result = await verifyOpenAiCompatibleConnection(
      'https://openrouter.ai/api/v1',
      'sk-or-invalid',
      'openrouter/free',
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.detail).toMatch(/Key rejected \(401\)/);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(String(apiFetchMock.mock.calls[0][0])).toContain('/key');
  });

  it('verifies a valid OpenRouter key', async () => {
    apiFetchMock.mockResolvedValue(jsonResponse({ data: { label: 'ok' } }));
    const result = await verifyOpenAiCompatibleConnection(
      'https://openrouter.ai/api/v1',
      'sk-or-valid',
      'openrouter/free',
    );
    expect(result.ok).toBe(true);
    expect(String(apiFetchMock.mock.calls[0][0])).toContain('/key');
  });

  it('falls back to a 1-token completion for other OpenAI-compatible endpoints', async () => {
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ choices: [] }));
    const ok = await verifyOpenAiCompatibleConnection(
      'https://api.example.com/v1',
      'sk-test',
      'model-a',
    );
    expect(ok.ok).toBe(true);
    const [url, init] = apiFetchMock.mock.calls[0];
    expect(String(url)).toContain('/chat/completions');
    expect(String(init?.body)).toContain('"max_tokens":1');

    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ error: { message: 'invalid api key' } }, 401),
    );
    const bad = await verifyOpenAiCompatibleConnection(
      'https://api.example.com/v1',
      'sk-bad',
      'model-a',
    );
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/Key rejected \(401\)/);
  });

  it('reports a rejected key for Gemini HTTP 400 API_KEY_INVALID responses', async () => {
    apiFetchMock.mockResolvedValue(
      jsonResponse({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400),
    );
    const result = await verifyProviderConnection('gemini', {
      apiKey: 'bad',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      customModel: 'gemini-2.5-flash',
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/Key rejected/);
  });

  it('store testConnection records an error and does not probe models after a 401', async () => {
    apiFetchMock.mockResolvedValue(
      jsonResponse({ error: { message: 'User not found.' } }, 401),
    );
    const settings = useAppStore.getState().settings;
    useAppStore.setState({
      connectionChecks: {},
      settings: {
        ...settings,
        providers: {
          ...settings.providers,
          'openai-compatible:or-test': {
            apiKey: 'sk-or-invalid',
            baseUrl: 'https://openrouter.ai/api/v1',
            customModel: 'openrouter/free',
            preset: 'openrouter',
            name: 'OpenRouter',
          },
        },
      },
    });

    const check = await useAppStore.getState().testConnection('openai-compatible:or-test');

    expect(check.state).toBe('error');
    expect(check.detail).toMatch(/Key rejected \(401\)/);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(String(apiFetchMock.mock.calls[0][0])).toContain('/key');
  });

  it('store testConnection verifies auth then refreshes the model catalog', async () => {
    apiFetchMock.mockImplementation(async (input: string) => {
      if (input.includes('/key')) return jsonResponse({ data: {} });
      if (input.includes('/models')) {
        return jsonResponse({ data: [{ id: 'openrouter/free', context_length: 200000 }] });
      }
      return jsonResponse({}, 404);
    });
    const settings = useAppStore.getState().settings;
    useAppStore.setState({
      connectionChecks: {},
      settings: {
        ...settings,
        providers: {
          ...settings.providers,
          'openai-compatible:or-valid': {
            apiKey: 'sk-or-valid',
            baseUrl: 'https://openrouter.ai/api/v1',
            customModel: 'openrouter/free',
            preset: 'openrouter',
            name: 'OpenRouter',
          },
        },
      },
    });

    const check = await useAppStore.getState().testConnection('openai-compatible:or-valid');

    expect(check.state).toBe('ok');
    expect(check.modelCount).toBe(1);
    expect(
      useAppStore.getState().settings.providers['openai-compatible:or-valid']?.models,
    ).toContain('openrouter/free');
    // The verified result must be recorded in the store so Settings' status
    // dot/label leave the "not verified yet" state after the first check.
    const recorded = useAppStore.getState().connectionChecks['openai-compatible:or-valid'];
    expect(recorded).toMatchObject({
      state: 'ok',
      modelCount: 1,
    });
    expect(recorded?.checkedAt).toBeGreaterThan(0);
    expect(recorded?.latencyMs).toBeGreaterThanOrEqual(0);
  });
});
