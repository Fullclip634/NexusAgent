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
  options?: { includeReasoningContent?: boolean; includeReasoningDetails?: boolean },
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
        // DeepSeek thinking mode requires the assistant's `reasoning_content`
        // to be passed back alongside tool_calls or the next request 400s.
        ...(options?.includeReasoningContent && m.thinking
          ? { reasoning_content: m.thinking }
          : {}),
        // OpenRouter requires the original reasoning_details blocks back on
        // assistant tool-call turns (including encrypted/summarized blocks).
        ...(options?.includeReasoningDetails && m.reasoningDetails?.length
          ? { reasoning_details: m.reasoningDetails }
          : {}),
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        })),
      });
      continue;
    }
    if (m.role === 'assistant' && options?.includeReasoningContent && m.thinking) {
      out.push({
        role: 'assistant',
        content: m.content,
        reasoning_content: m.thinking,
        ...(options?.includeReasoningDetails && m.reasoningDetails?.length
          ? { reasoning_details: m.reasoningDetails }
          : {}),
      });
      continue;
    }
    if (m.role === 'assistant' && options?.includeReasoningDetails && m.reasoningDetails?.length) {
      out.push({
        role: 'assistant',
        content: m.content,
        reasoning_details: m.reasoningDetails,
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
    if (
      m.role === 'user' &&
      (m.attachedDocuments?.length || (supportsVision && m.attachedImages?.length))
    ) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'input_text', text: m.content }] : []),
          ...(m.attachedDocuments ?? []).map((doc) => ({
            type: 'input_file',
            filename: doc.name,
            file_data: `data:${doc.mimeType};base64,${doc.data}`,
          })),
          ...(supportsVision
            ? (m.attachedImages ?? []).map((img) => ({
                type: 'input_image',
                image_url: `data:${img.mimeType};base64,${img.data}`,
              }))
            : []),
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
    // Include user-attached PDFs and images for multimodal turns.
    if (m.role === 'user' && (m.attachedImages?.length || m.attachedDocuments?.length)) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...(m.attachedDocuments ?? []).map((doc) => ({
            type: 'document',
            source: { type: 'base64', media_type: doc.mimeType, data: doc.data },
            ...(doc.name ? { title: doc.name } : {}),
          })),
          ...(m.attachedImages ?? []).map((img) => ({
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

function resolveLocalSchemaRef(
  ref: string,
  root: Record<string, unknown>,
): unknown {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cursor: unknown = root;
  for (const part of parts) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

/**
 * Converts JSON Schema (as used by built-in tools and MCP `inputSchema`) into
 * the OpenAPI subset accepted by Gemini `functionDeclarations[].parameters`:
 * drops unsupported keywords (`$schema`, `$defs`, `additionalProperties`, ...),
 * resolves local `$ref`s, uppercases `type`, and breaks recursive cycles.
 */
export function sanitizeGeminiSchema(
  schema: unknown,
  root?: Record<string, unknown>,
  seenRefs: Set<string> = new Set(),
  depth = 0,
): Record<string, unknown> {
  const rootSchema =
    root ??
    (schema && typeof schema === 'object' && !Array.isArray(schema)
      ? (schema as Record<string, unknown>)
      : {});
  if (depth > 10) return { type: 'OBJECT' };
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'STRING' };
  }
  const input = schema as Record<string, unknown>;

  if (typeof input.$ref === 'string') {
    const ref = input.$ref;
    if (seenRefs.has(ref)) return { type: 'OBJECT' };
    const resolved = resolveLocalSchemaRef(ref, rootSchema);
    if (resolved && typeof resolved === 'object' && !Array.isArray(resolved)) {
      const nextSeen = new Set(seenRefs);
      nextSeen.add(ref);
      const out = sanitizeGeminiSchema(resolved, rootSchema, nextSeen, depth + 1);
      if (typeof input.description === 'string' && !out.description) {
        out.description = input.description;
      }
      return out;
    }
    return { type: 'OBJECT' };
  }

  const out: Record<string, unknown> = {};
  let type = typeof input.type === 'string' ? input.type.toLowerCase() : '';
  if (Array.isArray(input.type)) {
    const first = input.type.find(
      (t): t is string => typeof t === 'string' && t.toLowerCase() !== 'null',
    );
    type = first ? first.toLowerCase() : 'string';
    if (input.type.some((t) => t === 'null')) out.nullable = true;
  }
  if (!type) {
    type =
      input.properties && typeof input.properties === 'object'
        ? 'object'
        : input.items
          ? 'array'
          : input.enum
            ? 'string'
            : '';
  }

  if (typeof input.description === 'string') out.description = input.description;
  if (typeof input.title === 'string') out.title = input.title;
  if (typeof input.nullable === 'boolean') out.nullable = input.nullable;
  if (typeof input.format === 'string') out.format = input.format;
  if (Array.isArray(input.enum)) {
    out.enum = input.enum
      .filter(
        (v) =>
          typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
      )
      .map((v) => String(v));
  }
  if (Array.isArray(input.required)) {
    out.required = input.required.filter((v): v is string => typeof v === 'string');
  }
  for (const key of [
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'minItems',
    'maxItems',
    'pattern',
  ] as const) {
    if (typeof input[key] === 'string' || typeof input[key] === 'number') {
      out[key] = input[key];
    }
  }
  if (
    input.default !== undefined &&
    (typeof input.default === 'string' ||
      typeof input.default === 'number' ||
      typeof input.default === 'boolean')
  ) {
    out.default = input.default;
  }
  if (input.items && typeof input.items === 'object' && !Array.isArray(input.items)) {
    out.items = sanitizeGeminiSchema(input.items, rootSchema, seenRefs, depth + 1);
  }
  if (
    input.properties &&
    typeof input.properties === 'object' &&
    !Array.isArray(input.properties)
  ) {
    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
      input.properties as Record<string, unknown>,
    )) {
      properties[key] = sanitizeGeminiSchema(value, rootSchema, seenRefs, depth + 1);
    }
    out.properties = properties;
  }
  const anyOf = Array.isArray(input.anyOf)
    ? input.anyOf
    : Array.isArray(input.oneOf)
      ? input.oneOf
      : undefined;
  if (anyOf) {
    out.anyOf = anyOf.map((item) =>
      sanitizeGeminiSchema(item, rootSchema, seenRefs, depth + 1),
    );
  }
  if (type) {
    out.type = type.toUpperCase();
  } else if (!out.anyOf) {
    out.type = out.properties ? 'OBJECT' : 'STRING';
  }
  return out;
}

