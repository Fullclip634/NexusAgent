import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const ROOT_DIR = fileURLToPath(new URL('../..', import.meta.url));

const ALLOWED_SETTINGS_TABS = [
  'Local AI apps',
  'MCP Servers',
  'Agent & Behavior',
  'Diagnostics',
  'Automation',
  'GitHub',
  'AI providers',
  'Claude',
  'OpenAI',
  'Gemini',
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

/** User-facing source files (components, lib, providers) plus the README. */
function userFacingSources(): Array<{ file: string; text: string }> {
  const files = ['components', 'lib', 'providers']
    .flatMap((sub) => walk(join(SRC_DIR, sub)))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  files.push({ file: join(ROOT_DIR, 'README.md'), text: readFileSync(join(ROOT_DIR, 'README.md'), 'utf8') });
  return files;
}

describe('settings terminology', () => {
  it('every "Settings → …" reference points at a real Settings tab', () => {
    const problems: string[] = [];
    for (const { file, text } of userFacingSources()) {
      const normalized = text.replace(/&amp;/g, '&').replace(/\s+/g, ' ');
      const re = /Settings\s*→\s*([^,.;:)]+)/g;
      for (const match of normalized.matchAll(re)) {
        const captured = match[1].replace(/\*/g, '').trim();
        // Skip quoted labels such as Settings → "Test connection" (a button, not a tab).
        if (/^["'“‘`]/.test(captured)) continue;
        if (!/^[A-Z]/.test(captured)) continue;
        const ok = ALLOWED_SETTINGS_TABS.some(
          (label) => captured === label || captured.startsWith(`${label} `),
        );
        if (!ok) problems.push(`${file.split('/').slice(-2).join('/')}: Settings → ${captured}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('stale Settings names and panel/drawer wording do not come back', () => {
    const stale = [
      'Settings → General',
      'Settings → Permissions',
      'Settings → Local CLIs',
      'Settings → Advanced settings',
      'right drawer',
      'Local CLI assistants',
      'Add OpenAI-Compatible Connection',
      'Open Local CLIs',
      'Add connection…',
    ];
    const hits: string[] = [];
    for (const { file, text } of userFacingSources()) {
      for (const phrase of stale) {
        if (text.includes(phrase)) hits.push(`${file.split('/').slice(-2).join('/')}: ${phrase}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('settings navigation items expose stable ids', () => {
    const nav = readFileSync(join(SRC_DIR, 'components/settings/SettingsNav.tsx'), 'utf8');
    expect(nav).toContain('id="settings-tab-clis"');
    expect(nav).toContain('id="settings-tab-mcp"');
    expect(nav).toContain('id="settings-tab-general"');
    expect(nav).toContain('id="settings-tab-diagnostics"');
    expect(nav).toContain('id="settings-tab-github"');
  });
});
