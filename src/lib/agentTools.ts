import { invoke } from '@tauri-apps/api/core';
import {
  deleteWorkspaceFile,
  flattenTreePaths,
  isTauriRuntime,
  listDirectoryChildren,
  loadWorkspaceTree,
  readWorkspaceFileByRelative,
  readWorkspaceFileBytesBase64,
  resolveWorkspacePath,
  revertWorkspaceFile,
  writeWorkspaceFile,
} from './tauriBridge';
import { callMcpTool, formatMcpToolResult, type McpToolInfo } from './mcpBridge';
import { applyFilePatch, parsePatchInput, type FilePatch } from './agentPatch';
import {
  describeGrantScope,
  describeGrantScopeShort,
  evaluatePermission,
  getToolRisk,
  isReadOnlyShellCommand,
  summarizeToolApproval,
  type PermissionMode,
} from './permissions';
import { commandMayExposeSecrets, isSecretFilePath } from './secretFiles';
import { computeDiffStats, createId } from './diffUtils';
import { countCompletedTasks, normalizeTaskList } from './tasks';
import { toErrorMessage } from './errors';
import { pluralize } from './grammar';
import { checkSyntax } from './syntaxCheck';
import { searchAppHelp } from './appHelp';
import type { BackgroundTask, ModifiedWorkspaceFile, TaskItem } from '../types';
import type { AgentToolDefinition } from '../providers/types';

export { isSecretFilePath } from './secretFiles';

export type ApprovalChoice = 'allow' | 'always' | 'deny';

export interface ApprovalDiffPreview {
  path: string;
  original: string;
  proposed: string;
  isNew: boolean;
}

export interface ApprovalRequest {
  /** Unique per prompt; remote approvals must echo it so stale taps cannot answer a newer request. */
  id?: string;
  toolName: string;
  title: string;
  detail: string;
  /** Plain-language subtitle; defaults to describeToolAction(toolName). */
  actionLabel?: string;
  filesSummary?: string[];
  /** Old vs. new content for write_file approvals (rendered as a diff). */
  diffPreview?: ApprovalDiffPreview;
  /** Extra caution shown above the diff (e.g. secret-file writes). */
  warning?: string;
  /** Long explanation of what an "Always" grant covers (shown as a tooltip). */
  grantScopeLabel?: string;
  /** Concise label for the grant button itself. */
  grantScopeShort?: string;
  /** When false, the approval dialog hides the session-wide "Always" grant option. */
  allowSessionGrant?: boolean;
  /** Title of the thread that triggered this prompt (shown when several runs are active). */
  threadLabel?: string;
  /** Name of the subagent whose tool call triggered this prompt, when applicable. */
  subagentLabel?: string;
}

export interface ToolExecutionOutput {
  content: string;
  isError?: boolean;
  /** Set when a permission check refused the call, so the timeline can say why. */
  deniedBy?: 'user' | 'policy';
  modifiedFiles?: ModifiedWorkspaceFile[];
  modifiedFilesTruncated?: boolean;
  images?: Array<{ data: string; mimeType: string }>;
  /** Full checklist snapshot when the update_tasks tool ran. */
  tasks?: TaskItem[];
  /** Parse failures introduced by this edit, as "path: message". */
  syntaxWarnings?: string[];
}

export type McpToolLookupResult = {
  serverId: string;
  serverName?: string;
  toolName: string;
  readOnlyHint?: boolean;
};

export interface BackgroundTaskResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled?: boolean;
  durationMs?: number;
}

export interface AgentToolContext {
  workspacePath: string | null;
  permissionMode: PermissionMode;
  sessionGrants: Set<string>;
  requestApproval: (req: ApprovalRequest) => Promise<ApprovalChoice>;
  lookupMcpTool?: (name: string) => McpToolLookupResult | null;
  /** Exact tool names advertised to the model in the current run/mode. */
  allowedToolNames?: Set<string>;
  signal?: AbortSignal;
  /** Thread that owns background tasks started by this run. */
  threadId?: string;
  registerBackgroundTask?: (task: {
    id: string;
    threadId: string;
    command: string;
    runId: string;
  }) => void;
  finishBackgroundTask?: (taskId: string, result: BackgroundTaskResult) => void;
  failBackgroundTask?: (taskId: string, error: string) => void;
  getBackgroundTask?: (taskId: string) => BackgroundTask | undefined;
}

/**
 * Read-only product-guide lookup tool offered alongside the built-ins in
 * Direct API agentic chats (not in subagents). Keeping the full app guide out
 * of the system prompt saves ~3.5k input tokens per turn; the model reads it
 * only when the user asks about NexusAgent itself.
 */
export function getAppHelpToolDefinition(): AgentToolDefinition {
  return {
    name: 'get_app_help',
    description:
      'Read the built-in NexusAgent product guide. Call this before answering questions about how to use NexusAgent itself: setup, models and providers, settings, permission modes, shortcuts, skills, subagents, updates, or features. Returns the guide sections most relevant to the optional query.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Optional keywords describing what the user asked about (e.g. "openrouter key", "keyboard shortcuts", "plan mode").',
        },
      },
    },
  };
}

