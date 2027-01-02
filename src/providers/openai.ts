import { apiFetch } from '../lib/tauriBridge';
import type { ModelCatalogEntry, ProviderId } from '../types';
import { extractHttpError, readSseStream } from './sse';
import { apiFetchWithRetry } from './retry';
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
import { authRejectedDetail, isAuthRejection } from './connectionCheck';
import {
  extractResponsesOutputToolCalls,
  finalizeOpenAiToolCalls,
  formatOpenAiChatMessages,
  formatResponsesInput,
  mergeOpenAiToolCallDelta,
  toOpenAiToolDefs,
  toResponsesToolDefs,
  type OpenAiToolCallDelta,
} from './toolProtocol';

function normalizeBaseUrl(baseUrl: string, defaultUrl: string): string {
  return (baseUrl.trim() || defaultUrl).replace(/\/+$/, '');
}

export function isOpenAiReasoningModel(model: string): boolean {
  // Strip vendor/namespace prefixes such as `openai/o3` or `openrouter/openai/gpt-5`.
  const bare = model.trim().toLowerCase().replace(/^.*\//, '');
  return /^(o\d|gpt-(?:[5-9]|\d{2,})|codex)/.test(bare);
}

export interface CompatibleModelPayload {
  data?: Array<{
    id?: string;
    name?: string;
    context_length?: number;
    context_window?: number;
    expiration_date?: unknown;
    architecture?: { input_modalities?: unknown; output_modalities?: unknown };
    pricing?: { prompt?: unknown; completion?: unknown };
    reasoning?: {
      mandatory?: unknown;
      supported_efforts?: unknown;
      default_effort?: unknown;
      default_enabled?: unknown;
    };
    effort?: {
      supported_levels?: unknown;
      supported_efforts?: unknown;
      default_level?: unknown;
      default_effort?: unknown;
    };
  }>;
}

function cleanUniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item, index, all) => item !== '' && all.indexOf(item) === index);
}

