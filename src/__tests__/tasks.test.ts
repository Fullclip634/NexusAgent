import { describe, expect, it } from 'vitest';
import {
  executeAgentTool,
  getBuiltinToolDefinitions,
  type AgentToolContext,
} from '../lib/agentTools';
import { getToolRisk } from '../lib/permissions';
import {
  normalizeTaskList,
  normalizeTaskStatus,
  tasksFromClaudeTodoWrite,
  tasksFromCodexTodoList,
  tasksFromOpenCodeTodos,
} from '../lib/tasks';
import {
  createClaudeStreamState,
  handleClaudeJsonLine,
} from '../providers/claudeCli';
import {
  createCodexStreamState,
  handleCodexStreamLine,
} from '../providers/codexCli';
import {
  createOpenCodeStreamState,
  handleOpenCodeStreamLine,
} from '../providers/opencodeCli';
import type { StreamChunk } from '../providers/types';

function planToolContext(overrides: Partial<AgentToolContext> = {}): AgentToolContext {
  return {
    workspacePath: '/tmp/workspace',
    permissionMode: 'plan',
    sessionGrants: new Set(),
    requestApproval: async () => {
      throw new Error('update_tasks must never request approval');
    },
    ...overrides,
  };
}

describe('update_tasks tool', () => {
  it('is advertised in every permission mode and classified as read-only', () => {
    for (const mode of ['plan', 'ask', 'auto_edit', 'full_auto'] as const) {
      const defs = getBuiltinToolDefinitions(mode);
      expect(defs.map((d) => d.name)).toContain('update_tasks');
    }
    const def = getBuiltinToolDefinitions('plan').find((d) => d.name === 'update_tasks');
    const schema = def?.parameters as {
      properties?: { tasks?: { items?: { properties?: { status?: { enum?: string[] } } } } };
    };
    expect(schema.properties?.tasks?.items?.properties?.status?.enum).toEqual([
      'pending',
      'in_progress',
      'done',
    ]);
    expect(getToolRisk('update_tasks', {}, false)).toBe('read');
  });

  it('works in Plan mode without approval and returns the normalized checklist', async () => {
    const out = await executeAgentTool(
      'update_tasks',
      {
        tasks: [
          { content: '  Read the code  ', status: 'in_progress' },
          { content: 'Write tests', status: 'pending' },
          { content: 'Run tests', status: 'completed' },
        ],
      },
      planToolContext(),
    );
    expect(out.isError).toBeUndefined();
    expect(out.content).toBe('Task checklist updated: 1 of 3 done.');
    expect(out.tasks).toEqual([
      { id: 'task-1', content: 'Read the code', status: 'in_progress' },
      { id: 'task-2', content: 'Write tests', status: 'pending' },
      { id: 'task-3', content: 'Run tests', status: 'done' },
    ]);
  });

  it('rejects malformed input and clears the list on an explicit empty array', async () => {
    const bad = await executeAgentTool('update_tasks', { tasks: 'nope' }, planToolContext());
    expect(bad.isError).toBe(true);
    expect(bad.tasks).toBeUndefined();

    const empty = await executeAgentTool('update_tasks', { tasks: [] }, planToolContext());
    expect(empty.isError).toBeUndefined();
    expect(empty.tasks).toEqual([]);
    expect(empty.content).toBe('Task checklist cleared.');
  });

  it('never turns unfinished or unknown states into done', async () => {
    expect(normalizeTaskStatus('failed')).toBe('pending');
    expect(normalizeTaskStatus('error')).toBe('pending');
    expect(normalizeTaskStatus('cancelled')).toBe('pending');
    expect(normalizeTaskStatus('in_progress')).toBe('in_progress');
    expect(normalizeTaskStatus('completed')).toBe('done');

    const out = await executeAgentTool(
      'update_tasks',
      {
        tasks: [
          { content: 'Still running', status: 'in_progress' },
          { content: 'Not started', status: 'pending' },
          { content: 'Broke', status: 'failed' },
        ],
      },
      planToolContext(),
    );
    expect(out.tasks?.map((t) => t.status)).toEqual(['in_progress', 'pending', 'pending']);

    // A cancelled/aborted run returns an error and leaves the previous snapshot untouched.
    const previous = out.tasks;
    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await executeAgentTool(
      'update_tasks',
      { tasks: [{ content: 'Should not apply', status: 'done' }] },
      planToolContext({ signal: aborted.signal }),
    );
    expect(cancelled.isError).toBe(true);
    expect(cancelled.tasks).toBeUndefined();
    expect(previous?.map((t) => t.status)).toEqual(['in_progress', 'pending', 'pending']);
  });
});

