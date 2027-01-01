import { describe, expect, it, vi } from 'vitest';

const written: Array<{ key: string; value: unknown }> = [];
vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>();
  return {
    ...actual,
    writePersistedValue: vi.fn(async (key: string, value: unknown) => {
      written.push({ key, value });
    }),
  };
});

import {
  PERSIST_EMBEDDED_BUDGET_BYTES,
  PERSIST_MESSAGE_CONTENT_LIMIT,
  persistThreads,
  STORAGE_KEY_THREADS,
} from '../store/storeSupport';
import { normalizeThreadGoal } from '../store/slices/settingsActions';
import { isMcpServerRunnable } from '../store/storeRuntime';
import { runScheduledTask } from '../lib/scheduledRunner';
import { useAppStore } from '../store/useAppStore';
import type { ChatMessage, ProviderSettings, Thread } from '../types';

function thread(id: string, messages: ChatMessage[]): Thread {
  return {
    id,
    title: id,
    providerId: 'openai-compatible:deepseek',
    model: 'deepseek-flash',
    messages,
    workspacePath: null,
    createdAt: 1,
    updatedAt: 2,
  };
}

function lastPersistedThreads(): Thread[] {
  const entry = [...written].reverse().find((w) => w.key === STORAGE_KEY_THREADS);
  return (entry?.value as { threads: Thread[] }).threads;
}

describe('persistence limits', () => {
  it('applies one embedded-media budget across all threads, not per thread', () => {
    written.length = 0;
    const image = (id: string): ChatMessage => ({
      id,
      role: 'user',
      content: 'look',
      createdAt: 1,
      // ~1 MB each: two of them exceed the single 1.5 MB budget.
      attachedImages: [{ data: 'A'.repeat(1_000_000), mimeType: 'image/png' }],
    });
    persistThreads([thread('t1', [image('m1')]), thread('t2', [image('m2')])], 't1');
    const [first, second] = lastPersistedThreads();
    expect(first.messages[0].attachedImages?.length ?? 0).toBe(1);
    // The second thread must not get a fresh per-thread allowance.
    expect(second.messages[0].attachedImages).toBeUndefined();
    expect(PERSIST_EMBEDDED_BUDGET_BYTES).toBeLessThan(2_000_000);
  });

  it('caps a single giant message when saving so the state file cannot blow up', () => {
    written.length = 0;
    const huge = 'x'.repeat(PERSIST_MESSAGE_CONTENT_LIMIT + 50_000);
    persistThreads([thread('t1', [{ id: 'm1', role: 'assistant', content: huge, createdAt: 1 }])], 't1');
    const saved = lastPersistedThreads()[0].messages[0].content;
    expect(saved.length).toBeLessThan(PERSIST_MESSAGE_CONTENT_LIMIT + 200);
    expect(saved).toContain('truncated on save');
  });
});

describe('persisted goal validation', () => {
  it('keeps a well-formed goal and drops corrupt ones', () => {
    expect(
      normalizeThreadGoal({
        objective: '  Ship it  ',
        status: 'active',
        steps: 3.9,
        createdAt: 10,
        updatedAt: 20,
        note: 'working',
      }),
    ).toEqual({
      objective: 'Ship it',
      status: 'active',
      steps: 3,
      createdAt: 10,
      updatedAt: 20,
      note: 'working',
    });
    for (const bad of [
      null,
      undefined,
      'text',
      [],
      { objective: '', status: 'active', steps: 0 },
      { objective: 'x', status: 'running', steps: 0 },
      { objective: 42, status: 'active' },
    ]) {
      expect(normalizeThreadGoal(bad)).toBeUndefined();
    }
  });
});

describe('scheduled task runs', () => {
  it('"Run now" does not consume the next scheduled run, and runs in a background thread', async () => {
    const startScheduledRun = vi.fn(async () => 'thread-scheduled');
    const markScheduledTaskRun = vi.fn();
    const pushToast = vi.fn();
    useAppStore.setState({
      scheduledTasks: [
        {
          id: 'task-1',
          name: 'Nightly',
          prompt: 'Summarize the repo',
          schedule: { kind: 'interval', minutes: 60 },
          enabled: true,
          createdAt: 1,
          nextRunAt: 1_700_000_000_000,
          lastRunAt: null,
        },
      ],
      settings: (() => {
        const current = useAppStore.getState().settings;
        const base = current.providers['openai-compatible:deepseek'] as ProviderSettings;
        return {
          ...current,
          providers: {
            ...current.providers,
            'openai-compatible:deepseek': { ...base, apiKey: 'sk-test' },
          },
        };
      })(),
      cliStatuses: [],
      startScheduledRun,
      markScheduledTaskRun,
      pushToast,
    });
    const threadId = await runScheduledTask('task-1', { manual: true });
    expect(threadId).toBe('thread-scheduled');
    expect(startScheduledRun).toHaveBeenCalledWith('Nightly', 'Summarize the repo');
    // The pending schedule time is preserved by a manual run.
    expect(markScheduledTaskRun).toHaveBeenCalledWith(
      'task-1',
      expect.objectContaining({ nextRunAt: 1_700_000_000_000, status: 'sent (run now)' }),
    );
    // No thread switching / new-thread creation happens here: the runner delegates.
    useAppStore.setState({ scheduledTasks: [] });
  });
});

describe('MCP server runnability', () => {
  const base = {
    id: 's1',
    name: 'Server',
    command: '',
    args: [],
    enabled: true,
  };
  it('includes enabled HTTP/SSE servers that have a URL and no command', () => {
    expect(isMcpServerRunnable({ ...base, transport: 'http', url: ' https://mcp.example.com' })).toBe(true);
    expect(isMcpServerRunnable({ ...base, transport: 'sse', url: 'https://mcp.example.com/sse' })).toBe(true);
    expect(isMcpServerRunnable({ ...base, transport: 'http', url: '   ' })).toBe(false);
    expect(isMcpServerRunnable({ ...base, transport: 'http', url: 'https://x', enabled: false })).toBe(false);
  });

  it('still requires a command for stdio servers', () => {
    expect(isMcpServerRunnable({ ...base, command: '  ', args: [] })).toBe(false);
    expect(isMcpServerRunnable({ ...base, transport: 'stdio', command: 'npx', args: [] })).toBe(true);
  });
});
