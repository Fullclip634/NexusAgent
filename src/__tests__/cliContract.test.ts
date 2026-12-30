import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StreamChunk } from '../providers/types';
import { createClaudeStreamState, handleClaudeJsonLine } from '../providers/claudeCli';
import { createCodexStreamState, handleCodexStreamLine } from '../providers/codexCli';
import { createGeminiStreamState, handleGeminiStreamLine } from '../providers/geminiCli';
import { createOpenCodeStreamState, handleOpenCodeStreamLine } from '../providers/opencodeCli';
import { createAntigravityStreamState, handleAntigravityStreamLine } from '../providers/antigravityCli';

/**
 * Contract fixtures: recorded-shape CLI stdout transcripts under
 * tests/contract/cli/*.jsonl, plus fake CLI executables in tests/stub-clis that
 * replay them. These tests pin the exact wire formats the stream parsers
 * accept (session ids, text deltas, tool activity, usage, context window) and
 * run a real child process through the same line-parsing path the app uses.
 * No vendor accounts are needed.
 */

const FIXTURE_DIR = new URL('../../tests/contract/cli/', import.meta.url);
const STUB_DIR = fileURLToPath(new URL('../../tests/stub-clis/', import.meta.url));

function fixtureLines(name: string): string[] {
  return readFileSync(new URL(name, FIXTURE_DIR), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

const textOf = (chunks: StreamChunk[]): string =>
  chunks
    .filter((c) => c.type === 'text')
    .map((c) => c.delta ?? '')
    .join('');

const thinkingOf = (chunks: StreamChunk[]): string =>
  chunks
    .filter((c) => c.type === 'thinking')
    .map((c) => c.delta ?? '')
    .join('');

describe('CLI contract fixtures', () => {
  it('Claude Code stream-json: session, text, tool activity, usage and context window', () => {
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    for (const line of fixtureLines('claude-session.jsonl')) {
      handleClaudeJsonLine(
        line,
        state,
        (c) => chunks.push(c),
        (text) => chunks.push({ type: 'text', delta: text }),
      );
    }
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('stub-claude-session');
    expect(textOf(chunks)).toBe('Let me check the file.The file exports x = 1.');
    expect(chunks.some((c) => c.type === 'activity' && c.activity?.label === 'Read')).toBe(true);
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 200 &&
          c.usage?.outputTokens === 40 &&
          c.usage?.cachedTokens === 110 &&
          c.usage?.contextTokens === 310,
      ),
    ).toBe(true);
    expect(
      chunks.some((c) => c.type === 'context_window' && c.contextWindow === '200000'),
    ).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
    expect(state.capturedSessionId).toBe('stub-claude-session');
  });

  it('Codex JSONL: thread id, command activity, reasoning, answer and turn usage', () => {
    const state = createCodexStreamState();
    const chunks: StreamChunk[] = [];
    for (const line of fixtureLines('codex-session.jsonl')) {
      handleCodexStreamLine(line, state, (c) => chunks.push(c));
    }
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('stub-codex-thread');
    expect(
      chunks.some((c) => c.type === 'activity' && c.activity?.label === 'Running command'),
    ).toBe(true);
    expect(thinkingOf(chunks)).toContain('Checked the workspace files.');
    expect(textOf(chunks)).toBe('The workspace has README.md and src.');
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 1200 &&
          c.usage?.outputTokens === 80 &&
          c.usage?.cachedTokens === 300,
      ),
    ).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
  });

  it('Gemini stream-json: session, delta text, tool use/result, final usage', () => {
    const state = createGeminiStreamState();
    const chunks: StreamChunk[] = [];
    for (const line of fixtureLines('gemini-session.jsonl')) {
      handleGeminiStreamLine(line, state, (c) => chunks.push(c));
    }
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('stub-gemini-session');
    expect(textOf(chunks)).toBe('Checking the repository.The README says Demo.');
    expect(
      chunks.some(
        (c) => c.type === 'activity' && c.activity?.label === 'read_file' && c.activity.status === 'done',
      ),
    ).toBe(true);
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 90 &&
          c.usage?.outputTokens === 20 &&
          c.usage?.cachedTokens === 10,
      ),
    ).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
  });

  it('OpenCode JSONL: session, text, reasoning and step usage', () => {
    const state = createOpenCodeStreamState();
    const chunks: StreamChunk[] = [];
    for (const line of fixtureLines('opencode-session.jsonl')) {
      handleOpenCodeStreamLine(line, state, (c) => chunks.push(c));
    }
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('stub-opencode-session');
    expect(textOf(chunks)).toBe('Hello OpenCode');
    expect(thinkingOf(chunks)).toContain('planning');
    expect(
      chunks.some(
        (c) =>
          c.type === 'usage' &&
          c.usage?.inputTokens === 12 &&
          c.usage?.outputTokens === 4 &&
          c.usage?.cachedTokens === 2,
      ),
    ).toBe(true);
  });

  it('Antigravity agy JSONL: conversation, delta text, tool step and cumulative usage', () => {
    const state = createAntigravityStreamState();
    const chunks: StreamChunk[] = [];
    for (const line of fixtureLines('agy-session.jsonl')) {
      handleAntigravityStreamLine(line, state, (c) => chunks.push(c));
    }
    expect(chunks.find((c) => c.type === 'session_id')?.sessionId).toBe('stub-agy-conversation');
    expect(textOf(chunks)).toBe('Working on it now.');
    expect(
      chunks.some(
        (c) => c.type === 'activity' && c.activity?.label === 'read_file' && c.activity.status === 'done',
      ),
    ).toBe(true);
    expect(
      chunks.some((c) => c.type === 'usage' && c.usage?.inputTokens === 50 && c.usage?.totalTokens === 59),
    ).toBe(true);
  });
});