/** Parses OpenRouter's `expiration_date` (ISO string or epoch seconds/ms) into epoch ms. */
function parseExpirationDate(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Epoch seconds are ~1e9, milliseconds ~1e12.
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Accumulates OpenRouter `delta.reasoning_details` chunks in order. Each chunk
 * may carry new blocks and/or fragments for an existing block index; text-like
 * fields of the same (index, type) are concatenated so the original block
 * sequence can be replayed unchanged on assistant tool-call turns.
 */
export function accumulateReasoningDetails(acc: unknown[], incoming: unknown): unknown[] {
  if (!Array.isArray(incoming)) return acc;
  for (const raw of incoming) {
    if (!isRecord(raw)) continue;
    const item: Record<string, unknown> = { ...raw };
    const index = typeof item.index === 'number' ? item.index : undefined;
    const type = typeof item.type === 'string' ? item.type : '';
    const existingIndex =
      index === undefined
        ? -1
        : acc.findIndex(
            (entry) =>
              isRecord(entry) && entry.index === index && (entry.type ?? '') === type,
          );
    if (existingIndex < 0) {
      acc.push(item);
      continue;
    }
    const existing = { ...(acc[existingIndex] as Record<string, unknown>) };
    for (const field of ['text', 'summary', 'data'] as const) {
      const fragment = item[field];
      if (typeof fragment !== 'string') continue;
      existing[field] =
        typeof existing[field] === 'string' ? `${existing[field]}${fragment}` : fragment;
    }
    for (const [key, value] of Object.entries(item)) {
      if (value === undefined) continue;
      if (key === 'text' || key === 'summary' || key === 'data') continue;
      existing[key] = value;
    }
    acc[existingIndex] = existing;
  }
  return acc;
}

const OPENROUTER_ATTRIBUTION_HEADERS: Record<string, string> = {
  'HTTP-Referer': 'https://github.com/Fullclip634/NexusAgent',
  'X-OpenRouter-Title': 'NexusAgent',
  // OpenRouter publishes a public app entry for the first request that carries a
  // new HTTP-Referer unless the app opts out. NexusAgent is a local desktop
  // client, so a user's first request must never register a public listing.
  'X-OpenRouter-App-Visibility': 'hidden',
};

/** Adds OpenRouter's optional app-attribution headers for OpenRouter endpoints. */
export function withOpenRouterAttributionHeaders(
  baseUrl: string,
  headers: Record<string, string>,
): Record<string, string> {
  if (!isOpenRouterEndpoint(baseUrl)) return headers;
  return { ...headers, ...OPENROUTER_ATTRIBUTION_HEADERS };
}

function parsePrice(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return Number.NaN;
}

/**
 * Extracts model ids plus the metadata OpenAI-compatible catalogs advertise:
 * display `name`, `context_length` (OpenRouter), `context_window` (Groq,
 * DeepSeek), per-token pricing (OpenRouter), from which zero-cost models are
 * derived, and reasoning effort tiers (`reasoning.supported_efforts` /
 * `reasoning.default_effort` on OpenRouter, `effort.supported_levels` /
 * `effort.default_level` on DeepSeek).
 */
export function parseCompatibleModelCatalog(
  json: CompatibleModelPayload,
): ModelCatalogResult {
  const ids: string[] = [];
  const entries: Record<string, ModelCatalogEntry> = {};
  for (const model of json.data ?? []) {
    const id = typeof model.id === 'string' ? model.id.trim() : '';
    if (!id) continue;
    // Chat UI expects text-only output: skip audio/image/video/embedding models
    // advertised with architecture.output_modalities (e.g. Lyria music models
    // report text+audio output, so require no non-text modality).
    const outputModalities = cleanUniqueStrings(model.architecture?.output_modalities).map(
      (modality) => modality.toLowerCase(),
    );
    if (outputModalities.some((modality) => modality !== 'text')) continue;
    // `:batch` variants are async Batch API entries, not interactive chat ids.
    if (/:batch$/i.test(id)) continue;
    ids.push(id);
    const entry: ModelCatalogEntry = {};
    const displayName = typeof model.name === 'string' ? model.name.trim() : '';
    if (displayName && displayName !== id) entry.displayName = displayName;
    const contextLength =
      typeof model.context_length === 'number'
        ? model.context_length
        : typeof model.context_window === 'number'
          ? model.context_window
          : undefined;
    if (contextLength && Number.isFinite(contextLength) && contextLength > 0) {
      entry.contextLength = Math.round(contextLength);
    }
    const prompt = parsePrice(model.pricing?.prompt);
    const completion = parsePrice(model.pricing?.completion);
    const hasPrompt = Number.isFinite(prompt) && prompt >= 0;
    const hasCompletion = Number.isFinite(completion) && completion >= 0;
    if (hasPrompt) entry.promptPricePerToken = prompt;
    if (hasCompletion) entry.completionPricePerToken = completion;
    if (hasPrompt && hasCompletion) {
      entry.free = prompt === 0 && completion === 0;
    } else if (id.endsWith(':free')) {
      entry.free = true;
      entry.promptPricePerToken = 0;
      entry.completionPricePerToken = 0;
    }
    // OpenRouter uses `reasoning.supported_efforts` / `reasoning.default_effort`;
    // DeepSeek and other compatible catalogs use `effort.supported_levels` /
    // `effort.default_level`. Accept both shapes.
    const rawEfforts =
      model.reasoning?.supported_efforts ??
      model.effort?.supported_levels ??
      model.effort?.supported_efforts;
    const supportedEfforts = cleanUniqueStrings(rawEfforts);
    if (supportedEfforts.length > 0) entry.effortLevels = supportedEfforts;
    const rawDefault =
      model.reasoning?.default_effort ?? model.effort?.default_level ?? model.effort?.default_effort;
    const defaultEffort = typeof rawDefault === 'string' ? rawDefault.trim() : '';
    if (defaultEffort) entry.defaultEffort = defaultEffort;
    if (model.reasoning?.mandatory === true) entry.reasoningMandatory = true;
    if (typeof model.reasoning?.default_enabled === 'boolean') {
      entry.reasoningDefaultEnabled = model.reasoning.default_enabled;
    }
    const expiresAt = parseExpirationDate(model.expiration_date);
    if (expiresAt !== undefined) entry.expiresAt = expiresAt;
    if (Object.keys(entry).length > 0) entries[id] = entry;
  }
  return { ids, entries };
}

async function fetchCompatibleModelCatalog(
  baseUrl: string,
  apiKey: string,
): Promise<ModelCatalogResult> {
  const cleanBase = normalizeBaseUrl(baseUrl, 'https://api.openai.com/v1');
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.authorization = `Bearer ${apiKey.trim()}`;
  }
  const res = await apiFetch(`${cleanBase}/models`, {
    headers: withOpenRouterAttributionHeaders(cleanBase, headers),
  });
  if (!res.ok) {
    throw new Error(await extractHttpError(res));
  }
  const json = (await res.json()) as CompatibleModelPayload;
  return parseCompatibleModelCatalog(json);
}

