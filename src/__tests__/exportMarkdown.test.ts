import { describe, expect, it } from 'vitest';
import { buildThreadMarkdown, suggestMarkdownFilename } from '../lib/exportMarkdown';
import type { Thread } from '../types';

const CREATED = Date.UTC(2026, 11, 30, 10, 0, 0);
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

function thread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 't-1',
    title: 'Fix the login bug',
    providerId: 'openai-compatible:deepseek',
    model: 'deepseek-flash',
    messages: [],
    createdAt: CREATED,
    updatedAt: CREATED,
    ...overrides,
  } as Thread;
}

describe('thread Markdown export', () => {
  it('renders header metadata, roles and message bodies', () => {
    const md = buildThreadMarkdown(
      thread({
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'Why does login fail?',
            createdAt: CREATED + 1000,
          },
          {
            id: 'm2',
            role: 'assistant',
            content: 'Because the token expires.\n\n```ts\nif (expired) refresh();\n```',
            model: 'deepseek-flash',
            createdAt: CREATED + 2000,
          },
        ],
      }),
      NOW,
    );
    expect(md.startsWith('# Fix the login bug\n')).toBe(true);
    expect(md).toContain('- Model: openai-compatible:deepseek · deepseek-flash');
    expect(md).toContain('- Created: 2026-12-30T10:00:00.000Z');
    expect(md).toContain('- Exported: 2026-12-30T12:00:00.000Z');
    expect(md).toContain('## User\n\nWhy does login fail?');
    expect(md).toContain('## Assistant (deepseek-flash)\n\nBecause the token expires.');
    // Code fences inside a message are preserved verbatim.
    expect(md).toContain('```ts\nif (expired) refresh();\n```');
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);
  });

  it('marks stopped, interrupted, skill and error messages and skips empty ones', () => {
    const md = buildThreadMarkdown(
      thread({
        messages: [
          { id: 'm0', role: 'assistant', content: '   ', createdAt: CREATED },
          {
            id: 'm1',
            role: 'user',
            content: '/pdf-tools extract',
            skillName: 'pdf-tools',
            createdAt: CREATED,
          },
          {
            id: 'm2',
            role: 'assistant',
            content: '',
            error: 'Key rejected (401)',
            createdAt: CREATED + 1,
          },
          {
            id: 'm3',
            role: 'assistant',
            content: 'Partial answer',
            stopped: true,
            createdAt: CREATED + 2,
          },
          {
            id: 'm4',
            role: 'assistant',
            content: 'Resumed answer',
            interrupted: true,
            createdAt: CREATED + 3,
          },
        ],
      }),
      NOW,
    );
    // The blank assistant message produced no section at all.
    expect(md).not.toContain('## Assistant\n\n\n');
    expect(md.indexOf('## Assistant (deepseek-flash)')).toBe(-1);
    expect(md).toContain('## User (skill: pdf-tools)');
    expect(md).toContain('## Assistant\n\n> Error: Key rejected (401)');
    expect(md).toContain('## Assistant (stopped)');
    expect(md).toContain('## Assistant (interrupted)');
  });

  it('collapses newlines in the title and tolerates an empty thread', () => {
    const md = buildThreadMarkdown(
      thread({ title: 'Line one\nline two', messages: [] }),
      NOW,
    );
    expect(md.startsWith('# Line one line two\n')).toBe(true);
    expect(md).toContain('- Model: openai-compatible:deepseek · deepseek-flash');
    expect(md).not.toContain('## User');
    expect(md).not.toContain('---');
  });
});

describe('suggestMarkdownFilename', () => {
  it('slugifies the thread title into a safe .md name', () => {
    expect(suggestMarkdownFilename('Fix the login bug')).toBe('fix-the-login-bug.md');
    expect(suggestMarkdownFilename('  Q&A: "v2" — plan!!  ')).toBe('q-a-v2-plan.md');
    expect(suggestMarkdownFilename('')).toBe('thread.md');
    expect(suggestMarkdownFilename('!!!')).toBe('thread.md');
    expect(suggestMarkdownFilename('a'.repeat(200))).toHaveLength(63);
    expect(suggestMarkdownFilename('trailing dashes ---')).toBe('trailing-dashes.md');
  });
});
