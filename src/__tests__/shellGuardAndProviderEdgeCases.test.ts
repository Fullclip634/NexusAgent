import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderMessage, StreamChunk } from '../providers/types';

const { invokeMock, listenMock, handlers } = vi.hoisted(() => {
  const handlers: Array<(event: { payload: unknown }) => void> = [];
  const listenMock = vi.fn(
    async (_event: string, cb: (event: { payload: unknown }) => void) => {
      handlers.push(cb);
      return () => undefined;
    },
  );
  const invokeMock = vi.fn();
  return { invokeMock, listenMock, handlers };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));
vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [], isTauriRuntime: () => true }));

import { parsePatchInput } from '../lib/agentPatch';
import { parseAssistantContent } from '../lib/parser';
import { commandMayExposeSecrets, isSecretFilePath } from '../lib/secretFiles';
import { executeCliStream } from '../providers/cliBridge';
import { isOpenAiReasoningModel } from '../providers/openai';
import { formatOpenAiChatMessages, sanitizeGeminiSchema } from '../providers/toolProtocol';

function pushStreamEvent(payload: {
  sessionId?: string;
  stream: 'stdout' | 'stderr' | 'info' | 'error' | 'exit';
  chunk: string;
}) {
  for (const handler of handlers) {
    handler({
      payload: {
        sessionId: payload.sessionId ?? 'sess-1',
        provider: 'claude',
        stream: payload.stream,
        chunk: payload.chunk,
        exitCode: null,
        cancelled: false,
      },
    });
  }
}

describe('secret shell command guard', () => {
  it('flags read-only shell commands that could print .env or credential files', () => {
    expect(commandMayExposeSecrets('cat .env')).toBe(true);
    expect(commandMayExposeSecrets('head -n 20 .env.local')).toBe(true);
    expect(commandMayExposeSecrets('type .envrc')).toBe(true);
    expect(commandMayExposeSecrets('grep -r API_KEY .')).toBe(true);
    expect(commandMayExposeSecrets('rg SECRET src')).toBe(true);
    expect(commandMayExposeSecrets('findstr /s KEY *.*')).toBe(true);
    expect(commandMayExposeSecrets('cat ~/.ssh/id_rsa')).toBe(true);
    expect(commandMayExposeSecrets('type .npmrc')).toBe(true);
    // Shell glob / bracket / brace patterns and recursive-search spellings.
    expect(commandMayExposeSecrets('cat .en*')).toBe(true);
    expect(commandMayExposeSecrets('cat .e?v')).toBe(true);
    expect(commandMayExposeSecrets('cat .[e]nv')).toBe(true);
    expect(commandMayExposeSecrets('cat .e{nv,}')).toBe(true);
    expect(commandMayExposeSecrets("cat .e''nv")).toBe(true);
    expect(commandMayExposeSecrets('cat *')).toBe(true);
    expect(commandMayExposeSecrets('type *')).toBe(true);
    expect(commandMayExposeSecrets('type .en*')).toBe(true);
    expect(commandMayExposeSecrets('grep -d recurse KEY .')).toBe(true);
    expect(commandMayExposeSecrets('grep --directories=recurse KEY .')).toBe(true);
    expect(commandMayExposeSecrets('grep --directories recurse KEY .')).toBe(true);
    expect(commandMayExposeSecrets('git grep KEY')).toBe(true);
    // POSIX backslash escapes that collapse to `.env` in a real shell.
    expect(commandMayExposeSecrets('cat .\\env')).toBe(true);
    expect(commandMayExposeSecrets('cat .e\\nv')).toBe(true);
    expect(commandMayExposeSecrets('cat .\\e\\nv')).toBe(true);
    expect(commandMayExposeSecrets('head -n 5 .\\env')).toBe(true);
    // `.git/config` can embed credentials; Terraform state can hold secrets.
    expect(commandMayExposeSecrets('cat .git/config')).toBe(true);
    expect(commandMayExposeSecrets('cat .git\\config')).toBe(true);
    expect(commandMayExposeSecrets('cat terraform.tfstate')).toBe(true);
    expect(commandMayExposeSecrets('cat prod.tfstate.backup')).toBe(true);
    // Git history patches/blobs can contain committed secrets.
    expect(commandMayExposeSecrets('git show')).toBe(true);
    expect(commandMayExposeSecrets('git show HEAD')).toBe(true);
    expect(commandMayExposeSecrets('git log -p')).toBe(true);
    expect(commandMayExposeSecrets('git log -1 --patch')).toBe(true);
    expect(commandMayExposeSecrets('git -C repo log -p --all')).toBe(true);
    expect(commandMayExposeSecrets('g\\it show')).toBe(true);
    expect(commandMayExposeSecrets('git log -\\p')).toBe(true);
  });

  it('does not flag ordinary commands or process.env references', () => {
    expect(commandMayExposeSecrets('npm test')).toBe(false);
    expect(commandMayExposeSecrets('node -e "console.log(process.env.HOME)"')).toBe(false);
    expect(commandMayExposeSecrets('git status')).toBe(false);
    expect(commandMayExposeSecrets('git log --oneline -5')).toBe(false);
    expect(commandMayExposeSecrets('git log -1 --pretty=format:"%h %s"')).toBe(false);
    expect(commandMayExposeSecrets('cat src/app.ts')).toBe(false);
    expect(commandMayExposeSecrets('cat *.ts')).toBe(false);
    expect(commandMayExposeSecrets('grep KEY src/main.ts')).toBe(false);
    expect(commandMayExposeSecrets('ls *.json')).toBe(false);
  });

  it('classifies expanded secret file names but not lookalikes', () => {
    expect(isSecretFilePath('id_rsa')).toBe(true);
    expect(isSecretFilePath('id_ed25519.pub')).toBe(false);
    expect(isSecretFilePath('certs/server.pem')).toBe(true);
    expect(isSecretFilePath('deploy.key')).toBe(true);
    expect(isSecretFilePath('.npmrc')).toBe(true);
    expect(isSecretFilePath('config/credentials.json')).toBe(true);
    expect(isSecretFilePath('.git/config')).toBe(true);
    expect(isSecretFilePath('sub/.git/config.worktree')).toBe(true);
    expect(isSecretFilePath('terraform.tfstate')).toBe(true);
    expect(isSecretFilePath('terraform.tfstate.backup')).toBe(true);
    expect(isSecretFilePath('.e\\nv')).toBe(true);
    expect(isSecretFilePath('.git/HEAD')).toBe(false);
    expect(isSecretFilePath('docs/git/config.md')).toBe(false);
    expect(isSecretFilePath('src/keys.ts')).toBe(false);
  });
});

