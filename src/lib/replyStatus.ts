import type { ChatMessage } from '../types';

export const EMPTY_REPLY_MESSAGE =
  'The model returned an empty reply. Try again, or choose another model in Settings.';

type BlankReplyCheck = Pick<
  ChatMessage,
  | 'role'
  | 'content'
  | 'thinking'
  | 'activities'
  | 'tasks'
  | 'detectedFiles'
  | 'modifiedFilesTruncated'
  | 'isStreaming'
  | 'error'
  | 'stopped'
  | 'interrupted'
  | 'localOnly'
>;

/**
 * True for a finished assistant turn that produced nothing renderable — no
 * text, thinking, tools, or file changes, and wasn't stopped by the user.
 */
export function isBlankAssistantReply(message: BlankReplyCheck): boolean {
  return (
    message.role === 'assistant' &&
    !message.isStreaming &&
    !message.error &&
    !message.stopped &&
    !message.interrupted &&
    !message.localOnly &&
    !message.content.trim() &&
    !message.thinking?.trim() &&
    !(message.activities?.length ?? 0) &&
    !(message.tasks?.length ?? 0) &&
    !(message.detectedFiles?.length ?? 0) &&
    !message.modifiedFilesTruncated
  );
}
