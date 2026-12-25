import { apiFetch } from '../lib/tauriBridge';
import { extractHttpError, readSseStream } from './sse';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';
import {
  createAnthropicToolAccumulator,
  formatAnthropicMessages,
  toAnthropicToolDefs,
} from './toolProtocol';

function normalizeBaseUrl(baseUrl: string): string {
  return (baseUrl.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
}

export const anthropicProvider: AgentProvider = {
  id: 'anthropic',
  displayName: 'Claude (Anthropic)',
  shortName: 'Claude',
  capabilities: {
    streaming: true,
    nativeThinking: true,
    supportsCustomBaseUrl: true,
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

    const formattedMessages = formatAnthropicMessages(messages);

    const response = await apiFetch(endpoint, {
      method: 'POST',
      signal: workspaceContext.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': modelConfig.apiKey.trim(),
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: modelConfig.model,
        max_tokens: modelConfig.maxTokens || 4096,
        temperature: modelConfig.temperature,
        system: modelConfig.systemPrompt,
        messages: formattedMessages,
        stream: true,
        ...(modelConfig.tools?.length
          ? { tools: toAnthropicToolDefs(modelConfig.tools) }
          : {}),
      }),
    });

    if (!response.ok) {
      throw new Error(await extractHttpError(response));
    }

    if (!response.body) {
      throw new Error('Anthropic API returned an empty response body.');
    }

    let sawError = false;
    const toolAcc = createAnthropicToolAccumulator();

    await readSseStream(
      response.body,
      (event) => {
        if (!event.data || event.data === '[DONE]') return;
        try {
          const payload = JSON.parse(event.data) as {
            type?: string;
            index?: number;
            content_block?: { type?: string; id?: string; name?: string };
            delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
            error?: { message?: string };
          };
          toolAcc.handle(payload);

          if (event.event === 'error' || payload.type === 'error') {
            sawError = true;
            onChunk({
              type: 'error',
              error: payload.error?.message || 'Anthropic streaming error.',
            });
            return;
          }

          if (payload.type === 'content_block_delta' && payload.delta) {
            if (payload.delta.type === 'text_delta' && payload.delta.text) {
              onChunk({ type: 'text', delta: payload.delta.text });
            } else if (
              payload.delta.type === 'thinking_delta' &&
              payload.delta.thinking
            ) {
              onChunk({ type: 'thinking', delta: payload.delta.thinking });
            }
          }
        } catch {
          // Ignore malformed keep-alive SSE payloads
        }
      },
      workspaceContext.signal,
    );

    if (!sawError) {
      const toolCalls = toolAcc.finish();
      if (toolCalls.length > 0) {
        onChunk({ type: 'tool_calls', toolCalls });
      }
      onChunk({ type: 'done' });
    }
  },
};
