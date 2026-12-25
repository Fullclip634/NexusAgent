import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from '../lib/tauriBridge';
import type {
  CliStatus,
  CliToolKey,
  McpServerConfig,
  ModifiedWorkspaceFile,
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
        loginCommand: 'claude login',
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
        binaryName: 'antigravity',
        resolvedPath: null,
        installed: false,
        version: null,
        loginCommand: 'antigravity login',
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
    throw new Error(
      `External terminal login requires the Tauri desktop app. Run \`${provider} login\` in your terminal.`,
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

/**
 * Formats the optional system prompt, recent conversation context, attached
 * workspace files, and latest user request into a single prompt for headless CLIs.
 */
export function buildCliPrompt(
  messages: ProviderMessage[],
  workspaceContext: WorkspaceContext,
  systemPrompt?: string,
): string {
  const latestUser = [...messages].reverse().find((m) => m.role === 'user');
  const priorTurns = messages.slice(0, -1).slice(-6);
  const sections: string[] = [];

  if (systemPrompt?.trim()) {
    sections.push(systemPrompt.trim());
  }

  if (priorTurns.length > 0) {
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
  claudeSessionId?: string;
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
      claudeSessionId: params.claudeSessionId?.trim() || null,
    });

    if (result.modifiedFiles.length > 0) {
      params.onChunk({
        type: 'modified_files',
        modifiedFiles: result.modifiedFiles,
      });
    }

    if (!result.cancelled && result.exitCode !== null && result.exitCode !== 0) {
      params.onChunk({
        type: 'error',
        error: `\`${params.cliKey}\` exited with code ${result.exitCode}. If you are not signed in yet, click Login in the CLI Status panel.`,
      });
      return result;
    }

    params.onChunk({ type: 'done' });
    return result;
  } finally {
    if (params.signal) {
      params.signal.removeEventListener('abort', onAbort);
    }
    if (unlisten) {
      unlisten();
    }
  }
}
