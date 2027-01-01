import { describe, expect, it } from 'vitest';
import {
  createCursorStreamState,
  cursorCliProvider,
  handleCursorStreamLine,
} from '../providers/cursorCli';
import {
  createGrokStreamState,
  grokCliProvider,
  handleGrokStreamLine,
} from '../providers/grokCli';
import {
  CLI_PROVIDER_BY_TOOL,
  CLI_PROVIDER_ORDER,
  CLI_TOOL_BY_PROVIDER,
  CLI_TOOL_KEYS,
  DEFAULT_CLI_SETTINGS,
  getProvider,
  PROVIDER_REGISTRY,
} from '../providers/registry';
import { CLI_INSTALL_INFO, CLI_TOOL_LABELS } from '../lib/cliStatus';
import { CLI_META } from '../components/settings/cliMeta';
import { getFallbackCliInvocationPreviews } from '../providers/cliBridge';
import type { StreamChunk } from '../providers/types';

function collect() {
  const chunks: StreamChunk[] = [];
  return { chunks, onChunk: (chunk: StreamChunk) => chunks.push(chunk) };
}

describe('Cursor CLI stream-json parser', () => {
  const init = JSON.stringify({
    type: 'system',
    subtype: 'init',
    session_id: 'sess-1',
    model: 'gpt-5.3-codex-low',
    permissionMode: 'default',
  });

  it('reads the session id and streams only the timestamped, non-duplicate partial deltas', () => {
    const state = createCursorStreamState(true);
    const { chunks, onChunk } = collect();
    handleCursorStreamLine(init, state, onChunk);
    // New text: timestamp present, no model_call_id.
    handleCursorStreamLine(
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 1000,
        message: { content: [{ type: 'text', text: 'Hello' }] },
      }),
      state,
      onChunk,
    );
    handleCursorStreamLine(
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 1100,
        message: { content: [{ type: 'text', text: ' world' }] },
      }),
      state,
      onChunk,
    );
    // Duplicate flush before a tool call (has model_call_id) — skipped.
    handleCursorStreamLine(
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 1200,
        model_call_id: 'mc-1',
        message: { content: [{ type: 'text', text: 'Hello world' }] },
      }),
      state,
      onChunk,
    );
    // Final flush at end of turn (no timestamp) — skipped.
    handleCursorStreamLine(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Hello world' }] },
      }),
      state,
      onChunk,
    );
    const text = chunks
      .filter((c) => c.type === 'text')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('Hello world');
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('sess-1');
    expect(state.sessionId).toBe('sess-1');
  });

  it('treats non-partial assistant events as complete message segments', () => {
    const state = createCursorStreamState(false);
    const { chunks, onChunk } = collect();
    const segment = (text: string) =>
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    handleCursorStreamLine(segment('First part.'), state, onChunk);
    handleCursorStreamLine(segment('Second part.'), state, onChunk);
    // Terminal result repeats the whole text and must not be appended again.
    handleCursorStreamLine(
      JSON.stringify({ type: 'result', subtype: 'success', result: 'First part.Second part.' }),
      state,
      onChunk,
    );
    const text = chunks
      .filter((c) => c.type === 'text')
      .map((c) => c.delta)
      .join('');
    expect(text).toContain('First part.');
    expect(text).toContain('Second part.');
    expect(text).not.toContain('First part.Second part.First');
  });

  it('uses the terminal result text when nothing was streamed', () => {
    const state = createCursorStreamState(true);
    const { chunks, onChunk } = collect();
    handleCursorStreamLine(
      JSON.stringify({ type: 'result', subtype: 'success', result: 'Only at the end' }),
      state,
      onChunk,
    );
    expect(chunks.filter((c) => c.type === 'text').map((c) => c.delta)).toEqual(['Only at the end']);
  });

  it('maps tool calls to running/done activities and errors to error chunks', () => {
    const state = createCursorStreamState(true);
    const { chunks, onChunk } = collect();
    handleCursorStreamLine(
      JSON.stringify({
        type: 'tool_call',
        subtype: 'started',
        call_id: 'call-1',
        tool_call: { writeToolCall: { args: { path: 'src/a.ts' } } },
      }),
      state,
      onChunk,
    );
    handleCursorStreamLine(
      JSON.stringify({
        type: 'tool_call',
        subtype: 'completed',
        call_id: 'call-1',
        tool_call: {
          writeToolCall: {
            args: { path: 'src/a.ts' },
            result: { success: { path: '/repo/src/a.ts', linesCreated: 3 } },
          },
        },
      }),
      state,
      onChunk,
    );
    const activities = chunks.filter((c) => c.type === 'activity');
    expect(activities[0].activity).toMatchObject({
      id: 'call-1',
      kind: 'file',
      status: 'running',
      detail: 'src/a.ts',
    });
    expect(activities[1].activity).toMatchObject({ id: 'call-1', status: 'done' });

    handleCursorStreamLine(
      JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'Auth failed' }),
      state,
      onChunk,
    );
    expect(chunks.find((c) => c.type === 'error')?.error).toContain('Auth failed');
  });

  it('reads the generic function-style tool call shape', () => {
    const state = createCursorStreamState(true);
    const { chunks, onChunk } = collect();
    handleCursorStreamLine(
      JSON.stringify({
        type: 'tool_call',
        subtype: 'started',
        call_id: 'fn-1',
        tool_call: {
          function: { name: 'run_command', arguments: '{"command":"npm test"}' },
        },
      }),
      state,
      onChunk,
    );
    expect(chunks[0].activity).toMatchObject({
      id: 'fn-1',
      kind: 'command',
      label: 'run_command',
      detail: 'npm test',
      status: 'running',
    });
  });
});

