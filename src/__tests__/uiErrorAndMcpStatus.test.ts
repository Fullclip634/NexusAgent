import { describe, expect, it } from 'vitest';
import { friendlyErrorMessage, isModelSelectionError } from '../lib/errors';
import { mcpServerHealth } from '../lib/mcpStatus';

describe('friendlyErrorMessage', () => {
  it('translates raw network and HTTP failures into plain language', () => {
    expect(friendlyErrorMessage('Failed to fetch')).toMatch(/could not reach the provider/i);
    expect(friendlyErrorMessage('HTTP 401: {"error":{"message":"invalid api key"}}')).toMatch(
      /api key was rejected/i,
    );
    // OpenRouter responds with 401 and a bare "User not found." body for bad keys.
    expect(friendlyErrorMessage('HTTP 401: User not found.')).toMatch(/api key was rejected/i);
    expect(friendlyErrorMessage('HTTP 429: rate limit exceeded')).toMatch(/rate-limiting/i);
    expect(friendlyErrorMessage('HTTP 503 Service Unavailable')).toMatch(/temporarily unavailable/i);
    expect(friendlyErrorMessage('spawn claude ENOENT: os error 2')).toMatch(/cli path/i);
    expect(
      friendlyErrorMessage(
        'Could not save API key to OS keychain: Failed to run secret-tool (install libsecret-tools): No such file or directory (os error 2)',
      ),
    ).toMatch(/keychain/i);
  });

  it('keeps already-friendly messages intact', () => {
    const friendly = 'Opening a sign-in terminal requires the NexusAgent desktop app.';
    expect(friendlyErrorMessage(friendly)).toBe(friendly);
  });

  it('explains wrong-model errors with the provider reason instead of "shorter prompt"', () => {
    const raw =
      'HTTP 400: {"error":{"message":"The model `gpt-9` does not exist or you do not have access to it.","type":"invalid_request_error","code":"model_not_found"}}';
    const msg = friendlyErrorMessage(raw);
    expect(msg).toMatch(/selected model isn't available/i);
    expect(msg).toContain('gpt-9');
    expect(msg).toContain('does not exist');
    expect(msg).not.toMatch(/shorter prompt/i);
    expect(isModelSelectionError(raw)).toBe(true);

    for (const variant of [
      'HTTP 400: no endpoints found for acme/unknown-model',
      'HTTP 400: {"error":{"message":"The model `x` is not a valid model ID","type":"invalid_request_error"}}',
      'HTTP 404: {"type":"error","error":{"type":"not_found_error","message":"model: claude-foo"}}',
      'Unknown model: deepseek-9000',
    ]) {
      expect(isModelSelectionError(variant)).toBe(true);
      expect(friendlyErrorMessage(variant)).toMatch(/selected model isn't available/i);
    }
    expect(isModelSelectionError('HTTP 400: {"error":{"message":"messages: field required"}}')).toBe(
      false,
    );
  });

  it('only suggests a shorter prompt for context-length errors and shows real reasons for other 400s', () => {
    const context = friendlyErrorMessage(
      'HTTP 400: {"error":{"message":"This model\'s maximum context length is 128000 tokens.","code":"context_length_exceeded"}}',
    );
    expect(context).toMatch(/too long for this model's context window/i);
    expect(context).toContain('maximum context length is 128000');

    const parameter = friendlyErrorMessage(
      'HTTP 400: {"error":{"message":"Unsupported parameter: reasoning_effort"}}',
    );
    expect(parameter).toMatch(/rejected a request setting/i);
    expect(parameter).toContain('Unsupported parameter: reasoning_effort');

    const generic = friendlyErrorMessage(
      'HTTP 400: {"error":{"message":"messages: field required"}}',
    );
    expect(generic).toMatch(/provider rejected this request/i);
    expect(generic).toContain('messages: field required');
    expect(generic).not.toMatch(/shorter prompt/i);
  });
});

describe('mcpServerHealth', () => {
  it('never shows green for an enabled but unverified or broken server', () => {
    const unverified = mcpServerHealth({ name: 'GitHub', enabled: true });
    expect(unverified.dotClass).not.toContain('success');
    expect(unverified.title).toMatch(/not verified/i);

    const testedBroken = mcpServerHealth({
      name: 'GitHub',
      enabled: true,
      testResult: { toolNames: [], error: 'Connection refused' },
    });
    expect(testedBroken.dotClass).toContain('danger');

    const liveBroken = mcpServerHealth({
      name: 'GitHub',
      enabled: true,
      statusErrors: ['GitHub: Connection timed out'],
    });
    expect(liveBroken.dotClass).toContain('danger');

    const healthy = mcpServerHealth({
      name: 'GitHub',
      enabled: true,
      testResult: { toolNames: ['list_issues'] },
    });
    expect(healthy.dotClass).toContain('success');

    const disabled = mcpServerHealth({ name: 'GitHub', enabled: false });
    expect(disabled.dotClass).not.toContain('success');
  });
});
