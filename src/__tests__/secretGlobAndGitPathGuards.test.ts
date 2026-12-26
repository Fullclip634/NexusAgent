import { describe, expect, it } from 'vitest';
import {
  evaluatePermission,
  getToolRisk,
  isReadOnlyShellCommand,
} from '../lib/permissions';
import { resolveWorkspacePath } from '../lib/tauriBridge';

describe('secret globs are never read-only auto-approved', () => {
  const bypassCommands = [
    'cat .en*',
    'cat .e?v',
    'cat .[e]nv',
    'cat .e{nv,}',
    'cat .\\env',
    'cat .e\\nv',
    'cat .git/config',
    'cat terraform.tfstate',
    'git show',
    'git log -p',
    'git log --patch HEAD~1',
    'grep -d recurse KEY .',
    'grep --directories=recurse KEY .',
    'cat *',
    'type *',
    'type .en*',
  ];

  it('classifies every bypass as a command risk that prompts in Auto-edit and is denied in Plan', () => {
    for (const command of bypassCommands) {
      expect(isReadOnlyShellCommand(command), command).toBe(false);
      const risk = getToolRisk('run_command', { command }, false);
      expect(risk, command).toBe('command');
      expect(evaluatePermission('auto_edit', risk, false), command).toBe('ask');
      expect(evaluatePermission('plan', risk, false), command).toBe('deny');
      // Full auto still prompts for secret-exposing commands via forcePrompt in agentTools.
      expect(evaluatePermission('full_auto', risk, false), command).toBe('auto');
    }
  });

  it('keeps ordinary read-only commands auto-approved', () => {
    for (const command of [
      'cat src/app.ts',
      'cat *.ts',
      'ls src',
      'git status',
      'git diff',
      'git log --oneline -5',
    ]) {
      expect(isReadOnlyShellCommand(command), command).toBe(true);
      expect(getToolRisk('run_command', { command }, false), command).toBe('read');
    }
  });
});

describe('.git metadata path guard', () => {
  it('rejects reading or writing .git internals', () => {
    for (const path of [
      '.git',
      '.git/config',
      '.git/hooks/pre-commit',
      'sub/.git/config',
      '.GIT/config',
      '.git./config',
      '.git /config',
      '.git\\config',
    ]) {
      expect(() => resolveWorkspacePath('/repo', path), path).toThrow(/\.git metadata is blocked/);
    }
  });

  it('still allows lookalike names', () => {
    expect(resolveWorkspacePath('/repo', '.gitignore')).toBe('/repo/.gitignore');
    expect(resolveWorkspacePath('/repo', '.gitattributes')).toBe('/repo/.gitattributes');
    expect(resolveWorkspacePath('/repo', 'src/.github/workflow.yml')).toBe(
      '/repo/src/.github/workflow.yml',
    );
    expect(resolveWorkspacePath('/repo', 'docs/git/config.md')).toBe('/repo/docs/git/config.md');
  });
});
