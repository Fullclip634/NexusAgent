import { describe, expect, it } from 'vitest';
import { createStarterThread } from '../lib/starter';

describe('first-run starter state', () => {
  it('opens with a clean empty thread (no canned messages or demo content)', () => {
    const t = createStarterThread();
    expect(t.title).toBe('New Thread');
    expect(t.messages).toEqual([]);
    expect(t.model).toBe('');
  });
});
