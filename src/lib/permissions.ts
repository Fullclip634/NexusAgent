import type { PermissionMode } from '../types';

export type { PermissionMode };

export type ToolRisk = 'read' | 'write' | 'command' | 'blocked';

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  plan: 'Plan (read-only)',
  ask: 'Ask before edits',
  auto_edit: 'Auto-edit (ask for shell)',
  full_auto: 'Full auto (no prompts)',
};

const READ_ONLY_PREFIXES = [
  'ls',
  'dir',
  'pwd',
  'cat',
  'type',
  'head',
  'tail',
  'findstr',
  'grep',
  'wc',
  'echo',
  'git status',
  'git diff',
  'git log',
  'git show',
  'git rev-parse',
  'git ls-files',
  'node -v',
  'node --version',
  'npm -v',
  'npm --version',
  'cargo --version',
  'rustc --version',
  'python --version',
];

const SAFE_GIT_BRANCH_FLAGS = new Set([
  '--show-current',
  '--list',
  '-l',
  '-a',
  '--all',
  '-r',
  '--remotes',
  '-v',
  '-vv',
  '--verbose',
]);

/**
 * Conservative check: a command is read-only only if it is a single command
 * with no shell operators, redirection, command substitution, or newlines.
 */
export function isReadOnlyShellCommand(command: string): boolean {
  const clean = command.trim();
  if (!clean) return false;
  if (/[;|&<>`$()\r\n\0]/.test(clean)) return false;
  const lower = clean.toLowerCase();
  if (lower === 'git branch') return true;
  if (lower.startsWith('git branch ')) {
    const args = clean.slice('git branch '.length).trim().split(/\s+/).filter(Boolean);
    return args.length > 0 && args.every((arg) => SAFE_GIT_BRANCH_FLAGS.has(arg));
  }
  return READ_ONLY_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix} `),
  );
}

export function getToolRisk(
  toolName: string,
  args: Record<string, unknown>,
  isMcpTool: boolean,
): ToolRisk {
  if (isMcpTool || toolName.startsWith('mcp__')) return 'command'; // External tools may have side effects
  switch (toolName) {
    case 'read_file':
    case 'list_files':
    case 'search_files':
      return 'read';
    case 'write_file':
    case 'apply_patch':
      return 'write';
    case 'run_command': {
      const cmd = typeof args.command === 'string' ? args.command : '';
      return isReadOnlyShellCommand(cmd) ? 'read' : 'command';
    }
    default:
      return 'write';
  }
}

/**
 * Decides how a tool call is handled under a permission mode.
 * Returns 'auto' (run immediately), 'ask' (prompt user), or 'deny' (refuse).
 */
export function evaluatePermission(
  mode: PermissionMode,
  risk: ToolRisk,
  hasSessionGrant: boolean,
): 'auto' | 'ask' | 'deny' {
  if (risk === 'blocked') return 'deny';
  if (mode === 'plan') {
    return risk === 'read' ? 'auto' : 'deny';
  }
  if (risk === 'read') return 'auto';
  if (hasSessionGrant) return 'auto';
  if (mode === 'full_auto') return 'auto';
  if (mode === 'auto_edit') {
    return risk === 'write' ? 'auto' : 'ask';
  }
  // mode === 'ask'
  return 'ask';
}

export function summarizeToolApproval(
  toolName: string,
  args: Record<string, unknown>,
): { title: string; detail: string } {
  if (toolName === 'run_command') {
    return {
      title: 'Run shell command',
      detail: String(args.command ?? ''),
    };
  }
  if (toolName === 'write_file') {
    return {
      title: 'Write file to workspace',
      detail: `${args.path ?? ''}`,
    };
  }
  if (toolName === 'apply_patch') {
    return {
      title: 'Apply patch to workspace files',
      detail: String(args.patch ?? '').slice(0, 1500),
    };
  }
  return { title: `Call tool ${toolName}`, detail: JSON.stringify(args, null, 2).slice(0, 1500) };
}
