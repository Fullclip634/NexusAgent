import { base64ToBytes } from './base64';

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

export interface OfficeExtractionResult {
  kind: OfficeKind;
  text: string;
}

const OFFICE_MIME: Record<OfficeKind, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const MAX_SHEETS = 20;
const MAX_SLIDES = 100;

/** Detects an Office document kind from its file name. */
export function officeKindFromName(name: string): OfficeKind | null {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.pptx')) return 'pptx';
  return null;
}

/** Detects an Office document kind from its MIME type. */
export function officeKindFromMime(mimeType?: string | null): OfficeKind | null {
  const mime = (mimeType ?? '').toLowerCase();
  for (const kind of Object.keys(OFFICE_MIME) as OfficeKind[]) {
    if (mime === OFFICE_MIME[kind]) return kind;
  }
  return null;
}

export function officeMime(kind: OfficeKind): string {
  return OFFICE_MIME[kind];
}

/** Plain text from one slide's XML: one paragraph per line, tags stripped. */
export function pptxSlideText(xml: string): string {
  const withBreaks = xml
    .replace(/<a:br\s*\/>/g, '\n')
    .replace(/<\/a:p>/g, '\n');
  const stripped = withBreaks.replace(/<[^>]+>/g, '');
  const decoded = stripped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function slideNumber(name: string): number {
  const match = /slide(\d+)\.xml$/i.exec(name);
  return match ? Number(match[1]) : 0;
}

async function extractDocx(bytes: Uint8Array): Promise<string> {
  const mammoth = await import('mammoth');
  const input =
    typeof Buffer !== 'undefined'
      ? { buffer: Buffer.from(bytes) }
      : {
          arrayBuffer: bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer,
        };
  const result = await mammoth.extractRawText(input);
  return result.value.replace(/\n{3,}/g, '\n\n').trim();
}

async function extractXlsx(bytes: Uint8Array): Promise<string> {
  const mod = (await import('xlsx')) as typeof import('xlsx') & {
    default?: typeof import('xlsx');
  };
  const XLSX = mod.default ?? mod;
  const workbook = XLSX.read(bytes, { type: 'array' });
  const parts: string[] = [];
  for (const sheetName of workbook.SheetNames.slice(0, MAX_SHEETS)) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false }).trim();
    if (csv) parts.push(`--- Sheet: ${sheetName} ---\n${csv}`);
  }
  return parts.join('\n\n');
}

async function extractPptx(bytes: Uint8Array): Promise<string> {
  const mod = (await import('jszip')) as typeof import('jszip') & {
    default?: typeof import('jszip');
  };
  const JSZip = mod.default ?? mod;
  const zip = await JSZip.loadAsync(bytes);
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b))
    .slice(0, MAX_SLIDES);
  const parts: string[] = [];
  for (const name of slideNames) {
    const xml = await zip.files[name].async('string');
    const text = pptxSlideText(xml);
    if (text) parts.push(`--- Slide ${slideNumber(name)} ---\n${text}`);
  }
  return parts.join('\n\n');
}

/**
 * Extracts readable text from a Word, Excel, or PowerPoint file so it can be
 * inlined into the prompt for any model. Throws with a readable message when
 * the file is corrupt or unreadable.
 */
export async function extractOfficeText(
  name: string,
  mimeType: string | null | undefined,
  base64: string,
): Promise<OfficeExtractionResult> {
  const kind = officeKindFromName(name) ?? officeKindFromMime(mimeType);
  if (!kind) throw new Error(`Unsupported document type: ${name}`);
  const bytes = base64ToBytes(base64);
  try {
    if (kind === 'docx') return { kind, text: await extractDocx(bytes) };
    if (kind === 'xlsx') return { kind, text: await extractXlsx(bytes) };
    return { kind, text: await extractPptx(bytes) };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not read ${name}: ${detail}`);
  }
}
