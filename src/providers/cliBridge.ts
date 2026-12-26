import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from '../lib/tauriBridge';
import { toErrorMessage } from '../lib/errors';
import type {
  CliStatus,
  CliToolKey,
  McpServerConfig,
  ModifiedWorkspaceFile,
  PermissionMode,
} from '../types';
import type { ProviderMessage, StreamChunk, WorkspaceContext } from './types';

export interface CliStreamPayload {
  sessionId: string;
  provider: string;
  stream: 'stdout' | 'stderr' | 'info' | 'error' | 'exit';
  chunk: string;
  exitCode: number | null;
  cancelled: boolean;
}

export interface CliRunResult {
  sessionId: string;
  provider: string;
  exitCode: number | null;
  cancelled: boolean;
  timedOut?: boolean;
  usedFallback: boolean;
  startedNewSession?: boolean;
  modifiedFiles: ModifiedWorkspaceFile[];
  modifiedFilesTruncated?: boolean;
}

export interface CliInvocationPreview {
  binary: string;
  args: string[];
  stdinPrompt: string | null;
  promptTransport: 'stdin' | 'argv-positional' | 'argv' | string;
}

export function formatCliCommandPreview(p: CliInvocationPreview): string {
  const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  const parts = [quote(p.binary), ...p.args.map(quote)];
  if (p.stdinPrompt !== null) parts.push('< prompt via stdin');
  return parts.join(' ');
}

/**
 * Offline/non-Tauri preview matching the Rust `cli_runner.rs` default builder.
 * Inside Tauri, `previewCliInvocations` uses the real Rust builder via IPC.
 */
