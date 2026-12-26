import type { CliToolKey, PermissionMode } from '../types';
import { commandMayExposeSecrets } from './secretFiles';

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
  // Never auto-approve shell commands that could expose secret files (`.env`, keys, etc.).
  if (commandMayExposeSecrets(clean)) return false;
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
  mcpReadOnlyHint?: boolean,
): ToolRisk {
  if (isMcpTool || toolName.startsWith('mcp__')) {
    // Only explicit `readOnlyHint: true` from MCP annotations earns read-only treatment;
    // unannotated or false hints remain `command` risk.
    return mcpReadOnlyHint === true ? 'read' : 'command';
  }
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
  mcpToolName?: string,
): string {
  if (mcpServerId || toolName.startsWith('mcp__')) {
    if (mcpServerId && mcpToolName) {
      return `MCP tool "${mcpToolName}" on server "${mcpServerId}" (this session)`;
    }
    return mcpServerId
      ? `MCP tools from server "${mcpServerId}" (this session)`
      : 'tools from this MCP server (this session)';
  }
  if (toolName === 'run_command') return 'all shell commands in this workspace (this session)';
  if (toolName === 'delete_file') return 'all file deletions in this workspace (this session)';
  if (toolName === 'write_file' || toolName === 'apply_patch') {
    return 'file create/edit writes (not deletions) in this workspace (this session)';
  }
  if (risk === 'write') return 'file edits (not deletions) in this workspace (this session)';
  return `${toolName} (this session)`;
}

const CLI_PERMISSION_LABELS: Record<CliToolKey, Record<PermissionMode, string>> = {
  claude: {
    plan: 'Plan (--permission-mode plan)',
    ask: 'Ask (headless: prompts auto-denied)',
    auto_edit: 'Auto-edit (acceptEdits; shell prompts denied headless)',
    full_auto: 'Full auto (bypassPermissions)',
  },
  codebuddy: {
    plan: 'Plan (--permission-mode plan)',
    ask: 'Ask (headless: prompts auto-denied)',
    auto_edit: 'Auto-edit (acceptEdits; shell auto-denied headless)',
    full_auto: 'Full auto (--dangerously-skip-permissions)',
  },
  codex: {
    plan: 'Plan (read-only sandbox)',
    ask: 'Ask (headless: read-only sandbox, no prompts)',
    auto_edit: 'Auto-edit (workspace-write sandbox)',
    full_auto: 'Full auto (danger-full-access sandbox)',
  },
  copilot: {
    plan: 'Plan (--plan; write/shell denied)',
    ask: 'Ask (headless: write/shell hard-denied)',
    auto_edit: 'Auto-edit (write allowed; shell denied)',
    full_auto: 'Full auto (--allow-all-tools)',
  },
  cline: {
    plan: 'Plan (--plan)',
    ask: 'Ask (headless: --auto-approve false)',
    auto_edit: 'Auto-edit (-y limited auto-approve)',
    full_auto: 'Full auto (--auto-approve true, full yolo)',
  },
  opencode: {
    plan: 'Plan (edit/bash denied via config)',
    ask: 'Ask (headless: bash auto-rejects)',
    auto_edit: 'Auto-edit (edits allowed; bash auto-rejects)',
    full_auto: 'Full auto (--auto; edit/bash allowed)',
  },
  antigravity: {
    plan: 'Plan (--mode plan)',
    ask: 'Ask (--mode default)',
    auto_edit: 'Auto-edit (--mode accept-edits)',
    full_auto: 'Full auto (skip permissions)',
  },
};

