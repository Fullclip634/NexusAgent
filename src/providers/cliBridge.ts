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
  modifiedFiles: ModifiedWorkspaceFile[];
}

export async function detectCliTools(
  customPaths: Partial<Record<CliToolKey, string>>,
): Promise<CliStatus[]> {
  if (!isTauriRuntime()) {
    return [
      {
        provider: 'claude',
        binaryName: 'claude',
        resolvedPath: null,
        installed: false,
        version: null,
        loginCommand: 'claude auth login',
        authHint: 'Run inside `npm run tauri dev` to detect local CLIs.',
      },
      {
        provider: 'codex',
        binaryName: 'codex',
        resolvedPath: null,
        installed: false,
        version: null,
        loginCommand: 'codex login',
        authHint: 'Run inside `npm run tauri dev` to detect local CLIs.',
      },
      {
        provider: 'antigravity',
        binaryName: 'agy',
        resolvedPath: null,
        installed: false,
        version: null,
        loginCommand: 'agy login',
        authHint: 'Run inside `npm run tauri dev` to detect local CLIs.',
      },
    ];
  }
  return invoke<CliStatus[]>('detect_cli_tools', { customPaths });
}

export async function launchCliLogin(
  provider: CliToolKey,
  customPath?: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    const cmd = provider === 'claude' ? 'claude auth login' : `${provider === 'antigravity' ? 'agy' : provider} login`;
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
    const summary = priorTurns
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 1200)}`)
      .join('\n\n');
    sections.push(`Recent conversation context:\n${summary}`);
  }

  if (workspaceContext.attachedFiles.length > 0) {
    const filesBlock = workspaceContext.attachedFiles
      .map((f) => `--- ${f.relativePath} ---\n${f.content}\n--- END ---`)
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
  let match: RegExpExecArray | null;
  while ((match = regex.exec(trimmed)) !== null) {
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
}): Promise<CliRunResult> {
  if (!isTauriRuntime()) {
    throw new Error(
      `Local CLI execution (\`${params.cliKey}\`) requires the Tauri desktop app (\`npm run tauri dev\`). You can switch to Direct API / Ollama or launch the desktop shell.`,
    );
  }

  let unlisten: UnlistenFn | null = null;
  let stderrTail = '';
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

    if (result.modifiedFiles.length > 0) {
      params.onChunk({
        type: 'modified_files',
        modifiedFiles: result.modifiedFiles,
      });
    }

    if (!result.cancelled && result.timedOut) {
      params.onChunk({
        type: 'error',
        error: `\`${params.cliKey}\` timed out and was stopped.`,
      });
      return result;
    }

    if (!result.cancelled && result.exitCode !== null && result.exitCode !== 0) {
      const tail = stderrTail.trim();
      const looksAuth = /not logged in|unauthorized|authentication failed|login required|invalid api key|401\b/i.test(tail);
      const hint = looksAuth
        ? ' Sign in using Login in the CLI Status panel.'
        : '';
      params.onChunk({
        type: 'error',
        error: `\`${params.cliKey}\` exited with code ${result.exitCode}.${tail ? `\n${tail}` : ''}${hint}`,
      });
      return result;
    }

    if (!result.cancelled) {
      params.onChunk({ type: 'done' });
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