export function getFallbackCliInvocationPreviews(
  provider: CliToolKey,
  permissionMode: PermissionMode = 'auto_edit',
  customBinary?: string,
  argsOverride?: string[],
): CliInvocationPreview[] {
  const bin = customBinary?.trim() || FALLBACK_CLI_META[provider].binaryName;
  const wrapPrompt = (args: string[]) =>
    argsOverride?.length
      ? args.map((a) => (a.includes('{{prompt}}') ? a.replaceAll('{{prompt}}', '{{prompt}}') : a))
      : args;
  if (argsOverride?.length) {
    const hasPlaceholder = argsOverride.some((a) => a.includes('{{prompt}}'));
    return [
      {
        binary: bin,
        args: wrapPrompt(argsOverride),
        stdinPrompt: hasPlaceholder ? null : 'Your message here',
        promptTransport: hasPlaceholder ? 'argv' : 'stdin',
      },
    ];
  }
  const perm: string[] = [];
  if (provider === 'claude' || provider === 'codebuddy') {
    const map: Record<PermissionMode, string[]> = {
      plan: ['--permission-mode', 'plan'],
      ask: ['--permission-mode', 'default'],
      auto_edit: ['--permission-mode', 'acceptEdits'],
      full_auto:
        provider === 'claude'
          ? ['--permission-mode', 'bypassPermissions']
          : ['--dangerously-skip-permissions'],
    };
    perm.push(...map[permissionMode]);
    return [
      {
        binary: bin,
        args:
          provider === 'claude'
            ? ['-p', '{{prompt}}', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', ...perm]
            : ['-p', '{{prompt}}', '--output-format', 'stream-json', '--verbose', ...perm],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  if (provider === 'codex') {
    const sb =
      permissionMode === 'plan' || permissionMode === 'ask'
        ? 'read-only'
        : permissionMode === 'auto_edit'
          ? 'workspace-write'
          : 'danger-full-access';
    return [
      {
        binary: bin,
        args: [
          'exec',
          '-s',
          sb,
          '-c',
          'approval_policy="never"',
          '--json',
          '--skip-git-repo-check',
          '-',
        ],
        stdinPrompt: 'Your message here',
        promptTransport: 'stdin',
      },
    ];
  }
  if (provider === 'copilot') {
    const m: Record<PermissionMode, string[]> = {
      plan: ['--plan', '--no-ask-user', '--deny-tool', 'write', '--deny-tool', 'shell'],
      ask: ['--no-ask-user', '--deny-tool', 'write', '--deny-tool', 'shell'],
      auto_edit: ['--no-ask-user', '--allow-tool', 'write', '--deny-tool', 'shell'],
      full_auto: ['--no-ask-user', '--allow-all-tools'],
    };
    return [
      {
        binary: bin,
        args: ['--output-format', 'json', ...m[permissionMode]],
        stdinPrompt: 'Your message here',
        promptTransport: 'stdin',
      },
    ];
  }
  if (provider === 'cline') {
    const m: Record<PermissionMode, string[]> = {
      plan: ['--plan'],
      ask: ['--auto-approve', 'false'],
      auto_edit: ['-y'],
      full_auto: ['--auto-approve', 'true'],
    };
    return [
      {
        binary: bin,
        args: ['--json', ...m[permissionMode], '{{prompt}}'],
        stdinPrompt: null,
        promptTransport: 'argv-positional',
      },
    ];
  }
  if (provider === 'opencode') {
    const extra = permissionMode === 'full_auto' ? ['--auto'] : [];
    return [
      {
        binary: bin,
        args: ['run', '--format', 'json', ...extra],
        stdinPrompt: 'Your message here',
        promptTransport: 'stdin',
      },
    ];
  }
  return [
    {
      binary: bin,
      args: ['--print', '--output-format', 'json', '{{prompt}}'],
      stdinPrompt: null,
      promptTransport: 'argv',
    },
  ];
}

export async function previewCliInvocations(
  provider: CliToolKey,
  permissionMode: PermissionMode,
  customPath?: string,
  argsOverride?: string[],
): Promise<CliInvocationPreview[]> {
  if (!isTauriRuntime()) {
    return getFallbackCliInvocationPreviews(provider, permissionMode, customPath, argsOverride);
  }
  try {
    return await invoke<CliInvocationPreview[]>('preview_cli_invocations', {
      provider,
      permissionMode,
      customPath: customPath?.trim() || null,
      argsOverride: argsOverride?.length ? argsOverride : null,
    });
  } catch {
    return getFallbackCliInvocationPreviews(provider, permissionMode, customPath, argsOverride);
  }
}

const FALLBACK_CLI_META: Record<
  CliToolKey,
  { binaryName: string; loginCommand: string; authHint: string }
> = {
  claude: {
    binaryName: 'claude',
    loginCommand: 'claude auth login',
    authHint: 'Run `claude auth login` to sign in with your Claude subscription.',
  },
  codex: {
    binaryName: 'codex',
    loginCommand: 'codex login',
    authHint: 'Run `codex login` to sign in with your ChatGPT / Codex subscription.',
  },
  antigravity: {
    binaryName: 'agy',
    loginCommand: 'agy login',
    authHint: 'Run `agy login` to sign in with Google Antigravity.',
  },
  opencode: {
    binaryName: 'opencode',
    loginCommand: 'opencode auth login',
    authHint: 'Run `opencode auth login` to connect your OpenCode provider account.',
  },
  copilot: {
    binaryName: 'copilot',
    loginCommand: 'copilot login',
    authHint: 'Run `copilot login` to sign in with your GitHub Copilot subscription.',
  },
  codebuddy: {
    binaryName: 'codebuddy',
    loginCommand: 'codebuddy',
    authHint: 'Run `codebuddy`, then use `/login` (or set CODEBUDDY_API_KEY / CODEBUDDY_AUTH_TOKEN).',
  },
  cline: {
    binaryName: 'cline',
    loginCommand: 'cline auth',
    authHint: 'Run `cline auth` to sign in with your Cline provider account.',
  },
};

const CLI_FALLBACK_ORDER: CliToolKey[] = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'copilot',
  'codebuddy',
  'cline',
];

export async function detectCliTools(
  customPaths: Partial<Record<CliToolKey, string>>,
): Promise<CliStatus[]> {
  if (!isTauriRuntime()) {
    return CLI_FALLBACK_ORDER.map((provider) => {
      const meta = FALLBACK_CLI_META[provider];
      return {
        provider,
        binaryName: meta.binaryName,
        resolvedPath: null,
        installed: false,
        version: null,
        loginCommand: meta.loginCommand,
        authHint: 'Run inside `npm run tauri dev` to detect local CLIs.',
      };
    });
  }
  return invoke<CliStatus[]>('detect_cli_tools', { customPaths });
}

export async function launchCliLogin(
  provider: CliToolKey,
  customPath?: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    const cmd = FALLBACK_CLI_META[provider]?.loginCommand ?? `${provider} login`;
    throw new Error(
      `External terminal login requires the Tauri desktop app. Run \`${cmd}\` in your terminal.`,
    );
  }
  return invoke<string>('launch_cli_login', {
    provider,
    customPath: customPath?.trim() || null,
  });
}

export async function cancelAgentCli(sessionId: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('cancel_agent_cli', { sessionId });
}

export function buildCliPrompt(
  messages: ProviderMessage[],
  workspaceContext: WorkspaceContext,
  systemPrompt?: string,
  options?: { isResume?: boolean },
): string {
  const isResume = Boolean(options?.isResume);
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const latestUser = lastUserIdx >= 0 ? messages[lastUserIdx] : undefined;
  const priorTurns = lastUserIdx >= 0 ? messages.slice(0, lastUserIdx).slice(-6) : [];
  const sections: string[] = [];

  if (!isResume && systemPrompt?.trim()) {
    sections.push(systemPrompt.trim());
  }

  if (!isResume && priorTurns.length > 0) {
    const priorAll = messages.slice(0, lastUserIdx);
    const lastCompactIdx = priorAll.reduce(
      (acc, m, idx) => (m.isCompactSummary ? idx : acc),
      -1,
    );
    let turnsForPrompt = priorTurns;
    if (
      lastCompactIdx >= 0 &&
      !priorTurns.includes(priorAll[lastCompactIdx]) &&
      priorAll[lastCompactIdx].content.trim()
    ) {
      turnsForPrompt = [priorAll[lastCompactIdx], ...priorTurns.slice(0, 5)];
    }
    const summary = turnsForPrompt
      .map((m) => {
        const limit = m.isCompactSummary ? 24_000 : 8_000;
        const body = m.content.slice(0, limit);
        return `${m.role === 'user' ? (m.isCompactSummary ? 'Earlier conversation summary' : 'User') : 'Assistant'}: ${body}`;
      })
      .join('\n\n');
    sections.push(`Recent conversation context:\n${summary}`);
  }

  if (workspaceContext.attachedFiles.length > 0) {
    const byPath = new Map<string, { relativePath: string; content: string }>();
    for (const f of workspaceContext.attachedFiles) {
      byPath.set(f.relativePath, f);
    }
    const filesBlock = [...byPath.values()]
      .map((f) => {
        const body =
          f.content.length > 100_000
            ? `${f.content.slice(0, 100_000)}\n...[file truncated at 100KB]`
            : f.content;
        return `--- ${f.relativePath} ---\n${body}\n--- END ---`;
      })
      .join('\n\n');
    sections.push(`Attached workspace files:\n${filesBlock}`);
  }

  sections.push(latestUser?.content ?? '');
  return sections.filter(Boolean).join('\n\n');
}

export function splitCustomArgs(raw?: string): string[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of trimmed.matchAll(regex)) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens.length > 0 ? tokens : undefined;
}

export async function executeCliStream(params: {
  cliKey: CliToolKey;
  prompt: string;
  workspacePath: string | null;
  sessionId: string;
  customBinary?: string;
  argsOverride?: string[];
  mcpServers?: McpServerConfig[];
  permissionMode?: PermissionMode;
  cliResumeId?: string;
  claudeSessionId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStdout: (chunk: string) => void;
  onStderr: (chunk: string) => void;
  onInfo: (chunk: string) => void;
  onChunk: (chunk: StreamChunk) => void;
  /** Optional parser-specific root-cause getter used when exit code is non-zero. */
  getParsedError?: () => string | undefined;
  /** True when the parser already surfaced a fatal `error` chunk to the UI. */
  hasEmittedError?: () => boolean;
}): Promise<CliRunResult> {
  if (!isTauriRuntime()) {
    throw new Error(
      `Local CLI execution (\`${params.cliKey}\`) requires the Tauri desktop app (\`npm run tauri dev\`). You can switch to Direct API / Ollama or launch the desktop shell.`,
    );
  }

  let unlisten: UnlistenFn | null = null;
  let stderrTail = '';
  const emittedErrors: string[] = [];
  const emitChunk = (chunk: StreamChunk) => {
    if (chunk.type === 'error' && chunk.error) {
      emittedErrors.push(chunk.error);
    }
    params.onChunk(chunk);
  };
  const cleanStderrTail = (raw: string): string => {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        if (!l.startsWith('{')) return l;
        try {
          const parsed = JSON.parse(l) as Record<string, unknown>;
          const errField = parsed.error;
          const msg =
            (typeof parsed.message === 'string' && parsed.message) ||
            (typeof errField === 'string' && errField) ||
            (errField && typeof errField === 'object'
              ? (errField as { message?: string }).message
              : undefined);
          return typeof msg === 'string' ? msg : '';
        } catch {
          return l;
        }
      })
      .filter(Boolean);
    return [...new Set(lines)].join('\n').slice(-1500);
  };
  const resumeId = (params.cliResumeId ?? params.claudeSessionId)?.trim() || null;

  const onAbort = () => {
    void cancelAgentCli(params.sessionId);
  };

  if (params.signal) {
    if (params.signal.aborted) {
      return {
        sessionId: params.sessionId,
        provider: params.cliKey,
        exitCode: null,
        cancelled: true,
        usedFallback: false,
        modifiedFiles: [],
      };
    }
    params.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    unlisten = await listen<CliStreamPayload>('cli-stream', (event) => {
      const payload = event.payload;
      if (payload.sessionId !== params.sessionId) return;

      if (payload.stream === 'stdout' && payload.chunk) {
        params.onStdout(payload.chunk);
      } else if (payload.stream === 'stderr' && payload.chunk) {
        stderrTail = (stderrTail + payload.chunk).slice(-4000);
        params.onStderr(payload.chunk);
      } else if (payload.stream === 'info' && payload.chunk) {
        params.onInfo(payload.chunk);
      }
    });

    const result = await invoke<CliRunResult>('run_agent_cli', {
      provider: params.cliKey,
      prompt: params.prompt,
      workspacePath: params.workspacePath,
      sessionId: params.sessionId,
      customBinary: params.customBinary?.trim() || null,
      argsOverride: params.argsOverride ?? null,
      mcpServers: params.mcpServers?.length ? params.mcpServers : null,
      permissionMode: params.permissionMode ?? null,
      cliResumeId: resumeId,
      timeoutMs: params.timeoutMs ?? null,
    });

    const modified = Array.isArray(result.modifiedFiles) ? result.modifiedFiles : [];
    if (modified.length > 0 || result.modifiedFilesTruncated) {
      emitChunk({
        type: 'modified_files',
        modifiedFiles: modified,
        ...(result.modifiedFilesTruncated ? { modifiedFilesTruncated: true } : {}),
      });
    }

    const parsedReason = params.getParsedError?.()?.trim();
    const stderrReason = cleanStderrTail(stderrTail);

    if (!result.cancelled && result.timedOut) {
      const msg = `\`${params.cliKey}\` timed out and was stopped.`;
      if (!emittedErrors.includes(msg)) emitChunk({ type: 'error', error: msg });
      return result;
    }

    if (!result.cancelled && result.exitCode !== null && result.exitCode !== 0) {
      if (params.hasEmittedError?.()) return result;
      const specific = parsedReason || emittedErrors[emittedErrors.length - 1] || stderrReason;
      const probe = `${specific}\n${stderrTail}`;
      const looksAuth =
        /not logged in|unauthorized|authentication failed|login required|invalid api key|401\b/i.test(probe);
      const hint = looksAuth ? ' Sign in using Login in the CLI Status panel.' : '';
      const errorText = specific
        ? `\`${params.cliKey}\` failed (exit ${result.exitCode}): ${specific}${hint}`
        : `\`${params.cliKey}\` exited with code ${result.exitCode}.${hint}`;
      if (!emittedErrors.some((e) => errorText.includes(e) || e.includes(errorText))) {
        emitChunk({ type: 'error', error: errorText });
      }
      return result;
    }

    // A parser-emitted fatal `error` chunk (even on exit 0) means the turn failed —
    // never follow it with a clean `done`.
    if (!result.cancelled && !params.hasEmittedError?.() && emittedErrors.length === 0) {
      emitChunk({ type: 'done' });
    }
    return result;
  } catch (err) {
    throw new Error(toErrorMessage(err));
  } finally {
    if (params.signal) {
      params.signal.removeEventListener('abort', onAbort);
    }
    if (unlisten) {
      unlisten();
    }
  }
}
