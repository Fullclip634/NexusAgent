import { describe, expect, it } from 'vitest';
import {
  createOpenCodeStreamState,
  handleOpenCodeStreamLine,
} from '../providers/opencodeCli';
import {
  createCopilotStreamState,
  handleCopilotStreamLine,
} from '../providers/copilotCli';
import {
  createCodebuddyStreamState,
  handleCodebuddyStreamLine,
} from '../providers/codebuddyCli';
import {
  createClineStreamState,
  handleClineStreamLine,
} from '../providers/clineCli';
import {
  API_PROVIDER_ORDER,
  createConnectionSettings,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  DEFAULT_PROVIDER_SETTINGS,
  getApiConnectionPreset,
  getConnectionLabel,
  getConnectionPreset,
  getProvider,
  getProviderLabel,
  isConnectionConfigured,
  isOpenAiCompatibleProviderId,
  listApiConnections,
} from '../providers/registry';
import { sanitizeSettingsForPersistence } from '../lib/keychain';
import type { AppSettings, ProviderSettingsMap } from '../types';
import type { StreamChunk } from '../providers/types';

describe('new CLI stream parsers', () => {
  it('parses OpenCode JSONL text, reasoning, session, usage and errors', () => {
    const state = createOpenCodeStreamState();
    const chunks: StreamChunk[] = [];
    const push = (c: StreamChunk) => chunks.push(c);

    handleOpenCodeStreamLine(
      JSON.stringify({ type: 'text', sessionID: 'ses-1', part: { text: 'Hello ' } }),
      state,
      push,
    );
    handleOpenCodeStreamLine(
      JSON.stringify({ type: 'text', sessionID: 'ses-1', part: { text: 'OpenCode' } }),
      state,
      push,
    );
    handleOpenCodeStreamLine(
      JSON.stringify({ type: 'reasoning', part: { text: 'planning' } }),
      state,
      push,
    );
    handleOpenCodeStreamLine(
      JSON.stringify({
        type: 'step_finish',
        part: { tokens: { input: 12, output: 4, cache: { read: 2 } }, cost: 0.01 },
      }),
      state,
      push,
    );
    handleOpenCodeStreamLine(
      JSON.stringify({ type: 'error', error: { message: 'rate limited' } }),
      state,
      push,
    );

    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('ses-1');
    expect(
      chunks
        .filter((c) => c.type === 'text')
        .map((c) => c.delta)
        .join(''),
    ).toBe('Hello OpenCode');
    expect(chunks.some((c) => c.type === 'thinking' && c.delta === 'planning')).toBe(
      true,
    );
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 12 &&
          c.usage?.outputTokens === 4 &&
          c.usage?.cachedTokens === 2,
      ),
    ).toBe(true);
    expect(chunks.some((c) => c.type === 'error' && c.error === 'rate limited')).toBe(
      true,
    );
  });

  it('parses Copilot CLI JSONL deltas, dedupes message content, tools and result', () => {
    const state = createCopilotStreamState();
    const chunks: StreamChunk[] = [];
    const push = (c: StreamChunk) => chunks.push(c);

    handleCopilotStreamLine(
      JSON.stringify({
        type: 'assistant.message_delta',
        data: { deltaContent: 'Hi ', sessionId: 'cp-1' },
      }),
      state,
      push,
    );
    handleCopilotStreamLine(
      JSON.stringify({
        type: 'assistant.message_delta',
        data: { deltaContent: 'Copilot' },
      }),
      state,
      push,
    );
    // Full message after deltas must not be duplicated.
    handleCopilotStreamLine(
      JSON.stringify({
        type: 'assistant.message',
        data: { content: 'Hi Copilot', toolRequests: [{ name: 'bash' }] },
      }),
      state,
      push,
    );
    handleCopilotStreamLine(
      JSON.stringify({ type: 'tool.execution_start', data: { toolName: 'bash' } }),
      state,
      push,
    );
    handleCopilotStreamLine(
      JSON.stringify({
        type: 'result',
        data: { exitCode: 0, usage: { inputTokens: 20, outputTokens: 5 } },
      }),
      state,
      push,
    );

    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('cp-1');
    expect(
      chunks
        .filter((c) => c.type === 'text')
        .map((c) => c.delta)
        .join(''),
    ).toBe('Hi Copilot');
    expect(chunks.some((c) => c.type === 'thinking' && c.delta?.includes('bash'))).toBe(
      true,
    );
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 20 &&
          c.usage?.outputTokens === 5,
      ),
    ).toBe(true);
  });

  it('parses CodeBuddy Claude-compatible stream events and result errors', () => {
    const state = createCodebuddyStreamState();
    const chunks: StreamChunk[] = [];
    const push = (c: StreamChunk) => chunks.push(c);

    handleCodebuddyStreamLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hello CodeBuddy' },
        },
      }),
      state,
      push,
    );
    handleCodebuddyStreamLine(
      JSON.stringify({
        type: 'result',
        subtype: 'error_max_turns',
        is_error: true,
        result: 'limit hit',
        usage: { input_tokens: 4, output_tokens: 2 },
      }),
      state,
      push,
    );

    expect(
      chunks
        .filter((c) => c.type === 'text')
        .map((c) => c.delta)
        .join(''),
    ).toBe('Hello CodeBuddy');
    expect(chunks.some((c) => c.type === 'error' && c.error === 'limit hit')).toBe(
      true,
    );
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 4 &&
          c.usage?.outputTokens === 2,
      ),
    ).toBe(true);
  });

  it('parses Cline NDJSON cumulative content updates, run result and stderr errors', () => {
    const state = createClineStreamState();
    const chunks: StreamChunk[] = [];
    const push = (c: StreamChunk) => chunks.push(c);

    handleClineStreamLine(
      JSON.stringify({ ts: 1, type: 'run_start', sessionId: 'cl-1' }),
      state,
      push,
    );
    handleClineStreamLine(
      JSON.stringify({
        ts: 2,
        type: 'agent_event',
        event: {
          type: 'content_start',
          contentType: 'text',
          contentIndex: 0,
        },
      }),
      state,
      push,
    );
    handleClineStreamLine(
      JSON.stringify({
        ts: 3,
        type: 'agent_event',
        event: {
          type: 'content_update',
          contentType: 'text',
          contentIndex: 0,
          text: 'Hello',
        },
      }),
      state,
      push,
    );
    // Cumulative snapshot extends the previous text: only the suffix is emitted.
    handleClineStreamLine(
      JSON.stringify({
        ts: 4,
        type: 'agent_event',
        event: {
          type: 'content_update',
          contentType: 'text',
          contentIndex: 0,
          text: 'Hello Cline',
        },
      }),
      state,
      push,
    );
    handleClineStreamLine(
      JSON.stringify({
        ts: 5,
        type: 'agent_event',
        event: {
          type: 'content_end',
          contentType: 'text',
          contentIndex: 0,
          text: 'Hello Cline',
        },
      }),
      state,
      push,
    );
    handleClineStreamLine(
      JSON.stringify({
        ts: 6,
        type: 'run_result',
        usage: { inputTokens: 30, outputTokens: 7 },
        text: 'Hello Cline',
      }),
      state,
      push,
    );
    handleClineStreamLine(
      JSON.stringify({ type: 'error', message: 'no access' }),
      state,
      push,
      'stderr',
    );

    // Cline headless --id resume is not supported, so session ids are never surfaced.
    expect(chunks.some((c) => c.type === 'session_id')).toBe(false);
    expect(
      chunks
        .filter((c) => c.type === 'text')
        .map((c) => c.delta)
        .join(''),
    ).toBe('Hello Cline');
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 30 &&
          c.usage?.outputTokens === 7,
      ),
    ).toBe(true);
    expect(chunks.some((c) => c.type === 'error' && c.error === 'no access')).toBe(
      true,
    );
  });
});

