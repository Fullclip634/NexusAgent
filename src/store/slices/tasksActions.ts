import { invoke } from '@tauri-apps/api/core';
import { toErrorMessage } from '../../lib/errors';
import type { } from '../../lib/diagnostics';
import type {
  BackgroundTask,
} from '../../types';
import type {
  AppState,
} from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';


import type { StoreGet, StoreSet, } from '../storeRuntime';

export function createTasksActions(set: StoreSet, get: StoreGet): Pick<AppState, 'registerBackgroundTask' | 'finishBackgroundTask' | 'failBackgroundTask' | 'stopBackgroundTask' | 'clearFinishedBackgroundTasks'> {
  return {
  registerBackgroundTask: (task) => {
    const entry: BackgroundTask = {
      ...task,
      status: 'running',
      startedAt: Date.now(),
    };
    set((state) => ({
      backgroundTasks: [...state.backgroundTasks.slice(-19), entry],
    }));
  },
  finishBackgroundTask: (taskId, result) => {
    const command = get().backgroundTasks.find((task) => task.id === taskId)?.command ?? '';
    const status: BackgroundTask['status'] = result.cancelled
      ? 'cancelled'
      : result.timedOut || (result.exitCode !== null && result.exitCode !== 0)
        ? 'error'
        : 'done';
    const combined = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join('\n');
    const output = combined.length > 12_000 ? combined.slice(-12_000) : combined;
    set((state) => ({
      backgroundTasks: state.backgroundTasks.map((task) =>
        task.id === taskId
          ? {
              ...task,
              status,
              exitCode: result.exitCode,
              output,
              finishedAt: Date.now(),
            }
          : task,
      ),
    }));
    const label = command.slice(0, 60);
    if (status === 'done') {
      get().pushToast('success', `Background task finished: ${label}`);
    } else if (status === 'error') {
      get().pushToast(
        'error',
        `Background task failed: ${label}${
          result.exitCode !== null ? ` (exit ${result.exitCode})` : ''
        }`,
      );
    }
  },
  failBackgroundTask: (taskId, error) => {
    set((state) => ({
      backgroundTasks: state.backgroundTasks.map((task) =>
        task.id === taskId
          ? { ...task, status: 'error', error, finishedAt: Date.now() }
          : task,
      ),
    }));
    get().pushToast('error', `Background task failed: ${error}`);
  },
  stopBackgroundTask: async (taskId) => {
    const task = get().backgroundTasks.find((t) => t.id === taskId);
    if (!task || task.status !== 'running') return;
    try {
      const cancelled = await invoke<boolean>('cancel_agent_shell', { runId: task.runId });
      if (cancelled) {
        set((state) => ({
          backgroundTasks: state.backgroundTasks.map((t) =>
            t.id === taskId && t.status === 'running'
              ? { ...t, status: 'cancelled', finishedAt: Date.now() }
              : t,
          ),
        }));
      } else {
        get().pushToast('info', 'That background task already finished.');
      }
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Could not stop the background task.'));
    }
  },
  clearFinishedBackgroundTasks: () => {
    set((state) => ({
      backgroundTasks: state.backgroundTasks.filter((task) => task.status === 'running'),
    }));
  },
  };
}
