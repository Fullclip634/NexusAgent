import { describe, expect, it } from 'vitest';
import { classifyToolActivity } from '../providers/toolActivity';
import { createClaudeStreamState, handleClaudeJsonLine } from '../providers/claudeCli';
import { createGeminiStreamState, handleGeminiStreamLine } from '../providers/geminiCli';
import { createOpenCodeStreamState, handleOpenCodeStreamLine } from '../providers/opencodeCli';
import { createCopilotStreamState, handleCopilotStreamLine } from '../providers/copilotCli';
import { createPiStreamState, handlePiStreamLine } from '../providers/piCli';
import { createHermesStreamState, handleHermesStreamLine } from '../providers/hermesCli';
import { createClineStreamState, handleClineStreamLine } from '../providers/clineCli';
import {
  createAntigravityStreamState,
  handleAntigravityStreamLine,
} from '../providers/antigravityCli';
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

describe('per-provider CLI parsers use the shared web-tool activity', () => {
  const activityChunks = (chunks: StreamChunk[]) =>
    chunks
      .filter((chunk) => chunk.type === 'activity' && Boolean(chunk.activity))
      .map((chunk) => chunk.activity!);

  it('OpenCode (and Kilo) websearch / webfetch tools', () => {
    const state = createOpenCodeStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);
    handleOpenCodeStreamLine(
      JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'websearch',
          callID: 'oc1',
          state: { status: 'running', input: { query: 'open code docs' } },
        },
      }),
      state,
      push,
    );
    handleOpenCodeStreamLine(
      JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'websearch',
          callID: 'oc1',
          state: { status: 'completed', input: { query: 'open code docs' } },
        },
      }),
      state,
      push,
    );
    handleOpenCodeStreamLine(
      JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'webfetch',
          callID: 'oc2',
          state: { status: 'running', input: { url: 'https://example.com/a' } },
        },
      }),
      state,
      push,
    );
    const activities = activityChunks(chunks);
    expect(activities[0]).toMatchObject({
      id: 'oc1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'open code docs',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'oc1',
      kind: 'search',
      label: 'Searching the web',
      status: 'done',
    });
    expect(activities[2]).toMatchObject({
      id: 'oc2',
      kind: 'search',
      label: 'Reading page',
      detail: 'example.com',
    });
  });

  it('Copilot tool.execution_start / complete events', () => {
    const state = createCopilotStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);
    handleCopilotStreamLine(
      JSON.stringify({
        type: 'tool.execution_start',
        data: {
          toolName: 'web_fetch',
          toolCallId: 'cp1',
          input: { url: 'https://docs.example.com/page' },
        },
      }),
      state,
      push,
    );
    handleCopilotStreamLine(
      JSON.stringify({
        type: 'tool.execution_complete',
        data: { toolName: 'web_fetch', toolCallId: 'cp1', result: { content: 'ok' } },
      }),
      state,
      push,
    );
    const activities = activityChunks(chunks);
    expect(activities[0]).toMatchObject({
      id: 'cp1',
      kind: 'search',
      label: 'Reading page',
      detail: 'docs.example.com',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'cp1',
      kind: 'search',
      label: 'Reading page',
      status: 'done',
    });
  });

  it('Pi tool_execution_start / end events', () => {
    const state = createPiStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);
    handlePiStreamLine(
      JSON.stringify({
        type: 'tool_execution_start',
        toolName: 'web_search',
        toolCallId: 'pi1',
        args: { query: 'pi coding agent' },
      }),
      state,
      push,
    );
    handlePiStreamLine(
      JSON.stringify({
        type: 'tool_execution_end',
        toolName: 'web_search',
        toolCallId: 'pi1',
        isError: false,
        result: { content: [{ type: 'text', text: 'results' }] },
      }),
      state,
      push,
    );
    const activities = activityChunks(chunks);
    expect(activities[0]).toMatchObject({
      id: 'pi1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'pi coding agent',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'pi1',
      kind: 'search',
      label: 'Searching the web',
      status: 'done',
    });
  });

  it('Hermes tool_use / tool_result events', () => {
    const state = createHermesStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);
    handleHermesStreamLine(
      JSON.stringify({
        type: 'tool_use',
        name: 'web_fetch',
        input: { url: 'https://example.org/docs' },
        tool_call_id: 'h1',
      }),
      state,
      push,
    );
    handleHermesStreamLine(
      JSON.stringify({
        type: 'tool_result',
        name: 'web_fetch',
        output: 'page text',
        tool_call_id: 'h1',
      }),
      state,
      push,
    );
    const activities = activityChunks(chunks);
    expect(activities[0]).toMatchObject({
      id: 'h1',
      kind: 'search',
      label: 'Reading page',
      detail: 'example.org',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'h1',
      kind: 'search',
      label: 'Reading page',
      status: 'done',
    });
  });

  it('Cline agent_event tool content events', () => {
    const state = createClineStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);
    handleClineStreamLine(
      JSON.stringify({
        type: 'agent_event',
        event: {
          type: 'content_start',
          contentType: 'tool',
          contentIndex: 0,
          toolName: 'web_search',
        },
      }),
      state,
      push,
    );
    handleClineStreamLine(
      JSON.stringify({
        type: 'agent_event',
        event: {
          type: 'content_end',
          contentType: 'tool',
          contentIndex: 0,
          toolName: 'web_search',
          input: { query: 'cline search' },
          output: 'results',
        },
      }),
      state,
      push,
    );
    const activities = activityChunks(chunks);
    expect(activities[0]).toMatchObject({
      id: 'tool:0',
      kind: 'search',
      label: 'Searching the web',
      status: 'running',
    });
    expect(activities[activities.length - 1]).toMatchObject({
      id: 'tool:0',
      kind: 'search',
      label: 'Searching the web',
      detail: 'cline search',
      status: 'done',
    });
  });

  it('Antigravity step_update tool steps', () => {
    const state = createAntigravityStreamState();
    const chunks: StreamChunk[] = [];
    const push = (chunk: StreamChunk) => chunks.push(chunk);
    handleAntigravityStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          tool_name: 'web_search',
          step_id: 'ag1',
          state: 'RUNNING',
          tool_info: { parameters: { query: 'agy search' } },
        },
      }),
      state,
      push,
    );
    handleAntigravityStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          tool_name: 'web_search',
          step_id: 'ag1',
          state: 'DONE',
          tool_info: { parameters: { query: 'agy search' } },
        },
      }),
      state,
      push,
    );
    const activities = activityChunks(chunks);
    expect(activities[0]).toMatchObject({
      id: 'ag1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'agy search',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'ag1',
      kind: 'search',
      label: 'Searching the web',
      detail: 'agy search',
      status: 'done',
    });
  });
});
