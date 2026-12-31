import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => undefined),
}));

import { dispatchRemoteAction } from '../hooks/useRemoteAccessBridge';
import { useAppStore } from '../store/useAppStore';

const fns = {
  pushToast: vi.fn(),
  sendMessage: vi.fn(async () => undefined),
  stopStreaming: vi.fn(),
  createThread: vi.fn(async () => undefined),
  selectThread: vi.fn(async () => undefined),
  renameThread: vi.fn(),
  deleteThread: vi.fn(async () => undefined),
  resolveApproval: vi.fn(),
};

describe('dispatchRemoteAction', () => {
  beforeEach(() => {
    for (const fn of Object.values(fns)) fn.mockClear();
    useAppStore.setState(fns);
  });

  it('forwards send_message to the store send pipeline with a trimmed, capped text', () => {
    dispatchRemoteAction(JSON.stringify({ type: 'send_message', text: '  hello phone  ' }));
    expect(fns.pushToast).toHaveBeenCalledWith('info', 'Prompt received from remote control.');
    expect(fns.sendMessage).toHaveBeenCalledWith('hello phone');

    fns.sendMessage.mockClear();
    dispatchRemoteAction(JSON.stringify({ type: 'send_message', text: '   ' }));
    dispatchRemoteAction(JSON.stringify({ type: 'send_message', text: 'x'.repeat(9000) }));
    expect(fns.sendMessage).toHaveBeenCalledTimes(1);
    expect((fns.sendMessage.mock.calls[0] as unknown[])[0]).toHaveLength(8000);
  });

  it('forwards stop, new_thread, select_thread, rename_thread and delete_thread', () => {
    dispatchRemoteAction('{"type":"stop"}');
    expect(fns.stopStreaming).toHaveBeenCalledTimes(1);

    dispatchRemoteAction('{"type":"new_thread"}');
    expect(fns.createThread).toHaveBeenCalledTimes(1);

    dispatchRemoteAction('{"type":"select_thread","threadId":"t2"}');
    expect(fns.selectThread).toHaveBeenCalledWith('t2');

    dispatchRemoteAction('{"type":"rename_thread","threadId":"t2","title":"  Renamed  "}');
    expect(fns.renameThread).toHaveBeenCalledWith('t2', 'Renamed');

    dispatchRemoteAction('{"type":"delete_thread","threadId":"t2"}');
    expect(fns.deleteThread).toHaveBeenCalledWith('t2');
  });

  it('forwards approvals only for valid choices', () => {
    dispatchRemoteAction('{"type":"approval","choice":"allow"}');
    dispatchRemoteAction('{"type":"approval","choice":"always"}');
    dispatchRemoteAction('{"type":"approval","choice":"deny"}');
    dispatchRemoteAction('{"type":"approval","choice":"everything"}');
    expect(fns.resolveApproval.mock.calls.map((c) => c[0])).toEqual(['allow', 'always', 'deny']);
  });

  it('ignores malformed or unsupported payloads', () => {
    dispatchRemoteAction('not json');
    dispatchRemoteAction('null');
    dispatchRemoteAction('[]');
    dispatchRemoteAction('{"type":"eval","text":"1+1"}');
    dispatchRemoteAction('{"type":"select_thread"}');
    dispatchRemoteAction('{"type":"rename_thread","threadId":"t1"}');
    dispatchRemoteAction('{"type":"send_message","text":123}');
    expect(fns.sendMessage).not.toHaveBeenCalled();
    expect(fns.selectThread).not.toHaveBeenCalled();
    expect(fns.renameThread).not.toHaveBeenCalled();
    expect(fns.stopStreaming).not.toHaveBeenCalled();
  });
});
