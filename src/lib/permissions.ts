import type { CliToolKey, PermissionMode } from '../types';
import { commandMayExposeSecrets } from './secretFiles';

export type { PermissionMode };

export type ToolRisk = 'read' | 'write' | 'command' | 'blocked';

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  plan: 'Plan (read-only)',
  ask: 'Ask before edits',
  auto_edit: 'Auto-edit (ask for shell)',
  full_auto: 'Full auto (asks only for sensitive actions)',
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
): ToolRisk {
  if (isMcpTool || toolName.startsWith('mcp__')) {
    // MCP annotations come from the server and cannot grant permission to skip approval.
    return 'command';
  }
  switch (toolName) {
    case 'read_file':
    case 'list_files':
    case 'search_files':
    case 'get_app_help':
    case 'update_tasks':
    case 'task_output':
    case 'task_stop':
      return 'read';
    case 'write_file':
    case 'apply_patch':
    case 'delete_file':
      return 'write';
    case 'run_command': {
      const cmd = typeof args.command === 'string' ? args.command : '';
      return isReadOnlyShellCommand(cmd) ? 'read' : 'command';
    }
    // Network access is treated like run_command: never in Plan mode, asks for
    // approval in Ask/Auto-edit, auto in Full auto (or after a session grant).
    case 'web_search':
    case 'web_fetch':
      return 'command';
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
  mcpServerName?: string,
): string {
  if (mcpServerId || toolName.startsWith('mcp__')) {
    const serverLabel = mcpServerName?.trim() || mcpServerId;
    if (serverLabel && mcpToolName) {
      return `MCP tool "${mcpToolName}" on server "${serverLabel}" (this session)`;
    }
    return serverLabel
      ? `MCP tools from server "${serverLabel}" (this session)`
      : 'tools from this MCP server (this session)';
  }
  if (toolName === 'run_command') return 'all shell commands in this workspace (this session)';
  if (toolName === 'delete_file') return 'all file deletions in this workspace (this session)';
  if (toolName === 'write_file' || toolName === 'apply_patch') {
    return 'file create/edit writes (not deletions) in this workspace (this session)';
  }
  if (risk === 'write') return 'file edits (not deletions) in this workspace (this session)';
  const friendly = TOOL_GRANT_LABELS[toolName];
  return `${friendly ?? toolName} (this session)`;
}

const TOOL_GRANT_LABELS: Record<string, string> = {
  web_search: 'web searches',
  web_fetch: 'web page reads',
  get_app_help: 'NexusAgent guide lookups',
  update_tasks: 'task checklist updates',
  task_output: 'background task reads',
  task_stop: 'background task stops',
};

/** Short version of the grant scope for the approval button; the full text stays in its tooltip. */
export function describeGrantScopeShort(
  toolName: string,
  risk: ToolRisk,
  mcpServerId?: string,
  mcpToolName?: string,
  mcpServerName?: string,
): string {
  if (mcpServerId || toolName.startsWith('mcp__')) {
    const serverLabel = mcpServerName?.trim() || mcpServerId;
    if (serverLabel && mcpToolName) return 'this MCP tool for this session';
    return serverLabel ? `MCP server "${serverLabel}" for this session` : 'this MCP server for this session';
  }
  if (toolName === 'run_command') return 'shell commands for this session';
  if (toolName === 'delete_file') return 'file deletions for this session';
  if (toolName === 'write_file' || toolName === 'apply_patch' || risk === 'write') {
    return 'file edits for this session';
  }
  const friendly = TOOL_GRANT_LABELS[toolName];
  return `${friendly ?? toolName} for this session`;
}

const CLI_PERMISSION_LABELS: Record<CliToolKey, Record<PermissionMode, string>> = {
  claude: {
    plan: 'Plan (--permission-mode plan)',
    ask: 'No approvals (headless: write/shell prompts auto-denied)',
    auto_edit: 'Auto-edit (acceptEdits; shell prompts denied headless)',
    full_auto: 'Full auto (bypassPermissions)',
  },
  codebuddy: {
    plan: 'Plan (--permission-mode plan)',
    ask: 'No approvals (headless: prompts auto-denied)',
    auto_edit: 'Auto-edit (acceptEdits; shell auto-denied headless)',
    full_auto: 'Full auto (--dangerously-skip-permissions)',
  },
  codex: {
    plan: 'Plan (read-only sandbox)',
    ask: 'No approvals (read-only sandbox, no prompts)',
    auto_edit: 'Auto-edit (workspace-write sandbox; shell inside sandbox)',
    full_auto: 'Full auto (danger-full-access sandbox)',
  },
  copilot: {
    plan: 'Plan (--plan; write/shell denied)',
    ask: 'No approvals (headless: write/shell hard-denied)',
    auto_edit: 'Auto-edit (write allowed; shell denied)',
    full_auto: 'Full auto (--allow-all-tools)',
  },
  cline: {
    plan: 'Plan (--plan)',
    ask: 'No approvals (headless: approval-required tools denied)',
    auto_edit: 'Auto-edit (limited -y auto-approve; other actions denied)',
    full_auto: 'Full auto (--auto-approve true, full yolo)',
  },
  opencode: {
    plan: 'Plan (edit/bash denied via config)',
    ask: 'No approvals (headless: edit/bash requests auto-rejected)',
    auto_edit: 'Auto-edit (edits allowed; bash auto-rejects)',
    full_auto: 'Full auto (--auto; edit/bash allowed)',
  },
  antigravity: {
    plan: 'Plan (--mode plan)',
    ask: 'No approvals (standard mode; headless requests denied)',
    auto_edit: 'Auto-edit (--mode accept-edits)',
    full_auto: 'Full auto (--dangerously-skip-permissions)',
  },
  gemini: {
    plan: 'Plan (--approval-mode plan)',
    ask: 'No approvals (headless: default prompts auto-denied)',
    auto_edit: 'Auto-edit (--approval-mode auto_edit; shell prompts denied)',
    full_auto: 'Full auto (--approval-mode yolo)',
  },
  kilo: {
    plan: 'Plan (--agent plan)',
    ask: 'No approvals (--agent ask; shell prompts auto-denied)',
    auto_edit: 'Auto-edit (default agent; shell prompts auto-denied)',
    full_auto: 'Full auto (--auto)',
  },
  pi: {
    plan: 'Unrestricted (Pi has no permission system)',
    ask: 'Unrestricted (Pi has no permission system)',
    auto_edit: 'Unrestricted (Pi has no permission system)',
    full_auto: 'Unrestricted (Pi has no permission system)',
  },
  hermes: {
    plan: 'No approvals (no plan mode; dangerous commands denied headless)',
    ask: 'No approvals (dangerous commands denied headless)',
    auto_edit: 'Auto-edit (edits apply; dangerous commands denied headless)',
    full_auto: 'Full auto (--yolo)',
  },
  cursor: {
    plan: 'Plan (--mode plan)',
    ask: 'Ask (--mode ask; read-only Q&A)',
    auto_edit: 'Auto-edit (agent mode; commands needing approval are denied headless)',
    full_auto: 'Full auto (--force)',
  },
  grok: {
    plan: 'Plan (--permission-mode plan)',
    ask: 'No approvals (headless ask mode; edits and shell prompts denied)',
    auto_edit: 'Auto-edit (--allow Edit --allow Write; shell prompts denied headless)',
    full_auto: 'Full auto (--always-approve)',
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
    auto_edit: 'Runs `codex exec -s workspace-write -c approval_policy="never"`. Codex can edit files inside its workspace sandbox (network disabled by Codex sandbox defaults); shell commands run inside the sandbox without prompts and changes appear as CLI diff cards.',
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
    plan: 'Passes `--mode plan` to Antigravity (`agy`), overriding any custom `--mode` argument. Verified on agy 1.6.4, which accepts only `accept-edits`, `auto`, and `plan` for `--mode`; edits and shell commands are blocked in plan mode.',
    ask: 'Omits `--mode` so `agy` keeps its standard "request review" behavior, overriding any custom `--mode` argument. Headless `agy` cannot display approval prompts, so actions that need approval are denied instead of prompting.',
    auto_edit: 'Passes `--mode accept-edits`, overriding any custom `--mode` argument. File edits auto-apply and are tracked via workspace snapshots; commands that need approval are denied in headless runs.',
    full_auto: 'Passes `--dangerously-skip-permissions` and removes custom `--mode` flags so Full auto is not blocked by `--mode plan`. Use with caution.',
  },
  gemini: {
    plan: 'Runs Gemini headless with `--approval-mode plan`; read/search tools work while edits and shell commands are blocked.',
    ask: 'Runs Gemini headless with `--approval-mode default`. Non-interactive prompts cannot be answered, so actions that require approval are denied.',
    auto_edit: 'Runs Gemini headless with `--approval-mode auto_edit`. File edits apply automatically and appear as diff cards; shell commands that need approval are denied.',
    full_auto: 'Runs Gemini headless with `--approval-mode yolo`. All tool calls are auto-approved without prompts.',
  },
  kilo: {
    plan: 'Runs `kilo run --agent plan`, Kilo\'s built-in plan agent: edit/write are denied (plan markdown files aside) and bash is restricted to read-only commands.',
    ask: 'Runs `kilo run --agent ask`: write/edit are denied and shell commands that need approval are auto-denied in headless runs.',
    auto_edit: 'Runs Kilo\'s default `code` agent: file edits apply automatically and appear as diff cards; shell commands that need approval are auto-denied headless.',
    full_auto: 'Passes `--auto`, which auto-approves every Kilo permission that is not explicitly denied (dangerous!).',
  },
  pi: {
    plan: 'Pi has no permission system or plan mode: tools run with your user permissions. Custom args such as `--tools read,grep,find,ls` can restrict tools manually.',
    ask: 'Pi has no permission system: every mode runs tools with your user permissions; there is no approval prompt to deny.',
    auto_edit: 'Pi has no permission system: file edits apply automatically and shell commands run without prompting.',
    full_auto: 'Pi has no permission system; tools run with your user permissions (the same as every other mode).',
  },
  hermes: {
    plan: 'Hermes has no read-only/plan mode. The run sets HERMES_INTERACTIVE=1 so dangerous-command approval prompts fail closed (denied) instead of auto-approving; file edits still apply.',
    ask: 'Hermes has no approval prompt in headless mode. HERMES_INTERACTIVE=1 makes dangerous shell commands fail closed (denied); file edits still apply.',
    auto_edit: 'File edits apply automatically; dangerous shell commands are denied because no approval prompt can be answered (HERMES_INTERACTIVE=1).',
    full_auto: 'Passes `--yolo`, bypassing Hermes\' dangerous-command approval prompts.',
  },
  cursor: {
    plan: 'Runs `cursor-agent -p --mode plan --trust`: Cursor plans without making file edits.',
    ask: 'Runs `cursor-agent -p --mode ask --trust`: read-only questions about the codebase, with no file edits or shell commands.',
    auto_edit: 'Runs `cursor-agent -p --trust` in the default agent mode: file edits apply automatically, while shell commands that need approval are denied because print mode cannot show prompts.',
    full_auto: 'Passes `--force` (alias `--yolo`): Cursor auto-runs tools and applies edits; Cursor\'s own deny rules still apply.',
  },
  grok: {
    plan: 'Runs `grok -p --permission-mode plan`. Grok accepts `plan` for Claude-compatible configurations; headless runs never auto-approve, so file edits and shell commands that need approval are denied (only read-only tools and read-only shell commands run).',
    ask: 'Headless Grok always starts in ask mode: read-only tools and read-only shell commands run, while file edits and other shell commands are denied because no prompt can be answered.',
    auto_edit: 'Passes `--allow Edit --allow Write`: file edits apply automatically, while shell commands that need approval are denied headless.',
    full_auto: 'Passes `--always-approve`: Grok runs tool calls without permission prompts (its deny rules and hooks still apply).',
  },
};

const CLI_PERMISSION_SUMMARIES: Record<CliToolKey, Record<PermissionMode, string>> = {
  claude: {
    plan: 'Claude Code runs read-only: it can look around, but edits and shell commands are blocked.',
    ask: 'No approvals: Claude Code runs headless, so edits and shell commands that need approval are denied instead of prompting.',
    auto_edit: 'Claude Code can edit files automatically, but shell commands that need approval are denied.',
    full_auto: 'Claude Code runs without permission prompts.',
  },
  codebuddy: {
    plan: 'CodeBuddy runs read-only: edits and shell commands are blocked.',
    ask: 'No approvals: CodeBuddy runs headless and auto-denies approval prompts, so actions that need approval are denied.',
    auto_edit: 'CodeBuddy edits files automatically; shell commands that need approval are denied.',
    full_auto: 'CodeBuddy runs without permission prompts; some high-risk tools may still fail.',
  },
  codex: {
    plan: 'Codex runs in a read-only sandbox: files cannot be changed.',
    ask: 'No approvals: Codex runs in a read-only sandbox; file writes and shell actions are denied instead of prompting.',
    auto_edit: 'Codex can edit files and run sandboxed commands inside the workspace; changes appear as diff cards.',
    full_auto: 'Codex can edit files and run commands outside the workspace without prompts.',
  },
  copilot: {
    plan: 'Copilot runs in plan mode; write and shell tools are denied.',
    ask: 'No approvals: Copilot runs headless with write and shell tools hard-denied.',
    auto_edit: 'Copilot can write files, but shell commands are denied.',
    full_auto: 'Copilot can use all tools, including shell, without prompts.',
  },
  cline: {
    plan: 'Cline runs in plan mode; edits and shell commands are blocked.',
    ask: 'No approvals: Cline runs headless, so tool calls that need approval are denied.',
    auto_edit: 'Cline auto-approves a limited set of edits; other actions are denied.',
    full_auto: 'Cline auto-approves all tools, including shell, without prompts.',
  },
  opencode: {
    plan: 'OpenCode runs read-only: edits, shell, and web access are denied.',
    ask: 'No approvals: OpenCode runs headless, so edit and shell permission requests are rejected.',
    auto_edit: 'OpenCode edits files automatically; shell requests are rejected.',
    full_auto: 'OpenCode can edit files and run shell commands without prompts.',
  },
  antigravity: {
    plan: 'Antigravity runs in plan mode; edits and shell commands are blocked.',
    ask: 'No approvals: Antigravity runs headless in standard mode, so actions that need approval are denied.',
    auto_edit: 'Antigravity edits files automatically; commands that need approval are denied.',
    full_auto: 'Antigravity runs without permission prompts.',
  },
  gemini: {
    plan: 'Gemini runs in plan mode; edits and shell commands are blocked.',
    ask: 'No approvals: Gemini runs headless, so actions that need approval are denied.',
    auto_edit: 'Gemini edits files automatically; shell commands that need approval are denied.',
    full_auto: 'Gemini runs without permission prompts.',
  },
  kilo: {
    plan: 'Kilo runs in plan mode: edits and shell writes are blocked.',
    ask: 'No approvals: Kilo runs headless with edits and shell commands denied.',
    auto_edit: 'Kilo edits files automatically; shell commands that need approval are denied.',
    full_auto: 'Kilo can edit files and run shell commands without prompts.',
  },
  pi: {
    plan: 'Pi has no permission system: tools run with your user permissions.',
    ask: 'Pi has no permission system: tools run with your user permissions.',
    auto_edit: 'Pi has no permission system: tools run with your user permissions.',
    full_auto: 'Pi has no permission system: tools run with your user permissions.',
  },
  hermes: {
    plan: 'Hermes has no plan mode: file edits still apply, but dangerous shell commands are denied.',
    ask: 'No approvals: dangerous shell commands are denied headless; file edits still apply.',
    auto_edit: 'Hermes edits files automatically; dangerous shell commands are denied.',
    full_auto: 'Hermes runs without dangerous-command approval prompts.',
  },
  cursor: {
    plan: 'Cursor plans only: it cannot edit files or run shell commands in Plan mode.',
    ask: 'Cursor answers questions read-only: no file edits and no shell commands.',
    auto_edit: 'Cursor edits files automatically; shell commands that need approval are denied.',
    full_auto: 'Cursor runs tools without permission prompts.',
  },
  grok: {
    plan: 'Grok runs in Plan mode: only Markdown plan edits are allowed.',
    ask: 'No approvals: Grok runs read-only tools; file edits and shell commands are denied.',
    auto_edit: 'Grok edits files automatically; shell commands that need approval are denied.',
    full_auto: 'Grok runs tools without permission prompts.',
  },
};

// Copy overrides used when NexusAgent's approval bridge is on (the default):
// Claude Code, CodeBuddy, and Codex then ask the in-app approval dialog instead
// of denying headlessly.
interface BridgeCopy {
  labels: Partial<Record<PermissionMode, string>>;
  descriptions: Partial<Record<PermissionMode, string>>;
  summaries: Partial<Record<PermissionMode, string>>;
}

const CLI_BRIDGE_COPY: Partial<Record<CliToolKey, BridgeCopy>> = {
  claude: {
    labels: {
      ask: 'Ask (permission prompts open NexusAgent’s dialog)',
      auto_edit: 'Auto-edit (acceptEdits; shell prompts ask in NexusAgent)',
    },
    descriptions: {
      ask: 'Runs Claude Code headless with `--permission-mode default`. NexusAgent hosts a loopback MCP approval tool and passes `--permission-prompt-tool`, so write/bash calls that need permission open NexusAgent\'s approval dialog instead of being auto-denied. Turn off "Route CLI permission prompts to NexusAgent" to restore headless auto-deny.',
      auto_edit: 'Runs Claude Code headless with `--permission-mode acceptEdits`. File edits auto-apply (already on disk) and appear in reviewable diff cards; Bash commands that need approval open NexusAgent\'s approval dialog through `--permission-prompt-tool` instead of being auto-denied.',
    },
    summaries: {
      ask: 'Claude Code asks NexusAgent before edits and shell commands that need approval.',
      auto_edit: 'Claude Code can edit files automatically; shell commands that need approval ask in NexusAgent.',
    },
  },
  codebuddy: {
    labels: {
      ask: 'Ask (permission prompts open NexusAgent’s dialog)',
      auto_edit: 'Auto-edit (acceptEdits; shell prompts ask in NexusAgent)',
    },
    descriptions: {
      ask: 'Runs CodeBuddy headless with `--permission-mode default`. NexusAgent passes a `--settings` file whose `PreToolUse` hook routes tool calls to its loopback approval bridge, so write and shell calls that need permission open NexusAgent\'s approval dialog instead of being auto-denied. Turn off "Route CLI permission prompts to NexusAgent" to restore headless auto-deny.',
      auto_edit: 'Runs CodeBuddy headless with `--permission-mode acceptEdits`. File edits auto-apply and appear in reviewable diff cards; shell commands that need approval open NexusAgent\'s approval dialog through the `PreToolUse` hook instead of being auto-denied.',
    },
    summaries: {
      ask: 'CodeBuddy asks NexusAgent before edits and shell commands that need approval.',
      auto_edit: 'CodeBuddy can edit files automatically; shell commands that need approval ask in NexusAgent.',
    },
  },
  codex: {
    labels: {
      ask: 'Ask (permission requests open NexusAgent’s dialog)',
      auto_edit: 'Auto-edit (workspace sandbox; approval requests ask in NexusAgent)',
    },
    descriptions: {
      ask: 'Runs `codex exec -s read-only -c approval_policy="on-request"` with a `PermissionRequest` hook that asks NexusAgent before Codex would escalate or deny a shell action. Turn off "Route CLI permission prompts to NexusAgent" to restore `approval_policy="never"` headless denial.',
      auto_edit: 'Runs `codex exec -s workspace-write -c approval_policy="on-request"`. Codex edits inside its workspace sandbox directly; actions that need approval open NexusAgent\'s approval dialog through the `PermissionRequest` hook instead of being denied.',
    },
    summaries: {
      ask: 'Codex asks NexusAgent before shell actions that need approval.',
      auto_edit: 'Codex edits inside its sandbox; actions that need approval ask in NexusAgent.',
    },
  },
};

function bridgedCliCopy(
  mode: PermissionMode,
  cliToolKey: CliToolKey | undefined,
  approvalBridge: boolean,
  field: keyof BridgeCopy,
): string | undefined {
  if (!cliToolKey || !approvalBridge) return undefined;
  return CLI_BRIDGE_COPY[cliToolKey]?.[field][mode];
}

export function getPermissionModeSummary(
  mode: PermissionMode,
  cliToolKey?: CliToolKey,
  approvalBridge = true,
): string {
  const bridged = bridgedCliCopy(mode, cliToolKey, approvalBridge, 'summaries');
  if (bridged) return bridged;
  if (cliToolKey) return CLI_PERMISSION_SUMMARIES[cliToolKey][mode];
  switch (mode) {
    case 'plan':
      return 'Read-only: the assistant can look around, but cannot edit files or run shell commands.';
    case 'ask':
      return 'The assistant asks before edits, shell commands, or non-read-only MCP tools.';
    case 'auto_edit':
      return 'File edits apply automatically; shell commands and non-read-only MCP tools still ask.';
    case 'full_auto':
      return 'Edits and shell commands run without prompts; secret access still asks. Use only in trusted projects.';
  }
}

export function getPermissionModeLabel(
  mode: PermissionMode,
  cliToolKey?: CliToolKey,
  approvalBridge = true,
): string {
  const bridged = bridgedCliCopy(mode, cliToolKey, approvalBridge, 'labels');
  if (bridged) return bridged;
  if (cliToolKey) return CLI_PERMISSION_LABELS[cliToolKey][mode];
  return PERMISSION_MODE_LABELS[mode];
}

export function getPermissionModeDescription(
  mode: PermissionMode,
  cliToolKey?: CliToolKey,
  approvalBridge = true,
): string {
  const bridged = bridgedCliCopy(mode, cliToolKey, approvalBridge, 'descriptions');
  if (bridged) return bridged;
  if (cliToolKey) return CLI_PERMISSION_DESCRIPTIONS[cliToolKey][mode];
  switch (mode) {
    case 'plan':
      return 'Read-only exploration: only advertised read tools run. NexusAgent asks before most secret access (`.env`, keys, `.npmrc`, etc.) even in Plan mode; shell and write tools are blocked.';
    case 'ask':
      return 'Read tools run automatically; file writes, deletions, shell commands, and non-read-only MCP tools prompt for approval. NexusAgent asks before most secret access, and those prompts cannot be granted for the whole session.';
    case 'auto_edit':
      return 'Non-secret file edits apply immediately to disk (shown as reviewable diff cards with Undo file); shell commands and non-read-only MCP tools still prompt. NexusAgent asks before most secret access.';
    case 'full_auto':
      return 'Non-secret write and shell tools run without prompts. NexusAgent still asks before most secret access. This is not an OS containment boundary outside sandboxed Linux commands.';
  }
}

export function getShortPermissionModeLabel(
  mode: PermissionMode,
  cliToolKey?: CliToolKey,
  approvalBridge = true,
): string {
  // Compact labels fit narrow composer selects; full CLI-specific text belongs in
  // the select tooltip / settings cards, not truncated inside a 140px <option>.
  switch (mode) {
    case 'plan':
      return 'Plan';
    case 'ask':
      // Claude Code, CodeBuddy, and Codex prompt through NexusAgent when the
      // approval bridge is on; other headless CLIs deny instead of asking.
      if (cliToolKey && CLI_BRIDGE_COPY[cliToolKey] && approvalBridge) return 'Ask';
      return cliToolKey ? 'No approvals' : 'Ask';
    case 'auto_edit':
      return 'Auto-edit';
    case 'full_auto':
      return 'Full auto';
  }
}

const TOOL_ACTION_LABELS: Record<string, string> = {
  run_command: 'Run a command',
  read_file: 'Read a file',
  write_file: 'Write a file',
  delete_file: 'Delete a file',
  apply_patch: 'Apply a patch',
  list_files: 'List files',
  search_files: 'Search files',
  update_tasks: 'Update the task list',
  get_app_help: 'Read the NexusAgent guide',
  web_search: 'Search the web',
  web_fetch: 'Read a web page',
};

/** Plain-language action label shown in the approval dialog instead of a raw tool id. */
export function describeToolAction(toolName: string): string {
  if (TOOL_ACTION_LABELS[toolName]) return TOOL_ACTION_LABELS[toolName];
  if (toolName.startsWith('mcp__')) return 'Run an MCP tool';
  return 'Call a tool';
}

export function summarizeToolApproval(
  toolName: string,
  args: Record<string, unknown>,
  mcpServerName?: string,
): { title: string; detail: string } {
  if (toolName === 'run_command') {
    return {
      title: 'Run shell command',
      detail: String(args.command ?? ''),
    };
  }
  if (toolName === 'web_search') {
    return {
      title: 'Search the web',
      detail: String(args.query ?? ''),
    };
  }
  if (toolName === 'web_fetch') {
    return {
      title: 'Read web page',
      detail: String(args.url ?? ''),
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
  if (toolName.startsWith('mcp__')) {
    const parts = toolName.split('__');
    const label = parts.slice(2).join('__') || parts[1] || toolName;
    const server = mcpServerName?.trim();
    return {
      title: server ? `Run MCP tool ${label} on ${server}` : `Run MCP tool ${label}`,
      detail: JSON.stringify(args, null, 2).slice(0, 1500),
    };
  }
  return { title: `Call tool ${toolName}`, detail: JSON.stringify(args, null, 2).slice(0, 1500) };
}