export function getBuiltinToolDefinitions(mode: PermissionMode): AgentToolDefinition[] {
  const readTools: AgentToolDefinition[] = [
    {
      name: 'read_file',
      description: 'Read the text content of a file relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to workspace root' },
          start_line: { type: 'number', description: 'Optional 1-based starting line' },
          max_lines: { type: 'number', description: 'Optional maximum number of lines to read' },
        },
        required: ['path'],
      },
    },
    {
      name: 'list_files',
      description:
        'List immediate child files and folders of a workspace directory (path default "."). Set recursive: true to list all nested paths recursively.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Optional directory relative to workspace root (default ".")' },
          recursive: { type: 'boolean', description: 'List recursively under path (default false)' },
          max_results: { type: 'number', description: 'Maximum entries (default 400, max 2000)' },
        },
      },
    },
    {
      name: 'search_files',
      description: 'Search workspace file contents case-insensitively for a literal text query.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal text to search for' },
          max_results: { type: 'number', description: 'Maximum matches (default 60)' },
        },
        required: ['query'],
      },
    },
    {
      name: 'update_tasks',
      description:
        'Replace the task checklist shown in the chat. Use it to plan multi-step work and keep progress current: keep at most one item in_progress, and mark an item done only after the work is actually finished. This only updates the checklist and changes no files, so it is allowed in every permission mode including Plan.',
      parameters: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            description: 'The full ordered task list (replaces any previous list).',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'Short description of the task' },
                status: {
                  type: 'string',
                  enum: ['pending', 'in_progress', 'done'],
                  description: 'Task state',
                },
              },
              required: ['content', 'status'],
            },
          },
        },
        required: ['tasks'],
      },
    },
    {
      name: 'task_output',
      description:
        'Read the status and captured output of a background command started with run_command background: true.',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: 'Task id returned when the command started' },
          max_chars: {
            type: 'number',
            description: 'Maximum characters of output to return from the end (default 4000)',
          },
        },
        required: ['task_id'],
      },
    },
  ];

  if (mode === 'plan') return readTools;

  return [
    ...readTools,
    {
      name: 'apply_patch',
      description:
        'Apply patches to workspace files (unified diff or Codex *** Begin Patch envelopes with Update File, Add File, Delete File, Move to). Multiple sections for the same file are composed together atomically.',
      parameters: {
        type: 'object',
        properties: {
          patch: { type: 'string', description: 'The patch text' },
        },
        required: ['patch'],
      },
    },
    {
      name: 'write_file',
      description: 'Create or overwrite a complete file in the workspace. Prefer apply_patch for small edits to existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to workspace root' },
          content: { type: 'string', description: 'Complete file content' },
        },
        required: ['path', 'content'],
      },
    },
    {
      name: 'delete_file',
      description: 'Delete a file inside the workspace (permission checked).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to workspace root' },
        },
        required: ['path'],
      },
    },
    {
      name: 'run_command',
      description:
        'Run a shell command (builds, tests, git status, installs) and return stdout, stderr, exit code, and tracked workspace file changes. On Linux with bubblewrap, commands run in an OS sandbox confined to the workspace with no network access (both read-only and read-write commands). On other systems, runs with workspace cwd, lexical/canonical path and symlink checks, and your permission mode (not a full OS sandbox). Never available in Plan mode.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
          timeout_ms: { type: 'number', description: 'Timeout in ms (default 120000, max 600000)' },
          background: {
            type: 'boolean',
            description:
              'Start the command in the background and return a task id immediately (use task_output to check it and task_stop to cancel). Best for long builds, test watchers and dev servers.',
          },
        },
        required: ['command'],
      },
    },
    {
      name: 'task_stop',
      description: 'Cancel a running background command started with run_command background: true.',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: 'Task id returned when the command started' },
        },
        required: ['task_id'],
      },
    },
    {
      name: 'web_search',
      description:
        'Search the public web and return top results (title, URL, snippet). Runs in the desktop app with a keyless search backend. Requires approval like run_command and is not available in Plan mode.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' },
          limit: { type: 'number', description: 'Maximum results (default 5, max 10)' },
        },
        required: ['query'],
      },
    },
    {
      name: 'web_fetch',
      description:
        'Fetch a public http(s) web page and return its readable text (HTML stripped), final URL, title and HTTP status. Requires approval like run_command and is not available in Plan mode.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The http:// or https:// URL to read' },
          max_chars: {
            type: 'number',
            description: 'Maximum characters of text to return (default 8000, max 40000)',
          },
        },
        required: ['url'],
      },
    },
  ];
}

/**
 * Tools that still make sense with no project folder open (built-in web access
 * and the task checklist). Other built-in tools need a workspace.
 */
const WORKSPACE_INDEPENDENT_TOOL_NAMES = new Set(['web_search', 'web_fetch', 'update_tasks']);
/** Built-ins that work without a workspace folder (so "open a folder" is not their problem). */
const MCP_FREE_TOOLS = new Set(['web_search', 'web_fetch', 'update_tasks']);

/** Keeps only workspace-independent tools when no folder is open. */
export function filterBuiltinToolsForWorkspace(
  defs: AgentToolDefinition[],
  hasWorkspace: boolean,
): AgentToolDefinition[] {
  if (hasWorkspace) return defs;
  return defs.filter((tool) => WORKSPACE_INDEPENDENT_TOOL_NAMES.has(tool.name));
}

/** Drops tools that need the Tauri desktop runtime (web_search/web_fetch) in browser preview. */
export function filterBuiltinToolsForRuntime(
  defs: AgentToolDefinition[],
  desktopRuntime: boolean,
): AgentToolDefinition[] {
  if (desktopRuntime) return defs;
  return defs.filter((tool) => tool.name !== 'web_search' && tool.name !== 'web_fetch');
}

/** Drops the built-in web tools when the provider's native server-side search is active. */
export function filterBuiltinToolsForNativeSearch(
  defs: AgentToolDefinition[],
  nativeWebSearch: boolean,
): AgentToolDefinition[] {
  if (!nativeWebSearch) return defs;
  return defs.filter((tool) => tool.name !== 'web_search' && tool.name !== 'web_fetch');
}

function sanitizeToolSegment(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^-+|-+$/g, '');
  return clean || 'tool';
}

