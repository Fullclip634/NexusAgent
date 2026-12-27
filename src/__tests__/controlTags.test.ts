import { describe, expect, it } from 'vitest';
import { hasControlTags, stripControlTags } from '../lib/controlTags';

describe('control tag stripping', () => {
  it('removes system_warning blocks and stray response tags', () => {
    const raw =
      'Here is the fix.\n\n<system_warning>Context is almost full</system_warning>\n\nDone.</response>';
    expect(stripControlTags(raw)).toBe('Here is the fix.\n\nDone.');
  });

  it('drops an unclosed system_warning while a reply is still streaming', () => {
    expect(stripControlTags('Working on it.\n<system_warning>Token budget low')).toBe(
      'Working on it.',
    );
  });

  it('leaves normal markdown, code, and HTML alone', () => {
    const raw = 'Use `<div>` tags.\n\n```html\n<div class="x">ok</div>\n```';
    expect(stripControlTags(raw)).toBe(raw);
    expect(hasControlTags(raw)).toBe(false);
  });

  it('detects control tags case-insensitively', () => {
    expect(hasControlTags('hello </RESPONSE>')).toBe(true);
    expect(stripControlTags('hello </RESPONSE>')).toBe('hello');
    expect(stripControlTags('')).toBe('');
  });
});
