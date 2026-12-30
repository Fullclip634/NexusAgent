import type { AgentToolDefinition } from '../providers/types';
import type { PermissionMode } from './permissions';

export type SubagentSource = 'builtin' | 'project' | 'user';

/** A subagent definition: built-in, project (`.agents/agents/`) or user (`~/.nexus/agents/`). */
export interface SubagentDefinition {
  name: string;
  description: string;
  /** System prompt (markdown body for file agents). */
  instructions: string;
  /** Allowed tool names; undefined means "every tool available to a subagent". */
  tools?: string[];
  /** Optional model override for the subagent run. */
  model?: string;
  /** Optional permission mode override; defaults to the parent turn's mode. */
  permissionMode?: PermissionMode;
  maxTurns?: number;
  /** Run in a fresh Git worktree so edits never touch the parent's working tree. */
  isolation?: 'worktree';
  /** Optional MCP server allow-list (server names/ids); omitted = inherit all parent MCP tools. */
  mcpServers?: string[];
  /** Optional skill names preloaded into the subagent's system prompt. */
  skills?: string[];
  source: SubagentSource;
  /** Absolute path of the definition file (file agents only). */
  path?: string;
  relativePath?: string;
}

export const MAX_SUBAGENT_TURNS = 12;
export const DEFAULT_SUBAGENT_TURNS = 8;
/** Maximum subagent nesting depth (1 = top-level subagent; 2 = subagent can spawn one more level). */
export const MAX_SUBAGENT_DEPTH = 2;

const READ_ONLY_TOOL_NAMES = ['read_file', 'list_files', 'search_files', 'web_search', 'web_fetch'];

export const BUILTIN_SUBAGENTS: SubagentDefinition[] = [
  {
    name: 'explore',
    description:
      'Read-only codebase explorer: finds files, traces symbols and searches patterns, then reports what it found with file paths. Good for parallel research and noisy exploration.',
    instructions:
      'You are a read-only codebase explorer. Locate the relevant files, trace the real code paths and report concrete findings with relative file paths and symbol names. Never edit files or run shell commands. Prefer targeted searches and reads over broad scans.',
    tools: READ_ONLY_TOOL_NAMES,
    source: 'builtin',
  },
  {
    name: 'plan',
    description:
      'Read-only planner: inspects the code and returns a step-by-step implementation plan with risks, affected files and verification steps. Does not edit files.',
    instructions:
      'You are a software planner. Inspect the code read-only and return a concise, ordered implementation plan: affected files, key changes, risks and how to verify the result. Never edit files or run shell commands. Do not write the code itself.',
    tools: ['read_file', 'list_files', 'search_files'],
    source: 'builtin',
  },
  {
    name: 'general',
    description:
      'General-purpose worker for a self-contained subtask: can read, search, edit workspace files and run commands (subject to permissions), then returns a concise summary of what it did.',
    instructions:
      'You are a capable general-purpose worker. Complete the assigned subtask end to end using the available tools, verify your work where possible, and return a concise summary of what you changed, what you found and anything that still needs attention.',
    source: 'builtin',
  },
];

export interface ParsedAgentResult {
  agent?: SubagentDefinition;
  error?: string;
  /** True when the file is a valid agent that opts out of subagent spawning. */
  skipped?: boolean;
}

const VALID_PERMISSION_MODES: PermissionMode[] = ['plan', 'ask', 'auto_edit', 'full_auto'];
const NAME_RE = /^[a-z][a-z0-9_-]{0,39}$/;

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineList(value: string): string[] {
  const inner = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  return inner
    .split(',')
    .map((item) => stripQuotes(item))
    .filter(Boolean);
}

/**
 * Parses a Markdown subagent definition with YAML frontmatter
 * (`name`, `description`, optional `tools`, `model`, `permissionMode`, `maxTurns`, `subagent`).
 */
