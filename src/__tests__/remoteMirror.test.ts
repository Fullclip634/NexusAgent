import { describe, expect, it } from 'vitest';
import {
  buildMirrorSnapshot,
  isMirrorSnapshot,
  remoteSafeSettings,
  trimMessageForRemote,
  type RemoteMirrorSource,
} from '../lib/remoteMirror';
import { DEFAULT_SETTINGS } from '../store/storeSupport';
import type { ChatMessage, Thread } from '../types';

function thread(id: string, title: string, messages: ChatMessage[]): Thread {
  return {
    id,
    title,
    providerId: 'openai-compatible:deepseek',
    model: 'deepseek-flash',
    openAiApiStyle: 'chat_completions',
    messages,
    workspacePath: null,
    createdAt: 1,
    updatedAt: 2,
  };
}

function source(partial: Partial<RemoteMirrorSource> = {}): RemoteMirrorSource {
  const messages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'question', createdAt: 1 },
    { id: 'a1', role: 'assistant', content: 'answer', createdAt: 2 },
  ];
  return {
    threads: [thread('t1', 'Active chat', messages), thread('t2', 'Older chat', messages)],
    activeThreadId: 't1',
    settings: {
      ...DEFAULT_SETTINGS,
      providers: {
        ...DEFAULT_SETTINGS.providers,
        'openai-compatible:deepseek': {
          ...DEFAULT_SETTINGS.providers['openai-compatible:deepseek'],
          apiKey: 'sk-super-secret',
          baseUrl: 'https://api.deepseek.com/v1',
          customModel: 'deepseek-flash',
        },
      },
    },
    cliStatuses: [],
    workspacePath: '/work/demo',
    runningThreadIds: ['t1'],
    runStates: {},
    pendingApproval: null,
    ...partial,
  };
}

describe('remoteMirror', () => {
  it('packs the active thread with recent messages and keeps other threads as previews', () => {
    const json = buildMirrorSnapshot(source());
    const snapshot = JSON.parse(json);
    expect(isMirrorSnapshot(snapshot)).toBe(true);
    expect(snapshot.activeThreadId).toBe('t1');
    expect(snapshot.threads[0].messages.map((m: ChatMessage) => m.id)).toEqual(['u1', 'a1']);
    expect(snapshot.threads[1].messages.map((m: ChatMessage) => m.id)).toEqual(['a1']);
    expect(snapshot.runningThreadIds).toEqual(['t1']);
  });

  it('never leaks real API keys but keeps connected providers usable on the phone', () => {
    const json = buildMirrorSnapshot(source());
    expect(json).not.toContain('sk-super-secret');
    const snapshot = JSON.parse(json);
    const cfg = snapshot.settings.providers['openai-compatible:deepseek'];
    expect(cfg.apiKey).toBe('remote-connected');
    expect(cfg.baseUrl).toBe('https://api.deepseek.com/v1');
  });

  it('sanitizes MCP env secrets as well', () => {
    const safe = remoteSafeSettings({
      ...DEFAULT_SETTINGS,
      mcpServers: [
        {
          id: 'srv',
          name: 'Server',
          command: 'node',
          args: [],
          enabled: true,
          env: { SECRET_TOKEN: 'top-secret' },
          envKeys: [],
        },
      ],
    });
    expect(JSON.stringify(safe)).not.toContain('top-secret');
  });

  it('drops bulky attachment blobs, diff originals and huge tool transcripts from messages', () => {
    const message: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'x'.repeat(20_000),
      createdAt: 1,
      attachedImages: [{ data: 'data:image/png;base64,AAAABBBB', mimeType: 'image/png' }],
      attachedDocuments: [{ id: 'd1', name: 'doc.pdf', mimeType: 'application/pdf', text: 'secret doc' } as never],
      contextMessages: [{ role: 'tool', content: 'huge transcript' } as never],
      fileEditStatuses: {
        'src/a.ts': { status: 'pending', originalContent: 'ORIGINAL-CONTENT' },
      },
    };
    const trimmed = trimMessageForRemote(message);
    expect(trimmed.content.length).toBeLessThan(13_000);
    expect(trimmed.content).toContain('truncated in remote view');
    expect(trimmed.attachedImages).toBeUndefined();
    expect(trimmed.attachedDocuments).toBeUndefined();
    expect(trimmed.contextMessages).toBeUndefined();
    expect(trimmed.fileEditStatuses?.['src/a.ts']).toEqual({ status: 'pending' });
    expect(JSON.stringify(trimmed)).not.toContain('AAAABBBB');
    expect(JSON.stringify(trimmed)).not.toContain('ORIGINAL-CONTENT');
  });

  it('keeps the snapshot bounded by dropping older messages when the thread is huge', () => {
    const many: ChatMessage[] = Array.from({ length: 120 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: 'y'.repeat(12_000),
      createdAt: i,
    }));
    const snapshotSource = source({
      threads: [thread('t1', 'Huge', many), thread('t2', 'Other', many)],
    });
    const json = buildMirrorSnapshot(snapshotSource);
    expect(json.length).toBeLessThanOrEqual(400_000);
    const parsed = JSON.parse(json);
    expect(parsed.threads[0].messages.length).toBeLessThan(120);
    expect(parsed.threads[0].messages.at(-1).id).toBe('m119');
  });

  it('rejects malformed snapshots', () => {
    expect(isMirrorSnapshot(null)).toBe(false);
    expect(isMirrorSnapshot({})).toBe(false);
    expect(isMirrorSnapshot({ threads: [], activeThreadId: 't', settings: {}, cliStatuses: [] })).toBe(false);
  });

  it('never ships full before/after file contents in detectedFiles to the phone', () => {
    const message: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      content: 'done',
      createdAt: 1,
      detectedFiles: [
        {
          relativePath: 'src/secret.ts',
          status: 'M',
          originalContent: 'ORIGINAL-FILE-CONTENT',
          currentContent: 'NEW-FILE-CONTENT',
          originalBase64: 'T1JJR0lOQUwtQjY0',
          currentBase64: 'TkVXLUI2NA==',
        },
      ],
    };
    const trimmed = trimMessageForRemote(message);
    const serialized = JSON.stringify(trimmed);
    expect(trimmed.detectedFiles).toEqual([
      { relativePath: 'src/secret.ts', status: 'M', originalContent: '', currentContent: '' },
    ]);
    for (const secret of [
      'ORIGINAL-FILE-CONTENT',
      'NEW-FILE-CONTENT',
      'T1JJR0lOQUwtQjY0',
      'TkVXLUI2NA==',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('still bounds the snapshot when the active thread is missing from the list', () => {
    const many: ChatMessage[] = Array.from({ length: 120 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: 'z'.repeat(12_000),
      createdAt: i,
    }));
    const json = buildMirrorSnapshot(
      source({
        activeThreadId: 'missing-thread',
        threads: [thread('t1', 'Huge', many), thread('t2', 'Other', many)],
      }),
    );
    expect(json.length).toBeLessThanOrEqual(400_000);
  });
});
