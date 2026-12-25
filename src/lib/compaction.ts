import type { ChatMessage } from '../types';
import type { ProviderMessage } from '../providers/types';

export const COMPACT_INSTRUCTION = [
  'Summarize the earlier conversation into a concise technical briefing for continuing the work.',
  'Preserve: goals, decisions made, file paths modified (and what changed in them), current errors or blockers, user preferences, and pending next steps.',
  'Output plain Markdown bullet points under 600 words. Do not call tools or write files.',
].join(' ');

export function partitionForCompaction(messages: ChatMessage[]): {
  toSummarize: ChatMessage[];
  keepRecent: ChatMessage[];
} {
  if (messages.length < 6) return { toSummarize: [], keepRecent: messages };
  const cutoff = messages.length - 4;
  return {
    toSummarize: messages.slice(0, cutoff),
    keepRecent: messages.slice(cutoff),
  };
}

export function buildCompactionProviderMessages(
  toSummarize: ChatMessage[],
): ProviderMessage[] {
  const transcript = toSummarize
    .map((m) => {
      const role = m.role === 'assistant' ? 'Assistant' : m.role === 'user' ? 'User' : 'System';
      return `${role}:\n${m.content.slice(0, 6000)}`;
    })
    .join('\n\n');
  return [
    {
      role: 'user',
      content: `Conversation to summarize:\n\n${transcript.slice(0, 90_000)}`,
    },
  ];
}

export function buildCompactSummaryContent(summary: string): string {
  return `[Earlier conversation summary]\n${summary.trim()}`;
}

export function looksLikeUnsupportedToolsError(message: string): boolean {
  const m = message.toLowerCase();
  const mentionsTools = m.includes('tool') || m.includes('function');
  const negative =
    m.includes('does not support') ||
    m.includes('not support') ||
    m.includes('unsupported') ||
    m.includes('not enabled') ||
    m.includes('invalid parameter') ||
    m.includes('unrecognized') ||
    m.includes('unknown field') ||
    m.includes('unexpected field');
  return mentionsTools && negative;
}
