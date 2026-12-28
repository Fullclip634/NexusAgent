import { describe, expect, it } from 'vitest';
import {
  extractArtifacts,
  extractFileEdits,
  parseAssistantContent,
} from '../lib/parser';

describe('parseAssistantContent', () => {
  it('parses thinking, file_edit, artifact, and markdown segments', () => {
    const raw = [
      'Intro text',
      '<thinking>plan step</thinking>',
      '<file_edit path="src/app.ts">',
      'export const x = 1;',
      '</file_edit>',
      '<artifact title="Demo" type=\'svg\'>',
      '<svg></svg>',
      '</artifact>',
      'Outro text',
    ].join('\n');

    const segments = parseAssistantContent(raw, 'm1');
    expect(segments.map((s) => s.type)).toEqual([
      'markdown',
      'thinking',
      'file_edit',
      'artifact',
      'markdown',
    ]);

    expect(extractFileEdits(raw, 'm1')).toEqual([
      { id: 'm1-edit-0', path: 'src/app.ts', content: 'export const x = 1;' },
    ]);
    expect(extractArtifacts(raw, 'm1')).toEqual([
      { id: 'm1-artifact-0', title: 'Demo', type: 'svg', content: '<svg></svg>' },
    ]);
  });

  it('ignores tags inside inline backticks and fenced code blocks', () => {
    const raw = [
      'Wrap edits in `<file_edit path="a.ts">` tags.',
      '',
      '```markdown',
      '<file_edit path="fake.ts">',
      'not a real edit',
      '</file_edit>',
      '```',
      '',
      '~~~html',
      '<artifact title="Fake" type="html"><p>no</p></artifact>',
      '~~~',
      '',
      '<file_edit path="real.ts">',
      'export const ok = true;',
      '</file_edit>',
    ].join('\n');

    const edits = extractFileEdits(raw, 'm2');
    expect(edits).toEqual([
      { id: 'm2-edit-0', path: 'real.ts', content: 'export const ok = true;' },
    ]);
    expect(extractArtifacts(raw, 'm2')).toEqual([]);
  });

  it('marks unclosed tags as open while streaming', () => {
    const raw = '<file_edit path="src/stream.ts">\nconst a = 1;';
    const segments = parseAssistantContent(raw, 'm3');
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      type: 'file_edit',
      path: 'src/stream.ts',
      isOpen: true,
    });
  });

  it('ignores tags inside an unclosed fenced code block', () => {
    const raw = '```xml\n<artifact title="Unclosed" type="html">\n<div>wip</div>';
    expect(extractArtifacts(raw, 'm4')).toEqual([]);
  });

  it('parses leaked <|thinking|> tags into a thinking segment plus the reply', () => {
    const raw =
      '<|thinking|> We need to answer with NEXUS_OK. </|thinking|>\nNEXUS_OK';
    const segments = parseAssistantContent(raw, 'm5', false);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      type: 'thinking',
      content: 'We need to answer with NEXUS_OK.',
      isOpen: false,
    });
    expect(segments[1]).toMatchObject({ type: 'markdown', content: '\nNEXUS_OK' });
  });

  it('marks a leaked <|thinking|> block as open while it is still streaming', () => {
    const segments = parseAssistantContent('<|thinking|> working on it', 'm6', true);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      type: 'thinking',
      content: 'working on it',
      isOpen: true,
    });
  });
});
