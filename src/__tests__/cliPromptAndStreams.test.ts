import { describe, expect, it } from 'vitest';
import { buildCliPrompt } from '../providers/cliBridge';
import { createClaudeStreamState, handleClaudeJsonLine } from '../providers/claudeCli';
import { createCodexStreamState, handleCodexStreamLine } from '../providers/codexCli';
import {
  createAntigravityStreamState,
  handleAntigravityStreamLine,
} from '../providers/antigravityCli';
import type { StreamChunk } from '../providers/types';

const wsCtx = {
  workspacePath: '/repo',
  fileTreeSummary: ['src/a.ts'],
  attachedFiles: [{ relativePath: 'src/a.ts', content: 'export const a = 1;' }],
};

describe('CLI prompt construction with session resume', () => {
  it('omits duplicated prior turns and system prompt when resuming CLI session', () => {
    const msgs = [
      { role: 'user' as const, content: 'first question' },
      { role: 'assistant' as const, content: 'first answer' },
      { role: 'user' as const, content: 'follow-up question' },
    ];
    const fresh = buildCliPrompt(msgs, wsCtx, 'SYSTEM PROMPT');
    expect(fresh).toContain('SYSTEM PROMPT');
    expect(fresh).toContain('Recent conversation context:');
    expect(fresh).toContain('first question');

    const resumed = buildCliPrompt(msgs, wsCtx, 'SYSTEM PROMPT', { isResume: true });
    expect(resumed).toContain('follow-up question');
    expect(resumed).toContain('src/a.ts');
    expect(resumed).not.toContain('SYSTEM PROMPT');
    expect(resumed).not.toContain('Recent conversation context:');
    expect(resumed).not.toContain('first question');
  });
});

describe('Claude stream JSON parser robustness', () => {
  it('surfaces plain JSON answers instead of dropping them', () => {
    const s = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    handleClaudeJsonLine('{"answer": 42, "status": "ok"}', s, (c) => chunks.push(c), (t) =>
      chunks.push({ type: 'text', delta: t }),
    );
    const text = chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('');
    expect(text).toContain('"answer": 42');
    expect(s.streamedAnyText).toBe(true);
  });

  it('emits result error events even after partial text and forwards usage', () => {
    const s = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'partial' } } }),
      s, (c) => chunks.push(c), () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'max turns reached', usage: { input_tokens: 100, output_tokens: 20 } }),
      s, (c) => chunks.push(c), () => {},
    );
    expect(chunks.some((c) => c.type === 'error' && c.error === 'max turns reached')).toBe(true);
    expect(chunks.some((c) => c.type === 'usage' && c.usage?.inputTokens === 100)).toBe(true);
  });
});

describe('Codex and Antigravity structured stream parsers', () => {
  it('parses Codex JSONL thread, message, reasoning, usage, and failure events', () => {
    const s = createCodexStreamState();
    const chunks: StreamChunk[] = [];
    handleCodexStreamLine(JSON.stringify({ type: 'thread.started', thread_id: 'th-123' }), s, (c) => chunks.push(c));
    handleCodexStreamLine(JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'thinking' } }), s, (c) => chunks.push(c));
    handleCodexStreamLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Hello Codex' } }), s, (c) => chunks.push(c));
    handleCodexStreamLine(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, output_tokens: 10 } }), s, (c) => chunks.push(c));
    handleCodexStreamLine(JSON.stringify({ type: 'turn.failed', error: { message: 'sandbox denied' } }), s, (c) => chunks.push(c));

    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('th-123');
    expect(chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('')).toBe('Hello Codex');
    expect(chunks.some((c) => c.type === 'thinking' && c.delta?.includes('thinking'))).toBe(true);
    expect(chunks.some((c) => c.type === 'usage' && c.usage?.outputTokens === 10)).toBe(true);
    expect(chunks.some((c) => c.type === 'error' && c.error === 'sandbox denied')).toBe(true);
  });

  it('parses Antigravity stream-json init, step_update, result, and error events', () => {
    const s = createAntigravityStreamState();
    const chunks: StreamChunk[] = [];
    handleAntigravityStreamLine(JSON.stringify({ event: 'init', conversation_id: 'conv-1', init: {} }), s, (c) => chunks.push(c));
    handleAntigravityStreamLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hello ' } }), s, (c) => chunks.push(c));
    handleAntigravityStreamLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'AGY' } }), s, (c) => chunks.push(c));
    handleAntigravityStreamLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Hello AGY', usage: { input_tokens: 10, output_tokens: 5 } } }), s, (c) => chunks.push(c));

    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('conv-1');
    expect(chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('')).toBe('Hello AGY');
    expect(chunks.some((c) => c.type === 'usage' && c.usage?.totalTokens === undefined && c.usage?.inputTokens === 10)).toBe(true);

    const s2 = createAntigravityStreamState();
    const errChunks: StreamChunk[] = [];
    handleAntigravityStreamLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'rate limited' } }), s2, (c) => errChunks.push(c));
    expect(errChunks.some((c) => c.type === 'error' && c.error === 'rate limited')).toBe(true);
  });
});
