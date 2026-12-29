import { extractHttpError, readSseStream } from './sse';
import { apiFetchWithRetry } from './retry';
import type { ModelCatalogEntry } from '../types';
import type {
  AgentProvider,
  AgentToolDefinition,
  ConnectionVerification,
  ModelCatalogResult,
  ModelConfig,
  ProviderMessage,
  StreamChunk,
  ToolCallRequest,
  WorkspaceContext,
} from './types';
import {
  authRejectedDetail,
  isAuthRejection,
  looksLikeInvalidKey,
} from './connectionCheck';
import {
  extractGeminiFunctionCalls,
  formatGeminiContents,
  toGeminiToolDefs,
} from './toolProtocol';

/** Function declarations plus (optionally) Google Search grounding. */
export function buildGeminiTools(
  tools: AgentToolDefinition[],
  nativeWebSearch?: boolean,
): unknown[] | undefined {
  const defs: unknown[] = [];
  const fn = toGeminiToolDefs(tools);
  if (fn) defs.push(...fn);
  if (nativeWebSearch) defs.push({ googleSearch: {} });
  return defs.length > 0 ? defs : undefined;
}

function normalizeBaseUrl(baseUrl: string): string {
  return (
    baseUrl.trim() || 'https://generativelanguage.googleapis.com/v1beta'
  ).replace(/\/+$/, '');
}

