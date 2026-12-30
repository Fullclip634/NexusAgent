import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SUBAGENTS,
  buildAgentToolDefinition,
  buildSubagentSystemPrompt,
  extractMentionedSubagents,
  getRegisteredSubagents,
  parseAgentMarkdown,
  resolveSubagent,
  subagentsDisabledNote,
  type SubagentDefinition,
} from '../lib/subagents';
import { classifyToolActivity } from '../providers/toolActivity';
import { createCodexStreamState, handleCodexStreamLine } from '../providers/codexCli';
import {
  createAntigravityStreamState,
  handleAntigravityStreamLine,
} from '../providers/antigravityCli';
import type { StreamChunk } from '../providers/types';

const VALID_AGENT = `---
name: code-auditor
description: Reviews code for security issues and missing tests. Read-only.
tools:
  - read_file
  - search_files
model: claude-sonnet-5
maxTurns: 5
permissionMode: plan
---
You are a security-focused auditor. Report findings with file paths.
`;

describe('parseAgentMarkdown', () => {
  it('parses frontmatter, tools list, model, maxTurns and instructions', () => {
    const parsed = parseAgentMarkdown(VALID_AGENT, 'project', '/ws/.agents/agents/code-auditor.md', '.agents/agents/code-auditor.md');
    expect(parsed.error).toBeUndefined();
    expect(parsed.agent).toMatchObject({
      name: 'code-auditor',
      description: 'Reviews code for security issues and missing tests. Read-only.',
      tools: ['read_file', 'search_files'],
      model: 'claude-sonnet-5',
      maxTurns: 5,
      permissionMode: 'plan',
      source: 'project',
      relativePath: '.agents/agents/code-auditor.md',
    });
    expect(parsed.agent?.instructions).toContain('security-focused auditor');
  });

  it('accepts inline tool lists, folded descriptions and falls back to the file name', () => {
    const parsed = parseAgentMarkdown(
      '---\ndescription: >\n  Explains tricky code\n  in plain words\ntools: [read_file, "list_files"]\n---\nBody',
      'user',
      '/home/u/.nexus/agents/explainer.md',
      undefined,
      'explainer',
    );
    expect(parsed.agent).toMatchObject({
      name: 'explainer',
      description: 'Explains tricky code in plain words',
      tools: ['read_file', 'list_files'],
      source: 'user',
    });
  });

  it('parses isolation, mcpServers and skills extensions', () => {
    const parsed = parseAgentMarkdown(
      '---\nname: isolated-fixer\ndescription: Fix in isolation\nisolation: worktree\nmcpServers:[github, slack]\nskills:\n  - deploy-staging\n  - pdf-tools\n---\nBody',
      'project',
      '/ws/.agents/agents/isolated-fixer.md',
    );
    expect(parsed.agent).toMatchObject({
      isolation: 'worktree',
      mcpServers: ['github', 'slack'],
      skills: ['deploy-staging', 'pdf-tools'],
    });
    const ignored = parseAgentMarkdown(
      '---\nname: weird\ndescription: d\nisolation: docker\n---\nBody',
      'project',
      '/x.md',
    );
    expect(ignored.agent?.isolation).toBeUndefined();
  });

  it('skips agents that opt out of subagent spawning', () => {
    const parsed = parseAgentMarkdown(
      '---\nname: solo\ndescription: Main only\nsubagent: false\n---\nBody',
      'project',
      '/ws/.agents/agents/solo.md',
    );
    expect(parsed.skipped).toBe(true);
    expect(parsed.agent).toBeUndefined();
    expect(parsed.error).toBeUndefined();
  });

  it('reports clear errors for invalid definitions', () => {
    expect(parseAgentMarkdown('no frontmatter', 'project', '/x.md').error).toMatch(/frontmatter/);
    expect(parseAgentMarkdown('---\nname: a\n---\nBody', 'project', '/x.md').error).toMatch(/description/);
    expect(
      parseAgentMarkdown('---\nname: Bad Name!\ndescription: d\n---\nBody', 'project', '/x.md').error,
    ).toMatch(/lowercase slug/);
    expect(
      parseAgentMarkdown('---\nname: ok\ndescription: d\n---\n   \n', 'project', '/x.md').error,
    ).toMatch(/no instructions/);
  });
});

