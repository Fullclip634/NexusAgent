import { invoke } from '@tauri-apps/api/core';
import {
  flattenTreePaths,
  loadWorkspaceTree,
  readWorkspaceFileByRelative,
  resolveWorkspacePath,
  writeWorkspaceFile,
} from './tauriBridge';
import { callMcpTool, formatMcpToolResult, type McpToolInfo } from './mcpBridge';
import { applyFilePatch, parsePatchInput } from './agentPatch';
import {
  evaluatePermission,
  getToolRisk,
  summarizeToolApproval,
  type PermissionMode,
} from './permissions';
import type { ModifiedWorkspaceFile } from '../types';
import type { AgentToolDefinition } from '../providers/types';

export type ApprovalChoice = 'allow' | 'always' | 'deny';

export interface ApprovalRequest {
  toolName: string;
  title: string;
  detail: string;
  filesSummary?: string[];
}

export interface ToolExecutionOutput {
  content: string;
  isError?: boolean;
  modifiedFiles?: ModifiedWorkspaceFile[];
}

export interface AgentToolContext {
  workspacePath: string | null;
  permissionMode: PermissionMode;
  sessionGrants: Set<string>;
  requestApproval: (req: ApprovalRequest) => Promise<ApprovalChoice>;
  lookupMcpTool?: (name: string) => { serverId: string; toolName: string } | null;
  signal?: AbortSignal;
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
      description: 'List workspace file and folder paths (up to 400 entries).',
      parameters: { type: 'object', properties: {} },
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
  ];

  if (mode === 'plan') return readTools;

  return [
    ...readTools,
    {
      name: 'apply_patch',
      description:
        'Apply a unified diff patch to one or more existing or new workspace files. Use standard --- a/path, +++ b/path, @@ -l,c +l,c @@ hunks with exact context lines (or Codex *** Begin Patch format). Prefer this over write_file for modifying existing files.',
      parameters: {
        type: 'object',
        properties: {
          patch: { type: 'string', description: 'The unified diff patch text' },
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
      name: 'run_command',
      description:
        'Run a shell command inside the workspace directory (builds, tests, git status, installs) and return stdout, stderr, and exit code.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
          timeout_ms: { type: 'number', description: 'Timeout in ms (default 120000, max 600000)' },
        },
        required: ['command'],
      },
    },
  ];
}

function sanitizeToolSegment(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^-+|-+$/g, '');
  return clean || 'tool';
}