async function listCompatibleModels(
  baseUrl: string,
  apiKey: string,
): Promise<string[]> {
  return (await fetchCompatibleModelCatalog(baseUrl, apiKey)).ids;
}

export function isOpenRouterEndpoint(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  // Match only the URL hostname, never a path/query substring or a spoofed host
  // such as `evil-openrouter.ai` / `openrouter.ai.evil.test`.
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

/**
 * Reads an OpenRouter `GET /key` payload and reports when the key has a spend
 * limit with nothing left on it. Returns `null` when the key is usable or when
 * the payload cannot be interpreted (never fail a check on an unknown shape).
 */
async function readOpenRouterSpendLimit(res: Response): Promise<string | null> {
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const data = (payload as Record<string, unknown>).data;
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  const limit = record.limit;
  const remaining = record.limit_remaining;
  const hasLimit = typeof limit === 'number' && Number.isFinite(limit);
  const hasRemaining = typeof remaining === 'number' && Number.isFinite(remaining);
  if (!hasLimit || !hasRemaining || (remaining as number) > 0) return null;
  const usage = record.usage;
  const spent =
    typeof usage === 'number' && Number.isFinite(usage)
      ? ` ($${usage.toFixed(2)} of $${(limit as number).toFixed(2)} used)`
      : '';
  return `This key cannot spend: its OpenRouter usage limit is exhausted${spent}. Raise or remove the limit for this key on OpenRouter, or use a key without a limit — chat completions will be rejected.`;
}

/**
 * Authenticated probe for "Test connection". OpenRouter's public `/models`
 * endpoint returns 200 for invalid keys, so use `GET /key` there. Other
 * OpenAI-compatible endpoints use a 1-token completion when a model is known
 * (falling back to `/models` when the model is missing or rejected), which
 * proves the key is accepted rather than merely that the host is reachable.
 */
export async function verifyOpenAiCompatibleConnection(
  baseUrl: string,
  apiKey: string,
  model?: string,
): Promise<ConnectionVerification> {
  const cleanBase = normalizeBaseUrl(baseUrl, 'https://api.openai.com/v1');
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.authorization = `Bearer ${apiKey.trim()}`;
  }

  if (isOpenRouterEndpoint(cleanBase)) {
    const res = await apiFetch(`${cleanBase}/key`, { headers });
    if (res.ok) {
      // `/key` answers 200 even for a key that cannot spend anything (a $0
      // limit), so a successful probe alone is not proof that completions will
      // be accepted. Treat an exhausted spend limit as a failed check.
      const exhausted = await readOpenRouterSpendLimit(res);
      if (exhausted) return { ok: false, status: res.status, detail: exhausted };
      return { ok: true, status: res.status };
    }
    const detail = await extractHttpError(res);
    return {
      ok: false,
      status: res.status,
      detail: isAuthRejection(res.status) ? authRejectedDetail(res.status) : detail,
    };
  }

  const cleanModel = model?.trim();
  if (cleanModel) {
    const res = await apiFetch(`${cleanBase}/chat/completions`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cleanModel,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
    });
    if (res.ok) return { ok: true, status: res.status };
    const detail = await extractHttpError(res);
    if (isAuthRejection(res.status)) {
      return { ok: false, status: res.status, detail: authRejectedDetail(res.status) };
    }
    if (res.status === 429) {
      return {
        ok: true,
        status: res.status,
        detail: 'Key accepted, but the provider is rate-limiting requests right now.',
      };
    }
    // 400/404/422 can mean the key worked but the model or parameters were
    // rejected; confirm auth against the model list before failing the test.
    if (res.status === 400 || res.status === 404 || res.status === 422) {
      const probe = await apiFetch(`${cleanBase}/models`, { headers });
      if (probe.ok) return { ok: true, status: probe.status };
      if (isAuthRejection(probe.status)) {
        return {
          ok: false,
          status: probe.status,
          detail: authRejectedDetail(probe.status),
        };
      }
    }
    return { ok: false, status: res.status, detail };
  }

  const res = await apiFetch(`${cleanBase}/models`, { headers });
  if (res.ok) return { ok: true, status: res.status };
  const detail = await extractHttpError(res);
  return {
    ok: false,
    status: res.status,
    detail: isAuthRejection(res.status) ? authRejectedDetail(res.status) : detail,
  };
}