describe('subagent registry', () => {
  it('includes built-in explore, plan and general agents', () => {
    const names = BUILTIN_SUBAGENTS.map((a) => a.name);
    expect(names).toEqual(['explore', 'plan', 'general']);
    expect(BUILTIN_SUBAGENTS.find((a) => a.name === 'explore')?.tools).not.toContain('write_file');
  });

  it('lets project agents override user agents and built-ins with the same name', () => {
    const user: SubagentDefinition = {
      name: 'explore',
      description: 'user explore',
      instructions: 'u',
      source: 'user',
    };
    const project: SubagentDefinition = {
      name: 'explore',
      description: 'project explore',
      instructions: 'p',
      source: 'project',
    };
    const custom: SubagentDefinition = {
      name: 'code-auditor',
      description: 'audit',
      instructions: 'a',
      source: 'project',
    };
    const registered = getRegisteredSubagents([project, user, custom]);
    const names = registered.map((a) => a.name);
    expect(names).toEqual(['explore', 'plan', 'general', 'code-auditor']);
    expect(registered.find((a) => a.name === 'explore')?.description).toBe('project explore');
  });
});

describe('Agent tool definition', () => {
  it('lists the available subagent types and requires description + prompt', () => {
    const def = buildAgentToolDefinition(getRegisteredSubagents([]));
    expect(def?.name).toBe('Agent');
    const params = def?.parameters as {
      properties: { subagent_type: { enum: string[] }; description: unknown; prompt: unknown };
      required: string[];
    };
    expect(params.properties.subagent_type.enum).toEqual(['explore', 'plan', 'general']);
    expect(params.required).toEqual(['description', 'prompt']);
    expect(def?.description).toContain('explore');
  });

  it('advertises run_in_background in the tool schema', () => {
    const def = buildAgentToolDefinition(getRegisteredSubagents([]));
    const params = def?.parameters as { properties: Record<string, unknown> };
    expect(params.properties.run_in_background).toBeDefined();
    expect(def?.description).toContain('run_in_background');
  });

  it('returns null when no agents are available', () => {
    expect(buildAgentToolDefinition([])).toBeNull();
  });
});

describe('@agent mentions', () => {
  const agents = getRegisteredSubagents([
    {
      name: 'code-auditor',
      description: 'audit',
      instructions: 'a',
      source: 'project',
    },
  ]);

  it('extracts known agents from @mentions, case-insensitively and without duplicates', () => {
    expect(extractMentionedSubagents('Use @explore to map the routes', agents)).toEqual(['explore']);
    expect(
      extractMentionedSubagents('@code-auditor review this, @Explore map it, @explore again', agents),
    ).toEqual(['code-auditor', 'explore']);
    expect(extractMentionedSubagents('Please use @explore.', agents)).toEqual(['explore']);
    expect(extractMentionedSubagents('Start with @general...', agents)).toEqual(['general']);
  });

  it('ignores file mentions and unknown @names', () => {
    expect(
      extractMentionedSubagents(
        '@src/server.ts @README.md @explore.md @explore._tmp @nobody @explore',
        agents,
      ),
    ).toEqual(['explore']);
    expect(extractMentionedSubagents('email me at foo@explore.com', agents)).toEqual([]);
  });
});

describe('resolveSubagent', () => {
  const agents = getRegisteredSubagents([]);
  it('defaults to general when no type is given', () => {
    expect(resolveSubagent(agents).agent?.name).toBe('general');
    expect(resolveSubagent(agents, '').agent?.name).toBe('general');
  });
  it('resolves case-insensitively and reports unknown agents with the allowed list', () => {
    expect(resolveSubagent(agents, 'EXPLORE').agent?.name).toBe('explore');
    const unknown = resolveSubagent(agents, 'nope');
    expect(unknown.agent).toBeUndefined();
    expect(unknown.error).toContain('explore, plan, general');
  });
});

describe('subagent prompts', () => {
  it('tells the subagent it is isolated, cannot spawn subagents and must return a summary', () => {
    const prompt = buildSubagentSystemPrompt(BUILTIN_SUBAGENTS[0], {
      workspacePath: '/ws',
      permissionMode: 'plan',
      toolNames: ['read_file', 'search_files'],
      rulesBlock: 'Workspace rules...',
      model: 'demo-model',
    });
    expect(prompt).toContain('"explore" subagent');
    expect(prompt).toContain('isolated context');
    expect(prompt).toContain('Do not spawn or delegate to other subagents');
    expect(prompt).toContain('Workspace folder: /ws');
    expect(prompt).toContain('Permission mode: plan');
    expect(prompt).toContain('Tools available to you: read_file, search_files');
    expect(prompt).toContain('Workspace rules...');
  });

  it('allows one level of nested delegation when canNest is true', () => {
    const prompt = buildSubagentSystemPrompt(BUILTIN_SUBAGENTS[2], {
      workspacePath: '/ws',
      permissionMode: 'ask',
      toolNames: ['read_file', 'Agent'],
      canNest: true,
      model: 'demo-model',
    });
    expect(prompt).toContain('You may delegate one self-contained subtask to a nested subagent');
    expect(prompt).not.toContain('Do not spawn or delegate to other subagents');
  });

  it('includes preloaded skills when provided', () => {
    const prompt = buildSubagentSystemPrompt(BUILTIN_SUBAGENTS[2], {
      workspacePath: '/ws',
      permissionMode: 'ask',
      toolNames: ['read_file'],
      skillsBlock: '--- Skill: deploy-staging ---\nRun the checklist.',
      model: 'demo-model',
    });
    expect(prompt).toContain('Preloaded skills:');
    expect(prompt).toContain('--- Skill: deploy-staging ---');
  });

  it('explains how to enable subagents when they are gated off', () => {
    const note = subagentsDisabledNote();
    expect(note).toContain('@explore');
    expect(note).toContain('/subagent');
  });
});

