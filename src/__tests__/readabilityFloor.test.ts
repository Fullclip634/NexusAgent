import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('readability floor', () => {
  it('no UI text is smaller than 11px (text-[10px] or smaller)', () => {
    const offenders: string[] = [];
    for (const file of walk(join(SRC_DIR, 'components')).concat(walk(join(SRC_DIR, 'lib')))) {
      const text = readFileSync(file, 'utf8');
      const matches = text.match(/text-\[(?:[0-9]|10)px\]/g);
      if (matches) {
        offenders.push(`${file.split('/').slice(-2).join('/')}: ${[...new Set(matches)].join(', ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
