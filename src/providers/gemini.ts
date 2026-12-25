import { apiFetch } from '../lib/tauriBridge';
import { extractHttpError, readSseStream } from './sse';
import type {
  AgentProvider,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  ToolCallRequest,
  WorkspaceContext,
} from './types';
import {
  extractGeminiFunctionCalls,
  formatGeminiContents,
  toGeminiToolDefs,
} from './toolProtocol';

function normalizeBaseUrl(baseUrl: string): string {
  return (
    baseUrl.trim() || 'https://generativelanguage.googleapis.com/v1beta'
  ).replace(/\/+$/, '');
}

export const geminiProvider: AgentProvider = {
  id: 'gemini',
  displayName: 'Antigravity / Gemini',
  shortName: 'Gemini',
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
        'Missing Gemini API key. Open Settings to add your Google AI Studio key.',
      );
    }

    const baseUrl = normalizeBaseUrl(modelConfig.baseUrl);
    const modelPath = modelConfig.model.startsWith('models/')
      ? modelConfig.model.slice('models/'.length)
      : modelConfig.model;
    const url = `${baseUrl}/models/${encodeURIComponent(modelPath)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(modelConfig.apiKey.trim())}`;

    const contents = formatGeminiContents(messages);

    const response = await apiFetch(url, {
      method: 'POST',
      signal: workspaceContext.signal,
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: modelConfig.systemPrompt }],
        },
        contents,
        generationConfig: {
          temperature: modelConfig.temperature,
          maxOutputTokens: modelConfig.maxTokens || 4096,
        },
        ...(toGeminiToolDefs(modelConfig.tools ?? [])
          ? { tools: toGeminiToolDefs(modelConfig.tools ?? []) }
          : {}),
      }),
    });

    if (!response.ok) {
      throw new Error(await extractHttpError(response));
    }
    if (!response.body) {
      throw new Error('Gemini API returned an empty response body.');
    }

    let sawError = false;
    const allToolCalls: ToolCallRequest[] = [];

    await readSseStream(
      response.body,
      (event) => {
        if (!event.data || event.data === '[DONE]') return;
        try {
          const payload = JSON.parse(event.data) as {
            error?: { message?: string };
            candidates?: Array<{
              content?: {
                parts?: Array<{
                  text?: string;
                  thought?: boolean;
                  functionCall?: { name?: string; args?: Record<string, unknown> };
                }>;
              };
            }>;
          };

          if (payload.error?.message) {
            sawError = true;
            onChunk({ type: 'error', error: payload.error.message });
            return;
          }

          const parts = payload.candidates?.[0]?.content?.parts ?? [];
          const fc = extractGeminiFunctionCalls(parts, allToolCalls.length);
          if (fc.length) allToolCalls.push(...fc);
          for (const part of parts) {
            if (!part.text) continue;
            if (part.thought) {
              onChunk({ type: 'thinking', delta: part.text });
            } else {
              onChunk({ type: 'text', delta: part.text });
            }
          }
        } catch {
          // Ignore malformed keep-alive events
        }
      },
      workspaceContext.signal,
    );

    if (!sawError) {
      if (allToolCalls.length > 0) {
        onChunk({ type: 'tool_calls', toolCalls: allToolCalls });
      }
      onChunk({ type: 'done' });
    }
  },
};
