import { describe, expect, it } from 'vitest';
import { effortLevelLabel, sortEffortLevels } from '../lib/effort';

describe('reasoning effort display helpers', () => {
  it('orders levels ascending with unknown/custom levels after known ones', () => {
    expect(sortEffortLevels(['max', 'high', 'xhigh', 'low', 'minimal', 'none'])).toEqual([
      'none',
      'minimal',
      'low',
      'high',
      'xhigh',
      'max',
    ]);
    expect(sortEffortLevels(['custom', 'low', 'other', 'high'])).toEqual([
      'low',
      'high',
      'custom',
      'other',
    ]);
  });

  it('labels xhigh as Extra high and preserves unknown custom labels', () => {
    expect(effortLevelLabel('xhigh')).toBe('Extra high');
    expect(effortLevelLabel('High')).toBe('High');
    expect(effortLevelLabel('none')).toBe('None');
    expect(effortLevelLabel('turbo')).toBe('Turbo');
  });
});
