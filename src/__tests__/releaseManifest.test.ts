import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(__dirname, '../../.github/scripts/updater-manifest.mjs');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-manifest-'));
  tempDirs.push(dir);
  return dir;
}

function run(args: string[]): string {
  return execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('updater manifest tooling', () => {
  it('merges per-platform fragments into a complete latest.json', () => {
    const dir = makeTempDir();
    const dist = join(dir, 'dist');
    mkdirSync(dist);
    const platforms: Array<[string, string]> = [
      ['windows-x86_64', 'NexusAgent_0.6.0_x64-setup.exe'],
      ['darwin-aarch64', 'NexusAgent_0.6.0_universal.app.tar.gz'],
      ['darwin-x86_64', 'NexusAgent_0.6.0_universal.app.tar.gz'],
      ['linux-x86_64', 'NexusAgent_0.6.0_amd64.AppImage'],
    ];
    for (const [key, file] of platforms) {
      writeFileSync(join(dist, file), 'artifact');
      writeFileSync(join(dist, `${file}.sig`), `signature-${key}`);
    }
    run([
      'fragment',
      '--version',
      '0.6.0',
      '--repo',
      'Fullclip634/NexusAgent',
      '--platform',
      `windows-x86_64=${join(dist, 'NexusAgent_0.6.0_x64-setup.exe')}`,
      '--platform',
      `darwin-aarch64=${join(dist, 'NexusAgent_0.6.0_universal.app.tar.gz')}`,
      '--platform',
      `darwin-x86_64=${join(dist, 'NexusAgent_0.6.0_universal.app.tar.gz')}`,
      '--platform',
      `linux-x86_64=${join(dist, 'NexusAgent_0.6.0_amd64.AppImage')}`,
      '--out',
      join(dist, 'updater-fragment-all.json'),
    ]);
    writeFileSync(join(dir, 'notes.md'), '## What changed\n\n- Something new');
    run([
      'merge',
      '--version',
      '0.6.0',
      '--fragments',
      dist,
      '--notes-file',
      join(dir, 'notes.md'),
      '--pub-date',
      '2026-12-27T00:00:00Z',
      '--out',
      join(dist, 'latest.json'),
    ]);
    const manifest = JSON.parse(readFileSync(join(dist, 'latest.json'), 'utf8'));
    expect(manifest.version).toBe('0.6.0');
    expect(manifest.notes).toContain('Something new');
    expect(manifest.pub_date).toBe('2026-12-27T00:00:00Z');
    expect(Object.keys(manifest.platforms).sort()).toEqual([
      'darwin-aarch64',
      'darwin-x86_64',
      'linux-x86_64',
      'windows-x86_64',
    ]);
    expect(manifest.platforms['darwin-aarch64'].url).toBe(
      'https://github.com/Fullclip634/NexusAgent/releases/download/v0.6.0/NexusAgent_0.6.0_universal.app.tar.gz',
    );
    expect(manifest.platforms['darwin-x86_64'].signature).toBe('signature-darwin-x86_64');
    expect(manifest.platforms['windows-x86_64'].url).toContain(
      'NexusAgent_0.6.0_x64-setup.exe',
    );
  });

  it('fails loudly when a platform or signature is missing', () => {
    const dir = makeTempDir();
    const artifact = join(dir, 'app.exe');
    writeFileSync(artifact, 'artifact');
    expect(() =>
      run([
        'fragment',
        '--version',
        '0.6.0',
        '--repo',
        'Fullclip634/NexusAgent',
        '--platform',
        `windows-x86_64=${artifact}`,
        '--out',
        join(dir, 'fragment.json'),
      ]),
    ).toThrow(/Missing updater signature/);

    writeFileSync(join(dir, 'updater-fragment-windows.json'), JSON.stringify({ platforms: {} }));
    expect(() =>
      run([
        'merge',
        '--version',
        '0.6.0',
        '--fragments',
        dir,
        '--out',
        join(dir, 'latest.json'),
      ]),
    ).toThrow(/Missing updater platforms/);
  });

  it('extracts release notes from CHANGELOG.md and appends the download table', () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, 'CHANGELOG.md'),
      [
        '# Changelog',
        '',
        '## [0.6.0] - 2026-12-27',
        '',
        '### Added',
        '- Cross-platform installers.',
        '',
        '## [0.5.1] - 2026-12-27',
        '',
        '- Old entry.',
      ].join('\n'),
    );
    run([
      'notes',
      '--version',
      '0.6.0',
      '--changelog',
      join(dir, 'CHANGELOG.md'),
      '--out',
      join(dir, 'notes.md'),
    ]);
    const notes = readFileSync(join(dir, 'notes.md'), 'utf8');
    expect(notes).toContain('Cross-platform installers.');
    expect(notes).not.toContain('Old entry.');
    expect(notes).toContain('NexusAgent_0.6.0_aarch64.dmg');
    expect(notes).toContain('NexusAgent_0.6.0_x64.dmg');
    expect(notes).toContain('NexusAgent_0.6.0_amd64.AppImage');
    expect(notes).toContain('SHA256SUMS.txt');
  });
});
