import { describe, expect, it } from 'vitest';
import {
  createClaudeStreamState,
  handleClaudeJsonLine,
} from '../providers/claudeCli';
import { buildCliPrompt, splitCustomArgs } from '../providers/cliBridge';
import { readSseStream, type SseEvent } from '../providers/sse';
import type { StreamChunk } from '../providers/types';

describe('handleClaudeJsonLine', () => {
  it('deduplicates stream_event deltas against the subsequent assistant frame', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    const emit = (c: StreamChunk) => chunks.push(c);

    handleClaudeJsonLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_start' },
      }),
      state,
      emit,
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'stream_event',
        event: { delta: { type: 'text_delta', text: 'Hello ' } },
      }),
      state,
      emit,
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'stream_event',
        event: { delta: { type: 'text_delta', text: 'world' } },
      }),
      state,
      emit,
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Hello world' }] },
      }),
      state,
      emit,
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({ type: 'result', result: 'Hello world' }),
      state,
      emit,
      () => {},
    );

    expect(chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('')).toBe(
      'Hello world',
    );
  });

  it('emits result text when no assistant or delta text streamed', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({ type: 'result', result: 'Fallback answer' }),
      state,
      (c) => chunks.push(c),
      () => {},
    );

    expect(chunks).toEqual([{ type: 'text', delta: 'Fallback answer' }]);
  });

  it('formats tool_use events and emits non-JSON fallback lines', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    const fallback: string[] = [];

    handleClaudeJsonLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Read', input: { path: 'a.ts' } }],
        },
      }),
      state,
      (c) => chunks.push(c),
      (t) => fallback.push(t),
    );
    handleClaudeJsonLine('plain text output', state, (c) => chunks.push(c), (t) =>
      fallback.push(t),
    );

    const activity = chunks.find((c) => c.type === 'activity');
    expect(activity?.activity).toMatchObject({
      kind: 'tool',
      label: 'Read',
      status: 'running',
    });
    const thinking = chunks.find((c) => c.type === 'thinking');
    expect(thinking?.delta).toContain('[Tool] Read');
    expect(fallback).toEqual(['plain text output\n']);
  });
});

describe('cliBridge helpers', () => {
  it('includes system prompt, prior turns, attachments, and latest prompt', () => {
    const prompt = buildCliPrompt(
      [
        { role: 'user', content: 'old question' },
        { role: 'assistant', content: 'old answer' },
        { role: 'user', content: 'latest request' },
      ],
      {
        workspacePath: '/repo',
        fileTreeSummary: ['src/app.ts'],
        attachedFiles: [{ relativePath: 'src/app.ts', content: 'const x = 1;' }],
      },
      'SYSTEM INSTRUCTIONS',
    );

    expect(prompt).toContain('SYSTEM INSTRUCTIONS');
    expect(prompt).toContain('Recent conversation context:');
    expect(prompt).toContain('old question');
    expect(prompt).toContain('--- src/app.ts ---');
    expect(prompt).toContain('latest request');
  });

  it('splits custom args preserving quoted strings', () => {
    expect(splitCustomArgs(`-p "{{prompt}}" --model 'sonnet 4'`)).toEqual([
      '-p',
      '{{prompt}}',
      '--model',
      'sonnet 4',
    ]);
    expect(splitCustomArgs('   ')).toBeUndefined();
  });
});

describe('readSseStream', () => {
  it('parses CRLF frames, comments, custom events, and multiline data', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(': keep-alive\r\nevent: delta\r\ndata: line1\r\ndata: line2\r\n\r\n'),
        );
        controller.enqueue(encoder.encode('data: final'));
        controller.close();
      },
    });

    const events: SseEvent[] = [];
    await readSseStream(stream, (e) => events.push(e));
    expect(events).toEqual([
      { event: 'delta', data: 'line1\nline2' },
      { event: 'message', data: 'final' },
    ]);
  });
});
