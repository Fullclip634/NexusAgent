import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getCliConnectionState } from '../lib/cliStatus';
import {
  getCliModelOptions,
  getContextWindow,
  getEffortOptions,
  getProvider,
} from '../providers';
import { useAppStore } from '../store/useAppStore';
import type { AppSettings, CliStatus, Thread } from '../types';
import type { ProviderMessage } from '../providers/types';

function cliStatus(overrides: Partial<CliStatus>): CliStatus {
  return {
    provider: 'claude',
    binaryName: 'claude',
    resolvedPath: '/usr/bin/claude',
    installed: true,
    version: '1.0.0',
    loginCommand: 'claude auth login',
    authHint: 'Run claude auth login',
    auth: 'unknown',
    models: [],
    capabilities: {
      modelFlag: null,
      effortFlag: null,
      effortValues: [],
      supportsStreamJson: false,
      supportsModelListing: false,
      rawHelpAvailable: false,
    },
    ...overrides,
  };
}

const settings = {
  theme: 'dark',
  promptMode: 'agentic',
  temperature: 0.2,
  maxTokens: 4096,
  customSystemPrompt: '',
  permissionMode: 'auto_edit',
  mcpServers: [],
  providers: {
    anthropic: { apiKey: '', baseUrl: '', customModel: '' },
    openai: { apiKey: '', baseUrl: '', customModel: '' },
    gemini: { apiKey: '', baseUrl: '', customModel: '' },
    'openai-compatible:test': {
      apiKey: 'key',
      baseUrl: 'https://example.com/v1',
      customModel: '',
      models: ['provider-model-a', 'provider-model-b'],
      customModels: ['my-custom-model'],
      effortLevels: ['fast', 'deep'],
    },
  },
  cliProviders: {
    claude: { binaryPath: '', customArgs: '', customModels: 'my-cli-model' },
    codex: { binaryPath: '', customArgs: '' },
    antigravity: { binaryPath: '', customArgs: '' },
    opencode: { binaryPath: '', customArgs: '' },
    copilot: { binaryPath: '', customArgs: '' },
    codebuddy: { binaryPath: '', customArgs: '' },
    cline: { binaryPath: '', customArgs: '' },
  },
} as unknown as AppSettings;

describe('dynamic provider choices', () => {
  it('reports unambiguous CLI connection states', () => {
    expect(getCliConnectionState(undefined).key).toBe('not_installed');
    expect(getCliConnectionState(cliStatus({ installed: false })).label).toBe('Not installed');
    const signedOut = getCliConnectionState(cliStatus({ auth: 'signed_out' }));
    expect(signedOut.label).toBe('Sign in needed');
    expect(signedOut.canSignIn).toBe(true);
    const connected = getCliConnectionState(cliStatus({ auth: 'signed_in' }));
    expect(connected.label).toBe('Connected');
    expect(connected.canSignIn).toBe(false);
    expect(getCliConnectionState(cliStatus({ auth: 'error' })).key).toBe('error');
  });

  it('keeps last-known CLI states while a background refresh runs', () => {
    const placeholder = cliStatus({ installed: false, checkedAt: 0 });
    expect(getCliConnectionState(placeholder, false).key).toBe('checking');
    const known = cliStatus({ auth: 'signed_in', checkedAt: 123 });
    expect(getCliConnectionState(known, true)).toMatchObject({
      key: 'connected',
      label: 'Connected',
    });
    const missing = cliStatus({ installed: false, checkedAt: 123 });
    expect(getCliConnectionState(missing, true).label).toBe('Not installed');
  });

  it('builds CLI model choices from discovered models and user entries only', () => {
    const statuses = [
      cliStatus({
        models: [
          { id: 'discovered-model', label: 'Discovered Model', effortLevels: ['low', 'high'] },
        ],
      }),
    ];
    const options = getCliModelOptions('claude-cli', settings, statuses);
    expect(options.map((o) => o.id)).toEqual(['', 'discovered-model', 'my-cli-model']);
  });

  it('uses per-model effort levels and lets users override them', () => {
    const statuses = [
      cliStatus({
        models: [{ id: 'm1', effortLevels: ['low', 'high'] }],
        capabilities: cliStatus({}).capabilities,
      }),
    ];
    expect(getEffortOptions('claude-cli', 'm1', settings, statuses)).toEqual(['low', 'high']);
    const custom = {
      ...settings,
      cliProviders: {
        ...settings.cliProviders,
        claude: { ...settings.cliProviders.claude, effortValues: 'quick, thorough' },
      },
    };
    expect(getEffortOptions('claude-cli', 'm1', custom, statuses)).toEqual([
      'quick',
      'thorough',
    ]);
    expect(
      getEffortOptions('openai-compatible:test', 'anything', settings, statuses),
    ).toEqual(['fast', 'deep']);
  });

  it('uses configured context windows and model-family fallbacks', () => {
    expect(getContextWindow('anthropic', 'claude-sonnet-4-6', settings)).toBe('200k');
    expect(getContextWindow('gemini', 'gemini-3-pro', settings)).toBe('1M');
    expect(getContextWindow('openai', 'unknown-model', settings)).toBeUndefined();
    const custom = {
      ...settings,
      providers: {
        ...settings.providers,
        anthropic: { ...settings.providers.anthropic, contextWindow: '1M' },
      },
    };
    expect(getContextWindow('anthropic', 'claude-sonnet-4-6', custom)).toBe('1M');
  });

  it('uses the context window discovered from the installed CLI before any fallback', () => {
    const statuses = [
      cliStatus({
        provider: 'claude',
        models: [{ id: 'm1', contextWindow: '272000' }],
      }),
    ];
    expect(getContextWindow('claude-cli', 'm1', settings, statuses)).toBe('272000');
    expect(getContextWindow('claude-cli', 'm1', settings)).toBeUndefined();
    const configured = {
      ...settings,
      cliProviders: {
        ...settings.cliProviders,
        claude: { ...settings.cliProviders.claude, contextWindow: '300k' },
      },
    };
    expect(getContextWindow('claude-cli', 'm1', configured, statuses)).toBe('300k');
  });
});

