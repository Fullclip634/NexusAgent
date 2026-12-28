import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from './tauriBridge';
import type { ApprovalChoice, ApprovalRequest } from './agentTools';

/** Tauri event emitted by the Rust approval bridge for each local CLI prompt. */
export const CLI_APPROVAL_EVENT = 'cli-approval-request';

export interface CliApprovalEvent {
  sessionId: string;
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  toolUseId?: string;
}

export interface CliApprovalSummary {
  title: string;
  actionLabel: string;
  detail: string;
  filesSummary?: string[];
}

const MAX_DETAIL_CHARS = 4000;

function clip(text: string, limit = MAX_DETAIL_CHARS): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…[truncated]` : text;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function displayPath(raw: unknown, workspacePath?: string | null): string {
  const path = typeof raw === 'string' ? raw : '';
  if (!path) return '(unknown path)';
  if (!workspacePath) return path;
  const normalize = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const workspace = normalize(workspacePath);
  const candidate = normalize(path);
  if (workspace && candidate.toLowerCase().startsWith(`${workspace.toLowerCase()}/`)) {
    return candidate.slice(workspace.length + 1);
  }
  return path;
}

function diffLines(oldText: unknown, newText: unknown): string {
  const removed = asText(oldText);
  const added = asText(newText);
  const lines: string[] = [];
  if (removed) {
    for (const line of removed.split('\n')) lines.push(`- ${line}`);
  }
  if (added) {
    for (const line of added.split('\n')) lines.push(`+ ${line}`);
  }
  return lines.join('\n');
}

/**
 * Turns a local CLI tool name + input (Claude Code, CodeBuddy, or Codex) into
 * the same shape the built-in approval dialog uses for Direct API tool calls.
 */
export function summarizeCliToolApproval(
  toolName: string,
  input: Record<string, unknown>,
  workspacePath?: string | null,
): CliApprovalSummary {
  switch (toolName) {
    case 'Bash':
    case 'shell': {
      const command = Array.isArray(input.command)
        ? input.command.map((part) => asText(part)).join(' ')
        : asText(input.command);
      const description =
        typeof input.description === 'string' ? input.description.trim() : '';
      return {
        title: 'Run shell command',
        actionLabel: 'Run a shell command',
        detail: clip(
          command ? (description ? `${command}\n\n# ${description}` : command) : '(empty command)',
        ),
      };
    }
    case 'Write': {
      const path = displayPath(input.file_path, workspacePath);
      const content = asText(input.content);
      return {
        title: 'Write file',
        actionLabel: 'Write a file',
        filesSummary: [`write ${path} (${content.length.toLocaleString()} chars)`],
        detail: clip(content || '(empty file)'),
      };
    }
    case 'Edit':
    case 'MultiEdit': {
      const path = displayPath(input.file_path, workspacePath);
      const edits =
        toolName === 'MultiEdit' && Array.isArray(input.edits)
          ? (input.edits as Array<Record<string, unknown>>)
          : [input];
      const blocks = edits.map((edit, index) => {
        const header = edits.length > 1 ? `--- change ${index + 1} ---\n` : '';
        return `${header}${diffLines(edit.old_string, edit.new_string)}`;
      });
      return {
        title: toolName === 'MultiEdit' ? 'Edit file (multiple changes)' : 'Edit file',
        actionLabel: 'Edit a file',
        filesSummary: [
          `edit ${path}${edits.length > 1 ? ` (${edits.length} changes)` : ''}`,
        ],
        detail: clip(blocks.join('\n\n') || '(no text changes)'),
      };
    }
    case 'apply_patch': {
      const patch =
        typeof input === 'string'
          ? input
          : typeof input.patch === 'string'
            ? input.patch
            : asText(input);
      return {
        title: 'Edit files',
        actionLabel: 'Apply a patch',
        detail: clip(patch || '(empty patch)'),
      };
    }
    case 'NotebookEdit': {
      const path = displayPath(input.notebook_path, workspacePath);
      return {
        title: 'Edit notebook',
        actionLabel: 'Edit a notebook',
        filesSummary: [`edit ${path}`],
        detail: clip(diffLines(input.old_source, input.new_source) || asText(input)),
      };
    }
    case 'Read': {
      const path = displayPath(input.file_path, workspacePath);
      return {
        title: 'Read file',
        actionLabel: 'Read a file',
        filesSummary: [`read ${path}`],
        detail: path,
      };
    }
    case 'Glob':
      return {
        title: 'Find files',
        actionLabel: 'Search for files',
        detail: clip(`${asText(input.pattern)}${input.path ? ` in ${asText(input.path)}` : ''}`),
      };
    case 'Grep':
      return {
        title: 'Search file contents',
        actionLabel: 'Search file contents',
        detail: clip(`${asText(input.pattern)}${input.path ? ` in ${asText(input.path)}` : ''}`),
      };
    case 'WebFetch':
      return {
        title: 'Fetch web page',
        actionLabel: 'Access the web',
        detail: clip(asText(input.url)),
      };
    case 'WebSearch':
      return {
        title: 'Search the web',
        actionLabel: 'Search the web',
        detail: clip(asText(input.query)),
      };
    case 'Task':
    case 'Agent':
      return {
        title: 'Run subagent',
        actionLabel: 'Run a subagent',
        detail: clip(asText(input.description || input.prompt)),
      };
    case 'TodoWrite':
      return {
        title: 'Update task list',
        actionLabel: 'Update the task list',
        detail: clip(asText(input.todos)),
      };
    default:
      break;
  }
  if (toolName.startsWith('mcp__')) {
    const parts = toolName.split('__');
    const label = parts.slice(2).join('__') || parts[1] || toolName;
    return {
      title: `Run MCP tool ${label}`,
      actionLabel: 'Run an MCP tool',
      detail: clip(asText(input)),
    };
  }
  return {
    title: `Run ${toolName}`,
    actionLabel: 'Call a tool',
    detail: clip(asText(input)),
  };
}

/** Builds the modal request for a CLI permission prompt. */
export function buildCliApprovalRequest(
  event: CliApprovalEvent,
  workspacePath?: string | null,
): ApprovalRequest {
  const summary = summarizeCliToolApproval(event.toolName, event.input, workspacePath);
  return {
    toolName: event.toolName,
    title: summary.title,
    actionLabel: summary.actionLabel,
    detail: summary.detail,
    ...(summary.filesSummary ? { filesSummary: summary.filesSummary } : {}),
    grantScopeLabel: `all "${event.toolName}" calls this session`,
    grantScopeShort: `"${event.toolName}" calls for this session`,
  };
}

export function isCliApprovalEvent(value: unknown): value is CliApprovalEvent {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.sessionId === 'string' &&
    typeof record.requestId === 'string' &&
    typeof record.toolName === 'string'
  );
}

/** Sends the user's decision back to the Rust approval bridge. */
export async function resolveCliApproval(
  sessionId: string,
  requestId: string,
  choice: ApprovalChoice,
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('resolve_cli_approval', {
      sessionId,
      requestId,
      decision: choice,
    });
  } catch {
    return false;
  }
}

/** Subscribes to CLI permission prompts coming from the desktop runtime. */
export async function listenCliApprovalRequests(
  handler: (event: CliApprovalEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<CliApprovalEvent>(CLI_APPROVAL_EVENT, (event) => {
    if (isCliApprovalEvent(event.payload)) handler(event.payload);
  });
}
