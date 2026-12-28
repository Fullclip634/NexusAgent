import { extractHttpError, readSseStream } from './sse';
import { apiFetchWithRetry } from './retry';
import type {
  AgentProvider,
  ConnectionVerification,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  ThinkingBlockData,
  WorkspaceContext,
} from './types';
import { authRejectedDetail, isAuthRejection } from './connectionCheck';
import {
  createAnthropicToolAccumulator,
  formatAnthropicMessages,
  toAnthropicToolDefs,
} from './toolProtocol';

function normalizeBaseUrl(baseUrl: string): string {
  return (baseUrl.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
}

function buildThinkingParam(
  model: string,
  maxTokens: number,
  mode: 'auto' | 'on' = 'auto',
): Record<string, unknown> | null {
  const m = model.toLowerCase();
  if (mode !== 'on' && (m.includes('haiku-3-5') || m.includes('claude-3'))) return null;
  const supportsAdaptive =
    mode === 'on' || /claude-(?:opus|sonnet)-(?:4-[6-9]|[5-9](?:-|$))/.test(m);
  if (supportsAdaptive) {
    return { type: 'adaptive', display: 'summarized' };
  }
  const supportsLegacy = /claude-(?:sonnet|opus)-4(?:-5|\.5|1)?|claude-haiku-4-5/.test(m) || m.includes('sonnet-4') || m.includes('opus-4');
  if (supportsLegacy && maxTokens >= 4096) {
    const budget = Math.min(16_000, Math.max(1_024, Math.floor(maxTokens / 2)));
    if (budget < maxTokens) {
      return { type: 'enabled', budget_tokens: budget };
    }
  }
  return null;
}

export const anthropicProvider: AgentProvider = {
  id: 'anthropic',
  displayName: 'Claude (Anthropic)',
  shortName: 'Claude',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: true,
    supportsVision: true,
    transport: 'http',
  },

  async sendMessage(
    messages: ProviderMessage[],
    modelConfig: ModelConfig,
    workspaceContext: WorkspaceContext,
    onChunk: (chunk: StreamChunk) => void,
  ): Promise<void> {
    if (!modelConfig.apiKey.trim()) {
      throw new Error(
        'Missing Anthropic API key. Open Settings to add your key before sending a message.',
      );
    }

    const baseUrl = normalizeBaseUrl(modelConfig.baseUrl);
    const endpoint = baseUrl.endsWith('/v1')
      ? `${baseUrl}/messages`
      : `${baseUrl}/v1/messages`;

    const formattedMessages = formatAnthropicMessages(messages, true);
    const maxTokens = modelConfig.maxTokens || 16_384;
    const thinkingParam =
      modelConfig.reasoningMode === 'off'
        ? null
        : buildThinkingParam(
            modelConfig.model,
            maxTokens,
            modelConfig.reasoningMode === 'on' ? 'on' : 'auto',
          );

    const toolDefs = modelConfig.tools?.length
      ? toAnthropicToolDefs(modelConfig.tools)
      : [];
    if (toolDefs.length > 0) {
      (toolDefs[toolDefs.length - 1] as Record<string, unknown>).cache_control = {
        type: 'ephemeral',
      };
    }

    const body: Record<string, unknown> = {
      model: modelConfig.model,
      max_tokens: maxTokens,
      system: [
        {
          type: 'text',
          text: modelConfig.systemPrompt,
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: formattedMessages,
      stream: true,
    };
    if (thinkingParam) {
      body.thinking = thinkingParam;
    } else {
      body.temperature = modelConfig.temperature;
    }
    if (
      modelConfig.reasoningMode !== 'off' &&
      modelConfig.reasoningEffort?.trim()
    ) {
      body.output_config = { effort: modelConfig.reasoningEffort.trim() };
    }
    if (toolDefs.length > 0) body.tools = toolDefs;

    const response = await apiFetchWithRetry(
      endpoint,
      {
        method: 'POST',
        signal: workspaceContext.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': modelConfig.apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
      },
      {
        onRetry: (_attempt, delayMs, reason) =>
          onChunk({
            type: 'thinking',
            delta: `[Retry] ${reason} — retrying in ${(delayMs / 1000).toFixed(1)}s…\n`,
          }),
      },
    );

    if (!response.ok) {
      throw new Error(await extractHttpError(response));
    }

    if (!response.body) {
      throw new Error('Anthropic API returned an empty response body.');
    }

    let sawError = false;
    let sawMessageStop = false;
    let stopReason: string | undefined;
    const toolAcc = createAnthropicToolAccumulator();
    const thinkingAcc = new Map<number, { text: string; signature: string; data?: string; redacted?: boolean }>();

    await readSseStream(
      response.body,
      (event) => {
        if (!event.data || event.data === '[DONE]') return;
        let payload: {
          type?: string;
          index?: number;
          content_block?: {
            type?: string;
            id?: string;
            name?: string;
            thinking?: string;
            signature?: string;
            data?: string;
          };
          delta?: {
            type?: string;
            text?: string;
            thinking?: string;
            signature?: string;
            partial_json?: string;
            stop_reason?: string | null;
          };
          usage?: {
            output_tokens?: number;
            input_tokens?: number;
            cache_read_input_tokens?: number;
            cache_creation_input_tokens?: number;
          };
          error?: { message?: string };
        };
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
        toolAcc.handle(payload);

        if (event.event === 'error' || payload.type === 'error') {
          sawError = true;
          onChunk({
            type: 'error',
            error: payload.error?.message || 'Anthropic streaming error.',
          });
          return;
        }

        if (payload.type === 'content_block_start') {
          const cb = payload.content_block;
          if (cb?.type === 'thinking' || cb?.type === 'redacted_thinking') {
            thinkingAcc.set(payload.index ?? 0, {
              text: cb.thinking ?? '',
              signature: cb.signature ?? '',
              ...(cb.type === 'redacted_thinking'
                ? { data: cb.data ?? '', redacted: true }
                : {}),
            });
          }
        }

        if (payload.type === 'content_block_delta' && payload.delta) {
          const idx = payload.index ?? 0;
          if (payload.delta.type === 'text_delta' && payload.delta.text) {
            onChunk({ type: 'text', delta: payload.delta.text });
          } else if (payload.delta.type === 'thinking_delta') {
            const entry = thinkingAcc.get(idx) ?? { text: '', signature: '' };
            if (payload.delta.thinking) {
              entry.text += payload.delta.thinking;
              onChunk({ type: 'thinking', delta: payload.delta.thinking });
            }
            thinkingAcc.set(idx, entry);
          } else if (payload.delta.type === 'signature_delta' && payload.delta.signature) {
            const entry = thinkingAcc.get(idx) ?? { text: '', signature: '' };
            entry.signature += payload.delta.signature;
            thinkingAcc.set(idx, entry);
          }
        }

        if (payload.type === 'message_start') {
          const msgUsage = (
            payload as {
              message?: {
                usage?: {
                  input_tokens?: number;
                  cache_read_input_tokens?: number;
                  cache_creation_input_tokens?: number;
                };
              };
            }
          ).message?.usage;
          if (msgUsage) {
            const cached = msgUsage.cache_read_input_tokens;
            const contextTokens =
              msgUsage.input_tokens !== undefined
                ? (msgUsage.input_tokens ?? 0) +
                  (msgUsage.cache_read_input_tokens ?? 0) +
                  (msgUsage.cache_creation_input_tokens ?? 0)
                : undefined;
            onChunk({
              type: 'usage',
              usage: {
                ...(msgUsage.input_tokens !== undefined ? { inputTokens: msgUsage.input_tokens } : {}),
                ...(cached !== undefined ? { cachedTokens: cached } : {}),
                ...(contextTokens !== undefined ? { contextTokens } : {}),
              },
            });
          }
        }

        if (payload.type === 'message_delta') {
          if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
          if (payload.usage) {
            onChunk({
              type: 'usage',
              usage: {
                ...(payload.usage.output_tokens !== undefined
                  ? { outputTokens: payload.usage.output_tokens }
                  : {}),
                ...(payload.usage.input_tokens !== undefined
                  ? { inputTokens: payload.usage.input_tokens }
                  : {}),
                ...(payload.usage.cache_read_input_tokens !== undefined
                  ? { cachedTokens: payload.usage.cache_read_input_tokens }
                  : {}),
              },
            });
          }
        }

        if (payload.type === 'message_stop') {
          sawMessageStop = true;
        }
      },
      workspaceContext.signal,
    );

    if (sawError || workspaceContext.signal?.aborted) return;

    if (!sawMessageStop && !stopReason) {
      onChunk({
        type: 'error',
        error:
          'Anthropic stream ended before `message_stop` / `stop_reason` — the connection dropped or the response was interrupted. Partial output above may be incomplete.',
      });
      return;
    }

    const thinkingBlocks: ThinkingBlockData[] = [...thinkingAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, v]) =>
        v.redacted
          ? { type: 'redacted_thinking', text: '', data: v.data ?? '' }
          : { type: 'thinking', text: v.text, signature: v.signature },
      )
      .filter((b) => b.type === 'redacted_thinking' || Boolean(b.signature));

    const toolCalls = toolAcc.finish();
    if (toolCalls.length > 0) {
      onChunk({ type: 'tool_calls', toolCalls });
    }
    if (stopReason === 'max_tokens') {
      onChunk({
        type: 'text',
        delta:
          '\n\n*[Response truncated at `max_tokens` stop reason. Increase Max Output Tokens in Settings or ask to continue.]*',
      });
    }
    onChunk({
      type: 'done',
      ...(thinkingBlocks.length > 0 ? { thinkingBlocks } : {}),
    } as StreamChunk);
  },

  async listModels(baseUrl: string, apiKey: string): Promise<string[]> {
    const cleanBase = normalizeBaseUrl(baseUrl);
    const endpoint = cleanBase.endsWith('/v1')
      ? `${cleanBase}/models`
      : `${cleanBase}/v1/models`;
    const res = await apiFetchWithRetry(endpoint, {
      method: 'GET',
      headers: {
        'x-api-key': apiKey.trim(),
        'anthropic-version': '2023-06-01',
      },
    }, { maxRetries: 1 });
    if (!res.ok) throw new Error(await extractHttpError(res));
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    return (json.data ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
  },

  async verifyConnection(
    baseUrl: string,
    apiKey: string,
  ): Promise<ConnectionVerification> {
    if (!apiKey.trim()) {
      return { ok: false, detail: 'Enter an Anthropic API key first.' };
    }
    const cleanBase = normalizeBaseUrl(baseUrl);
    const endpoint = cleanBase.endsWith('/v1')
      ? `${cleanBase}/models`
      : `${cleanBase}/v1/models`;
    const res = await apiFetchWithRetry(
      endpoint,
      {
        method: 'GET',
        headers: {
          'x-api-key': apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
      },
      { maxRetries: 1 },
    );
    if (res.ok) return { ok: true, status: res.status };
    const detail = await extractHttpError(res);
    return {
      ok: false,
      status: res.status,
      detail: isAuthRejection(res.status) ? authRejectedDetail(res.status) : detail,
    };
  },
};
