import type { ThreadGoal } from '../../types';
import type { AppState } from '../storeSupport';
import { persistThreads } from '../storeSupport';
import type { StoreGet, StoreSet } from '../storeRuntime';

/** Durable `/goal` objectives on threads: set, patch status/checkpoint, clear. */
export function createGoalActions(
  set: StoreSet,
  get: StoreGet,
): Pick<AppState, 'setThreadGoal' | 'updateThreadGoal' | 'clearThreadGoal'> {
  const commit = (threadId: string, goal: ThreadGoal | null) => {
    const threads = get().threads.map((thread) => {
      if (thread.id !== threadId) return thread;
      const { goal: _previous, ...rest } = thread;
      const next: ThreadGoal | undefined = goal ? { ...goal } : undefined;
      if (next && !next.note) delete next.note;
      return {
        ...rest,
        ...(next ? { goal: next } : {}),
        updatedAt: Date.now(),
      };
    });
    set({ threads });
    persistThreads(threads, get().activeThreadId);
  };
  return {
    setThreadGoal: (threadId, objective) => {
      const now = Date.now();
      commit(threadId, {
        objective: objective.trim(),
        status: 'active',
        steps: 0,
        createdAt: now,
        updatedAt: now,
      });
    },
    updateThreadGoal: (threadId, patch) => {
      const thread = get().threads.find((t) => t.id === threadId);
      if (!thread?.goal) return;
      commit(threadId, {
        ...thread.goal,
        ...patch,
        updatedAt: Date.now(),
      });
    },
    clearThreadGoal: (threadId) => commit(threadId, null),
  };
}
