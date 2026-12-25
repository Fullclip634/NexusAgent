import { apiFetch } from '../lib/tauriBridge';
import type { ProviderId } from '../types';
import { extractHttpError, readSseStream } from './sse';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  WorkspaceContext,
} from './types';

function normalizeBaseUrl(baseUrl: string, defaultUrl: string): string {
  return (baseUrl.trim() || defaultUrl).replace(/\/+$/, '');
}

async function listCompatibleModels(
  baseUrl: string,
  apiKey: string,
): Promise<string[]> {
  const cleanBase = normalizeBaseUrl(baseUrl, 'https://api.openai.com/v1');
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.authorization = `Bearer ${apiKey.trim()}`;
  }
  const res = await apiFetch(`${cleanBase}/models`, { headers });
  if (!res.ok) {
    throw new Error(await extractHttpError(res));
  }
  const json = (await res.json()) as { data?: Array<{ id?: string }> };
  return (json.data ?? [])
    .map((m) => m.id)
    .filter((id): id is string => Boolean(id));
}

async function streamChatCompletions(
  messages: ProviderMessage[],
  modelConfig: ModelConfig,
  workspaceContext: WorkspaceContext,
  onChunk: (chunk: StreamChunk) => void,
  defaultBaseUrl: string,
): Promise<void> {
  const baseUrl = normalizeBaseUrl(modelConfig.baseUrl, defaultBaseUrl);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (modelConfig.apiKey.trim()) {
    headers.authorization = `Bearer ${modelConfig.apiKey.trim()}`;
  }

  const formattedMessages = [
    { role: 'system', content: modelConfig.systemPrompt },
    ...messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content })),
  ];

  const response = await apiFetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal: workspaceContext.signal,
    headers,
    body: JSON.stringify({
      model: modelConfig.model,
      messages: formattedMessages,
      temperature: modelConfig.temperature,
      max_tokens: modelConfig.maxTokens || 4096,
      stream: true,
    }),
  });

  if (!response.ok) {
    throw new Error(await extractHttpError(response));
  }
  if (!response.body) {
    throw new Error('Provider returned an empty response stream.');
  }

  let sawError = false;

  await readSseStream(
    response.body,
    (event) => {
      if (!event.data || event.data === '[DONE]') return;
      try {
        const payload = JSON.parse(event.data) as {
          error?: { message?: string };
          choices?: Array<{
            delta?: {
              content?: string | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
            };
          }>;
        };

        if (payload.error?.message) {
          sawError = true;
          onChunk({ type: 'error', error: payload.error.message });
          return;
        }

        const delta = payload.choices?.[0]?.delta;
        if (!delta) return;

        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (reasoning) {
          onChunk({ type: 'thinking', delta: reasoning });
        }
        if (delta.content) {
          onChunk({ type: 'text', delta: delta.content });
        }
      } catch {
        // Ignore partial non-JSON chunks
      }
    },
    workspaceContext.signal,
  );

  if (!sawError) {
    onChunk({ type: 'done' });
  }
}

async function streamResponsesApi(
  messages: ProviderMessage[],
  modelConfig: ModelConfig,
  workspaceContext: WorkspaceContext,
  onChunk: (chunk: StreamChunk) => void,
  defaultBaseUrl: string,
): Promise<void> {
  const baseUrl = normalizeBaseUrl(modelConfig.baseUrl, defaultBaseUrl);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (modelConfig.apiKey.trim()) {
    headers.authorization = `Bearer ${modelConfig.apiKey.trim()}`;
  }

  const input = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));

  const response = await apiFetch(`${baseUrl}/responses`, {
    method: 'POST',
    signal: workspaceContext.signal,
    headers,
    body: JSON.stringify({
      model: modelConfig.model,
      instructions: modelConfig.systemPrompt,
      input,
      max_output_tokens: modelConfig.maxTokens || 4096,
      stream: true,
    }),
  });

  if (!response.ok) {
    throw new Error(await extractHttpError(response));
  }
  if (!response.body) {
    throw new Error('OpenAI Responses API returned an empty stream.');
  }

  let sawError = false;

  await readSseStream(
    response.body,
    (event) => {
      if (!event.data || event.data === '[DONE]') return;
      try {
        const payload = JSON.parse(event.data) as {
          type?: string;
          delta?: string;
          error?: { message?: string };
          response?: { error?: { message?: string } };
        };

        if (payload.type === 'error' || event.event === 'error') {
          sawError = true;
          onChunk({
            type: 'error',
            error:
              payload.error?.message ||
              payload.response?.error?.message ||
              'Responses API streaming error.',
          });
          return;
        }

        if (payload.type === 'response.output_text.delta' && payload.delta) {
          onChunk({ type: 'text', delta: payload.delta });
        } else if (
          payload.type === 'response.reasoning_summary_text.delta' &&
          payload.delta
        ) {
          onChunk({ type: 'thinking', delta: payload.delta });
        }
      } catch {
        // Ignore unparseable metadata frames
      }
    },
    workspaceContext.signal,
  );

  if (!sawError) {
    onChunk({ type: 'done' });
  }
}

function createOpenAICompatibleProvider(options: {
  id: ProviderId;
  displayName: string;
  shortName: string;
  defaultBaseUrl: string;
  requireApiKey: boolean;
}): AgentProvider {
  return {
    id: options.id,
    displayName: options.displayName,
    shortName: options.shortName,
    capabilities: {
      streaming: true,
      nativeThinking: true,
      supportsCustomBaseUrl: true,
      supportsResponsesApi: true,
      transport: 'http',
    },

    async sendMessage(
      messages: ProviderMessage[],
      modelConfig: ModelConfig,
      workspaceContext: WorkspaceContext,
      onChunk: (chunk: StreamChunk) => void,
    ): Promise<void> {
      if (options.requireApiKey && !modelConfig.apiKey.trim()) {
        throw new Error(
          `Missing ${options.shortName} API key. Open Settings to configure your credentials.`,
        );
      }
      if (!modelConfig.model.trim()) {
        throw new Error(
          `No model specified for ${options.displayName}. Choose a preset or enter a model name in Settings.`,
        );
      }

      if (modelConfig.openAiApiStyle === 'responses') {
        await streamResponsesApi(
          messages,
          modelConfig,
          workspaceContext,
          onChunk,
          options.defaultBaseUrl,
        );
        return;
      }

      await streamChatCompletions(
        messages,
        modelConfig,
        workspaceContext,
        onChunk,
        options.defaultBaseUrl,
      );
    },

    listModels: listCompatibleModels,
  };
}

export const openaiProvider = createOpenAICompatibleProvider({
  id: 'openai',
  displayName: 'Codex / OpenAI',
  shortName: 'OpenAI',
  defaultBaseUrl: 'https://api.openai.com/v1',
  requireApiKey: true,
});

export const customOpenAiProvider = createOpenAICompatibleProvider({
  id: 'custom',
  displayName: 'Custom / Local (OpenAI-Compatible)',
  shortName: 'Custom',
  defaultBaseUrl: 'http://localhost:11434/v1',
  requireApiKey: false,
});