describe('parser attribute and diff path fixes', () => {
  it('matches attribute names on word boundaries (data-title does not shadow title)', () => {
    const segments = parseAssistantContent(
      '<artifact data-title="Wrong" title="Right" type="html"><h1>Hi</h1></artifact>',
      'm1',
      false,
    );
    const artifact = segments.find((s) => s.type === 'artifact');
    expect(artifact && 'title' in artifact ? artifact.title : '').toBe('Right');

    const edits = parseAssistantContent(
      '<file_edit data-path="wrong.ts" path="right.ts">\nbody\n</file_edit>',
      'm1',
      false,
    );
    const edit = edits.find((s) => s.type === 'file_edit');
    expect(edit && 'path' in edit ? edit.path : '').toBe('right.ts');
  });

  it('keeps literal a/ paths on Codex Add File but strips git header prefixes', () => {
    const addPatch = parsePatchInput(
      '*** Begin Patch\n*** Add File: a/foo.ts\n+export const a = 1;\n*** End Patch',
    );
    expect(addPatch[0]?.path).toBe('a/foo.ts');

    const gitDiff = parsePatchInput(
      'diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-old\n+new\n',
    );
    expect(gitDiff[0]?.path).toBe('src/x.ts');
  });
});

describe('Gemini schema sanitization', () => {
  it('drops unsupported keywords, resolves refs, and breaks recursive cycles', () => {
    const out = sanitizeGeminiSchema({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'search text' },
        nested: { $ref: '#/$defs/Node' },
      },
      required: ['query'],
      $defs: {
        Node: {
          type: 'object',
          properties: {
            value: { type: 'string' },
            next: { $ref: '#/$defs/Node' },
          },
        },
      },
    });
    expect(out.$schema).toBeUndefined();
    expect(out.additionalProperties).toBeUndefined();
    expect(out.$defs).toBeUndefined();
    expect(out.type).toBe('OBJECT');

    const props = out.properties as Record<string, Record<string, unknown>>;
    expect(props.query.type).toBe('STRING');
    expect(props.nested.type).toBe('OBJECT');
    const nestedProps = props.nested.properties as Record<string, Record<string, unknown>>;
    expect(nestedProps.value.type).toBe('STRING');
    // Recursive back-reference is cut off instead of recursing forever.
    expect(nestedProps.next.type).toBe('OBJECT');
    expect(nestedProps.next.properties).toBeUndefined();
  });
});

