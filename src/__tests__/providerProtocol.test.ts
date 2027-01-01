import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../types';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  apiFetch: apiFetchMock,
  isTauriRuntime: () => false,
}));

import { isOpenRouterEndpoint, openaiProvider } from '../providers/openai';
import { anthropicProvider } from '../providers/anthropic';
import { geminiProvider } from '../providers/gemini';
import { apiFetchWithRetry } from '../providers/retry';
import {
  extractGeminiFunctionCalls,
  formatAnthropicMessages,
  formatGeminiContents,
  formatOpenAiChatMessages,
} from '../providers/toolProtocol';
import { sanitizeSettingsForPersistence } from '../lib/keychain';
import type { ModelConfig, StreamChunk } from '../providers/types';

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

const ws = {
  workspacePath: '/repo',
  fileTreeSummary: [],
  attachedFiles: [],
};

beforeEach(() => {
  apiFetchMock.mockReset();
});

describe('native tool protocol correctness', () => {
  it('replays signed Anthropic thinking blocks before text and tool_use', () => {
    const out = formatAnthropicMessages(
      [
        {
          role: 'assistant',
          content: 'Let me read.',
          thinkingBlocks: [
            { type: 'thinking', text: 'internal plan', signature: 'sig-123' },
            { type: 'redacted_thinking', text: '', data: 'enc-blob' },
          ],
          toolCalls: [
            { id: 't1', name: 'read_file', arguments: { path: 'a.ts' } },
          ],
        },
        {
          role: 'user',
          content: '',
          toolResults: [
            {
              toolCallId: 't1',
              name: 'read_file',
              content: 'file body',
              images: [{ data: 'IMG', mimeType: 'image/png' }],
            },
          ],
        },
      ],
      true,
    ) as Array<{ role: string; content: Array<Record<string, unknown>> }>;

    expect(out[0].role).toBe('assistant');
    expect(out[0].content[0]).toEqual({
      type: 'thinking',
      thinking: 'internal plan',
      signature: 'sig-123',
    });
    expect(out[0].content[1]).toEqual({
      type: 'redacted_thinking',
      data: 'enc-blob',
    });
    expect(out[0].content[2]).toMatchObject({ type: 'text' });
    expect(out[0].content[3]).toMatchObject({ type: 'tool_use' });

    const toolResult = out[1].content[0];
    expect(toolResult.type).toBe('tool_result');
    const trContent = toolResult.content as Array<Record<string, unknown>>;
    expect(trContent.some((b) => b.type === 'image')).toBe(true);
  });

  it('keeps OpenAI tool messages textual and attaches images in user follow-up', () => {
    const out = formatOpenAiChatMessages(
      [
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'screenshot', arguments: {} }],
        },
        {
          role: 'user',
          content: '',
          toolResults: [
            {
              toolCallId: 'c1',
              name: 'screenshot',
              content: 'captured',
              images: [{ data: 'B64', mimeType: 'image/png' }],
            },
          ],
        },
      ],
      '',
      true,
    ) as Array<{ role: string; content: unknown }>;

    const toolMsg = out.find((m) => m.role === 'tool')!;
    expect(typeof toolMsg.content).toBe('string');
    const imgMsg = out[out.length - 1];
    expect(imgMsg.role).toBe('user');
    expect(JSON.stringify(imgMsg.content)).toContain('data:image/png;base64,B64');
  });

  it('preserves Gemini thoughtSignature alongside functionCall parts', () => {
    const calls = extractGeminiFunctionCalls(
      [{ functionCall: { name: 'read_file', args: { path: 'x.ts' } }, thoughtSignature: 'sigXYZ' }],
      0,
    );
    expect(calls[0].thoughtSignature).toBe('sigXYZ');
    const contents = formatGeminiContents([
      { role: 'assistant', content: '', toolCalls: calls },
    ]);
    const part = (contents[0].parts as Array<Record<string, unknown>>)[0];
    expect(part.thoughtSignature).toBe('sigXYZ');
    expect(part.functionCall).toBeDefined();
  });
});

