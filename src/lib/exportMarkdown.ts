/**
 * Renders a thread as a portable Markdown transcript ("Copy conversation as
 * Markdown" in the command palette). Pure so it can be unit tested; it never
 * includes API keys or provider credentials — only what the thread itself
 * holds (title, model, messages, errors).
 */

import type { Thread } from '../types';

function iso(at: number): string {
  try {
    return new Date(at).toISOString();
  } catch {
    return String(at);
  }
}

/** Makes a title/heading safe for a single Markdown line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function buildThreadMarkdown(
  thread: Pick<Thread, 'title' | 'providerId' | 'model' | 'messages' | 'createdAt'>,
  now: number = Date.now(),
): string {
  const title = oneLine(thread.title || 'Untitled thread');
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`- Model: ${thread.providerId} · ${thread.model}`);
  lines.push(`- Created: ${iso(thread.createdAt)}`);
  lines.push(`- Exported: ${iso(now)}`);
  lines.push('');
  for (const message of thread.messages) {
    const content = (message.content ?? '').trim();
    const error = message.error?.trim();
    if (!content && !error) continue;
    lines.push('---');
    lines.push('');
    const who =
      message.role === 'user' ? 'User' : message.role === 'assistant' ? 'Assistant' : 'System';
    const tags: string[] = [];
    if (message.stopped) tags.push('stopped');
    if (message.interrupted) tags.push('interrupted');
    if (message.skillName) tags.push(`skill: ${oneLine(message.skillName)}`);
    if (message.role === 'assistant' && message.model) tags.push(oneLine(message.model));
    lines.push(`## ${who}${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`);
    lines.push('');
    if (content) {
      lines.push(content);
      lines.push('');
    }
    if (error) {
      lines.push(`> Error: ${oneLine(error)}`);
      lines.push('');
    }
  }
  if (lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

/** Safe default file name for the "Export conversation to Markdown file…" action. */
export function suggestMarkdownFilename(title: string): string {
  const base = (title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `${base || 'thread'}.md`;
}
