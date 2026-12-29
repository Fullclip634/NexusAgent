import { base64ToBytes } from './base64';

/** Upper bounds so one huge PDF can never freeze the UI or blow up the prompt. */
export const MAX_PDF_PAGES = 200;
export const MAX_PDF_CHARS = 100_000;

export interface PdfExtractionResult {
  /** Extracted text, capped at MAX_PDF_CHARS. */
  text: string;
  /** Total pages in the document. */
  pages: number;
  /** True when pages or characters were dropped at the cap. */
  truncated: boolean;
}

/** Joins non-empty pages with their original page numbers so models can cite pages. */
export function formatPdfText(pages: string[]): string {
  const entries = pages
    .map((text, index) => ({ page: index + 1, text: text.trim() }))
    .filter((entry) => entry.text.length > 0);
  if (entries.length === 0) return '';
  if (pages.length === 1) return entries[0].text;
  return entries
    .map((entry) => `--- Page ${entry.page} ---\n${entry.text}`)
    .join('\n\n');
}

/** Collapses one page's text items into readable lines. */
export function pageTextFromItems(
  items: Array<{ str?: string; hasEOL?: boolean }>,
): string {
  let out = '';
  for (const item of items) {
    if (typeof item.str === 'string') out += item.str;
    if (item.hasEOL) out += '\n';
  }
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/**
 * Extracts selectable text from a base64 PDF with pdf.js. Scanned PDFs
 * (images only) yield an empty string; callers decide how to surface that.
 */
export async function extractPdfText(base64: string): Promise<PdfExtractionResult> {
  const bytes = base64ToBytes(base64);
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: bytes, useWorkerFetch: false });
  const doc = await task.promise;
  try {
    const totalPages = doc.numPages;
    const pageLimit = Math.min(totalPages, MAX_PDF_PAGES);
    const pages: string[] = [];
    let chars = 0;
    let truncated = totalPages > MAX_PDF_PAGES;

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = pageTextFromItems(content.items as Array<{ str?: string; hasEOL?: boolean }>);
      if (text && chars + text.length > MAX_PDF_CHARS) {
        pages.push(text.slice(0, Math.max(0, MAX_PDF_CHARS - chars)));
        truncated = true;
        break;
      }
      pages.push(text);
      chars += text.length;
    }

    const formatted = formatPdfText(pages).slice(0, MAX_PDF_CHARS);
    return { text: formatted, pages: totalPages, truncated };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