export function buildMcpToolRegistry(serversTools: McpToolInfo[], maxTools = 200) {
  const tools: AgentToolDefinition[] = [];
  const map = new Map<string, McpToolLookupResult>();
  for (const t of serversTools.slice(0, maxTools)) {
    let name = `mcp__${sanitizeToolSegment(t.serverId)}__${sanitizeToolSegment(t.name)}`;
    if (name.length > 60) name = name.slice(0, 60);
    while (map.has(name)) name = `${name.slice(0, 56)}_${map.size}`;
    map.set(
      name,
      t.readOnlyHint !== undefined
        ? {
            serverId: t.serverId,
            serverName: t.serverName,
            toolName: t.name,
            readOnlyHint: t.readOnlyHint,
          }
        : { serverId: t.serverId, serverName: t.serverName, toolName: t.name },
    );
    tools.push({
      name,
      description: `[MCP: ${t.serverName}] ${t.description}`.slice(0, 900),
      parameters:
        t.inputSchema && typeof t.inputSchema === 'object'
          ? t.inputSchema
          : { type: 'object', properties: {} },
    });
  }
  return {
    tools,
    lookup: (name: string) => map.get(name) ?? null,
  };
}

export function grantKeyForTool(
  toolName: string,
  risk: ReturnType<typeof getToolRisk>,
  mcpServerId?: string,
  workspaceKey?: string | null,
  mcpToolName?: string,
): string {
  let base: string;
  if (mcpServerId) base = `mcp:${mcpServerId}:${mcpToolName ?? toolName}`;
  else if (toolName === 'delete_file') base = 'workspace:delete';
  else if (toolName === 'write_file' || toolName === 'apply_patch') base = 'workspace:write';
  else if (risk === 'write') base = 'workspace:write';
  else if (toolName === 'run_command') base = 'workspace:run_command';
  else base = `tool:${toolName}`;
  return workspaceKey ? `${base}@${workspaceKey}` : base;
}

interface PermissionOptions {
  title?: string;
  detail?: string;
  filesSummary?: string[];
  diffPreview?: ApprovalDiffPreview;
  warning?: string;
  /** Bypass auto-approval, session grants, and Plan read auto-allow. */
  forcePrompt?: boolean;
  allowSessionGrant?: boolean;
  grantScopeLabel?: string;
  grantScopeShort?: string;
}

async function requestToolPermission(
  toolName: string,
  args: Record<string, unknown>,
  mode: PermissionMode,
  ctx: AgentToolContext,
  mcpInfo?: {
    serverId: string;
    serverName?: string;
    toolName?: string;
    readOnlyHint?: boolean;
  } | null,
  options?: PermissionOptions,
): Promise<{ allowed: boolean; reason?: string; deniedBy?: 'user' | 'policy' }> {
  const isMcp = Boolean(mcpInfo) || toolName.startsWith('mcp__');
  const risk = getToolRisk(toolName, args, isMcp);
  const key = grantKeyForTool(
    toolName,
    risk,
    mcpInfo?.serverId,
    ctx.workspacePath,
    mcpInfo?.toolName,
  );
  const allowSessionGrant = options?.allowSessionGrant !== false;

  if (!options?.forcePrompt) {
    const decision = evaluatePermission(mode, risk, allowSessionGrant && ctx.sessionGrants.has(key));
    if (decision === 'deny') {
      return {
        allowed: false,
        deniedBy: 'policy',
        reason:
          mode === 'plan'
            ? `Blocked: Plan mode is read-only. Cannot run ${toolName} while Plan mode is active. Provide a plan instead.`
            : 'Blocked by permission policy.',
      };
    }
    if (decision === 'auto') return { allowed: true };
  }

  const summary = summarizeToolApproval(toolName, args, mcpInfo?.serverName);
  const choice = await ctx.requestApproval({
    toolName,
    title: options?.title ?? summary.title,
    detail: options?.detail ?? summary.detail,
    filesSummary: options?.filesSummary,
    diffPreview: options?.diffPreview,
    warning: options?.warning,
    grantScopeLabel: allowSessionGrant
      ? options?.grantScopeLabel ??
        describeGrantScope(
          toolName,
          risk,
          mcpInfo?.serverId,
          mcpInfo?.toolName,
          mcpInfo?.serverName,
        )
      : undefined,
    grantScopeShort: allowSessionGrant
      ? options?.grantScopeShort ??
        describeGrantScopeShort(
          toolName,
          risk,
          mcpInfo?.serverId,
          mcpInfo?.toolName,
          mcpInfo?.serverName,
        )
      : undefined,
    allowSessionGrant,
  });
  if (choice === 'deny') {
    return {
      allowed: false,
      deniedBy: 'user',
      reason: `User denied this ${toolName} call. Do not repeat the same call; explain what you wanted to do or ask how to proceed.`,
    };
  }
  if (choice === 'always' && allowSessionGrant) ctx.sessionGrants.add(key);
  return { allowed: true };
}

/** Parse failures introduced by this edit, as "path: message". */
async function syntaxWarningsForEdits(
  edits: Array<{ rel: string; before: string | null; after: string }>,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const edit of edits) {
    const after = await checkSyntax(edit.rel, edit.after);
    if (after.ok) continue;
    // Only warn when this edit broke a file that parsed before (or is new).
    if (edit.before !== null) {
      const before = await checkSyntax(edit.rel, edit.before);
      if (!before.ok) continue;
    }
    warnings.push(`${edit.rel}: ${after.message}`);
  }
  return warnings;
}

/** Turns a permission refusal into a tool result that remembers *why* it was refused. */
function deniedToolResult(perm: {
  reason?: string;
  deniedBy?: 'user' | 'policy';
}): ToolExecutionOutput {
  return {
    content: perm.reason ?? 'Denied.',
    isError: true,
    deniedBy: perm.deniedBy ?? 'policy',
  };
}

interface FileWriteOp {
  kind: 'write' | 'delete';
  rel: string;
  original: string | null;
  originalBase64?: string;
  next: string;
  isNew: boolean;
}

interface PatchPathState {
  rel: string;
  diskOriginal: string | null;
  working: string;
  deleted: boolean;
  moveTarget?: string;
  createdInAdd?: boolean;
  touched?: boolean;
}