const CLI_PERMISSION_DESCRIPTIONS: Record<CliToolKey, Record<PermissionMode, string>> = {
  claude: {
    plan: 'Runs Claude Code headless with `--permission-mode plan`. Claude allows read/search tools; edits and shell writes are blocked by Claude\'s plan mode. Reads are not confined to the workspace by Claude.',
    ask: 'Runs Claude headless with `--permission-mode default` (`-p` cannot display approval prompts). Unapproved write/bash tool calls are auto-denied by Claude and the denial is surfaced in chat.',
    auto_edit: 'Runs Claude headless with `--permission-mode acceptEdits`. File edits auto-apply (already on disk) and appear in reviewable diff cards; in `-p` mode Bash commands that need approval (or classifier denial) are auto-denied rather than asked.',
    full_auto: 'Passes `--permission-mode bypassPermissions`. Claude skips permission prompts (note: Claude refuses bypassPermissions when run as root on Linux).',
  },
  codebuddy: {
    plan: 'Runs CodeBuddy headless with `--permission-mode plan`; file edits and shell writes are blocked.',
    ask: 'Runs CodeBuddy headless with `--permission-mode default`. Non-interactive permission prompts are auto-denied by CodeBuddy (`permission prompts are not available in non-interactive mode`).',
    auto_edit: 'Runs CodeBuddy headless with `--permission-mode acceptEdits`. File edits auto-apply; Bash commands requiring approval are auto-denied in headless mode.',
    full_auto: 'Passes `--dangerously-skip-permissions`. CodeBuddy help states HIGH/CRITICAL risk tools may still prompt — and headless prompts auto-deny/fail.',
  },
  codex: {
    plan: 'Runs `codex exec -s read-only -c approval_policy="never" --json --skip-git-repo-check -` (prompt via stdin). Workspace files cannot be modified by Codex tools; approvals are never prompted.',
    ask: 'Headless `codex exec` cannot prompt a Nexus modal. `ask` runs with `-s read-only` + `approval_policy="never"`, so write/shell escalations are denied by Codex\'s read-only sandbox instead of hanging on a prompt.',
    auto_edit: 'Runs `codex exec -s workspace-write -c approval_policy="never"`. Codex can edit files inside its workspace sandbox (network disabled by Codex sandbox defaults); changes appear as CLI diff cards.',
    full_auto: 'Runs `codex exec -s danger-full-access -c approval_policy="never"`. Codex can modify files and run commands outside the workspace without sandbox prompts. Use only in trusted repos.',
  },
  copilot: {
    plan: 'Passes `--plan --no-ask-user --deny-tool write --deny-tool shell`. Copilot cannot ask in non-interactive mode.',
    ask: 'Copilot `-p`/stdin headless cannot ask. Passes `--no-ask-user --deny-tool write --deny-tool shell` — write and shell tools are hard-denied (differs from interactive Ask).',
    auto_edit: 'Passes `--no-ask-user --allow-tool write --deny-tool shell`. File writes auto-apply and appear as CLI diff cards; shell commands are hard-denied. Documented `write` rule kind (not `edit`).',
    full_auto: 'Passes `--no-ask-user --allow-all-tools` (no invalid `--yes` flag). Allows Copilot tool calls including shell.',
  },
  cline: {
    plan: 'Runs `cline --json --plan` with the prompt piped via stdin (with a positional fallback when a prompt argument is required). Workspace trust is not forced in Plan.',
    ask: 'Passes `--auto-approve false`. Headless Cline auto-denies tool calls that require approval (`requires approval in a TTY session`); model continues to a final response. Workspace trust is not forced.',
    auto_edit: 'Passes `-y` ("Auto-approve a limited tool set for unsupervised runs", e.g. editor/read_files). Limited to Cline\'s built-in unsupervised set; workspace trust is not forced.',
    full_auto: 'Passes `--auto-approve true` (full yolo — auto-approves all Cline tools including editor/bash) and sets `CLINE_TRUST_WORKSPACE=1` for non-interactive trust.',
  },
  opencode: {
    plan: 'Sets `OPENCODE_PERMISSION`/`OPENCODE_CONFIG_CONTENT` `{"edit":"deny","bash":"deny","webfetch":"deny"}`. OpenCode removes write/bash tools; invalid tool calls are surfaced as errors.',
    ask: 'Sets `edit: "ask", bash: "ask"`. In headless `opencode run` permission requests auto-reject (`The user rejected permission...`); parser surfaces tool errors.',
    auto_edit: 'Sets `edit: "allow", bash: "ask"`. File edits auto-apply (tracked in diff cards); headless bash permission requests auto-reject.',
    full_auto: 'Passes `--auto` and sets `edit: "allow", bash: "allow"`. OpenCode runs shell commands without prompting.',
  },
  antigravity: {
    plan: 'Passes `--mode plan` to Antigravity (`agy`), overriding any custom `--mode` argument. Check your installed `agy --help` if flags differ across versions.',
    ask: 'Passes `--mode default`, overriding any custom `--mode` argument. Headless prompt behavior depends on your installed `agy` version.',
    auto_edit: 'Passes `--mode accept-edits`, overriding any custom `--mode` argument. File edits auto-apply and are tracked via workspace snapshots.',
    full_auto: 'Passes `--dangerously-skip-permissions` and removes custom `--mode` flags so Full auto is not blocked by `--mode plan`. Use with caution.',
  },
};

export function getPermissionModeLabel(mode: PermissionMode, cliToolKey?: CliToolKey): string {
  if (cliToolKey) return CLI_PERMISSION_LABELS[cliToolKey][mode];
  return PERMISSION_MODE_LABELS[mode];
}

export function getPermissionModeDescription(mode: PermissionMode, cliToolKey?: CliToolKey): string {
  if (cliToolKey) return CLI_PERMISSION_DESCRIPTIONS[cliToolKey][mode];
  switch (mode) {
    case 'plan':
      return 'Read-only exploration: only advertised read tools run. Reading secret files (`.env`, keys, `.npmrc`, etc.) requires explicit per-file consent even in Plan mode; shell and write tools are blocked.';
    case 'ask':
      return 'Read tools run automatically; file writes, deletions, shell commands, and non-read-only MCP tools prompt for approval. Secret file operations and shell commands that may touch secrets always prompt without session grants.';
    case 'auto_edit':
      return 'Non-secret file edits apply immediately to disk (shown as reviewable diff cards with Revert); shell commands and non-read-only MCP tools still prompt. Secret file reads/writes and recursive shell searches always prompt.';
    case 'full_auto':
      return 'Non-secret write and shell tools run without prompts. Secret file reads, writes, and deletions (and shell commands that may touch secrets) still always require explicit consent. Not an OS containment boundary outside sandboxed Linux commands.';
  }
}

export function getShortPermissionModeLabel(mode: PermissionMode, cliToolKey?: CliToolKey): string {
  // Compact labels fit narrow composer selects; full CLI-specific text belongs in
  // the select tooltip / settings cards, not truncated inside a 140px <option>.
  void cliToolKey;
  switch (mode) {
    case 'plan':
      return 'Plan';
    case 'ask':
      return 'Ask';
    case 'auto_edit':
      return 'Auto-edit';
    case 'full_auto':
      return 'Full auto';
  }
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