describe('DeepSeek reasoning replay and reasoning model detection', () => {
  it('replays reasoning_content only when requested', () => {
    const messages: ProviderMessage[] = [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: '',
        thinking: 'chain of thought',
        toolCalls: [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.ts' } }],
      },
      {
        role: 'user',
        content: '',
        toolResults: [{ toolCallId: 'call-1', name: 'read_file', content: 'ok' }],
      },
    ];

    const withReasoning = formatOpenAiChatMessages(messages, '', false, {
      includeReasoningContent: true,
    });
    const assistantWith = withReasoning.find((m) => m.role === 'assistant') as Record<
      string,
      unknown
    >;
    expect(assistantWith.reasoning_content).toBe('chain of thought');

    const without = formatOpenAiChatMessages(messages, '', false);
    const assistantWithout = without.find((m) => m.role === 'assistant') as Record<
      string,
      unknown
    >;
    expect(assistantWithout.reasoning_content).toBeUndefined();
  });

  it('detects prefixed reasoning model ids from proxies and routers', () => {
    expect(isOpenAiReasoningModel('o3-mini')).toBe(true);
    expect(isOpenAiReasoningModel('openai/o3')).toBe(true);
    expect(isOpenAiReasoningModel('openrouter/openai/gpt-5')).toBe(true);
    expect(isOpenAiReasoningModel('gpt-4o')).toBe(false);
    expect(isOpenAiReasoningModel('deepseek-chat')).toBe(false);
  });
});

