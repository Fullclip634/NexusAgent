import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  apiFetch: apiFetchMock,
  isTauriRuntime: () => false,
}));

import { openaiProvider } from '../providers/openai';
import { anthropicProvider } from '../providers/anthropic';
import { geminiProvider } from '../providers/gemini';
import { getProvider } from '../providers/registry';
import { createClaudeStreamState, handleClaudeJsonLine } from '../providers/claudeCli';
import { createClineStreamState, handleClineStreamLine } from '../providers/clineCli';
import { createCopilotStreamState, handleCopilotStreamLine } from '../providers/copilotCli';
import { createOpenCodeStreamState, handleOpenCodeStreamLine } from '../providers/opencodeCli';
import { createCodexStreamState, handleCodexStreamLine } from '../providers/codexCli';
import type { ModelConfig, StreamChunk, WorkspaceContext } from '../providers/types';

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

const baseCfg: ModelConfig = {
  providerId: 'openai',
  model: 'gpt-5.1',
  apiKey: 'sk-test',
  baseUrl: 'https://api.openai.com/v1',
  temperature: 0.5,
  maxTokens: 12000,
  systemPrompt: 'Be concise',
};

const ws: WorkspaceContext = {
  workspacePath: '/repo',
  fileTreeSummary: [],
  attachedFiles: [],
};

async function collect(
  provider: { sendMessage: typeof openaiProvider.sendMessage },
  cfg: ModelConfig,
  frames: string[],
  workspace: WorkspaceContext = ws,
): Promise<StreamChunk[]> {
  apiFetchMock.mockResolvedValueOnce(sseResponse(frames));
  const chunks: StreamChunk[] = [];
  await provider.sendMessage([{ role: 'user', content: 'hello' }], cfg, workspace, (c) =>
    chunks.push(c),
  );
  return chunks;
}

beforeEach(() => {
  apiFetchMock.mockReset();
});