describe('stub CLI executables', () => {
  it('claude stub answers --version, --help and `auth status` the way detection expects', () => {
    const bin = `${STUB_DIR}claude`;
    expect(execFileSync(bin, ['--version'], { encoding: 'utf8' })).toContain('2.1.318');
    const help = execFileSync(bin, ['--help'], { encoding: 'utf8' });
    expect(help).toContain('--model');
    expect(help).toContain('--effort');
    expect(help).toContain("'sonnet'");
    const auth = JSON.parse(
      execFileSync(bin, ['auth', 'status'], { encoding: 'utf8' }),
    ) as { loggedIn: boolean; authMethod: string };
    expect(auth.loggedIn).toBe(true);
    expect(auth.authMethod).toBe('claude.ai');
  });

  it('spawns the claude stub, streams its stdout in chunks and parses the same session as the fixture', async () => {
    const bin = `${STUB_DIR}claude`;
    const state = createClaudeStreamState();
    const chunks: StreamChunk[] = [];
    let buffered = '';
    const handleLine = (line: string) =>
      handleClaudeJsonLine(
        line,
        state,
        (c) => chunks.push(c),
        (text) => chunks.push({ type: 'text', delta: text }),
      );

    await new Promise<void>((resolve, reject) => {
      const child = spawn(bin, ['-p', '--output-format', 'stream-json', 'Say hello'], {
        env: { ...process.env, STUB_STREAM_DELAY_MS: '2' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (data: string) => {
        buffered += data;
        let newline = buffered.indexOf('\n');
        while (newline >= 0) {
          handleLine(buffered.slice(0, newline));
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf('\n');
        }
      });
      child.stderr.on('data', (d) => {
        stderr += String(d);
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (buffered.trim()) handleLine(buffered);
        if (code !== 0) {
          reject(new Error(`stub claude exited with ${code}: ${stderr}`));
          return;
        }
        resolve();
      });
    });

    expect(state.capturedSessionId).toBe('stub-claude-session');
    expect(textOf(chunks)).toBe('Let me check the file.The file exports x = 1.');
    expect(chunks.some((c) => c.type === 'activity' && c.activity?.label === 'Read')).toBe(true);
    expect(chunks.some((c) => c.type === 'usage' && c.usage?.outputTokens === 40)).toBe(true);
    expect(chunks.some((c) => c.type === 'error')).toBe(false);
  });
});