describe('provider HTTP & stream behavior', () => {
  it('uses max_completion_tokens and omits temperature for OpenAI reasoning models, notes length truncation', async () => {
    apiFetchMock.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } })}\n\n`,
        'data: [DONE]\n\n',
      ]),
    );
    const chunks: StreamChunk[] = [];
    await openaiProvider.sendMessage(
      [{ role: 'user', content: 'hello' }],
      baseCfg,
      ws,
      (c) => chunks.push(c),
    );

    const body = JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.max_completion_tokens).toBe(12000);
    expect(body.temperature).toBeUndefined();
    expect(body.max_tokens).toBeUndefined();
    expect(body.stream_options).toEqual({ include_usage: true });

    expect(chunks.some((c) => c.type === 'usage')).toBe(true);
    expect(chunks.some((c) => c.type === 'text' && c.delta?.includes('truncated'))).toBe(true);
    expect(chunks[chunks.length - 1].type).toBe('done');
  });

  it('does not emit done after abort on OpenAI', async () => {
    const ctrl = new AbortController();
    apiFetchMock.mockImplementationOnce(async (_url, init: RequestInit) => {
      ctrl.abort();
      expect(init.signal?.aborted).toBe(true);
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`,
      ]);
    });
    const chunks: StreamChunk[] = [];
    await openaiProvider.sendMessage(
      [{ role: 'user', content: 'hi' }],
      baseCfg,
      { ...ws, signal: ctrl.signal },
      (c) => chunks.push(c),
    );
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });

  it('captures Anthropic thinking signatures for replay and omits temperature with thinking', async () => {
    apiFetchMock.mockResolvedValueOnce(
      sseResponse([
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'ponder' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-abc' } })}\n\n`,
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 12 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Answer' } })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9, cache_read_input_tokens: 4 } })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
      ]),
    );
    const chunks: StreamChunk[] = [];
    await anthropicProvider.sendMessage(
      [{ role: 'user', content: 'think' }],
      { ...baseCfg, providerId: 'anthropic', model: 'claude-sonnet-4-6' },
      ws,
      (c) => chunks.push(c),
    );
    const body = JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.temperature).toBeUndefined();
    expect(body.thinking).toBeDefined();
    expect(Array.isArray(body.system)).toBe(true);

    const done = chunks.find((c) => c.type === 'done');
    expect(done?.thinkingBlocks).toEqual([
      { type: 'thinking', text: 'ponder', signature: 'sig-abc' },
    ]);
  });

  it('sends Gemini key in header and reports safety finishReason without done', async () => {
    apiFetchMock.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] })}\n\n`,
      ]),
    );
    const chunks: StreamChunk[] = [];
    await geminiProvider.sendMessage(
      [{ role: 'user', content: 'hi' }],
      { ...baseCfg, providerId: 'gemini', model: 'gemini-2.5-pro' },
      ws,
      (c) => chunks.push(c),
    );
    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain('key=');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('sk-test');
    expect(chunks.some((c) => c.type === 'error')).toBe(true);
    expect(chunks.some((c) => c.type === 'done')).toBe(false);
  });
});

describe('OpenRouter protocol', () => {
  it('matches only the OpenRouter hostname, not spoofed hosts or query strings', () => {
    expect(isOpenRouterEndpoint('https://openrouter.ai/api/v1')).toBe(true);
    expect(isOpenRouterEndpoint('https://api.openrouter.ai/api/v1')).toBe(true);
    expect(isOpenRouterEndpoint('openrouter.ai/api/v1')).toBe(true);
    expect(isOpenRouterEndpoint('https://evil-openrouter.ai/api/v1')).toBe(false);
    expect(isOpenRouterEndpoint('https://openrouter.ai.evil.test/v1')).toBe(false);
    expect(isOpenRouterEndpoint('https://evil.test/v1?next=openrouter.ai')).toBe(false);
    expect(isOpenRouterEndpoint('')).toBe(false);
  });

  const openRouterCfg: ModelConfig = {
    ...baseCfg,
    providerId: 'openai-compatible:openrouter',
    model: 'openrouter/free',
    baseUrl: 'https://openrouter.ai/api/v1',
  };

  it('sends attribution headers and captures payload.model + streamed reasoning_details', async () => {
    apiFetchMock.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({
          model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
          choices: [
            {
              delta: {
                reasoning_details: [
                  { type: 'reasoning.text', text: 'Hello ', index: 0, id: 'r1' },
                ],
              },
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
          choices: [
            {
              delta: {
                reasoning_details: [
                  { type: 'reasoning.text', text: 'world', index: 0, id: 'r1' },
                  { type: 'reasoning.encrypted', data: 'opaque', index: 1 },
                ],
                content: 'Answer',
              },
              finish_reason: 'stop',
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ]),
    );
    const chunks: StreamChunk[] = [];
    await openaiProvider.sendMessage(
      [{ role: 'user', content: 'hello' }],
      { ...openRouterCfg, reasoningEffort: 'high' },
      ws,
      (c) => chunks.push(c),
    );

    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers['HTTP-Referer']).toBe('https://github.com/Fullclip634/NexusAgent');
    expect(headers['X-OpenRouter-Title']).toBe('NexusAgent');
    const body = JSON.parse(init.body as string);
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(body.reasoning_effort).toBeUndefined();

    expect(chunks.find((c) => c.type === 'model')?.resolvedModel).toBe(
      'nvidia/nemotron-3-ultra-550b-a55b:free',
    );
    const details = chunks.find((c) => c.type === 'reasoning_details')?.reasoningDetails;
    expect(details).toEqual([
      { type: 'reasoning.text', text: 'Hello world', index: 0, id: 'r1' },
      { type: 'reasoning.encrypted', data: 'opaque', index: 1 },
    ]);
    expect(chunks[chunks.length - 1].type).toBe('done');
  });

  it('honors mandatory/default_enabled reasoning and omits unsupported off for mandatory models', async () => {
    apiFetchMock.mockResolvedValue(
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ]),
    );
    const run = async (cfg: Partial<ModelConfig>) => {
      apiFetchMock.mockClear();
      await openaiProvider.sendMessage(
        [{ role: 'user', content: 'hi' }],
        { ...openRouterCfg, ...cfg },
        ws,
        () => undefined,
      );
      return JSON.parse((apiFetchMock.mock.calls[0][1] as RequestInit).body as string);
    };

    const mandatoryOff = await run({
      reasoningMode: 'off',
      reasoningMandatory: true,
      reasoningDefaultEnabled: false,
    });
    expect(mandatoryOff.reasoning).toEqual({ enabled: true });

    const defaultEnabled = await run({ reasoningDefaultEnabled: true });
    expect(defaultEnabled.reasoning).toEqual({ enabled: true });

    const disabled = await run({ reasoningMode: 'off' });
    expect(disabled.reasoning).toEqual({ enabled: false });
  });

  it('replays reasoning_details on assistant tool-call turns only for OpenRouter', () => {
    const messages = [
      {
        role: 'assistant' as const,
        content: '',
        thinking: 'raw thought',
        reasoningDetails: [{ type: 'reasoning.encrypted', data: 'cipher', index: 0 }],
        toolCalls: [{ id: 't1', name: 'read_file', arguments: { path: 'a.ts' } }],
      },
    ];
    const withDetails = formatOpenAiChatMessages(messages, 'sys', false, {
      includeReasoningDetails: true,
    }) as Array<Record<string, unknown>>;
    expect(withDetails[1].reasoning_details).toEqual([
      { type: 'reasoning.encrypted', data: 'cipher', index: 0 },
    ]);
    const without = formatOpenAiChatMessages(messages, 'sys', false) as Array<
      Record<string, unknown>
    >;
    expect(without[1].reasoning_details).toBeUndefined();
  });
});

describe('retry and secret persistence', () => {
  it('retries 429 with Retry-After: 0 and never retries 401', async () => {
    apiFetchMock
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const res = await apiFetchWithRetry('https://example.test/v1', {}, { maxRetries: 2 });
    expect(res.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);

    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValueOnce(new Response('bad key', { status: 401 }));
    const res401 = await apiFetchWithRetry('https://example.test/v1', {}, { maxRetries: 3 });
    expect(res401.status).toBe(401);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('strips MCP env secret values from persisted settings while keeping envKeys', () => {
    const settings: AppSettings = {
      theme: 'dark',
      promptMode: 'agentic',
      temperature: 0.2,
      maxTokens: 16384,
      customSystemPrompt: '',
      permissionMode: 'auto_edit',
      cliProviders: {
        claude: { binaryPath: '', customArgs: '' },
        codex: { binaryPath: '', customArgs: '' },
        antigravity: { binaryPath: '', customArgs: '' },
        opencode: { binaryPath: '', customArgs: '' },
        copilot: { binaryPath: '', customArgs: '' },
        codebuddy: { binaryPath: '', customArgs: '' },
        cline: { binaryPath: '', customArgs: '' },
        gemini: { binaryPath: '', customArgs: '' },        kilo: { binaryPath: '', customArgs: '' },
        pi: { binaryPath: '', customArgs: '' },
        hermes: { binaryPath: '', customArgs: '' },
        cursor: { binaryPath: '', customArgs: '' },
        grok: { binaryPath: '', customArgs: '' },

      },
      providers: {
        anthropic: { apiKey: 'secret-a', baseUrl: '', customModel: '' },
        openai: { apiKey: 'secret-o', baseUrl: '', customModel: '' },
        gemini: { apiKey: 'secret-g', baseUrl: '', customModel: '' },
        custom: { apiKey: 'secret-c', baseUrl: '', customModel: '' },
      },
      mcpServers: [
        {
          id: 'mcp-1',
          name: 'GitHub',
          command: 'npx',
          args: ['-y', 'gh-mcp'],
          env: { GITHUB_TOKEN: 'ghp_supersecret' },
          enabled: true,
        },
      ],
    };
    const clean = sanitizeSettingsForPersistence(settings);
    expect(clean.providers.anthropic.apiKey).toBe('');
    expect(clean.mcpServers[0].env).toBeUndefined();
    expect(clean.mcpServers[0].envKeys).toEqual(['GITHUB_TOKEN']);
    expect(JSON.stringify(clean)).not.toContain('ghp_supersecret');
  });
});
