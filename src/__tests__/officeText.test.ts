import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { bytesToBase64 } from '../lib/base64';
import {
  extractOfficeText,
  officeKindFromMime,
  officeKindFromName,
  officeMime,
  pptxSlideText,
} from '../lib/officeText';

async function zipBase64(files: Record<string, string>): Promise<string> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return bytesToBase64(bytes);
}

function minimalDocx(paragraphs: string[]): Record<string, string> {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
    .join('');
  return {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  };
}

describe('office document text extraction', { timeout: 20_000 }, () => {
  it('detects document kinds from names and MIME types', () => {
    expect(officeKindFromName('Report.DOCX')).toBe('docx');
    expect(officeKindFromName('budget.xlsx')).toBe('xlsx');
    expect(officeKindFromName('deck.pptx')).toBe('pptx');
    expect(officeKindFromName('notes.txt')).toBeNull();
    expect(officeKindFromMime(officeMime('xlsx'))).toBe('xlsx');
    expect(officeKindFromMime('text/plain')).toBeNull();
  });

  it('extracts slide text from PowerPoint XML in order', () => {
    const xml = `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody>
      <a:p><a:r><a:t>Title &amp; intro</a:t></a:r></a:p>
      <a:p><a:r><a:t>Second line</a:t></a:r><a:br/><a:r><a:t>After break</a:t></a:r></a:p>
    </p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    expect(pptxSlideText(xml)).toBe('Title & intro\nSecond line\nAfter break');
  });

  it('extracts raw text from a Word document', async () => {
    const base64 = await zipBase64(
      minimalDocx(['Hello from Word', 'Second paragraph']),
    );
    const result = await extractOfficeText('memo.docx', null, base64);
    expect(result.kind).toBe('docx');
    expect(result.text).toContain('Hello from Word');
    expect(result.text).toContain('Second paragraph');
  });

  it('extracts sheet names and rows from an Excel workbook', async () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Name', 'Score'],
      ['Ada', 10],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'Results');
    const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const result = await extractOfficeText(
      'scores.xlsx',
      null,
      bytesToBase64(new Uint8Array(data)),
    );
    expect(result.kind).toBe('xlsx');
    expect(result.text).toContain('--- Sheet: Results ---');
    expect(result.text).toContain('Ada,10');
  });

  it('extracts slides from a PowerPoint file sorted by slide number', async () => {
    const slide = (text: string) =>
      `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
    const base64 = await zipBase64({
      'ppt/slides/slide10.xml': slide('Tenth slide'),
      'ppt/slides/slide2.xml': slide('Second slide'),
      'ppt/slides/slide1.xml': slide('First slide'),
    });
    const result = await extractOfficeText('deck.pptx', null, base64);
    expect(result.kind).toBe('pptx');
    expect(result.text).toBe(
      '--- Slide 1 ---\nFirst slide\n\n--- Slide 2 ---\nSecond slide\n\n--- Slide 10 ---\nTenth slide',
    );
  });

  it('reports unreadable and unsupported files with a readable message', async () => {
    await expect(extractOfficeText('broken.docx', null, 'AAAA')).rejects.toThrow(
      /Could not read broken\.docx/,
    );
    await expect(extractOfficeText('notes.txt', 'text/plain', 'AAAA')).rejects.toThrow(
      /Unsupported document type/,
    );
  });
});