describe('CLI stream completion ordering and error dedupe', () => {
  beforeEach(() => {
    handlers.length = 0;
    invokeMock.mockReset();
    listenMock.mockClear();
  });

  function baseResult(overrides: Record<string, unknown> = {}) {
    return {
      sessionId: 'sess-1',
      provider: 'claude',
      exitCode: 0,
      cancelled: false,
      usedFallback: false,
      modifiedFiles: [],
      ...overrides,
    };
  }

  it('flushes the parser buffer before surfacing results and emits done on clean runs', async () => {
    const chunks: StreamChunk[] = [];
    const order: string[] = [];
    invokeMock.mockImplementation(async () => {
      pushStreamEvent({ stream: 'stdout', chunk: '{"type":"result"' });
      return baseResult();
    });

    const result = await executeCliStream({
      cliKey: 'claude',
      prompt: 'hi',
      workspacePath: '/repo',
      sessionId: 'sess-1',
      onStdout: () => undefined,
      onStderr: () => undefined,
      onInfo: () => undefined,
      onChunk: (chunk) => {
        chunks.push(chunk);
        order.push(chunk.type);
      },
      flushStdout: () => {
        order.push('flush');
        chunks.push({ type: 'text', delta: 'trailing' });
      },
    });

    expect(invokeMock).toHaveBeenCalledWith('run_agent_cli', expect.any(Object));
    expect(order[0]).toBe('flush');
    expect(result.shouldEmitDone).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
  });

  it('does not duplicate a fatal parser error with a generic exit-code error', async () => {
    const chunks: StreamChunk[] = [];
    let parserHasError = false;
    invokeMock.mockImplementation(async () => {
      pushStreamEvent({ stream: 'stdout', chunk: 'fatal: boom' });
      return baseResult({ exitCode: 1 });
    });

    const result = await executeCliStream({
      cliKey: 'claude',
      prompt: 'hi',
      workspacePath: '/repo',
      sessionId: 'sess-1',
      onStdout: () => undefined,
      onStderr: () => undefined,
      onInfo: () => undefined,
      onChunk: (chunk) => {
        chunks.push(chunk);
        if (chunk.type === 'error') parserHasError = true;
      },
      flushStdout: () => {
        if (!parserHasError) {
          chunks.push({ type: 'error', error: 'fatal: boom' });
          parserHasError = true;
        }
      },
      hasEmittedError: () => parserHasError,
    });

    const errors = chunks.filter((c) => c.type === 'error');
    expect(errors).toHaveLength(1);
    expect(result.shouldEmitDone).toBe(false);
  });

  it('suppresses done after a parser-emitted error even on exit code 0', async () => {
    const chunks: StreamChunk[] = [];
    let parserHasError = false;
    invokeMock.mockImplementation(async () => {
      pushStreamEvent({ stream: 'stdout', chunk: 'error line' });
      return baseResult({ exitCode: 0 });
    });

    const result = await executeCliStream({
      cliKey: 'claude',
      prompt: 'hi',
      workspacePath: '/repo',
      sessionId: 'sess-1',
      onStdout: () => undefined,
      onStderr: () => undefined,
      onInfo: () => undefined,
      onChunk: (chunk) => {
        chunks.push(chunk);
      },
      flushStdout: () => {
        chunks.push({ type: 'error', error: 'stream failed' });
        parserHasError = true;
      },
      hasEmittedError: () => parserHasError,
    });

    expect(chunks.filter((c) => c.type === 'error')).toHaveLength(1);
    expect(result.shouldEmitDone).toBe(false);
  });

  it('does not blame the final error on stderr from a rejected fallback attempt', async () => {
    const chunks: StreamChunk[] = [];
    invokeMock.mockImplementation(async () => {
      // Attempt 1: Hermes 0.19 rejects the stream-json flags.
      pushStreamEvent({
        stream: 'stderr',
        chunk:
          "usage: hermes [-h]\nhermes: error: unrecognized arguments: --format stream-json\n",
      });
      // Runner retries with the compatible flags.
      pushStreamEvent({ stream: 'info', chunk: 'Retrying CLI with compatible fallback flags…\n' });
      // Attempt 2: runs, explains it is unconfigured, exits non-zero with no stderr.
      pushStreamEvent({ stream: 'stdout', chunk: "It looks like Hermes isn't configured yet\n" });
      return baseResult({ provider: 'hermes', exitCode: 1 });
    });

    await executeCliStream({
      cliKey: 'hermes',
      prompt: 'hi',
      workspacePath: '/repo',
      sessionId: 'sess-1',
      onStdout: () => undefined,
      onStderr: () => undefined,
      onInfo: () => undefined,
      onChunk: (chunk) => {
        chunks.push(chunk);
      },
    });

    const errors = chunks.filter((c) => c.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBe('`hermes` exited with code 1.');
    expect(errors[0].error).not.toContain('stream-json');
  });

  it('keeps stderr that belongs to the attempt that actually failed', async () => {
    const chunks: StreamChunk[] = [];
    invokeMock.mockImplementation(async () => {
      pushStreamEvent({ stream: 'stderr', chunk: 'hermes: error: unrecognized arguments: --x\n' });
      pushStreamEvent({ stream: 'info', chunk: 'Retrying CLI with compatible fallback flags…\n' });
      pushStreamEvent({ stream: 'stderr', chunk: '401 Unauthorized: invalid API key\n' });
      return baseResult({ provider: 'hermes', exitCode: 1 });
    });

    await executeCliStream({
      cliKey: 'hermes',
      prompt: 'hi',
      workspacePath: '/repo',
      sessionId: 'sess-1',
      onStdout: () => undefined,
      onStderr: () => undefined,
      onInfo: () => undefined,
      onChunk: (chunk) => {
        chunks.push(chunk);
      },
    });

    const errors = chunks.filter((c) => c.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toContain('401 Unauthorized');
    expect(errors[0].error).toContain('Open Local AI apps and click Sign in.');
    expect(errors[0].error).not.toContain('unrecognized arguments');
  });
});
