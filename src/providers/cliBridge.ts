import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from '../lib/tauriBridge';
import { toErrorMessage } from '../lib/errors';
import type {
  CliInstallPlan,
  CliInstallResult,
  CliLogoutResult,
  CliStatus,
  CliToolKey,
  CliUsageSnapshot,
  McpServerConfig,
  ModifiedWorkspaceFile,
  PermissionMode,
} from '../types';
import type { ModelConfig, ProviderMessage, StreamChunk, WorkspaceContext } from './types';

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

/**
 * Result of `executeCliStream`. `shouldEmitDone` is true only when the run
 * finished cleanly and no fatal `error` chunk was emitted; adapters must emit
 * the terminal `{ type: 'done' }` chunk themselves after flushing their output
 * parsers so trailing text/session chunks are never delivered after `done`.
 */
export interface CliStreamOutcome extends CliRunResult {
  shouldEmitDone: boolean;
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
  permissionMode: PermissionMode = 'ask',
  customBinary?: string,
  argsOverride?: string[],
): CliInvocationPreview[] {
  const bin = customBinary?.trim() || FALLBACK_CLI_META[provider].binaryName;
  const wrapPrompt = (args: string[]) =>
    argsOverride?.length
      ? args.map((a) => a.replaceAll('{{prompt}}', 'Your message here'))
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
  if (provider === 'gemini') {
    const mode: Record<PermissionMode, string> = {
      plan: 'plan',
      ask: 'default',
      auto_edit: 'auto_edit',
      full_auto: 'yolo',
    };
    return [
      {
        binary: bin,
        args: [
          '--output-format',
          'stream-json',
          '--approval-mode',
          mode[permissionMode],
          '--skip-trust',
          '-p',
          '{{prompt}}',
        ],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  if (provider === 'opencode') {
    const extra = permissionMode === 'full_auto' ? ['--auto'] : [];
    return [
      {
        binary: bin,
        args: ['run', '--format', 'json', ...extra, '{{prompt}}'],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  if (provider === 'kilo') {
    const extra =
      permissionMode === 'full_auto'
        ? ['--auto']
        : permissionMode === 'plan'
          ? ['--agent', 'plan']
          : permissionMode === 'ask'
            ? ['--agent', 'ask']
            : [];
    return [
      {
        binary: bin,
        args: ['run', '--format', 'json', ...extra, '{{prompt}}'],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  if (provider === 'pi') {
    return [
      {
        binary: bin,
        args: ['-p', '--mode', 'json', '--', '{{prompt}}'],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  if (provider === 'hermes') {
    const extra = permissionMode === 'full_auto' ? ['--yolo'] : [];
    return [
      {
        binary: bin,
        args: ['chat', '--format', 'stream-json', ...extra, '-q', '{{prompt}}'],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  if (provider === 'cursor') {
    const m: Record<PermissionMode, string[]> = {
      plan: ['--mode', 'plan'],
      ask: ['--mode', 'ask'],
      auto_edit: [],
      full_auto: ['--force'],
    };
    return [
      {
        binary: bin,
        args: [
          '-p',
          '--output-format',
          'stream-json',
          '--stream-partial-output',
          '--trust',
          ...m[permissionMode],
          '--',
          '{{prompt}}',
        ],
        stdinPrompt: null,
        promptTransport: 'argv-positional',
      },
    ];
  }
  if (provider === 'grok') {
    const m: Record<PermissionMode, string[]> = {
      plan: ['--permission-mode', 'plan'],
      ask: [],
      auto_edit: ['--allow', 'Edit', '--allow', 'Write'],
      full_auto: ['--always-approve'],
    };
    return [
      {
        binary: bin,
        args: [
          '--output-format',
          'streaming-json',
          '--no-auto-update',
          ...m[permissionMode],
          '--single={{prompt}}',
        ],
        stdinPrompt: null,
        promptTransport: 'argv',
      },
    ];
  }
  const agyPerm: Record<PermissionMode, string[]> = {
    plan: ['--mode', 'plan'],
    ask: ['--mode', 'default'],
    auto_edit: ['--mode', 'accept-edits'],
    full_auto: ['--dangerously-skip-permissions'],
  };
  return [
    {
      binary: bin,
      args: ['--output-format', 'stream-json', ...agyPerm[permissionMode], '-p', '{{prompt}}'],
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
  gemini: {
    binaryName: 'gemini',
    loginCommand: 'gemini',
    authHint: 'Run `gemini` and pick a Google account, or set GEMINI_API_KEY.',
  },
  kilo: {
    binaryName: 'kilo',
    loginCommand: 'kilo auth login',
    authHint: 'Run `kilo auth login` to connect your Kilo Code provider account.',
  },
  pi: {
    binaryName: 'pi',
    loginCommand: 'pi',
    authHint: 'Run `pi` and use `/login`, or `pi auth login <provider>` to connect a provider.',
  },
  hermes: {
    binaryName: 'hermes',
    loginCommand: 'hermes auth',
    authHint: 'Run `hermes setup` or `hermes model` to connect a provider and choose a model.',
  },
  cursor: {
    binaryName: 'cursor-agent',
    loginCommand: 'cursor-agent login',
    authHint: 'Run `cursor-agent login` to sign in with your Cursor account (or set CURSOR_API_KEY).',
  },
  grok: {
    binaryName: 'grok',
    loginCommand: 'grok login',
    authHint: 'Run `grok login` to sign in with your Grok Build account (or set XAI_API_KEY).',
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
  'gemini',
  'kilo',
  'pi',
  'hermes',
  'cursor',
  'grok',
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
        authHint: 'Local CLI detection runs in the NexusAgent desktop app.',
        auth: 'unknown' as const,
        authDetail: 'Detection runs in the desktop app',
        models: [],
        capabilities: {
          modelFlag: null,
          effortFlag: null,
          effortValues: [],
          supportsStreamJson: false,
          supportsModelListing: false,
          rawHelpAvailable: false,
        },
        checkedAt: Date.now(),
      };
    });
  }
  return invoke<CliStatus[]>('detect_cli_tools', { customPaths });
}

/** Detects a single CLI; lighter than `detectCliTools` for sign-in polling. */
export async function detectCliStatus(
  provider: CliToolKey,
  customPath?: string,
): Promise<CliStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<CliStatus>('detect_cli_status', {
    provider,
    customPath: customPath?.trim() || null,
  });
}

/** Signs out of a local CLI (runs its logout command, or clears credential files). */
export async function launchCliLogout(
  provider: CliToolKey,
  customPath?: string,
): Promise<CliLogoutResult> {
  if (!isTauriRuntime()) {
    throw new Error(
      'Signing out requires the NexusAgent desktop app. Run the CLI\'s logout command in your terminal instead.',
    );
  }
  return invoke<CliLogoutResult>('launch_cli_logout', {
    provider,
    customPath: customPath?.trim() || null,
  });
}

export async function launchCliLogin(
  provider: CliToolKey,
  customPath?: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    const cmd = FALLBACK_CLI_META[provider]?.loginCommand ?? `${provider} login`;
    throw new Error(
      `Opening a sign-in terminal requires the NexusAgent desktop app. Run \`${cmd}\` in your terminal instead.`,
    );
  }
  return invoke<string>('launch_cli_login', {
    provider,
    customPath: customPath?.trim() || null,
  });
}

export interface CliInstallProgressEvent {
  installId: string;
  provider: CliToolKey;
  stream: 'stdout' | 'stderr';
  line: string;
}

/**
 * Asks the backend which CLIs can be installed with one click right now.
 * Empty outside the desktop app, where installing is not available.
 */
export async function planCliInstalls(): Promise<CliInstallPlan[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CliInstallPlan[]>('plan_cli_installs');
}

/**
 * Runs the official `npm install -g` command for a CLI. The command itself is
 * chosen by the backend from a fixed table — only the provider id is passed.
 */
export async function installCliTool(
  provider: CliToolKey,
  installId: string,
): Promise<CliInstallResult> {
  if (!isTauriRuntime()) {
    throw new Error('Installing a CLI requires the NexusAgent desktop app.');
  }
  return invoke<CliInstallResult>('install_cli_tool', { provider, installId });
}

export async function cancelCliInstall(installId: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('cancel_cli_install', { installId });
}

export function listenCliInstallProgress(
  callback: (event: CliInstallProgressEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return Promise.resolve(() => {});
  return listen<CliInstallProgressEvent>('cli-install-progress', (event) =>
    callback(event.payload),
  );
}

/**
 * Reads account usage / rate-limit windows for a local CLI.
 * Codex uses the app-server JSON-RPC `account/rateLimits/read` method,
 * Antigravity runs `agy usage --json`, and Claude runs its local `/usage`
 * summary command. Failures are returned in the snapshot's `error` field.
 */
export async function fetchCliUsage(
  provider: CliToolKey,
  customPath?: string,
): Promise<CliUsageSnapshot> {
  if (!isTauriRuntime()) {
    return {
      provider,
      windows: [],
      plan: null,
      summaryText: null,
      error: 'CLI usage checks run in the NexusAgent desktop app.',
      source: 'cli',
      fetchedAt: Date.now(),
    };
  }
  return invoke<CliUsageSnapshot>('fetch_cli_usage', {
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

/**
 * Shell-like tokenizer for user-entered custom CLI arguments. Supports single
 * quotes, double quotes, backslash escapes, and empty quoted tokens so flags
 * like `--flag="hello world"` stay intact as a single argument.
 */
export function splitCustomArgs(raw?: string): string[] | undefined {
  const input = raw?.trim();
  if (!input) return undefined;
  const tokens: string[] = [];
  let current = '';
  let hasCurrent = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      hasCurrent = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === '\\') {
          current += next;
          i++;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      hasCurrent = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasCurrent = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1];
      hasCurrent = true;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasCurrent) {
        tokens.push(current);
        current = '';
        hasCurrent = false;
      }
      continue;
    }
    current += ch;
    hasCurrent = true;
  }
  if (hasCurrent) tokens.push(current);
  return tokens.length > 0 ? tokens : undefined;
}

/**
 * Info notices the Rust runner emits when it abandons a CLI invocation whose
 * flags were rejected (or whose resumed session was gone) and retries with a
 * compatible variant. Anything that failed variant wrote to stderr describes a
 * discarded attempt, so it must not be reported as the reason the final
 * attempt failed. Keep these markers in sync with the `cli-stream` info chunks
 * in `src-tauri/src/cli_runner.rs`.
 */
const CLI_RETRY_NOTICE_MARKERS = [
  'Retrying CLI with compatible fallback flags',
  'Custom CLI args were rejected by',
  'session expired or could not be found',
];

export function isCliRetryNotice(chunk: string): boolean {
  return CLI_RETRY_NOTICE_MARKERS.some((marker) => chunk.includes(marker));
}

/** Maps a ModelConfig onto the CLI runner's dynamic model/effort/timeout fields. */
export function cliModelRunOptions(modelConfig: ModelConfig): {
  model?: string;
  effort?: string;
  modelFlag: string | null;
  effortFlag: string | null;
  timeoutMs?: number;
} {
  return {
    model: modelConfig.model?.trim() || undefined,
    effort: modelConfig.reasoningEffort?.trim() || undefined,
    modelFlag: modelConfig.cliModelFlag ?? null,
    effortFlag: modelConfig.cliEffortFlag ?? null,
    timeoutMs:
      modelConfig.cliTimeoutMs && modelConfig.cliTimeoutMs > 0
        ? modelConfig.cliTimeoutMs
        : undefined,
  };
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
  approvalBridge?: boolean;
  cliResumeId?: string;
  claudeSessionId?: string;
  timeoutMs?: number;
  model?: string;
  effort?: string;
  modelFlag?: string | null;
  effortFlag?: string | null;
  signal?: AbortSignal;
  onStdout: (chunk: string) => void;
  onStderr: (chunk: string) => void;
  onInfo: (chunk: string) => void;
  onChunk: (chunk: StreamChunk) => void;
  /** Flushes any buffered partial output line; invoked before final errors/done. */
  flushStdout?: () => void;
  /** Optional parser-specific root-cause getter used when exit code is non-zero. */
  getParsedError?: () => string | undefined;
  /** True when the parser already surfaced a fatal `error` chunk to the UI. */
  hasEmittedError?: () => boolean;
}): Promise<CliStreamOutcome> {
  if (!isTauriRuntime()) {
    throw new Error(
      `Local CLI execution (\`${params.cliKey}\`) requires the NexusAgent desktop app. Switch to a Direct API model or open the desktop app.`,
    );
  }

  let unlisten: UnlistenFn | null = null;
  let stderrTail = '';
  const emittedErrors: string[] = [];
  const emitChunk = (chunk: StreamChunk) => {
    if (chunk.type === 'error' && chunk.error) {
      const msg = chunk.error.trim();
      if (
        msg &&
        emittedErrors.some((prev) => prev === msg || prev.includes(msg) || msg.includes(prev))
      ) {
        return;
      }
      if (msg) emittedErrors.push(msg);
    }
    params.onChunk(chunk);
  };
  const flushBufferedOutput = () => {
    try {
      params.flushStdout?.();
    } catch {
      // Parsing a trailing partial line must never mask the CLI result/error.
    }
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

  let runSettled = false;
  const onAbort = () => {
    let attempts = 0;
    const cancel = () => {
      if (runSettled) return;
      attempts += 1;
      void cancelAgentCli(params.sessionId)
        .then((cancelled) => {
          // Stop can be pressed before the Rust runner has registered its
          // cancellation slot; retry briefly so the CLI is still killed.
          if (!cancelled && !runSettled && attempts < 20) {
            globalThis.setTimeout(cancel, 100);
          }
        })
        .catch(() => {
          if (!runSettled && attempts < 20) {
            globalThis.setTimeout(cancel, 100);
          }
        });
    };
    cancel();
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
        shouldEmitDone: false,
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
        // A rejected attempt's stderr is still in the rolling buffer; drop it so
        // the fallback attempt's outcome is reported on its own merits.
        if (isCliRetryNotice(payload.chunk)) stderrTail = '';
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
      approvalBridge: params.approvalBridge ?? null,
      cliResumeId: resumeId,
      timeoutMs: params.timeoutMs ?? null,
      model: params.model?.trim() || null,
      effort: params.effort?.trim() || null,
      modelFlag: params.modelFlag ?? null,
      effortFlag: params.effortFlag ?? null,
    });

    // All stdout events have been delivered by the time `run_agent_cli`
    // resolves; flush any trailing partial line before modified-files/errors.
    flushBufferedOutput();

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
      const ms = params.timeoutMs ?? 0;
      const duration =
        ms >= 60_000
          ? `${Number.isInteger(ms / 60_000) ? ms / 60_000 : (ms / 60_000).toFixed(1)} min`
          : ms > 0
            ? `${Math.round(ms / 1000)} s`
            : '';
      const msg = `\`${params.cliKey}\` timed out${duration ? ` after ${duration}` : ''} and was stopped. Increase or disable the run timeout in Settings → Local AI apps.`;
      if (!emittedErrors.includes(msg)) emitChunk({ type: 'error', error: msg });
      return { ...result, shouldEmitDone: false };
    }

    if (!result.cancelled && result.exitCode !== null && result.exitCode !== 0) {
      if (params.hasEmittedError?.()) return { ...result, shouldEmitDone: false };
      const specific = parsedReason || emittedErrors[emittedErrors.length - 1] || stderrReason;
      const probe = `${specific}\n${stderrTail}`;
      const looksAuth =
        /not logged in|unauthorized|authentication failed|login required|invalid api key|401\b/i.test(probe);
      const hint = looksAuth ? ' Open Local AI apps and click Sign in.' : '';
      const errorText = specific
        ? `\`${params.cliKey}\` failed (exit ${result.exitCode}): ${specific}${hint}`
        : `\`${params.cliKey}\` exited with code ${result.exitCode}.${hint}`;
      if (!emittedErrors.some((e) => errorText.includes(e) || e.includes(errorText))) {
        emitChunk({ type: 'error', error: errorText });
      }
      return { ...result, shouldEmitDone: false };
    }

    // A parser-emitted fatal `error` chunk (even on exit 0) means the turn failed —
    // never follow it with a clean `done`.
    const shouldEmitDone =
      !result.cancelled && !params.hasEmittedError?.() && emittedErrors.length === 0;
    return { ...result, shouldEmitDone };
  } catch (err) {
    flushBufferedOutput();
    throw new Error(toErrorMessage(err));
  } finally {
    runSettled = true;
    if (params.signal) {
      params.signal.removeEventListener('abort', onAbort);
    }
    if (unlisten) {
      unlisten();
    }
  }
}