describe('subagent tool classification (CLI pass-through)', () => {
  it('maps Claude Code Task/Agent, Antigravity and Codex subagent tools to the subagent kind', () => {
    expect(
      classifyToolActivity('Task', {
        description: 'Audit auth',
        subagent_type: 'code-auditor',
        prompt: 'Review src/auth',
      }),
    ).toEqual({ kind: 'subagent', label: 'Subagent · code-auditor', detail: 'Audit auth' });
    expect(classifyToolActivity('Agent', { prompt: 'Find the health route' })).toEqual({
      kind: 'subagent',
      label: 'Subagent',
      detail: 'Find the health route',
    });
    expect(
      classifyToolActivity('invoke_subagent', { subagent: 'research', prompt: 'Map routes' }),
    ).toEqual({ kind: 'subagent', label: 'Subagent · research', detail: 'Map routes' });
    expect(
      classifyToolActivity('define_subagent', { name: 'helper', description: 'Temporary helper' }),
    ).toEqual({ kind: 'subagent', label: 'Subagent · helper', detail: 'Temporary helper' });
    expect(classifyToolActivity('collab_tool_call', { role: 'reviewer', message: 'Check tests' })).toEqual({
      kind: 'subagent',
      label: 'Subagent · reviewer',
      detail: 'Check tests',
    });
    // Web and local search keep their own kinds.
    expect(classifyToolActivity('WebSearch', { query: 'x' }).kind).toBe('web');
    expect(classifyToolActivity('search_files', { pattern: 'x' }).kind).toBe('tool');
  });

  it('Codex collab_tool_call start/completed emits subagent activities', () => {
    const state = createCodexStreamState();
    const chunks: StreamChunk[] = [];
    handleCodexStreamLine(
      JSON.stringify({
        type: 'item.started',
        item: {
          type: 'collab_tool_call',
          id: 'collab-1',
          tool: 'code-auditor',
          description: 'Audit auth',
        },
      }),
      state,
      (c) => chunks.push(c),
    );
    handleCodexStreamLine(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'collab_tool_call', id: 'collab-1', tool: 'code-auditor' },
      }),
      state,
      (c) => chunks.push(c),
    );
    const activities = chunks.filter((c) => c.type === 'activity').map((c) => c.activity);
    expect(activities[0]).toMatchObject({
      id: 'collab-1',
      kind: 'subagent',
      label: 'Subagent · code-auditor',
      detail: 'Audit auth',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({ id: 'collab-1', kind: 'subagent', status: 'done' });
  });

  it('Antigravity invoke_subagent emits a subagent activity and surfaces errors', () => {
    const state = createAntigravityStreamState();
    const chunks: StreamChunk[] = [];
    handleAntigravityStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_id: 'st-1',
          step_type: 'tool',
          tool_name: 'invoke_subagent',
          state: 'RUNNING',
          tool_info: {
            parameters: { subagent: 'research', prompt: 'Find API routes' },
          },
        },
      }),
      state,
      (c) => chunks.push(c),
    );
    handleAntigravityStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_id: 'st-1',
          step_type: 'tool',
          tool_name: 'invoke_subagent',
          state: 'ERROR',
          tool_info: {
            parameters: { subagent: 'research', prompt: 'Find API routes' },
            error: { message: 'approval required in headless mode' },
          },
        },
      }),
      state,
      (c) => chunks.push(c),
    );
    const activities = chunks.filter((c) => c.type === 'activity').map((c) => c.activity);
    expect(activities[0]).toMatchObject({
      id: 'st-1',
      kind: 'subagent',
      label: 'Subagent · research',
      detail: 'Find API routes',
      status: 'running',
    });
    expect(activities[1]).toMatchObject({
      id: 'st-1',
      kind: 'subagent',
      status: 'error',
      detail: 'approval required in headless mode',
    });
  });
});