function normalizeRelKey(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

async function preparePatchOps(root: string, patchText: string) {
  const parsed = parsePatchInput(patchText);
  if (parsed.length === 0) {
    return { error: 'No valid file sections found in patch.' };
  }

  const states = new Map<string, PatchPathState>();
  const order: string[] = [];
  const errors: string[] = [];

  const getState = async (fp: FilePatch): Promise<PatchPathState> => {
    const key = normalizeRelKey(fp.path);
    resolveWorkspacePath(root, key);
    const existing = states.get(key);
    if (existing) return existing;
    const disk = await readWorkspaceFileByRelative(root, key);
    const created: PatchPathState = {
      rel: key,
      diskOriginal: disk,
      working: disk ?? '',
      deleted: false,
    };
    states.set(key, created);
    order.push(key);
    return created;
  };

  for (const fp of parsed) {
    try {
      const st = await getState(fp);
      const opKind: FilePatch['operation'] = fp.operation ?? (fp.isNew ? 'add' : 'update');
      if (opKind === 'delete') {
        if (st.diskOriginal === null && !st.touched && !st.deleted) {
          errors.push(`Delete File target does not exist: ${st.rel}`);
          continue;
        }
        if (st.deleted) continue;
        if (fp.hunks.length > 0) {
          const res = applyFilePatch(st.working, { ...fp, operation: 'update' });
          if (!res.ok) {
            errors.push(res.error);
            continue;
          }
          st.working = res.content;
        }
        st.deleted = true;
        st.touched = true;
        continue;
      }

      if (opKind === 'add' && st.diskOriginal !== null && !st.deleted) {
        errors.push(
          `Add File target already exists: ${st.rel}. Use Update File to modify an existing file.`,
        );
        continue;
      }
      if (opKind === 'update' && st.diskOriginal === null && !st.createdInAdd) {
        errors.push(
          `Update File target does not exist: ${st.rel}. Use *** Add File: ${st.rel} to create a new file.`,
        );
        continue;
      }

      if (opKind === 'move' && fp.movePath) {
        resolveWorkspacePath(root, fp.movePath);
        const targetKey = normalizeRelKey(fp.movePath);
        if (targetKey !== st.rel) {
          const targetState = states.get(targetKey);
          const targetDisk =
            targetState !== undefined
              ? targetState.diskOriginal
              : await readWorkspaceFileByRelative(root, targetKey).catch(() => null);
          if (targetDisk !== null) {
            errors.push(`Move target already exists: ${targetKey}`);
            continue;
          }
        }
        st.moveTarget = targetKey;
      }

      const effectivePatch = {
        ...fp,
        isNew: opKind === 'add' || (st.diskOriginal === null && st.working === ''),
        operation: 'update' as const,
      };
      const res = applyFilePatch(st.working, effectivePatch);
      if (!res.ok) {
        errors.push(res.error);
        continue;
      }
      st.working = res.content;
      st.deleted = false;
      st.touched = true;
      if (opKind === 'add') st.createdInAdd = true;
    } catch (e) {
      errors.push(toErrorMessage(e, `Invalid path ${fp.path}`));
    }
  }

  if (errors.length > 0) {
    return { error: errors.join('\n') };
  }

  const ops: FileWriteOp[] = [];
  const pushWrite = async (relRaw: string, next: string) => {
    const rel = normalizeRelKey(relRaw);
    resolveWorkspacePath(root, rel);
    const st = states.get(rel);
    const original = st
      ? st.diskOriginal
      : await readWorkspaceFileByRelative(root, rel).catch(() => null);
    const idx = ops.findIndex((o) => o.rel === rel);
    const op: FileWriteOp = {
      kind: 'write',
      rel,
      original: original ?? null,
      next,
      isNew: original === null,
    };
    if (idx >= 0) ops.splice(idx, 1);
    ops.push(op);
  };
  const pushDelete = (relRaw: string) => {
    const rel = normalizeRelKey(relRaw);
    const st = states.get(rel);
    const original = st ? st.diskOriginal : null;
    if (original === null) return;
    const idx = ops.findIndex((o) => o.rel === rel);
    const op: FileWriteOp = { kind: 'delete', rel, original, next: '', isNew: false };
    if (idx >= 0) ops.splice(idx, 1);
    ops.push(op);
  };

  for (const key of order) {
    const st = states.get(key)!;
    if (st.deleted) {
      pushDelete(st.rel);
      continue;
    }
    if (st.moveTarget && st.moveTarget !== st.rel) {
      pushDelete(st.rel);
      await pushWrite(st.moveTarget, st.working);
      continue;
    }
    if (st.working !== (st.diskOriginal ?? '')) {
      await pushWrite(st.rel, st.working);
    }
  }

  return { ops };
}

async function executeApplyPatch(
  root: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<ToolExecutionOutput> {
  const patchText = String(args.patch ?? '');
  if (!patchText.trim()) return { content: 'patch text is empty.', isError: true };

  let prep: Awaited<ReturnType<typeof preparePatchOps>>;
  try {
    prep = await preparePatchOps(root, patchText);
  } catch (e) {
    return {
      content: `Patch preflight failed (0 files written): ${toErrorMessage(e)}`,
      isError: true,
    };
  }

  if ('error' in prep && prep.error) {
    return {
      content: `Patch NOT applied (0 files written — preflight failed):\n${prep.error}\nUse read_file to get exact current file content and try again.`,
      isError: true,
    };
  }

  const ops = (prep as { ops: FileWriteOp[] }).ops;
  if (ops.length === 0) {
    return { content: 'Patch produced no net file changes (files on disk already match).' };
  }

  const summaryDetail = ops
    .map((o) => {
      const st = computeDiffStats(o.original ?? '', o.kind === 'delete' ? '' : o.next);
      return `${o.kind === 'delete' ? '[delete] ' : ''}${o.rel} (+${st.additions} / -${st.deletions})`;
    })
    .join('\n');

  const secretTargets = ops.filter((o) => isSecretFilePath(o.rel));
  const perm = await requestToolPermission('apply_patch', args, ctx.permissionMode, ctx, null, {
    title:
      secretTargets.length > 0
        ? `Patch modifies secret ${secretTargets.length === 1 ? 'file' : 'files'}: ${secretTargets.map((s) => s.rel).join(', ')}`
        : `Apply patch to ${pluralize(ops.length, 'file')}`,
    detail:
      secretTargets.length > 0
        ? `${summaryDetail}\n\nWARNING: This patch modifies secret/credential files. Explicit per-call consent is required; session grants and Full auto do not bypass this.\n\n${patchText.slice(0, 1200)}`
        : `${summaryDetail}\n\n${patchText.slice(0, 1200)}`,
    filesSummary: summaryDetail.split('\n'),
    ...(secretTargets.length > 0
      ? { forcePrompt: true, allowSessionGrant: false }
      : {}),
  });
  if (!perm.allowed) return deniedToolResult(perm);

  const applied: FileWriteOp[] = [];
  try {
    for (const op of ops) {
      if (op.kind === 'delete') {
        await deleteWorkspaceFile(root, op.rel);
      } else {
        await writeWorkspaceFile(root, op.rel, op.next);
      }
      applied.push(op);
    }
  } catch (writeErr) {
    const rollbackFailures: FileWriteOp[] = [];
    for (const done of [...applied].reverse()) {
      try {
        await revertWorkspaceFile(root, done.rel, done.original ?? '', done.original === null, done.originalBase64);
      } catch {
        rollbackFailures.push(done);
      }
    }
    const unrecovered: ModifiedWorkspaceFile[] = rollbackFailures.map((op) => ({
      relativePath: op.rel,
      status: op.kind === 'delete' ? 'D' : op.isNew ? '??' : 'M',
      originalContent: op.original ?? '',
      currentContent: op.kind === 'delete' ? '' : op.next,
      isNew: op.isNew,
      isDeleted: op.kind === 'delete',
    }));
    return {
      content: `Patch write failed: ${toErrorMessage(writeErr)}. Undid ${applied.length - rollbackFailures.length} of ${pluralize(applied.length, 'written file')}.${
        rollbackFailures.length > 0
          ? ` WARNING: ${rollbackFailures.map((f) => f.rel).join(', ')} could not be undone and are still modified.`
          : ' Workspace files are back to their pre-patch state.'
      }`,
      isError: true,
      ...(unrecovered.length > 0 ? { modifiedFiles: unrecovered } : {}),
    };
  }

  const modifiedMap = new Map<string, ModifiedWorkspaceFile>();
  for (const op of ops) {
    const isDelete = op.kind === 'delete';
    const existing = modifiedMap.get(op.rel);
    modifiedMap.set(op.rel, {
      relativePath: op.rel,
      status: isDelete ? 'D' : op.isNew ? '??' : 'M',
      originalContent: existing ? existing.originalContent : (op.original ?? ''),
      currentContent: isDelete ? '' : op.next,
      isNew: existing ? Boolean(existing.isNew) : op.isNew,
      isDeleted: isDelete,
    });
  }

  const syntaxWarnings = await syntaxWarningsForEdits(
    ops
      .filter((op) => op.kind !== 'delete')
      .map((op) => ({ rel: op.rel, before: op.original ?? null, after: op.next })),
  );

  return {
    content: `Applied patch successfully to:\n${summaryDetail}${
      syntaxWarnings.length > 0
        ? `\n\nSyntax check failed:\n${syntaxWarnings
            .map((warning) => `- ${warning}`)
            .join('\n')}\nThe patch was applied, but ${
              syntaxWarnings.length === 1
                ? 'the file above does not parse — fix it before continuing.'
                : 'the files above do not parse — fix them before continuing.'
            }`
        : ''
    }`,
    modifiedFiles: [...modifiedMap.values()],
    ...(syntaxWarnings.length > 0 ? { syntaxWarnings } : {}),
  };
}

export async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<ToolExecutionOutput> {
  try {
    if (ctx.signal?.aborted) {
      return { content: 'Cancelled by user.', isError: true };
    }

    const mcpInfo = ctx.lookupMcpTool?.(toolName) ?? null;
    if (ctx.allowedToolNames && !ctx.allowedToolNames.has(toolName)) {
      // File/workspace tools disappear when the thread has no workspace. Do
      // not blame the permission mode for that: the model (and the user) need
      // to hear that a project folder has to be opened first.
      if (
        !ctx.workspacePath &&
        !mcpInfo &&
        toolName !== 'get_app_help' &&
        !MCP_FREE_TOOLS.has(toolName)
      ) {
        return {
          content: `Tool "${toolName}" needs an open workspace folder, and this thread has none. Ask the user to open a project folder, or answer without workspace tools.`,
          isError: true,
        };
      }
      return {
        content: `Tool "${toolName}" is not advertised for this run or permission mode (${ctx.permissionMode}). Do not call unadvertised tools.`,
        isError: true,
      };
    }
    if (!mcpInfo && !toolName.startsWith('mcp__')) {
      const advertisedBuiltin =
        toolName === 'get_app_help' ||
        getBuiltinToolDefinitions(ctx.permissionMode).some((t) => t.name === toolName);
      if (!advertisedBuiltin) {
        return {
          content: `Tool "${toolName}" is not available in ${ctx.permissionMode} mode (not advertised for this run). Do not call unadvertised tools.`,
          isError: true,
        };
      }
    }

    if (mcpInfo || toolName.startsWith('mcp__')) {
      if (!mcpInfo) {
        return { content: `Unknown MCP tool mapping: ${toolName}`, isError: true };
      }
      const perm = await requestToolPermission(toolName, args, ctx.permissionMode, ctx, mcpInfo);
      if (!perm.allowed) return deniedToolResult(perm);
      const raw = await callMcpTool(mcpInfo.serverId, mcpInfo.toolName, args, ctx.workspacePath);
      const formatted = formatMcpToolResult(raw);
      return {
        content: formatted.text,
        isError: formatted.isError,
        ...(formatted.images && formatted.images.length > 0 ? { images: formatted.images } : {}),
      };
    }

    switch (toolName) {
      case 'read_file': {
        const rel = String(args.path ?? '').trim();
        if (!rel) return { content: 'path is required.', isError: true };
        const normRel = rel.replace(/\\/g, '/');
        const isAbsSkillPath =
          /(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(normRel) &&
          (normRel.startsWith('/') || /^[a-zA-Z]:\//.test(normRel));
        if (isAbsSkillPath) {
          // Rust verifies the canonical path is directly inside a known skill root
          // (user-global ~/.<agent>/skills or this workspace's skills dirs).
          const skillText = await invoke<string>('read_skill_file_safe', {
            path: rel,
            workspacePath: ctx.workspacePath,
          });
          const clipped = skillText.slice(0, 60_000);
          return { content: clipped || '(empty skill file)' };
        }
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        if (isSecretFilePath(rel)) {
          const perm = await requestToolPermission('read_file', args, ctx.permissionMode, ctx, null, {
            forcePrompt: true,
            allowSessionGrant: false,
            title: `Read secret file ${rel}?`,
            detail: `${rel}\n\nThis file may contain environment secrets, private keys, or credentials. Explicit consent is required every time, in every mode including Plan. Session-wide "Always" grants are disabled for secret reads.`,
          });
          if (!perm.allowed) return deniedToolResult(perm);
        }
        const text = await readWorkspaceFileByRelative(ctx.workspacePath, rel);
        if (text === null) return { content: `File not found: ${rel}`, isError: true };
        const lines = text.split(/\r?\n/);
        const startLine = Math.max(1, Number(args.start_line) || 1);
        const maxLines = Math.min(4000, Math.max(1, Number(args.max_lines) || 4000));
        let slice = lines.slice(startLine - 1, startLine - 1 + maxLines).join('\n');
        if (slice.length > 60_000) slice = `${slice.slice(0, 60_000)}\n...[truncated at 60KB]`;
        return { content: slice || '(empty range)' };
      }

      case 'list_files': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const maxResults = Math.min(2000, Math.max(1, Number(args.max_results) || 400));
        const sub = String(args.path ?? '').trim();
        if (args.recursive === true) {
          const tree = await loadWorkspaceTree(ctx.workspacePath);
          let paths = flattenTreePaths(tree, maxResults * 4);
          if (sub && sub !== '.') {
            const prefix = sub.replace(/\\/g, '/').replace(/\/+$/, '');
            resolveWorkspacePath(ctx.workspacePath, prefix);
            paths = paths.filter((p) => p === prefix || p.startsWith(`${prefix}/`));
          }
          return {
            content: paths.slice(0, maxResults).join('\n') || '(workspace has no files)',
          };
        }
        const dirRel = sub && sub !== '.' ? sub : '.';
        if (dirRel !== '.') resolveWorkspacePath(ctx.workspacePath, dirRel);
        const children = await listDirectoryChildren(ctx.workspacePath, dirRel);
        const lines = children
          .slice(0, maxResults)
          .map((c) => (c.isDir ? `${c.relativePath}/` : c.relativePath));
        return { content: lines.join('\n') || '(directory is empty)' };
      }

      case 'search_files': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const query = String(args.query ?? '');
        const matches = await invoke<Array<{ relativePath: string; lineNumber: number; lineText: string }>>(
          'agent_search_files',
          {
            root: ctx.workspacePath,
            query,
            maxResults: Math.min(200, Math.max(1, Number(args.max_results) || 60)),
          },
        );
        if (!matches.length) return { content: `No matches found for "${query}".` };
        return {
          content: matches.map((m) => `${m.relativePath}:${m.lineNumber}: ${m.lineText}`).join('\n'),
        };
      }

      case 'apply_patch': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        return executeApplyPatch(ctx.workspacePath, args, ctx);
      }

      case 'write_file': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const rel = String(args.path ?? '').trim();
        const content = String(args.content ?? '');
        if (!rel) return { content: 'path is required.', isError: true };
        resolveWorkspacePath(ctx.workspacePath, rel);
        const prev = await readWorkspaceFileByRelative(ctx.workspacePath, rel);
        const secretWrite = isSecretFilePath(rel);
        const isNew = prev === null;
        const original = prev ?? '';
        const stats = computeDiffStats(original, content);
        const writeSummary = `${rel}\n${isNew ? 'New file' : 'Overwrite existing file'} · ${content.length.toLocaleString()} chars · +${stats.additions} / -${stats.deletions}`;
        const perm = await requestToolPermission('write_file', args, ctx.permissionMode, ctx, null, {
          title: secretWrite
            ? `Modify secret file ${rel}?`
            : isNew
              ? `Create new file ${rel}?`
              : `Overwrite ${rel}?`,
          detail: writeSummary,
          filesSummary: [writeSummary.split('\n')[1] ?? ''],
          diffPreview: { path: rel, original, proposed: content, isNew },
          ...(secretWrite
            ? {
                warning:
                  'Writing to secret/credential files always requires explicit per-call consent (bypasses Auto-edit, session grants, and Full auto).',
                forcePrompt: true,
                allowSessionGrant: false,
              }
            : {}),
        });
        if (!perm.allowed) return deniedToolResult(perm);
        await writeWorkspaceFile(ctx.workspacePath, rel, content);
        const syntaxWarnings = await syntaxWarningsForEdits([
          { rel, before: prev, after: content },
        ]);
        return {
          content: `Wrote ${rel} (${content.length} chars).${
            syntaxWarnings.length > 0
              ? `\n\nSyntax check failed: ${syntaxWarnings[0]}\nThe file was written but does not parse — fix it before continuing.`
              : ''
          }`,
          ...(syntaxWarnings.length > 0 ? { syntaxWarnings } : {}),
          modifiedFiles: [
            {
              relativePath: rel,
              status: prev === null ? '??' : 'M',
              originalContent: prev ?? '',
              currentContent: content,
              isNew: prev === null,
              isDeleted: false,
            },
          ],
        };
      }

      case 'delete_file': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const rel = String(args.path ?? '').trim();
        if (!rel) return { content: 'path is required.', isError: true };
        resolveWorkspacePath(ctx.workspacePath, rel);
        const b64 = await readWorkspaceFileBytesBase64(ctx.workspacePath, rel);
        if (b64 === null) return { content: `File not found: ${rel}`, isError: true };
        const prevText = await readWorkspaceFileByRelative(ctx.workspacePath, rel).catch(
          () => null as string | null,
        );
        const secretDelete = isSecretFilePath(rel);
        const perm = await requestToolPermission('delete_file', args, ctx.permissionMode, ctx, null, {
          ...(secretDelete
            ? {
                forcePrompt: true,
                allowSessionGrant: false,
                title: `Delete secret file ${rel}?`,
                detail: `${rel}\n\nDeleting secret/credential files always requires explicit per-call consent (bypasses session grants and Full auto).`,
              }
            : {}),
        });
        if (!perm.allowed) return deniedToolResult(perm);
        await deleteWorkspaceFile(ctx.workspacePath, rel);
        return {
          content: `Deleted ${rel}.${prevText === null ? ' (binary file — rollback supported via saved bytes)' : ''}`,
          modifiedFiles: [
            {
              relativePath: rel,
              status: 'D',
              originalContent: prevText ?? '',
              ...(prevText === null ? { originalBase64: b64 } : {}),
              currentContent: '',
              isNew: false,
              isDeleted: true,
            },
          ],
        };
      }

      case 'run_command': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const command = String(args.command ?? '').trim();
        if (!command) return { content: 'command is required.', isError: true };
        const touchesSecrets = commandMayExposeSecrets(command);
        const perm = await requestToolPermission('run_command', args, ctx.permissionMode, ctx, null, {
          ...(touchesSecrets
            ? {
                forcePrompt: true,
                allowSessionGrant: false,
                title: 'Run command that may access secret files?',
                detail: `${command}\n\nThis command may read or modify .env files, private keys, or credential files (or search recursively where secrets live). Explicit one-time consent is required — session "Always" grants and Full auto never bypass this. Use search_files for safe workspace text search.`,
              }
            : {}),
        });
        if (!perm.allowed) return deniedToolResult(perm);
        const runId = createId('shell');
        const runArgs = {
          command,
          workspacePath: ctx.workspacePath,
          timeoutMs: Number(args.timeout_ms) || 120_000,
          runId,
          restrictToWorkspace: true,
          sandboxReadOnly: isReadOnlyShellCommand(command),
          // Only set after explicit one-time user approval above; forces sandbox to run
          // unsandboxed-with-prompt rather than auto-read-only and lets Rust's secret guard pass.
          allowSecretAccess: touchesSecrets,
        };
        if (args.background === true) {
          if (!ctx.registerBackgroundTask || !ctx.threadId) {
            return {
              content: 'Background tasks are not available in this runtime.',
              isError: true,
            };
          }
          const taskId = createId('task');
          const pending = invoke<{
            exitCode: number | null;
            stdout: string;
            stderr: string;
            timedOut: boolean;
            cancelled?: boolean;
            durationMs?: number;
          }>('agent_run_command', runArgs);
          ctx.registerBackgroundTask({
            id: taskId,
            threadId: ctx.threadId,
            command,
            runId,
          });
          void pending
            .then((bgResult) => {
              ctx.finishBackgroundTask?.(taskId, {
                exitCode: bgResult.exitCode ?? null,
                stdout: bgResult.stdout ?? '',
                stderr: bgResult.stderr ?? '',
                timedOut: Boolean(bgResult.timedOut),
                cancelled: Boolean(bgResult.cancelled),
                durationMs: bgResult.durationMs,
              });
            })
            .catch((err) => {
              ctx.failBackgroundTask?.(
                taskId,
                toErrorMessage(err, 'Background command failed.'),
              );
            });
          return {
            content: `Started in the background as task ${taskId}. The command keeps running independently of this turn. Use task_output with task_id "${taskId}" to check progress, or task_stop to cancel it.`,
          };
        }
        const onAbort = () => {
          void invoke('cancel_agent_shell', { runId }).catch(() => undefined);
        };
        ctx.signal?.addEventListener('abort', onAbort, { once: true });
        let result: {
          exitCode: number | null;
          stdout: string;
          stderr: string;
          timedOut: boolean;
          cancelled?: boolean;
          modifiedFiles?: ModifiedWorkspaceFile[];
          modifiedFilesTruncated?: boolean;
          sandboxed?: boolean;
          sandboxMode?: string;
        };
        try {
          result = await invoke('agent_run_command', runArgs);
        } finally {
          ctx.signal?.removeEventListener('abort', onAbort);
        }
        const isNetworkIsolatedRo =
          result.sandboxMode === 'bubblewrap-ro-no-net' || result.sandboxMode === 'read-only';
        const sandboxLine = result.sandboxed
          ? `[Sandbox: bubblewrap ${result.sandboxMode ?? 'workspace-write'}${isNetworkIsolatedRo ? ', network-isolated' : ''}]`
          : '[Sandbox note: OS sandbox unavailable on this platform; ran with workspace cwd and canonical path checks, not a full OS sandbox]';
        const parts = [
          `Exit code: ${result.cancelled ? 'CANCELLED' : result.timedOut ? 'TIMED OUT' : result.exitCode ?? 'unknown'}`,
          sandboxLine,
          result.stdout.trim() ? `STDOUT:\n${result.stdout}` : '',
          result.stderr.trim() ? `STDERR:\n${result.stderr}` : '',
        ].filter(Boolean);
        return {
          content: parts.join('\n\n') || '(no output)',
          isError: Boolean(result.cancelled) || result.timedOut || (result.exitCode !== null && result.exitCode !== 0),
          ...(result.modifiedFiles && result.modifiedFiles.length > 0
            ? { modifiedFiles: result.modifiedFiles }
            : {}),
          ...(result.modifiedFilesTruncated ? { modifiedFilesTruncated: true } : {}),
        };
      }

      case 'task_output': {
        const taskId = String(args.task_id ?? '').trim();
        if (!taskId) return { content: 'task_id is required.', isError: true };
        const task = ctx.getBackgroundTask?.(taskId);
        if (!task) return { content: `Unknown background task "${taskId}".`, isError: true };
        const maxChars = Math.min(20_000, Math.max(200, Number(args.max_chars) || 4000));
        const elapsedMs = (task.finishedAt ?? Date.now()) - task.startedAt;
        const lines = [
          `Task ${task.id}: ${task.status}`,
          `Command: ${task.command}`,
          `Elapsed: ${(elapsedMs / 1000).toFixed(1)}s`,
          task.exitCode !== undefined ? `Exit code: ${task.exitCode ?? 'unknown'}` : '',
          task.error ? `Error: ${task.error}` : '',
        ].filter(Boolean);
        const output = (task.output ?? '').trim();
        if (output) {
          lines.push(
            'OUTPUT (tail):',
            output.length > maxChars ? output.slice(-maxChars) : output,
          );
        } else if (task.status === 'running') {
          lines.push('No output captured yet.');
        }
        return { content: lines.join('\n') };
      }

      case 'task_stop': {
        const taskId = String(args.task_id ?? '').trim();
        if (!taskId) return { content: 'task_id is required.', isError: true };
        const task = ctx.getBackgroundTask?.(taskId);
        if (!task) return { content: `Unknown background task "${taskId}".`, isError: true };
        if (task.status !== 'running') {
          return { content: `Task ${taskId} already ${task.status}.` };
        }
        const cancelled = await invoke<boolean>('cancel_agent_shell', {
          runId: task.runId,
        }).catch(() => false);
        return {
          content: cancelled
            ? `Cancellation requested for task ${taskId}. Use task_output to confirm it stopped.`
            : `Task ${taskId} was no longer running.`,
        };
      }

      case 'web_search': {
        const query = String(args.query ?? '').trim();
        if (!query) return { content: 'query is required.', isError: true };
        if (!isTauriRuntime()) {
          return {
            content:
              'Web search is only available in the NexusAgent desktop app. Open the desktop app to use web_search.',
            isError: true,
          };
        }
        const perm = await requestToolPermission('web_search', args, ctx.permissionMode, ctx);
        if (!perm.allowed) return deniedToolResult(perm);
        const limit = Math.min(10, Math.max(1, Math.round(Number(args.limit) || 5)));
        try {
          const hits = await invoke<Array<{ title: string; url: string; snippet: string }>>(
            'web_search_query',
            { query, limit },
          );
          if (!hits?.length) return { content: `No web results found for "${query}".` };
          return {
            content: hits
              .map(
                (hit, index) =>
                  `${index + 1}. ${hit.title}
${hit.url}${hit.snippet ? `\n${hit.snippet}` : ''}`,
              )
              .join('\n\n'),
          };
        } catch (err) {
          return {
            content: `Web search failed: ${toErrorMessage(err, 'unknown error')}`,
            isError: true,
          };
        }
      }

      case 'web_fetch': {
        const url = String(args.url ?? '').trim();
        if (!url) return { content: 'url is required.', isError: true };
        if (!isTauriRuntime()) {
          return {
            content:
              'Reading web pages is only available in the NexusAgent desktop app. Open the desktop app to use web_fetch.',
            isError: true,
          };
        }
        const perm = await requestToolPermission('web_fetch', args, ctx.permissionMode, ctx);
        if (!perm.allowed) return deniedToolResult(perm);
        const maxChars = Math.min(
          40_000,
          Math.max(500, Math.round(Number(args.max_chars) || 8_000)),
        );
        try {
          const page = await invoke<{
            status: number;
            finalUrl: string;
            contentType: string | null;
            title: string | null;
            text: string;
            truncated: boolean;
          }>('web_fetch_url', { url, maxChars });
          const header = [`URL: ${page.finalUrl}`, `Status: ${page.status}`];
          if (page.title) header.push(`Title: ${page.title}`);
          if (page.contentType) header.push(`Content-Type: ${page.contentType}`);
          return {
            content: `${header.join('\n')}\n\n${page.text || '(no readable text)'}${
              page.truncated ? '\n\n[Content truncated]' : ''
            }`,
          };
        } catch (err) {
          return {
            content: `Web fetch failed: ${toErrorMessage(err, 'unknown error')}`,
            isError: true,
          };
        }
      }

      case 'get_app_help': {
        const query = typeof args.query === 'string' ? args.query : undefined;
        return { content: searchAppHelp(query) };
      }

      case 'update_tasks': {
        const tasks = normalizeTaskList(args.tasks);
        if (!tasks) {
          return {
            content:
              'tasks must be an array of items with { content, status } where status is pending, in_progress, or done.',
            isError: true,
          };
        }
        if (tasks.length === 0) {
          return { content: 'Task checklist cleared.', tasks };
        }
        return {
          content: `Task checklist updated: ${countCompletedTasks(tasks)} of ${tasks.length} done.`,
          tasks,
        };
      }

      default:
        return { content: `Unknown tool: ${toolName}`, isError: true };
    }
  } catch (err) {
    return {
      content: `Tool error (${toolName}): ${toErrorMessage(err, String(err))}`,
      isError: true,
    };
  }
}
