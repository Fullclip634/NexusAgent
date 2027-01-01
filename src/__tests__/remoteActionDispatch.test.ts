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
  resolveApprovalById: vi.fn(() => true),
  setThreadPermissionMode: vi.fn(),
  setThreadModel: vi.fn(),
  setThreadEffort: vi.fn(),
  updateSettings: vi.fn(),
};

describe('dispatchRemoteAction', () => {
  beforeEach(() => {
    for (const fn of Object.values(fns)) fn.mockClear();
    fns.resolveApprovalById.mockImplementation(() => true);
    useAppStore.setState({ ...fns, activeThreadId: 't1', pendingApproval: null });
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

  it('applies permission, model, effort and Agent/Chat mode changes made on the phone', () => {
    dispatchRemoteAction('{"type":"set_permission","threadId":"t1","mode":"plan"}');
    expect(fns.setThreadPermissionMode).toHaveBeenCalledWith('plan');

    dispatchRemoteAction(
      '{"type":"set_model","threadId":"t1","providerId":"openai-compatible:deepseek","model":"deepseek-v4-pro","apiStyle":"chat_completions"}',
    );
    expect(fns.setThreadModel).toHaveBeenCalledWith(
      'openai-compatible:deepseek',
      'deepseek-v4-pro',
      'chat_completions',
    );

    dispatchRemoteAction('{"type":"set_effort","threadId":"t1","effort":"high"}');
    expect(fns.setThreadEffort).toHaveBeenCalledWith('high');
    dispatchRemoteAction('{"type":"set_effort","threadId":"t1","effort":""}');
    expect(fns.setThreadEffort).toHaveBeenLastCalledWith(undefined);

    dispatchRemoteAction('{"type":"set_prompt_mode","mode":"chat"}');
    expect(fns.updateSettings).toHaveBeenCalledWith({ promptMode: 'chat' });

    // Invalid values never reach the store.
    fns.setThreadPermissionMode.mockClear();
    fns.setThreadModel.mockClear();
    fns.updateSettings.mockClear();
    dispatchRemoteAction('{"type":"set_permission","threadId":"t1","mode":"yolo"}');
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"","model":"m"}');
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"p","model":"m","apiStyle":"websocket"}');
    dispatchRemoteAction('{"type":"set_prompt_mode","mode":"turbo"}');
    expect(fns.setThreadPermissionMode).not.toHaveBeenCalled();
    expect(fns.setThreadModel).not.toHaveBeenCalled();
    expect(fns.updateSettings).not.toHaveBeenCalled();
  });

  it('refuses thread-scoped changes when the desktop is showing a different thread', () => {
    dispatchRemoteAction('{"type":"set_permission","threadId":"t2","mode":"plan"}');
    dispatchRemoteAction('{"type":"set_model","threadId":"t2","providerId":"anthropic","model":"claude"}');
    dispatchRemoteAction('{"type":"set_effort","threadId":"t2","effort":"high"}');
    expect(fns.setThreadPermissionMode).not.toHaveBeenCalled();
    expect(fns.setThreadModel).not.toHaveBeenCalled();
    expect(fns.setThreadEffort).not.toHaveBeenCalled();
    expect(fns.pushToast).toHaveBeenCalledWith(
      'info',
      'The desktop switched threads — repeat that change from the phone.',
    );
  });

  it('resolves approvals only when the request id matches the pending prompt', () => {
    useAppStore.setState({
      pendingApproval: { id: 'apr-1', toolName: 'run_command', title: 'Run', detail: 'npm test' },
    });
    dispatchRemoteAction('{"type":"approval","approvalId":"apr-1","choice":"always"}');
    expect(fns.resolveApprovalById).toHaveBeenCalledWith('apr-1', 'always');
    expect(fns.resolveApproval).not.toHaveBeenCalled();

    // The store says the id is stale (prompt changed or was already answered).
    fns.resolveApprovalById.mockImplementationOnce(() => false);
    fns.pushToast.mockClear();
    dispatchRemoteAction('{"type":"approval","approvalId":"apr-0","choice":"allow"}');
    expect(fns.resolveApprovalById).toHaveBeenLastCalledWith('apr-0', 'allow');
    expect(fns.pushToast).toHaveBeenCalledWith(
      'info',
      'Ignored a remote approval that no longer matches the pending request.',
    );

    // Missing id or invalid choice are ignored before touching the store.
    fns.resolveApprovalById.mockClear();
    dispatchRemoteAction('{"type":"approval","approvalId":"","choice":"allow"}');
    dispatchRemoteAction('{"type":"approval","choice":"allow"}');
    dispatchRemoteAction('{"type":"approval","approvalId":"apr-1","choice":"everything"}');
    expect(fns.resolveApprovalById).not.toHaveBeenCalled();

    // No pending prompt at all: nothing to resolve.
    useAppStore.setState({ pendingApproval: null });
    dispatchRemoteAction('{"type":"approval","approvalId":"apr-1","choice":"allow"}');
    expect(fns.resolveApprovalById).toHaveBeenCalledWith('apr-1', 'allow');
  });

  it('rejects model changes this app cannot select (BUG-02/06)', () => {
    fns.setThreadModel.mockClear();
    // Bogus provider id with an empty model — the original corrupting request.
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"not-a-provider","model":""}');
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"not-a-provider","model":"m"}');
    // API providers need a real model; only local CLI providers accept "".
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"anthropic","model":""}');
    // Inherited object property names are not providers.
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"toString","model":""}');
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"constructor","model":"m"}');
    expect(fns.setThreadModel).not.toHaveBeenCalled();
    expect(fns.pushToast).toHaveBeenCalledWith(
      'info',
      'Ignored a remote model change that this app cannot apply.',
    );

    // A local CLI's "provider default" (empty model) is still accepted.
    dispatchRemoteAction('{"type":"set_model","threadId":"t1","providerId":"claude-cli","model":""}');
    expect(fns.setThreadModel).toHaveBeenCalledWith('claude-cli', '', undefined);
  });

  it('binds a remote prompt to the thread the phone was showing (BUG-08)', () => {
    const sendToThread = vi.fn(async () => undefined);
    useAppStore.setState({
      threads: [{ id: 't1' }, { id: 't9' }] as unknown as import('../types').Thread[],
      sendMessageToThread: sendToThread,
    });
    dispatchRemoteAction('{"type":"send_message","threadId":"t9","text":"  run in t9  "}');
    expect(sendToThread).toHaveBeenCalledWith('t9', 'run in t9');
    expect(fns.sendMessage).not.toHaveBeenCalled();

    // A thread that no longer exists is refused instead of landing elsewhere.
    sendToThread.mockClear();
    dispatchRemoteAction('{"type":"send_message","threadId":"gone","text":"hello"}');
    expect(sendToThread).not.toHaveBeenCalled();
    expect(fns.pushToast).toHaveBeenCalledWith(
      'info',
      'Ignored a remote prompt for a thread that no longer exists.',
    );
  });

  it('forwards retry/delete message actions only for a live message in the active thread', () => {
    const retryMessage = vi.fn(async () => undefined);
    const deleteMessage = vi.fn(async () => undefined);
    useAppStore.setState({
      threads: [
        { id: 't1', messages: [{ id: 'm1' }] },
      ] as unknown as import('../types').Thread[],
      retryMessage,
      deleteMessage,
    });
    dispatchRemoteAction('{"type":"retry_message","threadId":"t1","messageId":"m1"}');
    expect(retryMessage).toHaveBeenCalledWith('m1');
    dispatchRemoteAction('{"type":"delete_message","threadId":"t1","messageId":"m1"}');
    expect(deleteMessage).toHaveBeenCalledWith('m1');
    dispatchRemoteAction('{"type":"delete_message","threadId":"t1","messageId":"missing"}');
    expect(deleteMessage).toHaveBeenCalledTimes(1);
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