describe('OpenAI Chat Completions stream integrity', () => {
  it('reports an error instead of done when the stream ends without finish_reason or [DONE]', async () => {
    const chunks = await collect(openaiProvider, baseCfg, [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`,
    ]);
    expect(chunks.some((c) => c.type === 'text' && c.delta === 'partial')).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(true);
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });

  it('accepts a clean EOF when finish_reason was received without [DONE]', async () => {
    const chunks = await collect(openaiProvider, baseCfg, [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
    ]);
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
    expect(chunks[chunks.length - 1].type).toBe('done');
  });

  it('retries once without stream_options when the endpoint rejects it with HTTP 400', async () => {
    apiFetchMock
      .mockResolvedValueOnce(
        new Response('unknown field: stream_options', { status: 400 }),
      )
      .mockResolvedValueOnce(
        sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ]),
      );
    const chunks: StreamChunk[] = [];
    await openaiProvider.sendMessage([{ role: 'user', content: 'hi' }], baseCfg, ws, (c) =>
      chunks.push(c),
    );
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    const secondBody = JSON.parse((apiFetchMock.mock.calls[1][1] as RequestInit).body as string);
    expect(firstBody.stream_options).toEqual({ include_usage: true });
    expect(secondBody.stream_options).toBeUndefined();
    expect(chunks.some((c) => c.type === 'thinking' && c.delta?.includes('stream_options'))).toBe(
      true,
    );
    expect(chunks[chunks.length - 1].type).toBe('done');
  });

  it('dynamic openai-compatible providers get their own vision + usage-streaming capabilities', async () => {
    const dynamic = getProvider('openai-compatible:acme');
    expect(dynamic.capabilities.supportsVision).toBe(true);
    const cfg: ModelConfig = {
      ...baseCfg,
      providerId: 'openai-compatible:acme',
      model: 'acme-vision-1',
      baseUrl: 'https://acme.test/v1',
    };
    apiFetchMock.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ]),
    );
    await dynamic.sendMessage(
      [
        {
          role: 'user',
          content: 'what is this?',
          attachedImages: [{ data: 'QUJD', mimeType: 'image/png' }],
        },
      ],
      cfg,
      ws,
      () => undefined,
    );
    const body = JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(JSON.stringify(body.messages)).toContain('data:image/png;base64,QUJD');
  });
});

describe('OpenAI Responses API stream integrity', () => {
  const responsesCfg: ModelConfig = { ...baseCfg, openAiApiStyle: 'responses' };

  it('sends stateless reasoning options and emits response.failed as an error without done', async () => {
    const chunks = await collect(openaiProvider, responsesCfg, [
      `data: ${JSON.stringify({ type: 'response.failed', response: { error: { message: 'boom' } } })}\n\n`,
    ]);
    const body = JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.store).toBe(false);
    expect(body.include).toEqual(['reasoning.encrypted_content']);
    expect(chunks.some((c) => c.type === 'error' && c.error === 'boom')).toBe(true);
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });

  it('reports an error when the Responses stream ends without response.completed', async () => {
    const chunks = await collect(openaiProvider, responsesCfg, [
      `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'partial' })}\n\n`,
    ]);
    expect(chunks.some((c) => c.type === 'error')).toBe(true);
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });

  it('replays ordered reasoning + function_call items and surfaces incomplete responses', async () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [] };
    const fnCall = {
      type: 'function_call',
      id: 'fc_1',
      call_id: 'call_1',
      name: 'read_file',
      arguments: '{"path":"a.ts"}',
    };
    const chunks = await collect(openaiProvider, responsesCfg, [
      `data: ${JSON.stringify({ type: 'response.output_item.done', item: reasoning })}\n\n`,
      `data: ${JSON.stringify({ type: 'response.output_item.done', item: fnCall })}\n\n`,
      `data: ${JSON.stringify({
        type: 'response.completed',
        response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
      })}\n\n`,
    ]);
    const toolChunk = chunks.find((c) => c.type === 'tool_calls');
    expect(toolChunk?.toolCalls?.[0].name).toBe('read_file');
    expect(toolChunk?.responseOutputItems).toEqual([reasoning, fnCall]);
    expect(chunks.some((c) => c.type === 'text' && c.delta?.includes('incomplete'))).toBe(true);
    expect(chunks[chunks.length - 1].type).toBe('done');
  });
});

describe('Anthropic stream integrity', () => {
  const anthCfg: ModelConfig = {
    ...baseCfg,
    providerId: 'anthropic',
    model: 'claude-sonnet-4-6',
  };

  it('reports an error when the stream ends without message_stop or stop_reason', async () => {
    const chunks = await collect(anthropicProvider, anthCfg, [
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } })}\n\n`,
    ]);
    expect(chunks.some((c) => c.type === 'error')).toBe(true);
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });

  it('propagates cache_read_input_tokens as cachedTokens and notes max_tokens truncation', async () => {
    const chunks = await collect(anthropicProvider, anthCfg, [
      `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 12, cache_read_input_tokens: 3 } } })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Answer' } })}\n\n`,
      `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 9, cache_read_input_tokens: 4 } })}\n\n`,
      `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
    ]);
    expect(chunks.some((c) => c.type === 'usage' && c.usage?.cachedTokens === 4)).toBe(true);
    expect(chunks.some((c) => c.type === 'text' && c.delta?.includes('truncated'))).toBe(true);
    expect(chunks[chunks.length - 1].type).toBe('done');
  });
});

describe('Gemini stream integrity', () => {
  const gemCfg: ModelConfig = {
    ...baseCfg,
    providerId: 'gemini',
    model: 'gemini-2.5-pro',
  };

  it('requests thought summaries, notes MAX_TOKENS truncation, and carries thoughtSignature forward', async () => {
    const chunks = await collect(geminiProvider, gemCfg, [
      `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: 'thinking...', thought: true, thoughtSignature: 'sigA' }],
            },
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'read_file', args: { path: 'x' } } }] },
            finishReason: 'MAX_TOKENS',
          },
        ],
      })}\n\n`,
    ]);
    const body = JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.generationConfig.thinkingConfig).toEqual({ includeThoughts: true });
    const toolChunk = chunks.find((c) => c.type === 'tool_calls');
    expect(toolChunk?.toolCalls?.[0].thoughtSignature).toBe('sigA');
    expect(chunks.some((c) => c.type === 'text' && c.delta?.includes('MAX_TOKENS'))).toBe(true);
    expect(chunks[chunks.length - 1].type).toBe('done');
  });

  it('errors when Gemini ends without finishReason', async () => {
    const chunks = await collect(geminiProvider, gemCfg, [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'partial' }] } }] })}\n\n`,
    ]);
    expect(chunks.some((c) => c.type === 'error')).toBe(true);
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });
});

