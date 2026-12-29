import { describe, expect, it } from 'vitest';
import { buildAnthropicTools } from '../providers/anthropic';
import { buildResponsesTools } from '../providers/openai';
import { buildGeminiTools } from '../providers/gemini';
import { supportsNativeWebSearch } from '../providers/registry';
import {
  filterBuiltinToolsForNativeSearch,
  getBuiltinToolDefinitions,
} from '../lib/agentTools';
import type { AgentToolDefinition } from '../providers/types';

const sampleTool: AgentToolDefinition = {
  name: 'read_file',
  description: 'Read a file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

describe('provider-native web search', () => {
  it('is available for Anthropic, Gemini and OpenAI Responses only', () => {
    expect(supportsNativeWebSearch('anthropic', undefined)).toBe(true);
    expect(supportsNativeWebSearch('gemini', 'chat_completions')).toBe(true);
    expect(supportsNativeWebSearch('openai', 'responses')).toBe(true);
    expect(supportsNativeWebSearch('openai', 'chat_completions')).toBe(false);
    expect(supportsNativeWebSearch('openai', undefined)).toBe(false);
    expect(supportsNativeWebSearch('custom', 'responses')).toBe(false);
    expect(supportsNativeWebSearch('openai-compatible:deepseek', 'responses')).toBe(false);
  });

  it('adds the server-side search tool to each provider request', () => {
    const anthropic = buildAnthropicTools([sampleTool], true);
    expect(anthropic[0]).toMatchObject({ name: 'read_file' });
    expect(anthropic[1]).toMatchObject({
      type: 'web_search_20250305',
      name: 'web_search',
      max_uses: 5,
    });
    expect(buildAnthropicTools([sampleTool], false)).toHaveLength(1);
    expect(buildAnthropicTools([], true)).toHaveLength(1);

    const responses = buildResponsesTools([sampleTool], true);
    expect(responses?.[0]).toMatchObject({ type: 'function', name: 'read_file' });
    expect(responses?.[1]).toEqual({ type: 'web_search' });
    expect(buildResponsesTools([sampleTool], false)).toHaveLength(1);
    expect(buildResponsesTools([], false)).toBeUndefined();
    expect(buildResponsesTools([], true)).toEqual([{ type: 'web_search' }]);

    const gemini = buildGeminiTools([sampleTool], true);
    expect((gemini?.[0] as { functionDeclarations?: unknown[] })?.functionDeclarations).toHaveLength(1);
    expect(gemini?.[1]).toEqual({ googleSearch: {} });
    expect(buildGeminiTools([sampleTool], false)).toHaveLength(1);
    expect(buildGeminiTools([], false)).toBeUndefined();
    expect(buildGeminiTools([], true)).toEqual([{ googleSearch: {} }]);
  });

  it('replaces the built-in web tools when native search is active', () => {
    const builtin = getBuiltinToolDefinitions('auto_edit');
    expect(builtin.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['web_search', 'web_fetch']),
    );
    expect(filterBuiltinToolsForNativeSearch(builtin, false)).toBe(builtin);
    const filtered = filterBuiltinToolsForNativeSearch(builtin, true).map((tool) => tool.name);
    expect(filtered).not.toContain('web_search');
    expect(filtered).not.toContain('web_fetch');
    // Workspace tools stay available.
    expect(filtered).toContain('read_file');
    expect(filtered).toContain('run_command');
  });
});
