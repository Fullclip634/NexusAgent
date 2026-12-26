import type {
  AgentToolDefinition,
  ProviderMessage,
  ToolCallRequest,
} from './types';

export function safeParseArgs(raw?: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

export function makeToolCall(
  id: string,
  name: string,
  argsOrRaw: Record<string, unknown> | string,
): ToolCallRequest {
  if (typeof argsOrRaw === 'string') {
    try {
      return { id, name, arguments: safeParseArgs(argsOrRaw), rawArguments: argsOrRaw };
    } catch (err) {
      return {
        id,
        name,
        arguments: {},
        rawArguments: argsOrRaw,
        parseError: err instanceof Error ? err.message : 'Invalid JSON tool arguments.',
      };
    }
  }
  return { id, name, arguments: argsOrRaw };
}

export function toOpenAiToolDefs(tools: AgentToolDefinition[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

export function formatOpenAiChatMessages(
  messages: ProviderMessage[],
  systemPrompt: string,
  supportsVision = false,
) {
  const out: Record<string, unknown>[] = [];
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });

  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (m.toolResults?.length) {
      // OpenAI Chat Completions tool messages accept text content only;
      // deliver image payloads in a subsequent user message instead.
      const visionImages: Array<{ data: string; mimeType: string }> = [];
      for (const r of m.toolResults) {
        out.push({ role: 'tool', tool_call_id: r.toolCallId, content: r.content });
        if (supportsVision && r.images?.length) visionImages.push(...r.images);
      }
      if (m.content.trim() || visionImages.length > 0) {
        const content: unknown =
          visionImages.length > 0
            ? [
                { type: 'text', text: m.content.trim() || 'Tool result images:' },
                ...visionImages.map((img) => ({
                  type: 'image_url',
                  image_url: { url: `data:${img.mimeType};base64,${img.data}` },
                })),
              ]
            : m.content;
        out.push({ role: 'user', content });
      }
      continue;
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      out.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        })),
      });
      continue;
    }
    if (m.role === 'user' && supportsVision && m.attachedImages?.length) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.attachedImages.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.data}` },
          })),
        ],
      });
      continue;
    }
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

export interface OpenAiToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

export function mergeOpenAiToolCallDelta(
  acc: Map<number, { id: string; name: string; args: string }>,
  deltas: OpenAiToolCallDelta[],
) {
  for (const d of deltas) {
    const idx = typeof d.index === 'number' ? d.index : 0;
    const entry = acc.get(idx) ?? { id: '', name: '', args: '' };
    if (d.id) entry.id = d.id;
    if (d.function?.name) entry.name += d.function.name;
    if (d.function?.arguments) entry.args += d.function.arguments;
    acc.set(idx, entry);
  }
}

export function finalizeOpenAiToolCalls(
  acc: Map<number, { id: string; name: string; args: string }>,
): ToolCallRequest[] {
  return [...acc.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, v]) => Boolean(v.name))
    .map(([idx, v]) =>
      makeToolCall(v.id || `call_${idx}_${Date.now()}`, v.name, v.args || '{}'),
    );
}

export function toResponsesToolDefs(tools: AgentToolDefinition[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

export function formatResponsesInput(
  messages: ProviderMessage[],
  supportsVision = false,
) {
  const out: Record<string, unknown>[] = [];
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (m.toolResults?.length) {
      for (const r of m.toolResults) {
        const output =
          supportsVision && r.images?.length
            ? [
                { type: 'input_text', text: r.content },
                ...r.images.map((img) => ({
                  type: 'input_image',
                  image_url: `data:${img.mimeType};base64,${img.data}`,
                })),
              ]
            : r.content;
        out.push({
          type: 'function_call_output',
          call_id: r.toolCallId,
          output,
        });
      }
      if (m.content.trim()) out.push({ role: 'user', content: m.content });
      continue;
    }
    if (m.role === 'assistant' && (m.toolCalls?.length || m.responseOutputItems?.length)) {
      if (Array.isArray(m.responseOutputItems) && m.responseOutputItems.length > 0) {
        // Replay exact ordered output items (reasoning + function_call with their original ids)
        // required by reasoning models when `store: false`.
        for (const item of m.responseOutputItems) {
          if (item && typeof item === 'object') out.push(item as Record<string, unknown>);
        }
      } else {
        if (m.content) out.push({ role: 'assistant', content: m.content });
        for (const tc of m.toolCalls ?? []) {
          out.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          });
        }
      }
      continue;
    }
    if (m.role === 'user' && supportsVision && m.attachedImages?.length) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'input_text', text: m.content }] : []),
          ...m.attachedImages.map((img) => ({
            type: 'input_image',
            image_url: `data:${img.mimeType};base64,${img.data}`,
          })),
        ],
      });
      continue;
    }
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

export function extractResponsesOutputToolCalls(
  output: unknown,
): ToolCallRequest[] {
  if (!Array.isArray(output)) return [];
  const calls: ToolCallRequest[] = [];
  for (const item of output) {
    const obj = item as {
      type?: string;
      call_id?: string;
      id?: string;
      name?: string;
      arguments?: string;
    };
    if (obj?.type === 'function_call' && obj.name) {
      calls.push(
        makeToolCall(
          obj.call_id || obj.id || `fc_${calls.length}`,
          obj.name,
          obj.arguments || '{}',
        ),
      );
    }
  }
  return calls;
}

export function toAnthropicToolDefs(tools: AgentToolDefinition[]) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

function buildAnthropicThinkingBlocks(m: ProviderMessage): Record<string, unknown>[] {
  if (!m.thinkingBlocks?.length) return [];
  const out: Record<string, unknown>[] = [];
  for (const b of m.thinkingBlocks) {
    if (b.type === 'redacted_thinking' && b.data) {
      out.push({ type: 'redacted_thinking', data: b.data });
    } else if (b.type !== 'redacted_thinking' && (b.text || b.signature)) {
      out.push({
        type: 'thinking',
        thinking: b.text ?? '',
        ...(b.signature ? { signature: b.signature } : {}),
      });
    }
  }
  return out;
}

export function formatAnthropicMessages(
  messages: ProviderMessage[],
  supportsVision = false,
) {
  const out: Array<{ role: string; content: unknown }> = [];
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (m.toolResults?.length) {
      const blocks: Record<string, unknown>[] = m.toolResults.map((r) => {
        const toolContent =
          supportsVision && r.images?.length
            ? [
                { type: 'text', text: r.content },
                ...r.images.map((img) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: img.mimeType, data: img.data },
                })),
              ]
            : r.content;
        return {
          type: 'tool_result',
          tool_use_id: r.toolCallId,
          content: toolContent,
          ...(r.isError ? { is_error: true } : {}),
        };
      });
      if (m.content.trim()) blocks.push({ type: 'text', text: m.content });
      out.push({ role: 'user', content: blocks });
      continue;
    }
    if (m.role === 'assistant' && (m.toolCalls?.length || m.thinkingBlocks?.length)) {
      const blocks: Record<string, unknown>[] = buildAnthropicThinkingBlocks(m);
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
      }
      out.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] });
      continue;
    }
    // Include user-attached images (vision) for multimodal turns.
    if (m.role === 'user' && m.attachedImages?.length) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.attachedImages.map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.data },
          })),
        ],
      });
      continue;
    }
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

export function createAnthropicToolAccumulator() {
  const blocks = new Map<number, { id: string; name: string; json: string }>();
  return {
    handle(payload: {
      type?: string;
      index?: number;
      content_block?: { type?: string; id?: string; name?: string };
      delta?: { type?: string; partial_json?: string };
    }) {
      const idx = payload.index ?? 0;
      if (payload.type === 'content_block_start' && payload.content_block?.type === 'tool_use') {
        blocks.set(idx, {
          id: payload.content_block.id || `toolu_${idx}_${Date.now()}`,
          name: payload.content_block.name || '',
          json: '',
        });
      } else if (
        payload.type === 'content_block_delta' &&
        payload.delta?.type === 'input_json_delta' &&
        blocks.has(idx)
      ) {
        blocks.get(idx)!.json += payload.delta.partial_json ?? '';
      }
    },
    finish(): ToolCallRequest[] {
      return [...blocks.entries()]
        .sort(([a], [b]) => a - b)
        .filter(([, b]) => Boolean(b.name))
        .map(([, b]) => makeToolCall(b.id, b.name, b.json || '{}'));
    },
  };
}

export function toGeminiToolDefs(tools: AgentToolDefinition[]) {
  if (tools.length === 0) return undefined;
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    },
  ];
}

export function formatGeminiContents(messages: ProviderMessage[]) {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const parts: Record<string, unknown>[] = [];
      if (m.toolResults?.length) {
        for (const r of m.toolResults) {
          parts.push({
            functionResponse: {
              name: r.name,
              response: r.isError ? { error: r.content } : { output: r.content },
            },
          });
          if (r.images?.length) {
            for (const img of r.images) {
              parts.push({
                inlineData: { mimeType: img.mimeType, data: img.data },
              });
            }
          }
        }
      }
      if (m.content) {
        const textPart: Record<string, unknown> = { text: m.content };
        const thoughtSig = m.thinkingBlocks?.find((b) => b.signature)?.signature;
        if (m.role === 'assistant' && thoughtSig && !m.toolCalls?.some((tc) => tc.thoughtSignature)) {
          textPart.thoughtSignature = thoughtSig;
        }
        parts.push(textPart);
      }
      for (const img of m.attachedImages ?? []) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
      if (m.toolCalls?.length) {
        for (const tc of m.toolCalls) {
          parts.push({
            functionCall: { name: tc.name, args: tc.arguments ?? {} },
            ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
          });
        }
      }
      return {
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: parts.length ? parts : [{ text: '' }],
      };
    });
}

export function extractGeminiFunctionCalls(
  parts: Array<{
    functionCall?: { name?: string; args?: Record<string, unknown> };
    thoughtSignature?: string;
  }>,
  offset: number,
): ToolCallRequest[] {
  const result: ToolCallRequest[] = [];
  for (const part of parts) {
    if (part.functionCall?.name) {
      const call = makeToolCall(
        `gemini_call_${offset + result.length}_${Date.now()}`,
        part.functionCall.name,
        part.functionCall.args ?? {},
      );
      if (part.thoughtSignature) call.thoughtSignature = part.thoughtSignature;
      result.push(call);
    }
  }
  return result;
}