export const geminiProvider: AgentProvider = {
  id: 'gemini',
  displayName: 'Gemini (API)',
  shortName: 'Gemini',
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
        'Missing Gemini API key. Open Settings to add your Google AI Studio key.',
      );
    }

    const baseUrl = normalizeBaseUrl(modelConfig.baseUrl);
    const modelPath = modelConfig.model.startsWith('models/')
      ? modelConfig.model.slice('models/'.length)
      : modelConfig.model;
    const url = `${baseUrl}/models/${encodeURIComponent(modelPath)}:streamGenerateContent?alt=sse`;

    const contents = formatGeminiContents(messages);
    const geminiTools = buildGeminiTools(modelConfig.tools ?? [], modelConfig.nativeWebSearch);

    const response = await apiFetchWithRetry(
      url,
      {
        method: 'POST',
        signal: workspaceContext.signal,
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': modelConfig.apiKey.trim(),
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: modelConfig.systemPrompt }],
          },
          contents,
          generationConfig: {
            temperature: modelConfig.temperature,
            maxOutputTokens: modelConfig.maxTokens || 16_384,
            ...(modelConfig.reasoningMode === 'off'
              ? {}
              : modelConfig.reasoningMode === 'on' ||
                  /gemini-(2\.5|3|4)/i.test(modelPath) ||
                  modelConfig.reasoningEffort?.trim()
                ? {
                    thinkingConfig: {
                      includeThoughts: true,
                      ...(modelConfig.reasoningEffort?.trim()
                        ? { thinkingLevel: modelConfig.reasoningEffort.trim() }
                        : {}),
                    },
                  }
                : {}),
          },
          ...(geminiTools ? { tools: geminiTools } : {}),
        }),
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
      throw new Error('Gemini API returned an empty response body.');
    }

    let sawError = false;
    let blockedFinish: string | null = null;
    let finishReason: string | undefined;
    let lastThoughtSignature: string | undefined;
    const allToolCalls: ToolCallRequest[] = [];

    let emittedGroundingSearch = false;
    await readSseStream(
      response.body,
      (event) => {
        if (!event.data || event.data === '[DONE]') return;
        let payload: {
          error?: { message?: string };
          promptFeedback?: { blockReason?: string };
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            totalTokenCount?: number;
            cachedContentTokenCount?: number;
          };
          candidates?: Array<{
            finishReason?: string;
            content?: {
              parts?: Array<{
                text?: string;
                thought?: boolean;
                thoughtSignature?: string;
                functionCall?: { name?: string; args?: Record<string, unknown> };
              }>;
            };
          }>;
        };
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }

        if (payload.error?.message) {
          sawError = true;
          onChunk({ type: 'error', error: payload.error.message });
          return;
        }

        if (payload.promptFeedback?.blockReason) {
          sawError = true;
          onChunk({
            type: 'error',
            error: `Gemini blocked the prompt (${payload.promptFeedback.blockReason}).`,
          });
          return;
        }

        if (payload.usageMetadata) {
          const u = payload.usageMetadata;
          onChunk({
            type: 'usage',
            usage: {
              inputTokens: u.promptTokenCount,
              outputTokens: u.candidatesTokenCount,
              totalTokens: u.totalTokenCount,
              cachedTokens: u.cachedContentTokenCount,
            },
          });
        }

        const candidate = payload.candidates?.[0];
        const grounding = (
          candidate as { groundingMetadata?: { webSearchQueries?: unknown } } | undefined
        )?.groundingMetadata;
        if (modelConfig.nativeWebSearch && grounding && !emittedGroundingSearch) {
          const queries = Array.isArray(grounding.webSearchQueries)
            ? grounding.webSearchQueries.filter(
                (value): value is string => typeof value === 'string' && value.trim().length > 0,
              )
            : [];
          if (queries.length > 0) {
            emittedGroundingSearch = true;
            onChunk({
              type: 'activity',
              activity: {
                id: 'gemini-web-search',
                kind: 'search',
                label: 'Searching the web',
                detail: queries.join(', ').slice(0, 140),
                status: 'done',
              },
            });
          }
        }
        const fr = candidate?.finishReason;
        if (fr) finishReason = fr;
        if (
          fr &&
          ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY', 'SPII'].includes(fr)
        ) {
          blockedFinish = fr;
        }

        const rawParts = candidate?.content?.parts ?? [];
        for (const p of rawParts) {
          if (p.thoughtSignature) lastThoughtSignature = p.thoughtSignature;
        }
        const parts = rawParts.map((p) =>
          p.functionCall && !p.thoughtSignature && lastThoughtSignature
            ? { ...p, thoughtSignature: lastThoughtSignature }
            : p,
        );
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
      },
      workspaceContext.signal,
    );

    if (sawError || workspaceContext.signal?.aborted) return;

    if (blockedFinish) {
      onChunk({
        type: 'error',
        error: `Gemini stopped generation with finish reason ${blockedFinish}.`,
      });
      return;
    }

    if (!finishReason) {
      onChunk({
        type: 'error',
        error:
          'Gemini stream ended without a `finishReason` — the connection dropped or the response was interrupted. Partial output above may be incomplete.',
      });
      return;
    }

    if (allToolCalls.length > 0) {
      onChunk({ type: 'tool_calls', toolCalls: allToolCalls });
    }
    if (finishReason === 'MAX_TOKENS') {
      onChunk({
        type: 'text',
        delta:
          '\n\n*[Response truncated at `MAX_TOKENS`. Increase Max Output Tokens in Settings or ask to continue.]*',
      });
    }
    onChunk({ type: 'done' });
  },

  async listModels(baseUrl: string, apiKey: string): Promise<string[]> {
    return (await fetchGeminiModelCatalog(baseUrl, apiKey)).ids;
  },

  async verifyConnection(
    baseUrl: string,
    apiKey: string,
  ): Promise<ConnectionVerification> {
    if (!apiKey.trim()) {
      return { ok: false, detail: 'Enter a Google AI Studio API key first.' };
    }
    const cleanBase = normalizeBaseUrl(baseUrl);
    const res = await apiFetchWithRetry(
      `${cleanBase}/models`,
      {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey.trim() },
      },
      { maxRetries: 1 },
    );
    if (res.ok) return { ok: true, status: res.status };
    const detail = await extractHttpError(res);
    if (isAuthRejection(res.status) || looksLikeInvalidKey(detail)) {
      return { ok: false, status: res.status, detail: authRejectedDetail(res.status) };
    }
    return { ok: false, status: res.status, detail };
  },

  listModelCatalog: fetchGeminiModelCatalog,
};

export interface GeminiModelPayload {
  models?: Array<{ name?: string; inputTokenLimit?: number }>;
}

/** Gemini's model list includes `inputTokenLimit`, which is the context window. */
export function parseGeminiModelCatalog(json: GeminiModelPayload): ModelCatalogResult {
  const ids: string[] = [];
  const entries: Record<string, ModelCatalogEntry> = {};
  for (const model of json.models ?? []) {
    const id = (model.name ?? '').replace(/^models\//, '').trim();
    if (!id) continue;
    ids.push(id);
    if (typeof model.inputTokenLimit === 'number' && model.inputTokenLimit > 0) {
      entries[id] = { contextLength: Math.round(model.inputTokenLimit) };
    }
  }
  return { ids, entries };
}

async function fetchGeminiModelCatalog(
  baseUrl: string,
  apiKey: string,
): Promise<ModelCatalogResult> {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const res = await apiFetchWithRetry(`${cleanBase}/models`, {
    method: 'GET',
    headers: { 'x-goog-api-key': apiKey.trim() },
  }, { maxRetries: 1 });
  if (!res.ok) throw new Error(await extractHttpError(res));
  return parseGeminiModelCatalog((await res.json()) as GeminiModelPayload);
}
