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

const GIT_UNSAFE_READ_FLAGS = [
  '--ext-diff',
  '--textconv',
  '--output',
  '--exec',
  '--exec-path',
  '--pager',
  '--paginate',
  '--git-dir',
  '--work-tree',
  '--no-index',
  '--config-env',
  '-c',
  '-C',
];

/** Split a simple shell command into argv-like tokens while keeping quoted runs intact. */
function splitShellTokens(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  const flush = () => {
    if (current) {
      tokens.push(current);
      current = '';
    }
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      flush();
    } else {
      current += ch;
    }
  }
  flush();
  return tokens;
}

/**
 * Returns true when any token could point outside the active workspace:
 * absolute Unix/Windows/UNC paths, drive-letter paths, `~` home paths, or `..` traversal.
 * Conservative by design: read-only auto-approval must never expose files outside the workspace.
 */
export function hasEscapingPathToken(command: string): boolean {
  const tokens = splitShellTokens(command);
  for (const token of tokens) {
    const fragments = token
      .split(/['"()\[\]{},;=`]/)
      .flatMap((part) => [part, ...part.split('=')])
      .map((part) => part.trim())
      .filter(Boolean);
    for (const piece of fragments) {
      if (piece === '..' || piece.startsWith('../') || piece.startsWith('..\\')) return true;
      if (/(^|[\\/])\.\.([\\/]|$)/.test(piece)) return true;
      if (piece === '~' || piece.startsWith('~/') || piece.startsWith('~\\')) return true;
      if (/^[a-zA-Z]:/.test(piece)) return true;
      if (piece.startsWith('\\\\') || piece.startsWith('//')) return true;
      if (piece.startsWith('/')) {
        // Allow Windows-style single-letter switches such as /s or /b, and null/dev sinks.
        if (/^\/[a-zA-Z?]$/.test(piece)) continue;
        if (piece === '/dev/null' || piece === '/dev/stdout' || piece === '/dev/stderr') continue;
        return true;
      }
    }
  }
  return false;
}

function hasUnsafeGitReadFlag(lowerArgs: string): boolean {
  const tokens = lowerArgs.split(/\s+/).filter(Boolean);
  return tokens.some((tok) => {
    if (tok === '-o') return true;
    return GIT_UNSAFE_READ_FLAGS.some((flag) => tok === flag || tok.startsWith(`${flag}=`));
  });
}

export function isReadOnlyShellCommand(command: string): boolean {
  const clean = command.trim();
  if (!clean) return false;
  if (/[;|&<>`$()\r\n\0%!^]/.test(clean)) return false;
  if (hasEscapingPathToken(clean)) return false;
  const lower = clean.toLowerCase();
  if (lower === 'git branch') return true;
  if (lower.startsWith('git branch ')) {
    const args = clean.slice('git branch '.length).trim().split(/\s+/).filter(Boolean);
    return args.length > 0 && args.every((arg) => SAFE_GIT_BRANCH_FLAGS.has(arg));
  }
  const matchedPrefix = READ_ONLY_PREFIXES.find(
    (prefix) => lower === prefix || lower.startsWith(`${prefix} `),
  );
  if (!matchedPrefix) return false;
  const argsPart = clean.slice(matchedPrefix.length).trim().toLowerCase();
  if (matchedPrefix.startsWith('git ') && hasUnsafeGitReadFlag(argsPart)) return false;
  if (!matchedPrefix.startsWith('git ') && /(?:^|\s)-o(?:\s|$)|--output/.test(argsPart)) return false;
  return true;
}

export function getToolRisk(
  toolName: string,
  args: Record<string, unknown>,
  isMcpTool: boolean,
): ToolRisk {
  if (isMcpTool || toolName.startsWith('mcp__')) return 'command';
  switch (toolName) {
    case 'read_file':
    case 'list_files':
    case 'search_files':
      return 'read';
    case 'write_file':
    case 'apply_patch':
    case 'delete_file':
      return 'write';
    case 'run_command': {
      const cmd = typeof args.command === 'string' ? args.command : '';
      return isReadOnlyShellCommand(cmd) ? 'read' : 'command';
    }
    default:
      return 'write';
  }
}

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
  return 'ask';
}

export function describeGrantScope(
  toolName: string,
  risk: ToolRisk,
  mcpServerId?: string,
): string {
  if (mcpServerId || toolName.startsWith('mcp__')) {
    return mcpServerId
      ? `all tools from MCP server "${mcpServerId}" (this session)`
      : 'tools from this MCP server (this session)';
  }
  if (toolName === 'run_command') return 'all shell commands in this workspace (this session)';
  if (risk === 'write') return 'all file edits in this workspace (this session)';
  return `${toolName} (this session)`;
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
  if (toolName === 'delete_file') {
    return {
      title: 'Delete file in workspace',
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