describe('task list normalization', () => {
  it('drops blank items, caps the list, and rejects unusable input', () => {
    expect(normalizeTaskList([{ content: '  ', status: 'done' }])).toBeNull();
    expect(normalizeTaskList([{ content: 'ok', status: 'pending' }, null, 3])).toHaveLength(1);
    const many = Array.from({ length: 80 }, (_, i) => ({
      content: `Task ${i}`,
      status: 'pending',
    }));
    expect(normalizeTaskList(many)).toHaveLength(50);
    expect(normalizeTaskList('not an array')).toBeNull();
  });

  it('maps Claude TodoWrite, Codex todo_list, and OpenCode todowrite payloads', () => {
    expect(
      tasksFromClaudeTodoWrite({
        todos: [
          { content: 'Inspect', status: 'completed', activeForm: 'Inspecting' },
          { content: 'Patch', status: 'in_progress' },
          { content: 'Verify', status: 'pending' },
        ],
      })?.map((t) => t.status),
    ).toEqual(['done', 'in_progress', 'pending']);

    expect(
      tasksFromCodexTodoList([
        { text: 'Done step', completed: true },
        { text: 'Open step', completed: false },
      ])?.map((t) => [t.content, t.status]),
    ).toEqual([
      ['Done step', 'done'],
      ['Open step', 'pending'],
    ]);

    expect(
      tasksFromOpenCodeTodos({
        todos: [
          { content: 'One', status: 'completed' },
          { content: 'Two', status: 'in_progress' },
          { content: 'Dropped', status: 'cancelled' },
        ],
      })?.map((t) => [t.content, t.status]),
    ).toEqual([
      ['One', 'done'],
      ['Two', 'in_progress'],
    ]);
  });
});

describe('CLI todo event mapping', () => {
  it('maps Claude stream-json TodoWrite tool_use blocks to a tasks chunk', () => {
    const chunks: StreamChunk[] = [];
    const state = createClaudeStreamState();
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'TodoWrite',
              input: {
                todos: [
                  { content: 'Read files', status: 'completed' },
                  { content: 'Edit code', status: 'in_progress' },
                ],
              },
            },
          ],
        },
      }),
      state,
      (chunk) => chunks.push(chunk),
      () => undefined,
    );
    const tasksChunk = chunks.find((c) => c.type === 'tasks');
    expect(tasksChunk?.tasks?.map((t) => [t.content, t.status])).toEqual([
      ['Read files', 'done'],
      ['Edit code', 'in_progress'],
    ]);
  });

  it('maps Codex exec todo_list items to a tasks chunk', () => {
    const chunks: StreamChunk[] = [];
    const state = createCodexStreamState();
    handleCodexStreamLine(
      JSON.stringify({
        type: 'item.updated',
        item: {
          type: 'todo_list',
          items: [
            { text: 'Step one', completed: true },
            { text: 'Step two', completed: false },
          ],
        },
      }),
      state,
      (chunk) => chunks.push(chunk),
    );
    const tasksChunk = chunks.find((c) => c.type === 'tasks');
    expect(tasksChunk?.tasks?.map((t) => [t.content, t.status])).toEqual([
      ['Step one', 'done'],
      ['Step two', 'pending'],
    ]);
  });

  it('maps OpenCode todowrite tool_use events to a tasks chunk', () => {
    const chunks: StreamChunk[] = [];
    const state = createOpenCodeStreamState();
    handleOpenCodeStreamLine(
      JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'todowrite',
          state: {
            status: 'completed',
            input: {
              todos: [
                { content: 'Plan', status: 'completed' },
                { content: 'Build', status: 'in_progress' },
              ],
            },
          },
        },
      }),
      state,
      (chunk) => chunks.push(chunk),
    );
    const tasksChunk = chunks.find((c) => c.type === 'tasks');
    expect(tasksChunk?.tasks?.map((t) => [t.content, t.status])).toEqual([
      ['Plan', 'done'],
      ['Build', 'in_progress'],
    ]);
  });

  it('does not emit tasks for unrelated tool calls', () => {
    const claudeChunks: StreamChunk[] = [];
    handleClaudeJsonLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }],
        },
      }),
      createClaudeStreamState(),
      (chunk) => claudeChunks.push(chunk),
      () => undefined,
    );
    expect(claudeChunks.some((c) => c.type === 'tasks')).toBe(false);

    const codexChunks: StreamChunk[] = [];
    handleCodexStreamLine(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: 0 },
      }),
      createCodexStreamState(),
      (chunk) => codexChunks.push(chunk),
    );
    expect(codexChunks.some((c) => c.type === 'tasks')).toBe(false);

    const openCodeChunks: StreamChunk[] = [];
    handleOpenCodeStreamLine(
      JSON.stringify({
        type: 'tool_use',
        part: { tool: 'bash', state: { status: 'completed', input: { command: 'ls' } } },
      }),
      createOpenCodeStreamState(),
      (chunk) => openCodeChunks.push(chunk),
    );
    expect(openCodeChunks.some((c) => c.type === 'tasks')).toBe(false);
  });
});
