import { describe, expect, it } from 'vitest';
import { unstagedStatusLabel } from '../components/GitPanel';

describe('GitPanel unstaged status labels', () => {
  it('labels deleted files as deleted, not modified', () => {
    expect(unstagedStatusLabel('D')).toBe('deleted');
    expect(unstagedStatusLabel('M')).toBe('modified');
    expect(unstagedStatusLabel('A')).toBe('new');
    expect(unstagedStatusLabel('?')).toBe('new');
    expect(unstagedStatusLabel('R')).toBe('renamed');
  });
});
