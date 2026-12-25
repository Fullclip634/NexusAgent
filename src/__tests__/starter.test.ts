import { describe, expect, it } from 'vitest';
import { createSampleArtifact, createStarterThread } from '../lib/demoWorkspace';

describe('first-run starter state', () => {
  it('opens with a clean empty thread (no canned messages or fake diffs)', () => {
    const t = createStarterThread();
    expect(t.title).toBe('New Thread');
    expect(t.messages).toEqual([]);
  });

  it('provides a self-contained HTML sample artifact only when requested', () => {
    const a = createSampleArtifact();
    expect(a.type).toBe('html');
    expect(a.content).toContain('<script>');
    expect(a.content).not.toContain('https://');
  });
});
