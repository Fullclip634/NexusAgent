import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

vi.mock('../lib/tauriBridge', () => ({
  listCustomAgents: async () => [],
  isTauriRuntime: () => false,
  resolveWorkspacePath: (root: string, rel: string) => `${root}/${rel}`,
  readWorkspaceFileByRelative: async () => null,
  readWorkspaceFileBytesBase64: async () => null,
  writeWorkspaceFile: async () => '',
  deleteWorkspaceFile: async () => {},
  revertWorkspaceFile: async () => {},
  loadWorkspaceTree: async () => [],
  flattenTreePaths: () => [],
  listDirectoryChildren: async () => [],
  saveTempAttachment: async () => '/tmp/attachment.pdf',
}));

vi.mock('../lib/pdfText', () => ({
  extractPdfText: vi.fn(),
}));

import { MessageItem } from '../components/MessageItem';
import { bytesToBase64 } from '../lib/base64';
import { officeMime } from '../lib/officeText';
import { extractPdfText } from '../lib/pdfText';
import { getProvider } from '../providers';
import {
  formatAnthropicMessages,
  formatGeminiContents,
  formatOpenAiChatMessages,
  formatResponsesInput,
} from '../providers/toolProtocol';
import type { ProviderMessage } from '../providers/types';
import { useAppStore } from '../store/useAppStore';
import type { ProviderId, Thread } from '../types';

const mockedExtract = vi.mocked(extractPdfText);
const PDF_BASE64 = 'JVBERi0xLjQKdGVzdA==';

