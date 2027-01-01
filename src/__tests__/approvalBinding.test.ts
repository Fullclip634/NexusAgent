import { beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalChoice } from '../lib/agentTools';
import { approvalQueue, type PendingApprovalEntry } from '../store/storeSupport';
import { useAppStore } from '../store/useAppStore';

function entry(id: string, resolved: ApprovalChoice[]): PendingApprovalEntry {
  return {
    request: { id, toolName: 'run_command', title: `Run ${id}`, detail: 'npm test' },
    threadId: 't1',
    resolve: (choice) => resolved.push(choice),
  };
}

describe('approval request binding', () => {
  const resolved: ApprovalChoice[] = [];

  beforeEach(() => {
    approvalQueue.length = 0;
    resolved.length = 0;
    useAppStore.setState({ pendingApproval: null });
  });

  it('answers only the prompt whose id is at the head of the queue', () => {
    approvalQueue.push(entry('apr-1', resolved));
    useAppStore.setState({ pendingApproval: approvalQueue[0].request });
    const store = useAppStore.getState();

    // Unknown id: rejected, queue untouched.
    expect(store.resolveApprovalById('apr-unknown', 'allow')).toBe(false);
    expect(resolved).toEqual([]);
    expect(approvalQueue).toHaveLength(1);

    // Answering the head prompt works and resolves the right request.
    expect(store.resolveApprovalById('apr-1', 'always')).toBe(true);
    expect(resolved).toEqual(['always']);
    expect(approvalQueue).toHaveLength(0);
    expect(useAppStore.getState().pendingApproval).toBeNull();

    // Replaying the same id after it was answered is rejected.
    expect(store.resolveApprovalById('apr-1', 'deny')).toBe(false);
    expect(resolved).toEqual(['always']);
  });

  it('rejects an id that belongs to a later queued prompt, and promotes the next one', () => {
    approvalQueue.push(entry('apr-1', resolved), entry('apr-2', resolved));
    useAppStore.setState({ pendingApproval: approvalQueue[0].request });
    const store = useAppStore.getState();

    // apr-2 exists in the queue but is not what the user was shown yet.
    expect(store.resolveApprovalById('apr-2', 'allow')).toBe(false);
    expect(resolved).toEqual([]);

    expect(store.resolveApprovalById('apr-1', 'deny')).toBe(true);
    expect(resolved).toEqual(['deny']);
    expect(useAppStore.getState().pendingApproval?.id).toBe('apr-2');
    // Now apr-1 is stale and apr-2 can be answered.
    expect(store.resolveApprovalById('apr-1', 'allow')).toBe(false);
    expect(store.resolveApprovalById('apr-2', 'allow')).toBe(true);
    expect(resolved).toEqual(['deny', 'allow']);
    expect(useAppStore.getState().pendingApproval).toBeNull();
  });

  it('the id-less resolveApproval answers the prompt on screen, never the next one', () => {
    approvalQueue.push(entry('apr-1', resolved), entry('apr-2', resolved));
    useAppStore.setState({ pendingApproval: approvalQueue[0].request });
    const store = useAppStore.getState();

    // A late second click / Esc bound to what is on screen resolves apr-1 and
    // must not fall through to apr-2.
    store.resolveApproval('deny');
    expect(resolved).toEqual(['deny']);
    expect(useAppStore.getState().pendingApproval?.id).toBe('apr-2');

    // A stale id (the prompt already answered) is ignored by the id-bound path.
    expect(store.resolveApprovalById('apr-1', 'allow')).toBe(false);
    expect(resolved).toEqual(['deny']);
  });

  it('rejects empty ids and empty queues', () => {
    const store = useAppStore.getState();
    expect(store.resolveApprovalById('', 'allow')).toBe(false);
    expect(store.resolveApprovalById('apr-1', 'allow')).toBe(false);
  });
});