describe('Named OpenAI-compatible connections', () => {
  it('supports DeepSeek default plus dynamically named connections', () => {
    const workId = 'openai-compatible:work' as const;
    const providers: ProviderSettingsMap = {
      ...DEFAULT_PROVIDER_SETTINGS,
      [workId]: {
        apiKey: 'work-secret',
        baseUrl: 'https://api.deepseek.com/v1',
        customModel: 'deepseek-chat',
        openAiApiStyle: 'chat_completions',
        name: 'DeepSeek Work',
        preset: 'deepseek',
      },
    };

    expect(API_PROVIDER_ORDER).toEqual(['anthropic', 'openai', 'gemini']);
    expect(DEFAULT_PROVIDER_SETTINGS[DEFAULT_DEEPSEEK_CONNECTION_ID]?.baseUrl).toBe(
      'https://api.deepseek.com/v1',
    );
    expect(getConnectionPreset(DEFAULT_DEEPSEEK_CONNECTION_ID)).toMatchObject({
      key: 'deepseek',
    });
    expect(isOpenAiCompatibleProviderId(workId)).toBe(true);
    expect(isOpenAiCompatibleProviderId('openai')).toBe(false);

    const connections = listApiConnections(providers);
    expect(connections.map((c) => c.id)).toContain(workId);
    expect(connections.map((c) => c.id)).toContain(DEFAULT_DEEPSEEK_CONNECTION_ID);
    expect(connections.map((c) => c.id)).not.toContain('custom');

    const dynamicAdapter = getProvider(workId);
    expect(dynamicAdapter.id).toBe(workId);
    expect(dynamicAdapter.listModels).toBeTypeOf('function');
    expect(getProviderLabel(workId, providers)).toBe('DeepSeek Work');
    expect(getConnectionLabel(workId, providers)).toBe('DeepSeek Work');
    expect(getConnectionPreset(workId, providers[workId])).toMatchObject({
      key: 'deepseek',
    });
    expect(isConnectionConfigured(workId, providers)).toBe(true);
    expect(
      isConnectionConfigured(DEFAULT_DEEPSEEK_CONNECTION_ID, {
        ...providers,
        [DEFAULT_DEEPSEEK_CONNECTION_ID]: {
          ...providers[DEFAULT_DEEPSEEK_CONNECTION_ID]!,
          apiKey: '',
        },
      }),
    ).toBe(false);

    const preset = getApiConnectionPreset('deepseek')!;
    const created = createConnectionSettings(preset, 'DeepSeek Work 2');
    expect(created).toMatchObject({
      name: 'DeepSeek Work 2',
      baseUrl: 'https://api.deepseek.com/v1',
      customModel: 'deepseek-flash',
      openAiApiStyle: 'chat_completions',
      preset: 'deepseek',
    });
  });

  it('strips API keys from all dynamic connections when persisting settings', () => {
    const workId = 'openai-compatible:work' as const;
    const settings: AppSettings = {
      theme: 'dark',
      promptMode: 'agentic',
      temperature: 0.2,
      maxTokens: 4096,
      customSystemPrompt: '',
      permissionMode: 'auto_edit',
      mcpServers: [],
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
        ...DEFAULT_PROVIDER_SETTINGS,
        [workId]: {
          apiKey: 'work-secret',
          baseUrl: 'https://api.deepseek.com/v1',
          customModel: 'deepseek-chat',
          name: 'DeepSeek Work',
          preset: 'deepseek',
        },
      },
    };
    const clean = sanitizeSettingsForPersistence(settings);
    expect(clean.providers[workId]?.apiKey).toBe('');
    expect(clean.providers[workId]?.name).toBe('DeepSeek Work');
    expect(clean.providers[DEFAULT_DEEPSEEK_CONNECTION_ID]?.apiKey).toBe('');
    expect(JSON.stringify(clean)).not.toContain('work-secret');
  });
});
