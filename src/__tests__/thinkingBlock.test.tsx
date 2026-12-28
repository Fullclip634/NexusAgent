import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ThinkingBlock,
  ThinkingBody,
  formatThinkingDuration,
} from '../components/ThinkingBlock';

const reasoning =
  '[Agent] Native tool mode: 10 tool(s) available · permission mode: auto-edit\n' +
  'The user wants me to reply with exactly "NEXUS_DESKTOP_OK".';

describe('ThinkingBlock', () => {
  it('uses a single "Thinking" label with no tool-execution wording', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content={reasoning} />);
    expect(html).toContain('>Thinking<');
    expect(html).not.toContain('Tool Execution');
    expect(html).not.toContain('Thinking /');
  });

  it('keeps the reasoning hidden until the row is expanded', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content={reasoning} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('NEXUS_DESKTOP_OK');
    expect(html).not.toContain('Native tool mode');
    // No hover tooltip that would leak the full reasoning while collapsed.
    expect(html).not.toContain('title="');
  });

  it('shows a rotating chevron and a settled brain icon when idle', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content={reasoning} />);
    expect(html).toContain('lucide-chevron-right');
    expect(html).toContain('transition-transform');
    expect(html).toContain('lucide-brain');
    expect(html).not.toContain('animate-spin');
    expect(html).not.toContain('line-clamp');
  });

  it('shows a spinner and an in-progress label while streaming', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content="thinking..." isStreaming />);
    expect(html).toContain('Thinking…');
    expect(html).toContain('animate-spin');
    expect(html).toContain('aria-expanded="false"');
  });

  it('renders while streaming even before any reasoning has arrived', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content="" isStreaming />);
    expect(html).toContain('Thinking…');
  });

  it('hides the block when there is no content and it is not streaming', () => {
    expect(renderToStaticMarkup(<ThinkingBlock content="   " />)).toBe('');
  });

  it('marks the decorative icons as hidden from assistive tech', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content={reasoning} />);
    const iconCount = (html.match(/aria-hidden="true"/g) ?? []).length;
    expect(iconCount).toBeGreaterThanOrEqual(2);
  });

  it('shows the reasoning duration once the block settles', () => {
    const html = renderToStaticMarkup(
      <ThinkingBlock content={reasoning} durationMs={4200} />,
    );
    expect(html).toContain('Thought for 4s');
  });

  it('does not show a duration while still streaming', () => {
    const html = renderToStaticMarkup(
      <ThinkingBlock content="thinking..." isStreaming durationMs={4200} />,
    );
    expect(html).not.toContain('Thought for');
  });

  it('does not link aria-controls while the body is not rendered', () => {
    const html = renderToStaticMarkup(<ThinkingBlock content={reasoning} />);
    expect(html).not.toContain('aria-controls');
  });
});

describe('formatThinkingDuration', () => {
  it('formats sub-second, second, and minute ranges', () => {
    expect(formatThinkingDuration(400)).toBe('Thought for <1s');
    expect(formatThinkingDuration(4000)).toBe('Thought for 4s');
    expect(formatThinkingDuration(65_000)).toBe('Thought for 1m 5s');
    expect(formatThinkingDuration(120_000)).toBe('Thought for 2m');
  });
});

describe('ThinkingBody', () => {
  it('styles retry and agent notices apart from the model reasoning', () => {
    const content =
      '[Retry] HTTP 429 — retrying in 5.0s…\n[Agent] Executing 2 tool call(s): read_file, grep\nLet me inspect the file.';
    const html = renderToStaticMarkup(<ThinkingBody content={content} />);
    expect(html).toContain('font-mono');
    expect(html).toContain('[Retry] HTTP 429 — retrying in 5.0s…');
    expect(html).toContain('[Agent] Executing 2 tool call(s): read_file, grep');
    expect(html).toContain('Let me inspect the file.');
    // Newlines are preserved between the rendered lines.
    expect(html).toContain('5.0s…</span>\n');
    expect(html).toContain('grep</span>\nLet me inspect the file.');
  });
});