export function parseAgentMarkdown(
  content: string,
  source: 'project' | 'user',
  path: string,
  relativePath?: string,
  fallbackName?: string,
): ParsedAgentResult {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { error: 'missing YAML frontmatter (the file must start with ---)' };
  }
  const end = normalized.indexOf('\n---', 4);
  if (end < 0) {
    return { error: 'frontmatter is not closed with ---' };
  }
  const frontmatter = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\s*\n/, '').trim();
  const lines = frontmatter.split('\n');

  const fields: Record<string, string> = {};
  const listFields: Record<string, string[]> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const rawValue = match[2].trim();
    if (rawValue === '') {
      // Indented `- item` block list.
      const items: string[] = [];
      let j = i + 1;
      while (j < lines.length && /^\s+-\s+/.test(lines[j])) {
        items.push(stripQuotes(lines[j].replace(/^\s+-\s+/, '')));
        j += 1;
      }
      if (items.length > 0) {
        listFields[key] = items;
        i = j - 1;
      }
      continue;
    }
    if (rawValue === '>' || rawValue === '>-' || rawValue === '|' || rawValue === '|-') {
      const block: string[] = [];
      let j = i + 1;
      while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === '')) {
        block.push(lines[j].trim());
        j += 1;
      }
      fields[key] = block.filter(Boolean).join(rawValue.startsWith('|') ? '\n' : ' ');
      i = j - 1;
      continue;
    }
    fields[key] = stripQuotes(rawValue);
  }

  const rawName = (fields.name || fallbackName || '').trim().toLowerCase();
  if (!rawName || !NAME_RE.test(rawName)) {
    return {
      error: '`name` must be a lowercase slug (letters, digits, hyphens/underscores, max 40 chars)',
    };
  }
  const description = (fields.description ?? '').trim();
  if (!description) {
    return { error: '`description` is required' };
  }
  if ((fields.subagent ?? '').toLowerCase() === 'false') {
    return { skipped: true };
  }
  if (!body) {
    return { error: 'the agent has no instructions (the Markdown body is empty)' };
  }
  const listOrInline = (key: string): string[] | undefined =>
    listFields[key] ??
    (fields[key] !== undefined ? parseInlineList(fields[key]) : undefined);
  const tools = listOrInline('tools');
  const mcpServers = listOrInline('mcpservers');
  const skills = listOrInline('skills');
  const isolationRaw = (fields.isolation ?? '').trim().toLowerCase();
  const permissionModeRaw = (fields.permissionmode ?? '').trim().toLowerCase();
  const permissionMode = VALID_PERMISSION_MODES.includes(permissionModeRaw as PermissionMode)
    ? (permissionModeRaw as PermissionMode)
    : undefined;
  const maxTurnsRaw = Number.parseInt(fields.maxturns ?? '', 10);
  const maxTurns =
    Number.isFinite(maxTurnsRaw) && maxTurnsRaw > 0
      ? Math.min(MAX_SUBAGENT_TURNS, maxTurnsRaw)
      : undefined;

  return {
    agent: {
      name: rawName,
      description: description.slice(0, 500),
      instructions: body.slice(0, 20_000),
      ...(tools && tools.length > 0 ? { tools } : {}),
      ...(fields.model ? { model: fields.model.slice(0, 120) } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(maxTurns ? { maxTurns } : {}),
      ...(isolationRaw === 'worktree' ? { isolation: 'worktree' as const } : {}),
      ...(mcpServers && mcpServers.length > 0 ? { mcpServers } : {}),
      ...(skills && skills.length > 0 ? { skills } : {}),
      source,
      path,
      relativePath,
    },
  };
}

/** Merges custom definitions with built-ins: project overrides user overrides built-in. */
export function getRegisteredSubagents(
  custom: SubagentDefinition[] = [],
): SubagentDefinition[] {
  const safeCustom = Array.isArray(custom) ? custom : [];
  const byName = new Map<string, SubagentDefinition>();
  for (const builtin of BUILTIN_SUBAGENTS) byName.set(builtin.name.toLowerCase(), builtin);
  for (const agent of safeCustom.filter((a) => a.source === 'user')) {
    byName.set(agent.name.toLowerCase(), agent);
  }
  for (const agent of safeCustom.filter((a) => a.source === 'project')) {
    byName.set(agent.name.toLowerCase(), agent);
  }
  return [...byName.values()];
}

/**
 * Builds the `Agent` tool definition advertised to the parent model when
 * subagents are allowed for this turn. Returns null when no agent is available.
 */
