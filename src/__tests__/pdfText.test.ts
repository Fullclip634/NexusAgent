import { describe, expect, it, vi } from 'vitest';
import { bytesToBase64 } from '../lib/base64';

const getDocument = vi.fn();

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: (...args: unknown[]) => getDocument(...args),
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/assets/pdf.worker.mjs',
}));

import { extractPdfText, formatPdfText, pageTextFromItems } from '../lib/pdfText';

function fakeDoc(pages: string[][]) {
  return {
    numPages: pages.length,
    getPage: async (pageNumber: number) => ({
      getTextContent: async () => ({
        items: pages[pageNumber - 1].map((str, index) => ({
          str,
          hasEOL: index === pages[pageNumber - 1].length - 1,
        })),
      }),
    }),
  };
}

describe('pdf text extraction', () => {
  it('joins text items and respects line breaks', () => {
    expect(
      pageTextFromItems([
        { str: 'Hello', hasEOL: false },
        { str: ' world', hasEOL: true },
        { str: 'Next line' },
      ]),
    ).toBe('Hello world\nNext line');
  });

  it('adds page markers for multi-page documents only', () => {
    expect(formatPdfText(['Only page'])).toBe('Only page');
    expect(formatPdfText(['One', '', 'Three'])).toBe(
      '--- Page 1 ---\nOne\n\n--- Page 3 ---\nThree',
    );
    expect(formatPdfText(['', '  '])).toBe('');
  });

  it('extracts text, page count, and destroys the loading task', async () => {
    const destroy = vi.fn(async () => undefined);
    getDocument.mockReturnValue({
      promise: Promise.resolve(fakeDoc([['Page one text'], ['Page two text']])),
      destroy,
    });
    const base64 = bytesToBase64(new TextEncoder().encode('%PDF-1.4 test'));
    const result = await extractPdfText(base64);
    expect(result.pages).toBe(2);
    expect(result.text).toContain('--- Page 1 ---');
    expect(result.text).toContain('Page one text');
    expect(result.text).toContain('Page two text');
    expect(result.truncated).toBe(false);
    expect(destroy).toHaveBeenCalled();
  });

  it('truncates when extracted text exceeds the character cap', async () => {
    const big = 'a'.repeat(60_000);
    getDocument.mockReturnValue({
      promise: Promise.resolve(fakeDoc([[big], [big]])),
      destroy: async () => undefined,
    });
    const result = await extractPdfText('AAAA');
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(100_000);
  });
});