function makeThread(providerId: ProviderId): Thread {
  return {
    id: `doc-${providerId}`,
    title: 'Documents',
    providerId,
    model: providerId === 'anthropic' ? 'test-model' : '',
    messages: [],
    workspacePath: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('document attachments', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalAnthropicSend = getProvider('anthropic').sendMessage;

  beforeAll(() => {
    const storage = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    };
  });

  afterAll(() => {
    getProvider('anthropic').sendMessage = originalAnthropicSend;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  beforeEach(() => {
    mockedExtract.mockReset();
  });

  function setupThread(providerId: ProviderId) {
    const thread = makeThread(providerId);
    const settings = useAppStore.getState().settings;
    useAppStore.setState({
      threads: [thread],
      activeThreadId: thread.id,
      runningThreadIds: [],
      runStates: {},
      threadQueues: {},
      pendingApproval: null,
      toasts: [],
      isCompacting: false,
      attachedFiles: [],
      pendingImages: [],
      pendingDocuments: [],
      settings: {
        ...settings,
        providers: {
          ...settings.providers,
          anthropic: {
            apiKey: 'test-key',
            baseUrl: '',
            customModel: 'test-model',
          },
          'openai-compatible:test': {
            apiKey: 'key',
            baseUrl: 'https://example.com/v1',
            customModel: '',
            models: ['compatible-model'],
            openAiApiStyle: 'chat_completions',
          },
        },
      },
    });
  }

  it('queues a PDF for API models with extracted text and page count', async () => {
    setupThread('anthropic');
    mockedExtract.mockResolvedValue({
      text: '--- Page 1 ---\nHello PDF',
      pages: 2,
      truncated: false,
    });
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'report.pdf',
        path: '/tmp/report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        kind: 'document',
        base64: PDF_BASE64,
      },
    ]);
    const state = useAppStore.getState();
    expect(state.pendingDocuments).toHaveLength(1);
    expect(state.pendingDocuments[0]).toMatchObject({
      name: 'report.pdf',
      mimeType: 'application/pdf',
      data: PDF_BASE64,
      pages: 2,
      text: '--- Page 1 ---\nHello PDF',
    });
    expect(state.toasts.at(-1)?.message).toContain('2 pages');

    // Attaching the same PDF again is ignored.
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'report.pdf',
        path: '/tmp/report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        kind: 'document',
        base64: PDF_BASE64,
      },
    ]);
    expect(useAppStore.getState().pendingDocuments).toHaveLength(1);

    // Limit is four PDFs per message.
    for (let i = 0; i < 3; i += 1) {
      useAppStore.getState().addPendingDocument({
        name: `extra-${i}.pdf`,
        mimeType: 'application/pdf',
        data: PDF_BASE64,
        pages: 1,
        text: 'text',
      });
    }
    expect(useAppStore.getState().pendingDocuments).toHaveLength(4);
    useAppStore.getState().addPendingDocument({
      name: 'overflow.pdf',
      mimeType: 'application/pdf',
      data: PDF_BASE64,
    });
    expect(useAppStore.getState().pendingDocuments).toHaveLength(4);
    expect(useAppStore.getState().toasts.at(-1)?.message).toContain('PDF limit');
  });

  it('removes a queued PDF', () => {
    setupThread('anthropic');
    useAppStore.getState().addPendingDocument({
      name: 'report.pdf',
      mimeType: 'application/pdf',
      data: PDF_BASE64,
      pages: 1,
      text: 'text',
    });
    const id = useAppStore.getState().pendingDocuments[0]?.id;
    expect(id).toBeTruthy();
    useAppStore.getState().removePendingDocument(id ?? '');
    expect(useAppStore.getState().pendingDocuments).toHaveLength(0);
  });

  it('passes PDFs by path to local CLI agents without extracting text', async () => {
    setupThread('claude-cli');
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'report.pdf',
        path: '/tmp/report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        kind: 'document',
        base64: PDF_BASE64,
      },
    ]);
    const state = useAppStore.getState();
    expect(mockedExtract).not.toHaveBeenCalled();
    expect(state.pendingDocuments).toHaveLength(0);
    expect(state.attachedFiles).toHaveLength(1);
    expect(state.attachedFiles[0]?.referenceOnly).toBe(true);
    expect(state.attachedFiles[0]?.content).toContain('/tmp/report.pdf');
  });

  it('inlines Office document text as a regular attachment', async () => {
    setupThread('anthropic');
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Name', 'Score'],
      ['Ada', 10],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'Results');
    const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'scores.xlsx',
        path: '/tmp/scores.xlsx',
        size: data.byteLength,
        mimeType: officeMime('xlsx'),
        kind: 'document',
        base64: bytesToBase64(new Uint8Array(data)),
      },
    ]);
    const state = useAppStore.getState();
    expect(state.attachedFiles).toHaveLength(1);
    expect(state.attachedFiles[0]?.content).toContain('Ada,10');
    expect(state.attachedFiles[0]?.mimeType).toBe(officeMime('xlsx'));
  });

  it('sends PDFs natively to Anthropic and as text to compatible providers', async () => {
    const anthropicSent: ProviderMessage[][] = [];
    getProvider('anthropic').sendMessage = async (messages, _cfg, _ws, onChunk) => {
      anthropicSent.push(messages.map((m) => ({ ...m })));
      onChunk({ type: 'text', delta: 'ok' });
      onChunk({ type: 'done' });
    };
    setupThread('anthropic');
    mockedExtract.mockResolvedValue({
      text: 'PDF BODY TEXT',
      pages: 1,
      truncated: false,
    });
    await useAppStore.getState().attachLocalFiles([
      {
        name: 'report.pdf',
        path: '/tmp/report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        kind: 'document',
        base64: PDF_BASE64,
      },
    ]);
    await useAppStore.getState().sendMessage('Summarize the PDF');
    const userMessage = anthropicSent[0]?.filter((m) => m.role === 'user').at(-1);
    expect(userMessage?.attachedDocuments).toEqual([
      { name: 'report.pdf', mimeType: 'application/pdf', data: PDF_BASE64 },
    ]);
    expect(userMessage?.content).toContain('[Attached PDF: report.pdf (1 page)]');
    expect(userMessage?.content).not.toContain('PDF BODY TEXT');

    const compatibleSent: ProviderMessage[][] = [];
    const compatible = getProvider('openai-compatible:test');
    const originalCompatibleSend = compatible.sendMessage;
    compatible.sendMessage = async (messages, _cfg, _ws, onChunk) => {
      compatibleSent.push(messages.map((m) => ({ ...m })));
      onChunk({ type: 'text', delta: 'ok' });
      onChunk({ type: 'done' });
    };
    try {
      setupThread('openai-compatible:test');
      await useAppStore.getState().attachLocalFiles([
        {
          name: 'report.pdf',
          path: '/tmp/report.pdf',
          size: 1024,
          mimeType: 'application/pdf',
          kind: 'document',
          base64: PDF_BASE64,
        },
      ]);
      await useAppStore.getState().sendMessage('Summarize the PDF');
      const mapped = compatibleSent[0]?.filter((m) => m.role === 'user').at(-1);
      expect(mapped?.attachedDocuments).toBeUndefined();
      expect(mapped?.content).toContain('PDF BODY TEXT');
      expect(mapped?.content).toContain('[Attached PDF: report.pdf (1 page)]');
    } finally {
      compatible.sendMessage = originalCompatibleSend;
    }
  });

  it('builds native PDF blocks for Anthropic, Gemini, and OpenAI Responses', () => {
    const doc = { name: 'report.pdf', mimeType: 'application/pdf', data: 'QUJD' };

    const anthropic = formatAnthropicMessages(
      [{ role: 'user', content: 'Summarize', attachedDocuments: [doc] }],
      true,
    );
    const anthropicContent = anthropic[0]?.content as Array<Record<string, unknown>>;
    expect(anthropicContent).toContainEqual({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'QUJD' },
      title: 'report.pdf',
    });

    const gemini = formatGeminiContents([
      { role: 'user', content: 'Summarize', attachedDocuments: [doc] },
    ]);
    expect(gemini[0]?.parts).toContainEqual({
      inlineData: { mimeType: 'application/pdf', data: 'QUJD' },
    });

    const responses = formatResponsesInput(
      [{ role: 'user', content: 'Summarize', attachedDocuments: [doc] }],
      true,
    );
    const responsesContent = responses[0]?.content as Array<Record<string, unknown>>;
    expect(responsesContent).toContainEqual({
      type: 'input_file',
      filename: 'report.pdf',
      file_data: 'data:application/pdf;base64,QUJD',
    });

    // Chat Completions has no document part; the store inlines extracted text instead.
    const chat = formatOpenAiChatMessages(
      [{ role: 'user', content: 'Summarize', attachedDocuments: [doc] }],
      '',
      true,
    );
    expect(chat[0]).toEqual({ role: 'user', content: 'Summarize' });
  });

  it('renders attached PDF chips with page counts in sent messages', () => {
    const html = renderToStaticMarkup(
      <MessageItem
        message={{
          id: 'm1',
          role: 'user',
          content: 'Check this',
          createdAt: 1,
          attachedDocuments: [
            { name: 'report.pdf', mimeType: 'application/pdf', data: 'QUJD', pages: 3 },
          ],
        }}
      />,
    );
    expect(html).toContain('report.pdf');
    expect(html).toContain('3 pages');
  });
});