describe('Grok Build CLI streaming-json parser', () => {
  it('streams text and thought, accumulates usage and tracks the session', () => {
    const state = createGrokStreamState();
    const { chunks, onChunk } = collect();
    handleGrokStreamLine('{"type":"available_commands","commands":["review"]}', state, onChunk);
    handleGrokStreamLine('{"type":"thought","data":"Thinking..."}', state, onChunk);
    handleGrokStreamLine('{"type":"text","data":"Hello"}', state, onChunk);
    handleGrokStreamLine('{"type":"text","data":" there"}', state, onChunk);
    handleGrokStreamLine(
      JSON.stringify({
        type: 'usage',
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 },
      }),
      state,
      onChunk,
    );
    handleGrokStreamLine(
      JSON.stringify({
        type: 'usage',
        usage: { input_tokens: 200, output_tokens: 10, cache_read_input_tokens: 0 },
      }),
      state,
      onChunk,
    );
    handleGrokStreamLine(
      JSON.stringify({ type: 'end', stopReason: 'end_turn', sessionId: 'grok-sess-1' }),
      state,
      onChunk,
    );
    expect(chunks.filter((c) => c.type === 'thinking').map((c) => c.delta).join('')).toBe(
      'Thinking...',
    );
    expect(chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('')).toBe('Hello there');
    const usage = chunks.filter((c) => c.type === 'usage');
    expect(usage.at(-1)?.usage).toMatchObject({
      inputTokens: 300,
      outputTokens: 30,
      cachedTokens: 5,
      contextTokens: 200,
    });
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('grok-sess-1');
  });

  it('maps tool_call / tool_call_update events to activities', () => {
    const state = createGrokStreamState();
    const { chunks, onChunk } = collect();
    handleGrokStreamLine(
      JSON.stringify({
        type: 'tool_call',
        toolCallId: 'call_1',
        title: 'Read',
        kind: 'read',
        status: 'in_progress',
        toolName: 'read_file',
        rawInput: { path: 'src/main.rs' },
      }),
      state,
      onChunk,
    );
    handleGrokStreamLine(
      JSON.stringify({
        type: 'tool_call_update',
        toolCallId: 'call_1',
        status: 'completed',
        rawOutput: { lines: 42 },
      }),
      state,
      onChunk,
    );
    const activities = chunks.filter((c) => c.type === 'activity');
    expect(activities[0].activity).toMatchObject({
      id: 'call_1',
      kind: 'file',
      label: 'Read',
      detail: 'src/main.rs',
      status: 'running',
    });
    expect(activities[1].activity).toMatchObject({ id: 'call_1', kind: 'file', status: 'done' });
    // Structured output without readable text keeps the row's original detail.
    expect(activities[1].activity?.detail).toBeUndefined();
  });

  it('accepts the single-object json format and surfaces error events', () => {
    const state = createGrokStreamState();
    const { chunks, onChunk } = collect();
    handleGrokStreamLine(
      JSON.stringify({
        text: 'Final answer',
        stopReason: 'EndTurn',
        sessionId: 'abc123',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
      state,
      onChunk,
    );
    expect(chunks.find((c) => c.type === 'text')?.delta).toBe('Final answer');
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('abc123');

    const failed = createGrokStreamState();
    const err = collect();
    handleGrokStreamLine(
      JSON.stringify({ type: 'error', message: 'Internal error: 401 Unauthorized' }),
      failed,
      err.onChunk,
    );
    expect(err.chunks.find((c) => c.type === 'error')?.error).toContain('401');
  });
});

describe('Cursor and Grok CLI registration', () => {
  it('registers both CLIs like every other local AI app', () => {
    expect(CLI_TOOL_KEYS).toContain('cursor');
    expect(CLI_TOOL_KEYS).toContain('grok');
    expect(CLI_PROVIDER_ORDER).toContain('cursor-cli');
    expect(CLI_PROVIDER_ORDER).toContain('grok-cli');
    expect(CLI_PROVIDER_BY_TOOL.cursor).toBe('cursor-cli');
    expect(CLI_PROVIDER_BY_TOOL.grok).toBe('grok-cli');
    expect(CLI_TOOL_BY_PROVIDER['cursor-cli']).toBe('cursor');
    expect(CLI_TOOL_BY_PROVIDER['grok-cli']).toBe('grok');
    expect(PROVIDER_REGISTRY['cursor-cli']).toBe(cursorCliProvider);
    expect(PROVIDER_REGISTRY['grok-cli']).toBe(grokCliProvider);
    expect(getProvider('cursor-cli').shortName).toBe('Cursor CLI');
    expect(getProvider('grok-cli').shortName).toBe('Grok Build CLI');
    expect(cursorCliProvider.capabilities.cliToolKey).toBe('cursor');
    expect(grokCliProvider.capabilities.cliToolKey).toBe('grok');
    expect(DEFAULT_CLI_SETTINGS.cursor).toEqual({ binaryPath: '', customArgs: '' });
    expect(DEFAULT_CLI_SETTINGS.grok).toEqual({ binaryPath: '', customArgs: '' });
    expect(Object.keys(CLI_TOOL_LABELS)).toEqual(expect.arrayContaining(['cursor', 'grok']));
    expect(Object.keys(CLI_INSTALL_INFO)).toEqual(expect.arrayContaining(['cursor', 'grok']));
    expect(CLI_INSTALL_INFO.cursor.command).toBe('curl https://cursor.com/install -fsS | bash');
    expect(CLI_INSTALL_INFO.grok.command).toBe(
      'curl -fsSL https://x.ai/cli/unified/install.sh | bash',
    );
    expect(Object.keys(CLI_META)).toEqual(expect.arrayContaining(['cursor', 'grok']));
  });

  it('falls back to the documented invocations outside Tauri', () => {
    const cursor = getFallbackCliInvocationPreviews('cursor', 'plan');
    expect(cursor[0].binary).toBe('cursor-agent');
    expect(cursor[0].args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--stream-partial-output',
      '--trust',
      '--mode',
      'plan',
      '--',
      '{{prompt}}',
    ]);
    const cursorAuto = getFallbackCliInvocationPreviews('cursor', 'auto_edit');
    expect(cursorAuto[0].args).not.toContain('--force');

    const grok = getFallbackCliInvocationPreviews('grok', 'full_auto');
    expect(grok[0].binary).toBe('grok');
    expect(grok[0].args).toEqual([
      '--output-format',
      'streaming-json',
      '--no-auto-update',
      '--always-approve',
      '--single={{prompt}}',
    ]);
    const grokAuto = getFallbackCliInvocationPreviews('grok', 'auto_edit');
    expect(grokAuto[0].args).toEqual(
      expect.arrayContaining(['--allow', 'Edit', '--allow', 'Write']),
    );
  });
});
