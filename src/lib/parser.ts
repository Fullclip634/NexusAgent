import type { ArtifactType } from '../types';

export type ParsedSegment =
  | {
      type: 'markdown';
      content: string;
    }
  | {
      type: 'thinking';
      content: string;
      isOpen: boolean;
    }
  | {
      type: 'file_edit';
      id: string;
      path: string;
      content: string;
      isOpen: boolean;
    }
  | {
      type: 'artifact';
      id: string;
      title: string;
      artifactType: ArtifactType;
      content: string;
      isOpen: boolean;
    };

function extractAttribute(attrs: string, name: string): string | undefined {
  const regex = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = regex.exec(attrs);
  return match?.[1] ?? match?.[2];
}

function normalizeArtifactType(raw?: string): ArtifactType {
  const lowered = (raw ?? '').toLowerCase().trim();
  if (lowered === 'svg' || lowered === 'image/svg+xml') return 'svg';
  if (lowered === 'markdown' || lowered === 'md') return 'markdown';
  return 'html';
}

function stripLeadingNewline(text: string): string {
  return text.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
}

const OPEN_TAG_REGEX = /<(file_edit|artifact|thinking|think)\b([^>]*)>/i;

/**
 * Incrementally parses assistant message content into structured UI segments:
 * markdown text, collapsible thinking blocks, interactive <file_edit> diff cards,
 * and <artifact> live-preview items. Gracefully handles unclosed tags while streaming.
 */
export function parseAssistantContent(
  raw: string,
  messageId: string,
): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  let cursor = 0;
  let editIndex = 0;
  let artifactIndex = 0;

  while (cursor < raw.length) {
    const slice = raw.slice(cursor);
    const match = OPEN_TAG_REGEX.exec(slice);

    if (!match) {
      if (slice.trim().length > 0) {
        segments.push({ type: 'markdown', content: slice });
      }
      break;
    }

    const matchStart = cursor + match.index;
    if (matchStart > cursor) {
      const before = raw.slice(cursor, matchStart);
      if (before.trim().length > 0) {
        segments.push({ type: 'markdown', content: before });
      }
    }

    const tagName = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    const innerStart = matchStart + match[0].length;
    const closeRegex = new RegExp(`</${tagName}\\s*>`, 'i');
    const closeMatch = closeRegex.exec(raw.slice(innerStart));

    const isOpen = !closeMatch;
    const innerEnd = closeMatch ? innerStart + closeMatch.index : raw.length;
    const body = stripLeadingNewline(raw.slice(innerStart, innerEnd));

    if (tagName === 'thinking' || tagName === 'think') {
      segments.push({
        type: 'thinking',
        content: body,
        isOpen,
      });
    } else if (tagName === 'file_edit') {
      const filePath =
        extractAttribute(attrs, 'path') || `untitled-${editIndex + 1}.txt`;
      const id = `${messageId}-edit-${editIndex++}`;
      segments.push({
        type: 'file_edit',
        id,
        path: filePath.trim(),
        content: body,
        isOpen,
      });
    } else if (tagName === 'artifact') {
      const title =
        extractAttribute(attrs, 'title') || `Artifact ${artifactIndex + 1}`;
      const artifactType = normalizeArtifactType(extractAttribute(attrs, 'type'));
      const id = `${messageId}-artifact-${artifactIndex++}`;
      segments.push({
        type: 'artifact',
        id,
        title: title.trim(),
        artifactType,
        content: body,
        isOpen,
      });
    }

    cursor = closeMatch ? innerEnd + closeMatch[0].length : raw.length;
  }

  return segments;
}

export function extractFileEdits(
  raw: string,
  messageId: string,
): Array<{ id: string; path: string; content: string }> {
  return parseAssistantContent(raw, messageId)
    .filter(
      (seg): seg is Extract<ParsedSegment, { type: 'file_edit' }> =>
        seg.type === 'file_edit',
    )
    .map((seg) => ({
      id: seg.id,
      path: seg.path,
      content: seg.content,
    }));
}

export function extractArtifacts(
  raw: string,
  messageId: string,
): Array<{
  id: string;
  title: string;
  type: ArtifactType;
  content: string;
}> {
  return parseAssistantContent(raw, messageId)
    .filter(
      (seg): seg is Extract<ParsedSegment, { type: 'artifact' }> =>
        seg.type === 'artifact',
    )
    .map((seg) => ({
      id: seg.id,
      title: seg.title,
      type: seg.artifactType,
      content: seg.content,
    }));
}