export function buildMcpToolRegistry(serversTools: McpToolInfo[]) {
  const tools: AgentToolDefinition[] = [];
  const map = new Map<string, { serverId: string; toolName: string }>();
  for (const t of serversTools.slice(0, 80)) {
    let name = `mcp__${sanitizeToolSegment(t.serverId)}__${sanitizeToolSegment(t.name)}`;
    if (name.length > 60) name = name.slice(0, 60);
    while (map.has(name)) name = `${name.slice(0, 56)}_${map.size}`;
    map.set(name, { serverId: t.serverId, toolName: t.name });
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
): string {
  if (mcpServerId) return `mcp:${mcpServerId}`;
  if (risk === 'write') return 'workspace:write';
  if (toolName === 'run_command') return 'workspace:run_command';
  return `tool:${toolName}`;
}

async function requestToolPermission(
  toolName: string,
  args: Record<string, unknown>,
  mode: PermissionMode,
  ctx: AgentToolContext,
  mcpInfo?: { serverId: string } | null,
  approvalOverride?: { title: string; detail: string; filesSummary?: string[] },
): Promise<{ allowed: boolean; reason?: string }> {
  const isMcp = Boolean(mcpInfo) || toolName.startsWith('mcp__');
  const risk = getToolRisk(toolName, args, isMcp);
  const key = grantKeyForTool(toolName, risk, mcpInfo?.serverId);
  const decision = evaluatePermission(mode, risk, ctx.sessionGrants.has(key));

  if (decision === 'deny') {
    return {
      allowed: false,
      reason:
        mode === 'plan'
          ? `Blocked: Plan mode is read-only. Cannot run ${toolName} while Plan mode is active. Provide a plan instead.`
          : `Blocked by permission policy.`,
    };
  }
  if (decision === 'auto') return { allowed: true };

  const summary = summarizeToolApproval(toolName, args);
  const choice = await ctx.requestApproval({
    toolName,
    title: approvalOverride?.title ?? summary.title,
    detail: approvalOverride?.detail ?? summary.detail,
    filesSummary: approvalOverride?.filesSummary,
  });
  if (choice === 'deny') {
    return {
      allowed: false,
      reason: `User denied this ${toolName} call. Do not repeat the same call; explain what you wanted to do or ask how to proceed.`,
    };
  }
  if (choice === 'always') ctx.sessionGrants.add(key);
  return { allowed: true };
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
    if (mcpInfo || toolName.startsWith('mcp__')) {
      if (!mcpInfo) {
        return { content: `Unknown MCP tool mapping: ${toolName}`, isError: true };
      }
      const perm = await requestToolPermission(toolName, args, ctx.permissionMode, ctx, mcpInfo);
      if (!perm.allowed) return { content: perm.reason ?? 'Denied.', isError: true };
      const raw = await callMcpTool(mcpInfo.serverId, mcpInfo.toolName, args);
      const formatted = formatMcpToolResult(raw);
      return { content: formatted.text, isError: formatted.isError };
    }

    switch (toolName) {
      case 'read_file': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const rel = String(args.path ?? '').trim();
        if (!rel) return { content: 'path is required.', isError: true };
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
        const tree = await loadWorkspaceTree(ctx.workspacePath);
        const paths = flattenTreePaths(tree, 400);
        return { content: paths.join('\n') || '(workspace has no files)' };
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
        const patchText = String(args.patch ?? '');
        if (!patchText.trim()) return { content: 'patch text is empty.', isError: true };
        const parsed = parsePatchInput(patchText);
        if (parsed.length === 0) {
          return { content: 'No valid file hunks found in patch.', isError: true };
        }

        // Atomic preflight: apply all patches in memory first; write nothing if any file fails.
        const prepared: Array<{
          rel: string;
          original: string;
          next: string;
          isNew: boolean;
          additions: number;
          deletions: number;
        }> = [];
        const errors: string[] = [];
        for (const fp of parsed) {
          try {
            resolveWorkspacePath(ctx.workspacePath, fp.path);
          } catch (e) {
            errors.push(e instanceof Error ? e.message : `Invalid path ${fp.path}`);
            continue;
          }
          const disk = await readWorkspaceFileByRelative(ctx.workspacePath, fp.path).catch(() => null);
          if (disk === null && !fp.isNew) {
            // Existing-file hunk mismatch on a missing file: only allow if no non-add lines expected
            const hasContext = fp.hunks.some((h) =>
              h.lines.some((l) => l.type === ' ' || l.type === '-'),
            );
            if (hasContext) {
              errors.push(`File ${fp.path} does not exist on disk.`);
              continue;
            }
          }
          const res = applyFilePatch(disk ?? '', fp);
          if (!res.ok) {
            errors.push(res.error);
          } else {
            prepared.push({
              rel: fp.path,
              original: disk ?? '',
              next: res.content,
              isNew: disk === null,
              additions: res.additions,
              deletions: res.deletions,
            });
          }
        }

        if (errors.length > 0) {
          return {
            content: `Patch NOT applied (0 files written — atomic preflight failed):\n${errors.join('\n')}\nUse read_file to get exact current file content and try again.`,
            isError: true,
          };
        }

        const summaryDetail = prepared
          .map((p) => `${p.rel} (+${p.additions} / -${p.deletions})`)
          .join('\n');
        const perm = await requestToolPermission(toolName, args, ctx.permissionMode, ctx, null, {
          title: `Apply patch to ${prepared.length} file(s)`,
          detail: `${summaryDetail}\n\n${patchText.slice(0, 1200)}`,
          filesSummary: summaryDetail.split('\n'),
        });
        if (!perm.allowed) return { content: perm.reason ?? 'Denied.', isError: true };

        const modifiedFiles: ModifiedWorkspaceFile[] = [];
        for (const p of prepared) {
          await writeWorkspaceFile(ctx.workspacePath, p.rel, p.next);
          modifiedFiles.push({
            relativePath: p.rel,
            status: p.isNew ? '??' : 'M',
            originalContent: p.original,
            currentContent: p.next,
            isNew: p.isNew,
            isDeleted: false,
          });
        }
        return {
          content: `Applied patch successfully to:\n${summaryDetail}`,
          modifiedFiles,
        };
      }

      case 'write_file': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const rel = String(args.path ?? '').trim();
        const content = String(args.content ?? '');
        if (!rel) return { content: 'path is required.', isError: true };
        resolveWorkspacePath(ctx.workspacePath, rel);
        const prev = await readWorkspaceFileByRelative(ctx.workspacePath, rel).catch(() => null);
        const perm = await requestToolPermission(toolName, args, ctx.permissionMode, ctx);
        if (!perm.allowed) return { content: perm.reason ?? 'Denied.', isError: true };
        await writeWorkspaceFile(ctx.workspacePath, rel, content);
        return {
          content: `Wrote ${rel} (${content.length} chars).`,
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

      case 'run_command': {
        if (!ctx.workspacePath) return { content: 'Select a workspace folder first.', isError: true };
        const command = String(args.command ?? '').trim();
        if (!command) return { content: 'command is required.', isError: true };
        const perm = await requestToolPermission(toolName, args, ctx.permissionMode, ctx);
        if (!perm.allowed) return { content: perm.reason ?? 'Denied.', isError: true };
        const result = await invoke<{
          exitCode: number | null;
          stdout: string;
          stderr: string;
          timedOut: boolean;
        }>('agent_run_command', {
          command,
          workspacePath: ctx.workspacePath,
          timeoutMs: Number(args.timeout_ms) || 120_000,
        });
        const parts = [
          `Exit code: ${result.timedOut ? 'TIMED OUT' : result.exitCode ?? 'unknown'}`,
          result.stdout.trim() ? `STDOUT:\n${result.stdout}` : '',
          result.stderr.trim() ? `STDERR:\n${result.stderr}` : '',
        ].filter(Boolean);
        return {
          content: parts.join('\n\n'),
          isError: result.timedOut || (result.exitCode !== null && result.exitCode !== 0),
        };
      }

      default:
        return { content: `Unknown tool: ${toolName}`, isError: true };
    }
  } catch (err) {
    return {
      content: `Tool error (${toolName}): ${err instanceof Error ? err.message : String(err)}`,
      isError: true,
    };
  }
}
