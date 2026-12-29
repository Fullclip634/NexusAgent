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
  const target = messages.length - 4;
  // Cut on a real user-turn boundary so `keepRecent` never starts with an orphan
  // assistant reply, and so prepending the summary cannot produce adjacent user turns.
  const isTurnStart = (m: ChatMessage) =>
    m.role === 'user' && !m.isCompactSummary && !m.localOnly;
  let cut = -1;
  for (let i = Math.min(target, messages.length - 1); i >= 1; i--) {
    if (isTurnStart(messages[i])) {
      cut = i;
      break;
    }
  }
  if (cut <= 0) return { toSummarize: [], keepRecent: messages };
  return {
    toSummarize: messages.slice(0, cut),
    keepRecent: messages.slice(cut),
  };
}

export function buildCompactionProviderMessages(
  toSummarize: ChatMessage[],
): ProviderMessage[] {
  const transcript = toSummarize
    .map((m) => {
      const role = m.role === 'assistant' ? 'Assistant' : m.role === 'user' ? 'User' : 'System';
      const extras: string[] = [];
      for (const file of m.attachments ?? []) {
        extras.push(
          file.content
            ? `[Attached file: ${file.name}]\n${file.content.slice(0, 2000)}`
            : `[Attached file: ${file.name} (${file.relativePath})]`,
        );
      }
      for (const doc of m.attachedDocuments ?? []) {
        const pages = doc.pages
          ? ` (${doc.pages} page${doc.pages === 1 ? '' : 's'})`
          : '';
        extras.push(
          doc.text?.trim()
            ? `[Attached PDF: ${doc.name}${pages}]\n${doc.text.slice(0, 2000)}`
            : `[Attached PDF: ${doc.name}${pages}]`,
        );
      }
      const body = [m.content.slice(0, 6000), ...extras].join('\n');
      return `${role}:\n${body}`;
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