export function buildAgentToolDefinition(
  agents: SubagentDefinition[],
): AgentToolDefinition | null {
  if (agents.length === 0) return null;
  const names = agents.map((agent) => agent.name);
  const catalog = agents
    .map((agent) => `- ${agent.name}: ${agent.description}`)
    .join('\n');
  return {
    name: 'Agent',
    description:
      'Delegate a self-contained subtask to a subagent that works in its own fresh context and returns only a final summary. Use it when the user asks to spawn/delegate subagents or parallel agents, or mentions a specific @agent. Do not use it for trivial work the main thread can do directly. Set run_in_background: true for long or independent work the user does not need to wait for; the result is posted to the thread when it finishes. Available subagent_type values:\n' +
      catalog,
    parameters: {
      type: 'object',
      properties: {
        subagent_type: {
          type: 'string',
          enum: names,
          description: `Which subagent to run. One of: ${names.join(', ')}. Defaults to general when omitted.`,
        },
        description: {
          type: 'string',
          description: 'Short 3–8 word label for this subagent run, shown in the activity timeline.',
        },
        prompt: {
          type: 'string',
          description:
            'Complete, self-contained task brief for the subagent: include the goal, relevant files/paths, constraints and the exact output you expect back.',
        },
        run_in_background: {
          type: 'boolean',
          description:
            'Run the subagent in the background and return immediately. Use for long or independent work the user does not need to wait for; its result is posted to the thread when it finishes.',
        },
      },
      required: ['description', 'prompt'],
    },
  };
}

/** Finds `@agent` mentions in the user's message that match a registered agent. */
export function extractMentionedSubagents(
  text: string,
  agents: SubagentDefinition[],
): string[] {
  if (!text.includes('@') || agents.length === 0) return [];
  const byName = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent.name]));
  const found: string[] = [];
  const re = /(^|[^\w@])@([A-Za-z][A-Za-z0-9_-]*)/g;
  for (const match of text.matchAll(re)) {
    const raw = match[2];
    const end = (match.index ?? 0) + match[0].length;
    const nextChar = text[end] ?? '';
    const after = text[end + 1] ?? '';
    // Skip file mentions like @src/server.ts, @README.md or @explore.md,
    // while keeping sentence-ending punctuation such as "Use @explore.".
    if (
      nextChar === '/' ||
      nextChar === '\\' ||
      (nextChar === '.' && /\w/.test(after))
    ) {
      continue;
    }
    const canonical = byName.get(raw.toLowerCase());
    if (canonical && !found.includes(canonical)) found.push(canonical);
  }
  return found;
}

export function resolveSubagent(
  agents: SubagentDefinition[],
  requested?: string,
): { agent?: SubagentDefinition; error?: string } {
  const wanted = (requested ?? '').trim().toLowerCase();
  if (!wanted) {
    const fallback = agents.find((a) => a.name === 'general') ?? agents[0];
    return fallback ? { agent: fallback } : { error: 'No subagents are available for this turn.' };
  }
  const agent = agents.find((a) => a.name.toLowerCase() === wanted);
  if (!agent) {
    return {
      error: `Subagent "${requested}" is not available. Available subagent types: ${agents
        .map((a) => a.name)
        .join(', ')}.`,
    };
  }
  return { agent };
}

/** System prompt for a subagent run (fresh context, no user questions, summary-only output). */
export function buildSubagentSystemPrompt(
  agent: SubagentDefinition,
  options: {
    workspacePath: string | null;
    permissionMode: PermissionMode;
    toolNames: string[];
    canNest?: boolean;
    rulesBlock?: string;
    skillsBlock?: string;
    model: string;
  },
): string {
  const parts = [
    `You are the "${agent.name}" subagent inside NexusAgent, delegated to by the main agent.`,
    '',
    agent.instructions,
    '',
    'Rules for this subagent run:',
    '- You run in an isolated context: you only see this task brief, not the parent conversation. Do not ask the user questions; make reasonable assumptions and state them.',
    options.canNest
      ? '- You may delegate one self-contained subtask to a nested subagent with the Agent tool (one level only).'
      : '- Do not spawn or delegate to other subagents.',
    '- Your final message is the only thing returned to the parent agent. Make it a concise, self-contained summary with concrete findings, relative file paths and anything the parent still needs to verify.',
    `- Workspace folder: ${options.workspacePath ?? '(no folder open)'}`,
    `- Permission mode: ${options.permissionMode}`,
    `- Model: ${options.model}`,
    `- Tools available to you: ${options.toolNames.join(', ') || '(none)'}`,
  ];
  if (options.rulesBlock) {
    parts.push('', options.rulesBlock);
  }
  if (options.skillsBlock) {
    parts.push('', 'Preloaded skills:', options.skillsBlock);
  }
  return parts.join('\n');
}

/** System prompt note that tells the parent model how to behave when subagents are gated off. */
export function subagentsDisabledNote(): string {
  return [
    'Subagents are disabled for this message.',
    'If the user asks you to spawn subagents or delegate to parallel agents, tell them to mention an agent with @explore, @plan, @general or a custom @agent-name, use /subagent <agent> <task>, or switch on the Subagents chip in the composer.',
  ].join(' ');
}
