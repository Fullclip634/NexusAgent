import type { Thread } from '../types';

/**
 * Fresh first-run thread with an empty message list — no canned conversations,
 * no demo content. It starts with no model chosen (`providerUnset`): the
 * provider id is only a placeholder until the user picks a model or a usable
 * CLI / API connection is detected.
 */
export function createStarterThread(): Thread {
  const now = Date.now();
  return {
    id: 'initial-thread',
    title: 'New Thread',
    providerId: 'claude-cli',
    model: '',
    providerUnset: true,
    messages: [],
    workspacePath: null,
    createdAt: now,
    updatedAt: now,
  };
}
