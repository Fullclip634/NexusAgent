import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ThinkingBlock } from '../components/ThinkingBlock';
import { thinkingPreview } from '../lib/thinkingPreview';

describe('thinkingPreview', () => {
  it('skips the injected agent metadata line and shows the actual thought', () => {
    const content =
      '[Agent] Native tool mode: 10 tool(s) available · permission mode: auto-edit\n' +
      'The user wants me to reply with exactly "NEXUS_DESKTOP_OK".';
    expect(thinkingPreview(content)).toBe(
      'The user wants me to reply with exactly "NEXUS_DESKTOP_OK".',
    );
  });

  it('keeps short sentences complete without an ellipsis', () => {
    const content = 'Here is a thinking process:';
    expect(thinkingPreview(content)).toBe(content);
    expect(thinkingPreview(content)).not.toContain('…');
  });

  it('collapses multiline thoughts into a readable single preview', () => {
    const content = 'First line of reasoning.\nSecond line of reasoning.';
    expect(thinkingPreview(content)).toBe(
      'First line of reasoning. Second line of reasoning.',
    );
  });

  it('truncates long thoughts at a word or sentence boundary, never mid-word', () => {
    const content = `${'word '.repeat(80)}finalword.`;
    const preview = thinkingPreview(content, 80);
    expect(preview.endsWith('…')).toBe(true);
    expect(preview.slice(0, -1).split(' ').pop()).not.toBe('wor');
    expect(preview.length).toBeLessThanOrEqual(81);
  });

  it('returns an empty string when only metadata is present', () => {
    expect(
      thinkingPreview('[Agent] Native tool mode: 10 tool(s) available · permission mode: auto-edit\n'),
    ).toBe('');
  });
});

describe('ThinkingBlock', () => {
  it('renders the full short thought in the collapsed right-side preview', () => {
    const content =
      '[Agent] Native tool mode: 10 tool(s) available · permission mode: auto-edit\n' +
      'The user wants me to reply with exactly "NEXUS_DESKTOP_OK".';
    const html = renderToStaticMarkup(<ThinkingBlock content={content} />);
    expect(html).toContain('Thinking / Tool Execution');
    expect(html).toContain('The user wants me to reply with exactly &quot;NEXUS_DESKTOP_OK&quot;.');
    expect(html).toContain('aria-expanded="false"');
    // No fixed 260px single-line clip that cuts sentences mid-word.
    expect(html).not.toContain('max-w-[260px]');
    expect(html).not.toContain('truncate');
    expect(html).toContain('line-clamp-3');
    // Full raw reasoning is available on hover and when expanded.
    expect(html).toContain('title="');
  });

  it('hides the block when there is no content and it is not streaming', () => {
    expect(renderToStaticMarkup(<ThinkingBlock content="   " />)).toBe('');
  });

  it('shows the streaming label while thinking is in progress', () => {
    const html = renderToStaticMarkup(
      <ThinkingBlock content="thinking..." isStreaming />,
    );
    expect(html).toContain('Thinking / Running tools…');
  });
});
