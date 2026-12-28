import { describe, expect, it } from 'vitest';
import { friendlyErrorMessage } from '../lib/errors';
import { mcpServerHealth } from '../lib/mcpStatus';

describe('friendlyErrorMessage', () => {
  it('translates raw network and HTTP failures into plain language', () => {
    expect(friendlyErrorMessage('Failed to fetch')).toMatch(/could not reach the provider/i);
    expect(friendlyErrorMessage('HTTP 401: {"error":{"message":"invalid api key"}}')).toMatch(
      /api key was rejected/i,
    );
    expect(friendlyErrorMessage('HTTP 429: rate limit exceeded')).toMatch(/rate-limiting/i);
    expect(friendlyErrorMessage('HTTP 503 Service Unavailable')).toMatch(/temporarily unavailable/i);
    expect(friendlyErrorMessage('spawn claude ENOENT: os error 2')).toMatch(/cli path/i);
  });

  it('keeps already-friendly messages intact', () => {
    const friendly = 'Opening a sign-in terminal requires the NexusAgent desktop app.';
    expect(friendlyErrorMessage(friendly)).toBe(friendly);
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
