import { describe, expect, it } from 'vitest';
import { APP_HELP_PROMPT, APP_HELP_SECTIONS } from '../lib/appHelp';
import { buildEffectiveSystemPrompt } from '../providers/prompts';

describe('built-in app help', () => {
  it('has unique section ids and non-empty content', () => {
    const ids = APP_HELP_SECTIONS.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of APP_HELP_SECTIONS) {
      expect(section.title.trim().length).toBeGreaterThan(0);
      expect(section.summary.trim().length).toBeGreaterThan(0);
      expect(section.points.length).toBeGreaterThan(0);
      for (const point of section.points) {
        expect(point.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('covers the facts new users ask about', () => {
    for (const fact of [
      'OpenRouter',
      'Ollama',
      'Claude Code',
      'Plan (read-only)',
      'Ask before edits',
      'Allow once',
      'MCP Servers',
      'Ctrl/Cmd + K',
      '/compact',
      'Sign in needed',
      'keychain',
      'Settings, tab by tab',
      'Local AI apps',
      'Agent & Behavior',
      'Base URL',
      'Temperature',
      'Reasoning effort',
      'Max tool rounds',
    ]) {
      expect(APP_HELP_PROMPT).toContain(fact);
    }
  });

  it('is injected into every system prompt, before user instructions', () => {
    const workspace = { workspacePath: null, fileTreeSummary: [], attachedFiles: [] };
    for (const mode of ['agentic', 'chat'] as const) {
      const prompt = buildEffectiveSystemPrompt(mode, 'Prefer short answers.', workspace);
      expect(prompt).toContain(APP_HELP_PROMPT);
      expect(prompt.indexOf(APP_HELP_PROMPT)).toBeLessThan(
        prompt.indexOf('Additional user instructions'),
      );
    }

    const cliPrompt = buildEffectiveSystemPrompt('agentic', '', workspace, 'CLI base');
    expect(cliPrompt).toContain(APP_HELP_PROMPT);
    expect(cliPrompt.indexOf('CLI base')).toBeLessThan(cliPrompt.indexOf(APP_HELP_PROMPT));
  });
});
