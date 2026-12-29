import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock, memFiles } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  memFiles: new Map<string, string>(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Resource: class Resource {},
  convertFileSrc: (p: string) => p,
}));

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  isTauriRuntime: () => true,
  resolveWorkspacePath: (root: string, rel: string) => `${root}/${rel}`,
  readWorkspaceFileByRelative: async () => null,
  readWorkspaceFileBytesBase64: async () => null,
  writeWorkspaceFile: async (root: string, rel: string) => `${root}/${rel}`,
  deleteWorkspaceFile: async () => {},
  revertWorkspaceFile: async () => {},
  loadWorkspaceTree: async () => [],
  flattenTreePaths: () => [],
  listDirectoryChildren: async () => [],
  readLocalFile: async () => null,
  pickLocalFiles: async () => [],
  listModelsForProvider: async () => [],
  gitFileDiff: async () => ({
    original: '',
    modified: '',
    isBinary: false,
    originalExists: false,
    modifiedExists: false,
  }),
}));

import { executeAgentTool, type AgentToolContext } from '../lib/agentTools';
import { getToolRisk } from '../lib/permissions';
import { useAppStore } from '../store/useAppStore';
import type { BackgroundTask } from '../types';

function ctxWithTasks(
  tasks: Map<string, BackgroundTask>,
  overrides: Partial<AgentToolContext> = {},
): AgentToolContext {
  return {
    workspacePath: '/repo',
    permissionMode: 'full_auto',
    sessionGrants: new Set<string>(),
    requestApproval: async () => 'allow',
    threadId: 'thread-1',
    registerBackgroundTask: (task) => {
      tasks.set(task.id, {
        ...task,
        status: 'running',
        startedAt: Date.now(),
      });
    },
    finishBackgroundTask: (taskId, result) => {
      const task = tasks.get(taskId);
      if (!task) return;
      const status = result.cancelled
        ? 'cancelled'
        : result.timedOut || (result.exitCode !== null && result.exitCode !== 0)
          ? 'error'
          : 'done';
      tasks.set(taskId, {
        ...task,
        status,
        exitCode: result.exitCode,
        output: [result.stdout, result.stderr].filter(Boolean).join('\n'),
        finishedAt: Date.now(),
      });
    },
    failBackgroundTask: (taskId, error) => {
      const task = tasks.get(taskId);
      if (task) tasks.set(taskId, { ...task, status: 'error', error });
    },
    getBackgroundTask: (taskId) => tasks.get(taskId),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('background tasks', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    memFiles.clear();
  });

  it('classifies task tools as read-only and keeps background run_command permission-gated', async () => {
    expect(getToolRisk('task_output', {}, false)).toBe('read');
    expect(getToolRisk('task_stop', {}, false)).toBe('read');

    const approval = vi.fn(async () => 'deny' as const);
    const tasks = new Map<string, BackgroundTask>();
    const out = await executeAgentTool(
      'run_command',
      { command: 'npm run dev', background: true },
      ctxWithTasks(tasks, { permissionMode: 'ask', requestApproval: approval }),
    );
    expect(out.isError).toBe(true);
    expect(approval).toHaveBeenCalledTimes(1);
    expect(tasks.size).toBe(0);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('starts a command in the background, reports running, then returns the tail', async () => {
    const pending = deferred<{
      exitCode: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
      cancelled: boolean;
    }>();
    invokeMock.mockReturnValueOnce(pending.promise);
    const tasks = new Map<string, BackgroundTask>();
    const ctx = ctxWithTasks(tasks);

    const started = await executeAgentTool(
      'run_command',
      { command: 'npm run build', background: true },
      ctx,
    );
    expect(started.isError).toBeFalsy();
    expect(started.content).toContain('Started in the background');
    expect(tasks.size).toBe(1);
    const task = [...tasks.values()][0];
    expect(task.command).toBe('npm run build');
    expect(task.status).toBe('running');
    expect(invokeMock).toHaveBeenCalledWith(
      'agent_run_command',
      expect.objectContaining({ command: 'npm run build', runId: task.runId }),
    );

    const running = await executeAgentTool('task_output', { task_id: task.id }, ctx);
    expect(running.content).toContain('running');
    expect(running.content).toContain('No output captured yet');

    pending.resolve({
      exitCode: 0,
      stdout: 'build complete',
      stderr: '',
      timedOut: false,
      cancelled: false,
    });
    await Promise.resolve();
    await Promise.resolve();

    const finished = await executeAgentTool('task_output', { task_id: task.id }, ctx);
    expect(finished.content).toContain('done');
    expect(finished.content).toContain('build complete');
  });

  it('stops a running task through the shell canceller and handles unknown ids', async () => {
    const tasks = new Map<string, BackgroundTask>();
    tasks.set('task-1', {
      id: 'task-1',
      threadId: 'thread-1',
      command: 'npm run dev',
      status: 'running',
      startedAt: Date.now(),
      runId: 'shell-9',
    });
    invokeMock.mockResolvedValueOnce(true);
    const ctx = ctxWithTasks(tasks);
    const stopped = await executeAgentTool('task_stop', { task_id: 'task-1' }, ctx);
    expect(stopped.isError).toBeFalsy();
    expect(stopped.content).toContain('Cancellation requested');
    expect(invokeMock).toHaveBeenCalledWith('cancel_agent_shell', { runId: 'shell-9' });

    const unknown = await executeAgentTool('task_output', { task_id: 'nope' }, ctx);
    expect(unknown.isError).toBe(true);
    expect(unknown.content).toContain('Unknown background task');
  });

  it('tracks task lifecycle in the store and clears finished tasks', async () => {
    useAppStore.setState({ backgroundTasks: [], toasts: [] });
    const store = useAppStore.getState();
    store.registerBackgroundTask({
      id: 'task-a',
      threadId: 'thread-1',
      command: 'npm test -- --watch',
      runId: 'shell-a',
    });
    expect(useAppStore.getState().backgroundTasks[0].status).toBe('running');

    store.finishBackgroundTask('task-a', {
      exitCode: 0,
      stdout: 'tests passing',
      stderr: '',
      timedOut: false,
    });
    let state = useAppStore.getState();
    expect(state.backgroundTasks[0].status).toBe('done');
    expect(state.backgroundTasks[0].output).toBe('tests passing');
    expect(state.toasts.some((toast) => toast.message.includes('Background task finished'))).toBe(
      true,
    );

    store.registerBackgroundTask({
      id: 'task-b',
      threadId: 'thread-1',
      command: 'sleep 99',
      runId: 'shell-b',
    });
    invokeMock.mockResolvedValueOnce(true);
    await useAppStore.getState().stopBackgroundTask('task-b');
    state = useAppStore.getState();
    expect(state.backgroundTasks.find((task) => task.id === 'task-b')?.status).toBe(
      'cancelled',
    );

    store.registerBackgroundTask({
      id: 'task-c',
      threadId: 'thread-1',
      command: 'long running',
      runId: 'shell-c',
    });
    useAppStore.getState().clearFinishedBackgroundTasks();
    state = useAppStore.getState();
    expect(state.backgroundTasks.map((task) => task.id)).toEqual(['task-c']);
  });

  it('marks timed out and failed tasks as errors', () => {
    useAppStore.setState({ backgroundTasks: [], toasts: [] });
    const store = useAppStore.getState();
    store.registerBackgroundTask({
      id: 'task-timeout',
      threadId: 'thread-1',
      command: 'sleep 500',
      runId: 'shell-t',
    });
    store.finishBackgroundTask('task-timeout', {
      exitCode: null,
      stdout: '',
      stderr: '',
      timedOut: true,
    });
    expect(useAppStore.getState().backgroundTasks[0].status).toBe('error');

    store.registerBackgroundTask({
      id: 'task-fail',
      threadId: 'thread-1',
      command: 'exit 2',
      runId: 'shell-f',
    });
    store.finishBackgroundTask('task-fail', {
      exitCode: 2,
      stdout: '',
      stderr: 'boom',
      timedOut: false,
    });
    expect(useAppStore.getState().backgroundTasks[1].status).toBe('error');
    expect(useAppStore.getState().backgroundTasks[1].output).toBe('boom');
  });
});