describe('local file attachments', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeAll(() => {
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    };
  });

  afterAll(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  function setupThread(providerId: 'anthropic' | 'claude-cli') {
    const thread: Thread = {
      id: `attach-${providerId}`,
      title: 'Attachments',
      providerId,
      model: '',
      messages: [],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
    };
    useAppStore.setState({
      threads: [thread],
      activeThreadId: thread.id,
      attachedFiles: [],
      pendingImages: [],
      toasts: [],
    });
  }

  it('inlines uploaded text files and sends images to the image queue', async () => {
    setupThread('anthropic');
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'notes.md',
        path: '/tmp/notes.md',
        size: 12,
        mimeType: 'text/markdown',
        kind: 'text',
        text: 'hello upload',
      },
      {
        name: 'shot.png',
        path: '/tmp/shot.png',
        size: 4,
        mimeType: 'image/png',
        kind: 'image',
        base64: 'AAAA',
      },
    ]);
    const state = useAppStore.getState();
    expect(state.attachedFiles).toHaveLength(1);
    expect(state.attachedFiles[0]).toMatchObject({
      name: 'notes.md',
      content: 'hello upload',
      source: 'upload',
    });
    expect(state.pendingImages).toHaveLength(1);
    expect(state.pendingImages[0]?.name).toBe('shot.png');
  });

  it('only passes video and other binaries by path to local CLI agents', async () => {
    setupThread('anthropic');
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'clip.mp4',
        path: '/tmp/clip.mp4',
        size: 12_000_000,
        mimeType: 'video/mp4',
        kind: 'binary',
      },
    ]);
    expect(useAppStore.getState().attachedFiles).toHaveLength(0);
    expect(useAppStore.getState().toasts.at(-1)?.message).toContain('local CLI');

    setupThread('claude-cli');
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'clip.mp4',
        path: '/tmp/clip.mp4',
        size: 12_000_000,
        mimeType: 'video/mp4',
        kind: 'binary',
      },
    ]);
    const attached = useAppStore.getState().attachedFiles;
    expect(attached).toHaveLength(1);
    expect(attached[0]?.referenceOnly).toBe(true);
    expect(attached[0]?.content).toContain('/tmp/clip.mp4');
  });
});

describe('thread queue and activity state', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalSend = getProvider('claude-cli').sendMessage;

  beforeAll(() => {
    const storage = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    };
  });

  afterAll(() => {
    getProvider('claude-cli').sendMessage = originalSend;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('queues a follow-up while the thread is running and drains it afterwards', async () => {
    const provider = getProvider('claude-cli');
    const calls: Array<{ messages: ProviderMessage[] }> = [];
    let releaseFirst: () => void = () => {};
    provider.sendMessage = async (messages, _cfg, _ws, onChunk) => {
      calls.push({ messages });
      onChunk({
        type: 'activity',
        activity: {
          id: `activity-${calls.length}`,
          kind: 'command',
          label: 'Running command',
          detail: 'echo ok',
          status: 'running',
        },
      });
      onChunk({ type: 'text', delta: `reply ${calls.length}` });
      if (calls.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      onChunk({
        type: 'activity',
        activity: {
          id: `activity-${calls.length}`,
          kind: 'command',
          label: 'Running command',
          status: 'done',
        },
      });
      onChunk({ type: 'done' });
    };

    const thread: Thread = {
      id: 'queue-thread',
      title: 'Queue test',
      providerId: 'claude-cli',
      model: '',
      messages: [],
      workspacePath: null,
      createdAt: 1,
      updatedAt: 1,
    };
    useAppStore.setState({
      threads: [thread],
      activeThreadId: thread.id,
      runningThreadIds: [],
      runStates: {},
      threadQueues: {},
      pendingApproval: null,
      toasts: [],
      isCompacting: false,
      attachedFiles: [],
      pendingImages: [],
      cliStatuses: [cliStatus({ auth: 'signed_in', checkedAt: Date.now() })],
    });

    const first = useAppStore.getState().sendMessage('first message');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toHaveLength(1);
    expect(useAppStore.getState().runningThreadIds).toEqual([thread.id]);
    expect(useAppStore.getState().runStates[thread.id]?.status).toBe('running');

    await useAppStore.getState().sendMessage('second message');
    expect(useAppStore.getState().threadQueues[thread.id]).toHaveLength(1);
    expect(calls).toHaveLength(1);

    releaseFirst();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toHaveLength(2);
    expect(calls[1].messages[calls[1].messages.length - 1]?.content).toBe('second message');

    const firstAssistant = useAppStore
      .getState()
      .threads[0].messages.find((m) => m.role === 'assistant');
    expect(firstAssistant?.activities?.length).toBe(1);
    expect(firstAssistant?.activities?.[0]?.status).toBe('done');
  });
});
