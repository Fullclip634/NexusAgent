import { describe, expect, it } from 'vitest';
import {
  createGeminiStreamState,
  handleGeminiStreamLine,
} from '../providers/geminiCli';
import {
  CLI_INSTALL_INFO,
  CLI_TOOL_LABELS,
} from '../lib/cliStatus';
import {
  CLI_PROVIDER_ORDER,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
  getProvider,
} from '../providers/registry';
import type { StreamChunk } from '../providers/types';

function feed(lines: string[]): StreamChunk[] {
  const state = createGeminiStreamState();
  const chunks: StreamChunk[] = [];
  for (const line of lines) {
    handleGeminiStreamLine(line, state, (chunk) => chunks.push(chunk));
  }
  return chunks;
}

describe('Gemini CLI stream parser', () => {
  it('captures the session id and streams assistant deltas', () => {
    const chunks = feed([
      JSON.stringify({ type: 'init', session_id: 'g-123', model: 'gemini-2.5-pro' }),
      JSON.stringify({ type: 'message', role: 'user', content: 'hi' }),
      JSON.stringify({ type: 'message', role: 'assistant', content: 'Hel', delta: true }),
      JSON.stringify({ type: 'message', role: 'assistant', content: 'lo', delta: true }),
    ]);
    expect(chunks).toContainEqual({ type: 'session_id', sessionId: 'g-123' });
    const text = chunks
      .filter((c) => c.type === 'text')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('Hello');
  });

  it('maps tool calls and results to activity rows', () => {
    const chunks = feed([
      JSON.stringify({
        type: 'tool_use',
        tool_name: 'run_shell_command',
        tool_id: 'call-1',
        parameters: { command: 'ls' },
      }),
      JSON.stringify({
        type: 'tool_result',
        tool_name: 'run_shell_command',
        tool_id: 'call-1',
        status: 'success',
        output: 'README.md',
      }),
    ]);
    const activities = chunks.filter((c) => c.type === 'activity').map((c) => c.activity);
    expect(activities[0]).toMatchObject({
      id: 'call-1',
      kind: 'command',
      label: 'run_shell_command',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'call-1',
      status: 'done',
      detail: 'README.md',
    });
  });

  it('reports token usage from the result event and surfaces failures', () => {
    const ok = feed([
      JSON.stringify({
        type: 'result',
        status: 'success',
        stats: { input_tokens: 120, output_tokens: 30, cached: 10, total_tokens: 150 },
      }),
    ]);
    const usage = ok.find((c) => c.type === 'usage');
    expect(usage?.usage).toMatchObject({
      inputTokens: 120,
      outputTokens: 30,
      cachedTokens: 10,
      totalTokens: 150,
    });

    const failed = feed([
      JSON.stringify({ type: 'error', severity: 'error', message: 'API key missing' }),
      JSON.stringify({
        type: 'result',
        status: 'error',
        error: { type: 'auth', message: 'API key missing' },
      }),
    ]);
    expect(failed.find((c) => c.type === 'error')?.error).toBe('API key missing');
  });

  it('registers Gemini CLI with install info and default settings', () => {
    expect(CLI_TOOL_KEYS).toContain('gemini');
    expect(CLI_PROVIDER_ORDER).toContain('gemini-cli');
    expect(DEFAULT_CLI_SETTINGS.gemini).toEqual({ binaryPath: '', customArgs: '' });
    expect(getProvider('gemini-cli').shortName).toBe('Gemini CLI');
    expect(CLI_TOOL_LABELS.gemini).toBe('Gemini CLI');
    expect(CLI_INSTALL_INFO.gemini.command).toBe('npm install -g @google/gemini-cli');
  });
});