export interface OpenAICompatibleOptions {
  id: ProviderId;
  displayName: string;
  shortName: string;
  defaultBaseUrl: string;
  requireApiKey: boolean;
  includeUsageStream?: boolean;
  supportsVision?: boolean;
  nativeThinking?: boolean;
}

async function streamChatCompletions(
  messages: ProviderMessage[],
  modelConfig: ModelConfig,
  workspaceContext: WorkspaceContext,
  onChunk: (chunk: StreamChunk) => void,
  defaultBaseUrl: string,
  includeUsageStream: boolean,
  supportsVision: boolean,
): Promise<void> {
  const baseUrl = normalizeBaseUrl(modelConfig.baseUrl, defaultBaseUrl);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (modelConfig.apiKey.trim()) {
    headers.authorization = `Bearer ${modelConfig.apiKey.trim()}`;
  }
  const openRouterEndpoint = isOpenRouterEndpoint(baseUrl);
  const requestHeaders = withOpenRouterAttributionHeaders(baseUrl, headers);
  const requestedEffort = modelConfig.reasoningEffort?.trim() ?? '';

  // OpenRouter uses the unified `reasoning` object (effort / enabled). Honor
  // the catalog's mandatory/default_enabled flags: mandatory models can never
  // be disabled, and default_enabled=false leaves reasoning off unless the user
  // explicitly picked an effort.
  let openRouterReasoning: Record<string, unknown> | undefined;
  if (openRouterEndpoint) {
    const mandatory = Boolean(modelConfig.reasoningMandatory);
    const effortOff = requestedEffort.toLowerCase() === 'none';
    if (requestedEffort && !effortOff) {
      openRouterReasoning = { effort: requestedEffort };
    } else if (mandatory) {
      openRouterReasoning = { enabled: true };
    } else if (effortOff || modelConfig.reasoningMode === 'off') {
      openRouterReasoning = { enabled: false };
    } else if (modelConfig.reasoningDefaultEnabled) {
      openRouterReasoning = { enabled: true };
    }
  }

  const reasoningModel = openRouterEndpoint
    ? Boolean(openRouterReasoning && openRouterReasoning.enabled !== false)
    : modelConfig.reasoningMode === 'on' ||
      (modelConfig.reasoningMode !== 'off' &&
        isOpenAiReasoningModel(modelConfig.model));
  // DeepSeek thinking-mode tool calls require `reasoning_content` to be echoed
  // back on assistant tool-call turns; other OpenAI-compatible APIs reject the
  // extra message field, so only enable it for DeepSeek endpoints/models.
  const includeReasoningContent =
    /deepseek/i.test(modelConfig.model) || /deepseek/i.test(baseUrl);
  const formattedMessages = formatOpenAiChatMessages(
    messages,
    modelConfig.systemPrompt,
    supportsVision,
    { includeReasoningContent, includeReasoningDetails: openRouterEndpoint },
  );

  const body: Record<string, unknown> = {
    model: modelConfig.model,
    messages: formattedMessages,
    stream: true,
  };
  // DeepSeek's reasoning models expect `max_tokens` (not `max_completion_tokens`)
  // and ignore/reject `temperature`; keep both off for DeepSeek models.
  const deepSeekReasoning =
    /api\.deepseek\.com/i.test(baseUrl) || /deepseek/i.test(modelConfig.model);
  if (reasoningModel) {
    body.max_completion_tokens = modelConfig.maxTokens || 16_384;
  } else {
    if (!deepSeekReasoning) body.temperature = modelConfig.temperature;
    body.max_tokens = modelConfig.maxTokens || 16_384;
  }
  if (deepSeekReasoning) {
    if (body.max_tokens === undefined && body.max_completion_tokens !== undefined) {
      body.max_tokens = body.max_completion_tokens;
    }
    delete body.max_completion_tokens;
    delete body.temperature;
  }
  if (openRouterEndpoint) {
    if (openRouterReasoning) body.reasoning = openRouterReasoning;
  } else if (requestedEffort) {
    body.reasoning_effort = requestedEffort;
  }
  if (includeUsageStream) body.stream_options = { include_usage: true };
  if (modelConfig.tools?.length) {
    body.tools = toOpenAiToolDefs(modelConfig.tools);
    body.tool_choice = 'auto';
  }

  const doFetch = (payload: Record<string, unknown>) =>
    apiFetchWithRetry(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        signal: workspaceContext.signal,
        headers: requestHeaders,
        body: JSON.stringify(payload),
      },
      {
        onRetry: (_attempt, delayMs, reason) =>
          onChunk({
            type: 'thinking',
            delta: `[Retry] ${reason} — retrying in ${(delayMs / 1000).toFixed(1)}s…\n`,
          }),
      },
    );

  let response = await doFetch(body);
  if (!response.ok && response.status === 400 && body.stream_options) {
    const errText = await response.clone().text().catch(() => '');
    if (/stream_options|include_usage/i.test(errText)) {
      const retryBody = { ...body };
      delete retryBody.stream_options;
      onChunk({
        type: 'thinking',
        delta: '[Info] Endpoint rejected `stream_options`; retrying without usage streaming.\n',
      });
      response = await doFetch(retryBody);
    } else {
      throw new Error(await extractHttpError(response));
    }
  }

  if (!response.ok) {
    throw new Error(await extractHttpError(response));
  }
  if (!response.body) {
    throw new Error('Provider returned an empty response stream.');
  }

  let sawError = false;
  let sawDone = false;
  let sawFinishReason = false;
  let finishReason: string | undefined;
  let reportedModel: string | undefined;
  // Distinguish "the provider sent bytes we could not parse" from a genuinely
  // empty reply: the first is a transport/protocol problem the user can act on.
  let parsedFrames = 0;
  let malformedFrames = 0;
  const reasoningDetailsAcc: unknown[] = [];
  const toolCallAcc = new Map<number, { id: string; name: string; args: string }>();

  await readSseStream(
    response.body,
    (event) => {
      if (!event.data) return;
      if (event.data.trim() === '[DONE]') {
        sawDone = true;
        return;
      }
      let payload: {
        model?: string;
        error?: { message?: string };
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        choices?: Array<{
          finish_reason?: string | null;
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
            reasoning_details?: unknown[];
            tool_calls?: OpenAiToolCallDelta[];
          };
        }>;
      };
      try {
        payload = JSON.parse(event.data);
      } catch {
        malformedFrames += 1;
        return;
      }
      parsedFrames += 1;

      if (payload.error?.message) {
        sawError = true;
        onChunk({ type: 'error', error: payload.error.message });
        return;
      }

      if (typeof payload.model === 'string' && payload.model.trim()) {
        const servedModel = payload.model.trim();
        if (servedModel !== reportedModel) {
          reportedModel = servedModel;
          onChunk({ type: 'model', resolvedModel: servedModel });
        }
      }

      if (payload.usage) {
        onChunk({
          type: 'usage',
          usage: {
            inputTokens: payload.usage.prompt_tokens,
            outputTokens: payload.usage.completion_tokens,
            totalTokens: payload.usage.total_tokens,
          },
        });
      }

      const choice = payload.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) {
        sawFinishReason = true;
        finishReason = choice.finish_reason;
      }
      const delta = choice.delta;
      if (!delta) return;

      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) onChunk({ type: 'thinking', delta: reasoning });
      if (delta.content) onChunk({ type: 'text', delta: delta.content });
      if (delta.reasoning_details?.length) {
        accumulateReasoningDetails(reasoningDetailsAcc, delta.reasoning_details);
      }
      if (delta.tool_calls?.length) {
        mergeOpenAiToolCallDelta(toolCallAcc, delta.tool_calls);
      }
    },
    workspaceContext.signal,
  );

  if (sawError || workspaceContext.signal?.aborted) return;

  if (parsedFrames === 0 && malformedFrames > 0) {
    onChunk({
      type: 'error',
      error: `The provider sent a malformed stream: none of its ${malformedFrames} event${
        malformedFrames === 1 ? '' : 's'
      } could be parsed. Check the base URL and model in Settings — this is a response-format problem, not an empty reply.`,
    });
    return;
  }

  if (!sawDone && !sawFinishReason) {
    onChunk({
      type: 'error',
      error:
        'Stream ended before `finish_reason` or `[DONE]` — the connection dropped or the response was truncated. Partial output above may be incomplete.',
    });
    return;
  }

  if (reasoningDetailsAcc.length > 0) {
    onChunk({ type: 'reasoning_details', reasoningDetails: reasoningDetailsAcc });
  }
  const toolCalls = finalizeOpenAiToolCalls(toolCallAcc);
  if (toolCalls.length > 0) {
    onChunk({ type: 'tool_calls', toolCalls });
  }
  if (finishReason === 'length') {
    onChunk({
      type: 'text',
      delta: '\n\n*[Response truncated at the output token limit (`length`). Increase Max Output Tokens in Settings or ask to continue.]*',
    });
  }
  onChunk({ type: 'done' });
}

