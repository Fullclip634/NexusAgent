import { describe, expect, it } from 'vitest';
import {
  createAnthropicToolAccumulator,
  extractResponsesOutputToolCalls,
  finalizeOpenAiToolCalls,
  formatAnthropicMessages,
  formatGeminiContents,
  formatOpenAiChatMessages,
  formatResponsesInput,
  mergeOpenAiToolCallDelta,
  toGeminiToolDefs,
  toOpenAiToolDefs,
} from '../providers/toolProtocol';
import type { ProviderMessage } from '../providers/types';

const tools = [
  {
    name: 'read_file',
    description: 'Read a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
  },
];

const conversation: ProviderMessage[] = [
  { role: 'user', content: 'Read a.ts' },
  {
    role: 'assistant',
    content: 'Reading it now',
    toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.ts' } }],
  },
  {
    role: 'user',
    content: '',
    toolResults: [
      { toolCallId: 'tc1', name: 'read_file', content: 'export const a = 1;' },
    ],
  },
];

describe('native tool protocol formatters', () => {
  it('formats tool definitions and OpenAI chat tool-call sequences', () => {
    expect(toOpenAiToolDefs(tools)[0]).toEqual({
      type: 'function',
      function: tools[0],
    });
    const msgs = formatOpenAiChatMessages(conversation, 'sys') as Array<Record<string, unknown>>;
    expect(msgs[0]).toEqual({ role: 'system', content: 'sys' });
    expect(msgs[2].role).toBe('assistant');
    expect(Array.isArray(msgs[2].tool_calls)).toBe(true);
    expect(msgs[3]).toEqual({
      role: 'tool',
      tool_call_id: 'tc1',
      content: 'export const a = 1;',
    });
  });

  it('assembles fragmented OpenAI streaming tool_call deltas by index', () => {
    const acc = new Map<number, { id: string; name: string; args: string }>();
    mergeOpenAiToolCallDelta(acc, [
      { index: 0, id: 'call_1', function: { name: 'read_', arguments: '{"pa' } },
      { index: 0, function: { name: 'file', arguments: 'th":"a.ts"}' } },
    ]);
    const calls = finalizeOpenAiToolCalls(acc);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('read_file');
    expect(calls[0].arguments).toEqual({ path: 'a.ts' });
  });

  it('formats Responses API function_call and function_call_output items', () => {
    const input = formatResponsesInput(conversation) as Array<Record<string, unknown>>;
    expect(input.some((i) => i.type === 'function_call' && i.call_id === 'tc1')).toBe(true);
    expect(input.some((i) => i.type === 'function_call_output' && i.call_id === 'tc1')).toBe(true);
    const found = extractResponsesOutputToolCalls([
      { type: 'function_call', call_id: 'x1', name: 'search_files', arguments: '{"query":"foo"}' },
    ]);
    expect(found[0].arguments).toEqual({ query: 'foo' });
  });

  it('assembles Anthropic input_json_delta partial JSON and formats tool_result blocks', () => {
    const acc = createAnthropicToolAccumulator();
    acc.handle({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_9', name: 'read_file' },
    });
    acc.handle({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '{"path":' },
    });
    acc.handle({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '"src/a.ts"}' },
    });
    const calls = acc.finish();
    expect(calls[0]).toMatchObject({ id: 'toolu_9', name: 'read_file', arguments: { path: 'src/a.ts' } });

    const formatted = formatAnthropicMessages(conversation);
    expect(Array.isArray(formatted[1].content)).toBe(true);
    const toolResultBlock = (formatted[2].content as Array<Record<string, unknown>>)[0];
    expect(toolResultBlock).toMatchObject({ type: 'tool_result', tool_use_id: 'tc1' });
  });

  it('formats Gemini functionCall / functionResponse parts and declarations', () => {
    const contents = formatGeminiContents(conversation);
    expect(contents[1].role).toBe('model');
    const fc = contents[1].parts.find((p) => 'functionCall' in p);
    expect(fc).toBeTruthy();
    const fr = contents[2].parts.find((p) => 'functionResponse' in p) as {
      functionResponse: { name: string; response: Record<string, unknown> };
    };
    expect(fr.functionResponse.name).toBe('read_file');
    expect(fr.functionResponse.response).toEqual({ output: 'export const a = 1;' });
    expect(toGeminiToolDefs(tools)?.[0]).toHaveProperty('functionDeclarations');
    expect(toGeminiToolDefs([])).toBeUndefined();
  });

  it('records parseError for malformed JSON tool arguments', () => {
    const acc = new Map<number, { id: string; name: string; args: string }>();
    mergeOpenAiToolCallDelta(acc, [
      { index: 0, id: 'call_bad', function: { name: 'write_file', arguments: '{not-json' } },
    ]);
    const calls = finalizeOpenAiToolCalls(acc);
    expect(calls).toHaveLength(1);
    expect(calls[0].parseError).toBeTruthy();
    expect(calls[0].arguments).toEqual({});
  });
});