function lineRunner(handler: (line: string, onChunk: (c: StreamChunk) => void) => void) {
  const chunks: StreamChunk[] = [];
  return {
    chunks,
    push: (line: string) => handler(line, (c) => chunks.push(c)),
  };
}

describe('Cline CLI parser (3.0.x NDJSON)', () => {
  it('never echoes hook_event or envelope JSON into chat text', () => {
    const state = createClineStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClineStreamLine(line, state, cb));
    push(JSON.stringify({ ts: 1, type: 'hook_event', event: { name: 'TaskStart' } }));
    push(JSON.stringify({ ts: 2, type: 'agent_event', event: { type: 'iteration_start' } }));
    push(JSON.stringify({ ts: 3, type: 'agent_event', event: { type: 'notice', text: 'hi' } }));
    expect(chunks).toEqual([]);
  });

  it('streams incremental text updates without duplicating snapshots', () => {
    const state = createClineStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClineStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'agent_event',
        event: { type: 'content_start', contentType: 'text', contentIndex: 0 },
      }),
    );
    push(
      JSON.stringify({
        type: 'agent_event',
        event: { type: 'content_update', contentType: 'text', contentIndex: 0, text: 'Hel' },
      }),
    );
    push(
      JSON.stringify({
        type: 'agent_event',
        event: { type: 'content_update', contentType: 'text', contentIndex: 0, text: 'Hello' },
      }),
    );
    push(
      JSON.stringify({
        type: 'agent_event',
        event: { type: 'content_end', contentType: 'text', contentIndex: 0, text: 'Hello' },
      }),
    );
    const text = chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('');
    expect(text).toBe('Hello');
  });

  it('handles object error payloads and separates fatal from recoverable errors', () => {
    const state = createClineStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClineStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'agent_event',
        event: {
          type: 'error',
          recoverable: true,
          error: { message: 'rate limited, retrying' },
        },
      }),
    );
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
    expect(chunks.some((c) => c.type === 'thinking' && c.delta?.includes('rate limited'))).toBe(
      true,
    );
    push(
      JSON.stringify({
        type: 'agent_event',
        event: { type: 'error', recoverable: false, error: { message: 'auth failed' } },
      }),
    );
    const errors = chunks.filter((c) => c.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBe('auth failed');
  });

  it('treats non-completed run_result / done reasons as fatal', () => {
    const state = createClineStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClineStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'run_result',
        finishReason: 'aborted',
        usage: { inputTokens: 5, outputTokens: 2 },
      }),
    );
    expect(chunks.some((c) => c.type === 'usage')).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(true);
  });

  it('formats array tool outputs and object error strings', () => {
    const state = createClineStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClineStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'agent_event',
        event: {
          type: 'content_end',
          contentType: 'tool',
          contentIndex: 1,
          toolName: 'read_file',
          output: [{ result: 'file body' }, { error: 'boom' }],
        },
      }),
    );
    const thinking = chunks
      .filter((c) => c.type === 'thinking')
      .map((c) => c.delta)
      .join('');
    expect(thinking).toContain('file body');
    expect(thinking).toContain('error: boom');
  });
});

describe('Copilot CLI parser (1.0.x JSONL)', () => {
  it('separates distinct assistant messages with a blank line and ignores noisy envelopes', () => {
    const state = createCopilotStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleCopilotStreamLine(line, state, cb));
    push(JSON.stringify({ type: 'session.start', data: { sessionId: 's1' } }));
    push(JSON.stringify({ type: 'assistant.message', data: { content: 'First' } }));
    push(JSON.stringify({ type: 'assistant.message', data: { content: 'Second' } }));
    push(JSON.stringify({ type: 'model.change', data: { model: 'gpt' } }));
    const text = chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('');
    expect(text).toBe('First\n\nSecond');
  });

  it('formats object tool results and object errors on tool.execution_complete', () => {
    const state = createCopilotStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleCopilotStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'tool.execution_complete',
        data: {
          toolName: 'read_file',
          result: { content: 'contents here' },
          error: { message: 'partial failure' },
        },
      }),
    );
    const thinking = chunks
      .filter((c) => c.type === 'thinking')
      .map((c) => c.delta)
      .join('');
    expect(thinking).toContain('contents here');
    expect(thinking).toContain('partial failure');
  });

  it('surfaces a real error message for non-zero result exit codes', () => {
    const state = createCopilotStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleCopilotStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'result',
        data: { exitCode: 1, error: { message: 'authentication required' } },
      }),
    );
    expect(chunks.find((c) => c.type === 'error')?.error).toBe('authentication required');
    expect(state.lastError).toBe('authentication required');
  });
});

