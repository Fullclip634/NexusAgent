import { describe, expect, it } from 'vitest';
import { createBadgeState, updateBadgeState } from '../lib/newMessageBadge';
import type { ChatMessage } from '../types';

function msg(id: string, role: 'user' | 'assistant', extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    role,
    content: id,
    createdAt: 1,
    ...extra,
  };
}

describe('new message badge', () => {
  it('never badges the reply to a message the user just sent', () => {
    const state = createBadgeState([]);
    let prev: ChatMessage[] = [];

    const afterSend = [msg('u1', 'user')];
    updateBadgeState(state, { messages: afterSend, prevMessages: prev, atBottom: true });
    prev = afterSend;

    const streaming = [...afterSend, msg('a1', 'assistant', { isStreaming: true })];
    updateBadgeState(state, { messages: streaming, prevMessages: prev, atBottom: true });
    prev = streaming;

    // DOM measurement can briefly report "not at bottom" while smooth scrolling.
    const finished = [...afterSend, msg('a1', 'assistant', { content: 'hello' })];
    updateBadgeState(state, { messages: finished, prevMessages: prev, atBottom: false });

    expect(state.showJump).toBe(false);
    expect(state.newSinceScroll).toBe(0);
  });

  it('counts one completed assistant reply that arrives while scrolled away', () => {
    const existing = [msg('u1', 'user'), msg('a1', 'assistant', { content: 'first' })];
    const state = createBadgeState(existing);

    const streaming = [...existing, msg('a2', 'assistant', { isStreaming: true })];
    updateBadgeState(state, { messages: streaming, prevMessages: existing, atBottom: false });
    expect(state.showJump).toBe(true);
    expect(state.newSinceScroll).toBe(0);

    const finished = [...existing, msg('a2', 'assistant', { content: 'second' })];
    updateBadgeState(state, { messages: finished, prevMessages: streaming, atBottom: false });
    expect(state.newSinceScroll).toBe(1);
    expect(state.showJump).toBe(true);

    // Streaming content changes must not double-count the same reply.
    updateBadgeState(state, { messages: finished, prevMessages: finished, atBottom: false });
    expect(state.newSinceScroll).toBe(1);
  });

  it('ignores local notices and retry replacements', () => {
    const existing = [msg('u1', 'user'), msg('a1', 'assistant')];
    const state = createBadgeState(existing);

    const notice = [...existing, msg('n1', 'assistant', { localOnly: true })];
    updateBadgeState(state, { messages: notice, prevMessages: existing, atBottom: false });
    expect(state.newSinceScroll).toBe(0);

    // Retry removes the old assistant message, appends a streaming placeholder.
    const retry = [msg('u1', 'user'), msg('a2', 'assistant', { isStreaming: true })];
    updateBadgeState(state, { messages: retry, prevMessages: notice, atBottom: false });
    expect(state.newSinceScroll).toBe(0);

    const retryDone = [msg('u1', 'user'), msg('a2', 'assistant', { content: 'retried' })];
    updateBadgeState(state, { messages: retryDone, prevMessages: retry, atBottom: false });
    expect(state.newSinceScroll).toBe(0);
  });

  it('clears the badge when the user returns to the bottom or switches threads', () => {
    const existing = [msg('u1', 'user'), msg('a1', 'assistant')];
    const state = createBadgeState(existing);
    const newer = [...existing, msg('a2', 'assistant', { content: 'background' })];
    updateBadgeState(state, { messages: newer, prevMessages: existing, atBottom: false });
    expect(state.newSinceScroll).toBe(1);

    updateBadgeState(state, { messages: newer, prevMessages: newer, atBottom: true });
    expect(state.newSinceScroll).toBe(0);
    expect(state.showJump).toBe(false);

    updateBadgeState(state, { messages: newer, prevMessages: newer, atBottom: false });
    expect(state.newSinceScroll).toBe(0);
  });

  it('pins to the bottom when the user sends while scrolled away', () => {
    const existing = [msg('u1', 'user'), msg('a1', 'assistant', { content: 'first' })];
    const state = createBadgeState(existing);

    // The store appends the user message and the assistant placeholder together.
    const sent = [
      ...existing,
      msg('u2', 'user'),
      msg('a2', 'assistant', { isStreaming: true }),
    ];
    const result = updateBadgeState(state, {
      messages: sent,
      prevMessages: existing,
      atBottom: false,
    });

    expect(result.scrollToBottom).toBe(true);
    expect(state.showJump).toBe(false);
    expect(state.newSinceScroll).toBe(0);
  });

  it('clears the badge instead of showing Latest when a retry removes messages', () => {
    const existing = [
      msg('u1', 'user'),
      msg('a1', 'assistant', { error: 'Request failed', content: '' }),
      msg('u2', 'user'),
      msg('a2', 'assistant', { content: 'second' }),
      msg('n1', 'assistant', { localOnly: true }),
    ];
    const state = createBadgeState(existing);
    state.showJump = true;
    state.newSinceScroll = 2;

    // Retrying the failed turn drops everything after it, then streams again.
    const retry = [msg('u1', 'user'), msg('a3', 'assistant', { isStreaming: true })];
    const result = updateBadgeState(state, {
      messages: retry,
      prevMessages: existing,
      atBottom: true,
    });

    expect(result.scrollToBottom).toBe(true);
    expect(state.showJump).toBe(false);
    expect(state.newSinceScroll).toBe(0);
  });

  it('does not badge saved replies while the thread hydrates from disk', () => {
    const state = createBadgeState([]);
    const hydrated = [msg('u1', 'user'), msg('a1', 'assistant'), msg('a2', 'assistant')];
    updateBadgeState(state, { messages: hydrated, prevMessages: [], atBottom: false });
    expect(state.newSinceScroll).toBe(0);
    expect(state.showJump).toBe(false);
  });
});
