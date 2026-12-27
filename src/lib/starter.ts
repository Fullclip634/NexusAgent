import type { Thread } from '../types';

/**
 * Fresh first-run thread with an empty message list — no canned conversations,
 * no demo content. The CLI default model is left blank so the installed CLI's
 * own configured model is used until the user picks one.
 */
export function createStarterThread(): Thread {
  const now = Date.now();
  return {
    id: 'initial-thread',
    title: 'New Thread',
    providerId: 'claude-cli',
    model: '',
    messages: [],
    workspacePath: null,
    createdAt: now,
    updatedAt: now,
  };
}
