import { describe, expect, it } from 'vitest';
import {
  APP_HELP_PROMPT,
  APP_HELP_SECTIONS,
  APP_HELP_SUMMARY,
  searchAppHelp,
} from '../lib/appHelp';
import { executeAgentTool, getAppHelpToolDefinition } from '../lib/agentTools';
import {
  NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT,
  NATIVE_TOOLS_SYSTEM_PROMPT,
} from '../providers/prompts';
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

  it('keeps the full guide out of every system prompt and injects only the compact summary', () => {
    const workspace = { workspacePath: null, fileTreeSummary: [], attachedFiles: [] };
    for (const mode of ['agentic', 'chat'] as const) {
      const prompt = buildEffectiveSystemPrompt(mode, 'Prefer short answers.', workspace);
      expect(prompt).toContain(APP_HELP_SUMMARY);
      expect(prompt).toContain('get_app_help');
      // The 13 KB guide must never be paid for on every message again.
      expect(prompt).not.toContain(APP_HELP_PROMPT);
      expect(APP_HELP_SUMMARY.length).toBeLessThan(1200);
      expect(prompt.indexOf(APP_HELP_SUMMARY)).toBeLessThan(
        prompt.indexOf('Additional user instructions'),
      );
    }

    const cliPrompt = buildEffectiveSystemPrompt('agentic', '', workspace, 'CLI base');
    expect(cliPrompt).toContain(APP_HELP_SUMMARY);
    expect(cliPrompt).not.toContain(APP_HELP_PROMPT);
    expect(cliPrompt.indexOf('CLI base')).toBeLessThan(cliPrompt.indexOf(APP_HELP_SUMMARY));
  });

  it('keeps native system prompts compact and omits tool/thinking bloat without a workspace', () => {
    expect(NATIVE_TOOLS_SYSTEM_PROMPT).not.toContain('<thinking>');
    expect(NATIVE_TOOLS_SYSTEM_PROMPT.length).toBeLessThan(1800);
    expect(NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT).not.toContain('<thinking>');
    expect(NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT).not.toContain('apply_patch with unified');
    expect(NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT.length).toBeLessThan(
      NATIVE_TOOLS_SYSTEM_PROMPT.length,
    );
    expect(APP_HELP_SUMMARY.length).toBeLessThan(500);
  });

  it('serves relevant guide sections on demand via get_app_help', () => {
    const openrouter = searchAppHelp('How do I add an OpenRouter key?');
    expect(openrouter).toContain('OpenRouter');
    expect(searchAppHelp('keyboard shortcuts')).toContain('Ctrl/Cmd + Shift + B');
    expect(searchAppHelp().length).toBeLessThanOrEqual(9100);
    const tool = getAppHelpToolDefinition();
    expect(tool.name).toBe('get_app_help');
    const params = tool.parameters as { properties?: Record<string, unknown> };
    expect(params.properties?.query).toBeDefined();
  });

  it('executes get_app_help as a read-only tool allowed in Plan mode', async () => {
    const result = await executeAgentTool(
      'get_app_help',
      { query: 'reasoning effort' },
      {
        workspacePath: null,
        permissionMode: 'plan',
        sessionGrants: new Set(),
        requestApproval: async () => 'allow',
        allowedToolNames: new Set(['get_app_help']),
      },
    );
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('Reasoning effort');
  });
});
