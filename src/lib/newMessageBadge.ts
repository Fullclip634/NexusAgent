import type { ChatMessage } from '../types';

/**
 * Tracks whether the "jump to latest / N new" badge should be shown while the
 * user is reading earlier messages. The badge is only for *unexpected* incoming
 * assistant replies; a reply to a message the user just sent is never badged.
 */
export interface BadgeState {
  awaitingReply: boolean;
  countedReplyIds: Set<string>;
  suppressNextReply: boolean;
  newSinceScroll: number;
  showJump: boolean;
}

export interface BadgeUpdateInput {
  messages: ChatMessage[];
  prevMessages: ChatMessage[];
  atBottom: boolean;
  threadChanged?: boolean;
}

function assistantIds(messages: ChatMessage[], includeStreaming = true): string[] {
  return messages
    .filter(
      (m) =>
        m.role === 'assistant' &&
        !m.localOnly &&
        (includeStreaming || !m.isStreaming),
    )
    .map((m) => m.id);
}

function markAll(state: BadgeState, messages: ChatMessage[]) {
  for (const id of assistantIds(messages)) state.countedReplyIds.add(id);
}

export function createBadgeState(messages: ChatMessage[]): BadgeState {
  return {
    awaitingReply: false,
    countedReplyIds: new Set(assistantIds(messages)),
    suppressNextReply: false,
    newSinceScroll: 0,
    showJump: false,
  };
}

export function updateBadgeState(
  state: BadgeState,
  { messages, prevMessages, atBottom, threadChanged }: BadgeUpdateInput,
): { scrollToBottom: boolean } {
  // Thread switch or initial store hydration: existing replies are history,
  // never "new messages".
  if (threadChanged || (prevMessages.length === 0 && messages.length > 0)) {
    state.awaitingReply = false;
    state.countedReplyIds = new Set(assistantIds(messages));
    state.suppressNextReply = false;
    state.newSinceScroll = 0;
    state.showJump = false;
    return { scrollToBottom: true };
  }

  const last = messages[messages.length - 1];
  const grew = messages.length !== prevMessages.length;
  const appended = grew && messages.length > prevMessages.length
    ? messages.slice(prevMessages.length)
    : [];
  const userSent = appended.some((m) => m.role === 'user');

  // Sending a message pins to the bottom; the reply that follows is expected.
  // The store appends the user message and the assistant placeholder together,
  // so detect the new user message by position rather than the last role.
  if (userSent) {
    state.awaitingReply = true;
    state.suppressNextReply = false;
    state.newSinceScroll = 0;
    state.showJump = false;
    markAll(state, messages);
    return { scrollToBottom: true };
  }

  if (state.awaitingReply) {
    if (atBottom) {
      state.awaitingReply = false;
      markAll(state, messages);
      state.newSinceScroll = 0;
      state.showJump = false;
      return { scrollToBottom: true };
    }
    // The user scrolled up while their own reply was streaming: let the
    // completion be counted once, if they are still away from the bottom.
    state.awaitingReply = false;
    markAll(state, messages.filter((m) => !m.isStreaming));
  }

  // Retry, undo, or clear removed messages; reset the badge and ignore the
  // replacement assistant placeholder about to be appended. A retry jumps back
  // to the bottom instead of offering a "Latest" chip for content that is gone.
  if (messages.length < prevMessages.length) {
    state.newSinceScroll = 0;
    state.suppressNextReply = true;
    state.showJump = false;
    return { scrollToBottom: Boolean(last?.isStreaming) };
  }

  if (atBottom) {
    markAll(state, messages);
    state.suppressNextReply = false;
    state.newSinceScroll = 0;
    state.showJump = false;
    return { scrollToBottom: true };
  }

  // Only completed, real assistant replies count as "new messages"; streaming
  // placeholders and local notices (errors, empty-reply notices) do not.
  let added = 0;
  for (const m of messages) {
    if (m.role !== 'assistant' || m.localOnly || m.isStreaming) continue;
    if (state.countedReplyIds.has(m.id)) continue;
    state.countedReplyIds.add(m.id);
    added += 1;
  }
  if (added > 0) {
    if (state.suppressNextReply) {
      state.suppressNextReply = false;
    } else {
      state.newSinceScroll += added;
    }
  }
  if (last?.isStreaming || state.newSinceScroll > 0) {
    state.showJump = true;
  }
  return { scrollToBottom: false };
}