export function toGeminiToolDefs(tools: AgentToolDefinition[]) {
  if (tools.length === 0) return undefined;
  return [
    {
      functionDeclarations: tools.map((t) => {
        const raw =
          t.parameters && typeof t.parameters === 'object' && !Array.isArray(t.parameters)
            ? (t.parameters as Record<string, unknown>)
            : { type: 'object', properties: {} };
        const parameters = sanitizeGeminiSchema(raw, raw);
        if (parameters.type !== 'OBJECT') {
          return {
            name: t.name,
            description: t.description,
            parameters: { type: 'OBJECT', properties: {} },
          };
        }
        if (!parameters.properties) parameters.properties = {};
        return { name: t.name, description: t.description, parameters };
      }),
    },
  ];
}

export function formatGeminiContents(messages: ProviderMessage[]) {
  const out: Array<{ role: string; parts: Record<string, unknown>[] }> = [];
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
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
    for (const doc of m.attachedDocuments ?? []) {
      parts.push({ inlineData: { mimeType: doc.mimeType, data: doc.data } });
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
    const role = m.role === 'assistant' ? 'model' : 'user';
    const entryParts = parts.length ? parts : [{ text: '' }];
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      // Gemini requires alternating user/model turns; merge adjacent same-role
      // messages (e.g. tool results followed by the next user prompt).
      prev.parts.push(...entryParts);
    } else {
      out.push({ role, parts: entryParts });
    }
  }
  return out;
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