describe('OpenCode CLI parser (1.19.x JSONL)', () => {
  it('surfaces tool state errors and never emits unknown JSON as chat text', () => {
    const state = createOpenCodeStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleOpenCodeStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'bash',
          state: { status: 'error', error: 'permission denied by policy' },
        },
      }),
    );
    push(JSON.stringify({ type: 'tool_use', part: { tool: 'invalid', state: { input: { error: 'bad input' } } } }));
    push(JSON.stringify({ type: 'unknown.envelope', foo: 'bar' }));
    expect(chunks.some((c) => c.type === 'text')).toBe(false);
    const thinking = chunks
      .filter((c) => c.type === 'thinking')
      .map((c) => c.delta)
      .join('');
    expect(thinking).toContain('permission denied by policy');
    expect(thinking).toContain('bad input');
  });

  it('extracts nested error messages', () => {
    const state = createOpenCodeStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleOpenCodeStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'error',
        error: { data: { message: 'model overloaded' } },
      }),
    );
    expect(chunks.find((c) => c.type === 'error')?.error).toBe('model overloaded');
  });
});

describe('Codex CLI parser (0.180+ JSONL)', () => {
  it('treats transient/warning errors as non-fatal thinking and keeps fatal errors', () => {
    const state = createCodexStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleCodexStreamLine(line, state, cb));
    push(
      JSON.stringify({
        type: 'error',
        message: 'stream disconnected, retrying 1/3',
      }),
    );
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
    expect(chunks.some((c) => c.type === 'thinking' && c.delta?.includes('retrying'))).toBe(true);
    push(JSON.stringify({ type: 'turn.failed', error: { message: 'invalid model' } }));
    expect(chunks.find((c) => c.type === 'error')?.error).toBe('invalid model');
  });

  it('separates multiple agent_message items and emits thread id once', () => {
    const state = createCodexStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleCodexStreamLine(line, state, cb));
    push(JSON.stringify({ type: 'thread.started', thread_id: 'th_1' }));
    push(JSON.stringify({ type: 'thread.started', thread_id: 'th_1' }));
    push(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'First' },
      }),
    );
    push(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'Second' },
      }),
    );
    expect(chunks.filter((c) => c.type === 'session_id')).toHaveLength(1);
    const text = chunks.filter((c) => c.type === 'text').map((c) => c.delta).join('');
    expect(text).toBe('First\n\nSecond');
  });
});

describe('Claude CLI parser permission-denial visibility', () => {
  it('surfaces system permission_denied events as visible chat notices', () => {
    const state = createClaudeStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClaudeJsonLine(line, state, cb, () => undefined));
    push(
      JSON.stringify({
        type: 'system',
        subtype: 'permission_denied',
        tool_name: 'Bash',
      }),
    );
    expect(chunks.some((c) => c.type === 'text' && c.delta?.includes('[Permission denied]'))).toBe(
      true,
    );
  });

  it('reports tool_result permission errors and result is_error text', () => {
    const state = createClaudeStreamState();
    const { chunks, push } = lineRunner((line, cb) => handleClaudeJsonLine(line, state, cb, () => undefined));
    push(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              is_error: true,
              content: 'Claude requested permissions to use Write, but it was denied.',
            },
          ],
        },
      }),
    );
    expect(chunks.some((c) => c.type === 'text' && c.delta?.includes('permission'))).toBe(true);
    push(JSON.stringify({ type: 'result', is_error: true, result: 'API Error: 401' }));
    expect(chunks.find((c) => c.type === 'error')?.error).toBe('API Error: 401');
  });
});