/** Responses API tools: custom functions plus (optionally) the built-in web_search tool. */
export function buildResponsesTools(
  tools: AgentToolDefinition[],
  nativeWebSearch?: boolean,
): unknown[] | undefined {
  const defs: unknown[] = tools.length > 0 ? [...toResponsesToolDefs(tools)] : [];
  if (nativeWebSearch) defs.push({ type: 'web_search' });
  return defs.length > 0 ? defs : undefined;
}

async function streamResponsesApi(
  messages: ProviderMessage[],
  modelConfig: ModelConfig,
  workspaceContext: WorkspaceContext,
  onChunk: (chunk: StreamChunk) => void,
  defaultBaseUrl: string,
  supportsVision: boolean,
  statelessReasoning: boolean,
): Promise<void> {
  const baseUrl = normalizeBaseUrl(modelConfig.baseUrl, defaultBaseUrl);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (modelConfig.apiKey.trim()) {
    headers.authorization = `Bearer ${modelConfig.apiKey.trim()}`;
  }
  const requestHeaders = withOpenRouterAttributionHeaders(baseUrl, headers);

  const input = formatResponsesInput(messages, supportsVision);

  const body: Record<string, unknown> = {
    model: modelConfig.model,
    instructions: modelConfig.systemPrompt,
    input,
    max_output_tokens: modelConfig.maxTokens || 16_384,
    stream: true,
  };
  if (statelessReasoning) {
    body.store = false;
    body.include = ['reasoning.encrypted_content'];
  }
  const reasoningEnabled =
    modelConfig.reasoningMode === 'on' ||
    (modelConfig.reasoningMode !== 'off' &&
      isOpenAiReasoningModel(modelConfig.model));
  if (reasoningEnabled && modelConfig.reasoningEffort?.trim()) {
    body.reasoning = { effort: modelConfig.reasoningEffort.trim(), summary: 'auto' };
  } else if (reasoningEnabled) {
    body.reasoning = { summary: 'auto' };
  }
  const responsesTools = buildResponsesTools(modelConfig.tools ?? [], modelConfig.nativeWebSearch);
  if (responsesTools) {
    body.tools = responsesTools;
    body.tool_choice = 'auto';
  }

  const response = await apiFetchWithRetry(
    `${baseUrl}/responses`,
    {
      method: 'POST',
      signal: workspaceContext.signal,
      headers: requestHeaders,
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
    throw new Error('OpenAI Responses API returned an empty stream.');
  }

  let sawError = false;
  let sawCompleted = false;
  let incompleteReason: string | null = null;
  const functionCalls = new Map<string, ToolCallRequest>();
  let orderedOutputItems: unknown[] = [];
  const completedItems: unknown[] = [];

  await readSseStream(
    response.body,
    (event) => {
      if (!event.data || event.data === '[DONE]') return;
      let payload: {
        type?: string;
        delta?: string;
        error?: { message?: string; code?: string };
        response?: {
          status?: string;
          error?: { message?: string; code?: string };
          incomplete_details?: { reason?: string };
          output?: unknown;
          usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
        };
        item?: unknown;
      };
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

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

      if (payload.type === 'response.failed') {
        sawError = true;
        onChunk({
          type: 'error',
          error:
            payload.response?.error?.message ||
            payload.error?.message ||
            'OpenAI Responses API reported response.failed.',
        });
        return;
      }

      if (
        (payload.type === 'response.output_item.added' ||
          payload.type === 'response.output_item.done') &&
        payload.item
      ) {
        const item = payload.item as {
          type?: string;
          id?: string;
          query?: string;
          action?: { query?: string };
        };
        if (item.type === 'web_search_call') {
          const query = String(item.action?.query ?? item.query ?? '').trim().slice(0, 140);
          onChunk({
            type: 'activity',
            activity: {
              id: typeof item.id === 'string' ? item.id : undefined,
              kind: 'web',
              label: 'Searching the web',
              detail: query || undefined,
              status: payload.type === 'response.output_item.done' ? 'done' : 'running',
            },
          });
        }
      }

      if (payload.type === 'response.output_text.delta' && payload.delta) {
        onChunk({ type: 'text', delta: payload.delta });
      } else if (
        (payload.type === 'response.reasoning_summary_text.delta' ||
          payload.type === 'response.reasoning_text.delta') &&
        payload.delta
      ) {
        onChunk({ type: 'thinking', delta: payload.delta });
      } else if (payload.type === 'response.output_item.done' && payload.item) {
        const item = payload.item as { type?: string };
        if (item.type === 'reasoning' || item.type === 'function_call' || item.type === 'message') {
          completedItems.push(item);
          // Keep tool-bearing ordering items (reasoning + function_call) for stateless replay.
          if (item.type === 'reasoning' || item.type === 'function_call') {
            orderedOutputItems.push(item);
          }
        }
        for (const call of extractResponsesOutputToolCalls([payload.item])) {
          functionCalls.set(call.id, call);
        }
      } else if (payload.type === 'response.completed' && payload.response) {
        if (Array.isArray(payload.response.output) && payload.response.output.length > 0) {
          orderedOutputItems = payload.response.output.filter((it) => {
            const t = (it as { type?: string })?.type;
            return t === 'reasoning' || t === 'function_call';
          });
        } else if (completedItems.length > 0 && orderedOutputItems.length === 0) {
          orderedOutputItems = completedItems;
        }
        if (payload.response.output) {
          for (const call of extractResponsesOutputToolCalls(payload.response.output)) {
            if (!functionCalls.has(call.id)) functionCalls.set(call.id, call);
          }
        }
        if (payload.response.usage) {
          onChunk({
            type: 'usage',
            usage: {
              inputTokens: payload.response.usage.input_tokens,
              outputTokens: payload.response.usage.output_tokens,
              totalTokens: payload.response.usage.total_tokens,
            },
          });
        }
        if (payload.response.status === 'incomplete') {
          incompleteReason =
            payload.response.incomplete_details?.reason || 'incomplete';
          sawCompleted = true;
        } else if (payload.response.status === 'failed') {
          sawError = true;
          onChunk({
            type: 'error',
            error:
              payload.response.error?.message || 'OpenAI Responses API response failed.',
          });
          return;
        } else if (payload.response.status === 'completed' || payload.response.status === undefined) {
          sawCompleted = true;
        }
      } else if (payload.type === 'response.incomplete' && payload.response) {
        if (payload.response.usage) {
          onChunk({
            type: 'usage',
            usage: {
              inputTokens: payload.response.usage.input_tokens,
              outputTokens: payload.response.usage.output_tokens,
              totalTokens: payload.response.usage.total_tokens,
            },
          });
        }
        incompleteReason =
          incompleteReason || payload.response.incomplete_details?.reason || 'incomplete';
        sawCompleted = true;
      }
    },
    workspaceContext.signal,
  );

  if (sawError || workspaceContext.signal?.aborted) return;

  if (!sawCompleted) {
    onChunk({
      type: 'error',
      error:
        'Responses API stream ended before `response.completed` — the connection dropped or the run was interrupted. Partial output above may be incomplete.',
    });
    return;
  }

  if (functionCalls.size > 0) {
    onChunk({
      type: 'tool_calls',
      toolCalls: [...functionCalls.values()],
      ...(orderedOutputItems.length > 0 ? { responseOutputItems: orderedOutputItems } : {}),
    });
  }
  if (incompleteReason) {
    onChunk({
      type: 'text',
      delta: `\n\n*[Response incomplete (${incompleteReason} — output budget may have been consumed by reasoning tokens). Increase Max Output Tokens or ask to continue.]*`,
    });
  }
  onChunk({
    type: 'done',
    ...(orderedOutputItems.length > 0 && functionCalls.size === 0
      ? { responseOutputItems: orderedOutputItems }
      : {}),
  });
}

export function createOpenAICompatibleProvider(
  options: OpenAICompatibleOptions,
): AgentProvider {
  const includeUsageStream = options.includeUsageStream ?? options.id === 'openai';
  const supportsVision = options.supportsVision ?? options.id === 'openai';
  const nativeThinking = options.nativeThinking ?? options.id !== 'custom';

  return {
    id: options.id,
    displayName: options.displayName,
    shortName: options.shortName,
    capabilities: {
      streaming: true,
      nativeThinking,
      supportsCustomBaseUrl: true,
      supportsResponsesApi: true,
      supportsVision,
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
          supportsVision,
          options.id === 'openai',
        );
        return;
      }

      await streamChatCompletions(
        messages,
        modelConfig,
        workspaceContext,
        onChunk,
        options.defaultBaseUrl,
        includeUsageStream,
        supportsVision,
      );
    },

    verifyConnection: verifyOpenAiCompatibleConnection,
    listModels: listCompatibleModels,
    listModelCatalog: fetchCompatibleModelCatalog,
  };
}

export const openaiProvider = createOpenAICompatibleProvider({
  id: 'openai',
  displayName: 'OpenAI (API)',
  shortName: 'OpenAI',
  defaultBaseUrl: 'https://api.openai.com/v1',
  requireApiKey: true,
  includeUsageStream: true,
  supportsVision: true,
  nativeThinking: true,
});

export const customOpenAiProvider = createOpenAICompatibleProvider({
  id: 'custom',
  displayName: 'Custom / Local (OpenAI-Compatible)',
  shortName: 'Custom',
  defaultBaseUrl: 'http://localhost:11434/v1',
  requireApiKey: false,
  includeUsageStream: true,
  supportsVision: false,
  nativeThinking: true,
});
