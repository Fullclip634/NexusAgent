import { describe, expect, it } from 'vitest';
import {
  createHermesStreamState,
  handleHermesStreamLine,
} from '../providers/hermesCli';
import { createPiStreamState, handlePiStreamLine } from '../providers/piCli';
import { CLI_INSTALL_INFO, CLI_TOOL_LABELS } from '../lib/cliStatus';
import {
  CLI_PROVIDER_ORDER,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
  getProvider,
} from '../providers/registry';
import type { StreamChunk } from '../providers/types';

function feedPi(lines: string[]): StreamChunk[] {
  const state = createPiStreamState();
  const chunks: StreamChunk[] = [];
  for (const line of lines) {
    handlePiStreamLine(line, state, (chunk) => chunks.push(chunk));
  }
  return chunks;
}

function feedHermes(lines: string[]): StreamChunk[] {
  const state = createHermesStreamState();
  const chunks: StreamChunk[] = [];
  for (const line of lines) {
    handleHermesStreamLine(line, state, (chunk) => chunks.push(chunk));
  }
  return chunks;
}

const textOf = (chunks: StreamChunk[]) =>
  chunks
    .filter((c) => c.type === 'text')
    .map((c) => c.delta)
    .join('');

describe('Pi CLI stream parser', () => {
  it('captures the session id and streams text and thinking deltas', () => {
    const chunks = feedPi([
      JSON.stringify({ type: 'session', version: 3, id: 'pi-123', cwd: '/tmp' }),
      JSON.stringify({ type: 'agent_start' }),
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Hmm' },
      }),
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'Hel' },
      }),
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'lo' },
      }),
      JSON.stringify({ type: 'turn_start' }),
    ]);
    expect(chunks).toContainEqual({ type: 'session_id', sessionId: 'pi-123' });
    expect(textOf(chunks)).toBe('Hello');
    expect(chunks).toContainEqual({ type: 'thinking', delta: 'Hmm' });
  });

  it('maps tool execution events to activity rows with output', () => {
    const chunks = feedPi([
      JSON.stringify({
        type: 'tool_execution_start',
        toolCallId: 'call-1',
        toolName: 'bash',
        args: { command: 'ls' },
      }),
      JSON.stringify({
        type: 'tool_execution_end',
        toolCallId: 'call-1',
        toolName: 'bash',
        result: { content: [{ type: 'text', text: 'README.md' }] },
        isError: false,
      }),
    ]);
    const activities = chunks.filter((c) => c.type === 'activity').map((c) => c.activity);
    expect(activities[0]).toMatchObject({
      id: 'call-1',
      kind: 'tool',
      label: 'bash',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'call-1',
      status: 'done',
      detail: 'README.md',
    });
  });

  it('reports usage from message_end and errors from stopReason', () => {
    const ok = feedPi([
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: 'stop',
          usage: { input: 100, output: 20, cacheRead: 5, totalTokens: 125 },
        },
      }),
    ]);
    expect(ok.find((c) => c.type === 'usage')?.usage).toMatchObject({
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 5,
      totalTokens: 125,
    });

    const failed = feedPi([
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'error',
          errorMessage: '401: missing API key',
          content: [],
        },
      }),
    ]);
    expect(failed.find((c) => c.type === 'error')?.error).toContain('401');
  });

  it('forwards plain text when Pi runs without JSON mode', () => {
    const chunks = feedPi(['plain answer line']);
    expect(textOf(chunks)).toBe('plain answer line\n');
  });
});

describe('Hermes CLI stream parser', () => {
  it('parses system/init, text deltas, tool calls and the result envelope', () => {
    const chunks = feedHermes([
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        model: 'anthropic/claude-sonnet-4',
        session_id: 'h-1',
      }),
      JSON.stringify({ type: 'text', text: 'Hi ' }),
      JSON.stringify({ type: 'text', text: 'there' }),
      JSON.stringify({
        type: 'tool_use',
        name: 'terminal',
        tool_call_id: 'tc-1',
        input: { command: 'pwd' },
      }),
      JSON.stringify({
        type: 'tool_result',
        name: 'terminal',
        tool_call_id: 'tc-1',
        output: '/workspace',
        is_error: false,
      }),
      JSON.stringify({
        type: 'result',
        session_id: 'h-1',
        exit_code: 0,
        text: 'Hi there',
        tokens: { input: 50, output: 8, total: 58, cache_read: 2 },
      }),
    ]);
    expect(chunks).toContainEqual({ type: 'session_id', sessionId: 'h-1' });
    expect(textOf(chunks)).toBe('Hi there');
    const activities = chunks.filter((c) => c.type === 'activity').map((c) => c.activity);
    expect(activities[0]).toMatchObject({
      id: 'tc-1',
      label: 'terminal',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'tc-1',
      status: 'done',
      detail: '/workspace',
    });
    expect(chunks.find((c) => c.type === 'usage')?.usage).toMatchObject({
      inputTokens: 50,
      outputTokens: 8,
      totalTokens: 58,
      cachedTokens: 2,
    });
  });

  it('emits result text once when no deltas were streamed', () => {
    const chunks = feedHermes([
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'h-2' }),
      JSON.stringify({ type: 'result', exit_code: 0, text: 'final answer', session_id: 'h-2' }),
    ]);
    expect(textOf(chunks)).toBe('final answer');
  });

  it('surfaces result errors and non-zero exit codes', () => {
    const auth = feedHermes([
      JSON.stringify({ type: 'result', exit_code: 1, error: 'HTTP 401: invalid API key' }),
    ]);
    expect(auth.find((c) => c.type === 'error')?.error).toContain('401');

    const crashed = feedHermes([
      JSON.stringify({ type: 'result', exit_code: 2, text: '' }),
    ]);
    expect(crashed.find((c) => c.type === 'error')?.error).toContain('exit code 2');
  });

  it('falls back to plain -Q output on builds without --format', () => {
    const chunks = feedHermes(['The answer is 42.', 'session_id: h-3']);
    expect(textOf(chunks)).toContain('The answer is 42.');
    expect(chunks).toContainEqual({ type: 'session_id', sessionId: 'h-3' });

    const failed = feedHermes(['HTTP 401: invalid API key']);
    expect(failed.find((c) => c.type === 'error')?.error).toContain('401');
  });
});

describe('Kilo, Pi and Hermes registration', () => {
  it('registers each new CLI with settings, labels and install info', () => {
    const expected = [
      {
        tool: 'kilo',
        provider: 'kilo-cli',
        shortName: 'Kilo Code CLI',
        label: 'Kilo Code CLI',
        command: 'npm install -g @kilocode/cli',
      },
      {
        tool: 'pi',
        provider: 'pi-cli',
        shortName: 'Pi CLI',
        label: 'Pi CLI',
        command: 'npm install -g @earendil-works/pi-coding-agent',
      },
      {
        tool: 'hermes',
        provider: 'hermes-cli',
        shortName: 'Hermes Agent CLI',
        label: 'Hermes Agent CLI',
        command: 'curl -fsSL https://hermesagent.com/install.sh | bash',
      },
    ] as const;
    for (const item of expected) {
      expect(CLI_TOOL_KEYS).toContain(item.tool);
      expect(CLI_PROVIDER_ORDER).toContain(item.provider);
      expect(DEFAULT_CLI_SETTINGS[item.tool]).toEqual({ binaryPath: '', customArgs: '' });
      expect(getProvider(item.provider).shortName).toBe(item.shortName);
      expect(CLI_TOOL_LABELS[item.tool]).toBe(item.label);
      expect(CLI_INSTALL_INFO[item.tool].command).toBe(item.command);
    }
  });
});
