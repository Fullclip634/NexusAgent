import { describe, expect, it } from 'vitest';
import { classifyToolActivity } from '../providers/toolActivity';
import { createClaudeStreamState, handleClaudeJsonLine } from '../providers/claudeCli';
import { createGeminiStreamState, handleGeminiStreamLine } from '../providers/geminiCli';
import type { StreamChunk } from '../providers/types';

describe('classifyToolActivity', () => {
  it('maps every web-search tool name to the shared Searching the web activity', () => {
    for (const name of ['WebSearch', 'web_search', 'search_web', 'google_search', 'browser.search']) {
      const result = classifyToolActivity(name, { query: 'latest rust release' });
      expect(result).toEqual({
        kind: 'search',
        label: 'Searching the web',
        detail: 'latest rust release',
      });
    }
    expect(classifyToolActivity('web_search', { q: 'node 22' }).detail).toBe('node 22');
  });

  it('maps page-reading tools to Reading page with the host or URL', () => {
    const fetch = classifyToolActivity('WebFetch', { url: 'https://docs.example.com/guide/page' });
    expect(fetch).toEqual({ kind: 'search', label: 'Reading page', detail: 'docs.example.com' });
    expect(classifyToolActivity('playwright_navigate', { url: 'https://www.example.org/' })).toEqual({
      kind: 'search',
      label: 'Reading page',
      detail: 'example.org',
    });
    expect(classifyToolActivity('read_url', { url: 'not a url' }).detail).toBe('not a url');
  });

  it('leaves ordinary tools unchanged and truncates long details', () => {
    expect(classifyToolActivity('read_file', { path: 'src/a.ts' })).toEqual({
      kind: 'tool',
      label: 'read_file',
    });
    const long = classifyToolActivity('web_search', { query: 'x'.repeat(400) });
    expect(long.detail?.length).toBe(140);
    expect(long.detail?.endsWith('…')).toBe(true);
  });
});

describe('CLI stream parsers use the shared web-tool activity', () => {
  it('Claude WebSearch/WebFetch emit search activity and finish on the tool result', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);

    handleClaudeJsonLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'WebSearch', input: {} },
        },
      }),
      state,
      push,
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'toolu_1', name: 'WebSearch', input: { query: 'rust 2026' } },
          ],
        },
      }),
      state,
      push,
      () => {},
    );
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: '1. Rust results...' },
          ],
        },
      }),
      state,
      push,
      () => {},
    );

    const activities = chunks
      .filter((chunk) => chunk.type === 'activity' && Boolean(chunk.activity))
      .map((chunk) => chunk.activity!);
    expect(activities.length).toBeGreaterThanOrEqual(3);
    expect(activities[0]).toMatchObject({
      id: 'toolu_1',
      kind: 'search',
      label: 'Searching the web',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'toolu_1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'rust 2026',
    });
    const finished = activities[activities.length - 1];
    expect(finished).toMatchObject({
      id: 'toolu_1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'rust 2026',
      status: 'done',
    });

    // A page-reading tool maps to Reading page.
    const fetchChunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_2',
              name: 'WebFetch',
              input: { url: 'https://example.com/article' },
            },
          ],
        },
      }),
      state,
      (chunk) => fetchChunks.push(chunk),
      () => {},
    );
    const fetchActivity = fetchChunks.find(
      (chunk) => chunk.type === 'activity' && Boolean(chunk.activity),
    );
    expect(fetchActivity?.activity).toMatchObject({
      kind: 'search',
      label: 'Reading page',
      detail: 'example.com',
    });
  });

  it('Gemini google_web_search emits search activity with the query and finishes done', () => {
    const state = createGeminiStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);

    handleGeminiStreamLine(
      JSON.stringify({
        type: 'tool_use',
        tool_id: 'g1',
        tool_name: 'google_web_search',
        parameters: { query: 'nexus agent release' },
      }),
      state,
      push,
      'stdout',
    );
    handleGeminiStreamLine(
      JSON.stringify({
        type: 'tool_use',
        tool_id: 'g2',
        tool_name: 'web_fetch',
        parameters: { url: 'https://example.com/docs' },
      }),
      state,
      push,
      'stdout',
    );
    handleGeminiStreamLine(
      JSON.stringify({
        type: 'tool_result',
        tool_id: 'g1',
        tool_name: 'google_web_search',
        status: 'success',
        output: 'results',
      }),
      state,
      push,
      'stdout',
    );

    const activities = chunks
      .filter((chunk) => chunk.type === 'activity' && Boolean(chunk.activity))
      .map((chunk) => chunk.activity!);
    expect(activities[0]).toMatchObject({
      id: 'g1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'nexus agent release',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'g2',
      kind: 'search',
      label: 'Reading page',
      detail: 'example.com',
      status: 'running',
    });
    expect(activities[2]).toMatchObject({
      id: 'g1',
      kind: 'search',
      label: 'Searching the web',
      status: 'done',
    });
  });
});
