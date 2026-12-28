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
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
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

const OPEN_TAG_REGEX = /^<(file_edit|artifact|thinking|think)\b([^>]*)>/i;
/** Some reasoning models (e.g. Nemotron) leak `<|thinking|>…</|thinking|>` into the reply text. */
const PIPE_THINKING_OPEN = '<|thinking|>';

interface FoundTag {
  index: number;
  tagName: string;
  attrs: string;
  length: number;
  /** True for `<|thinking|>` tags, whose inner text is space-delimited. */
  pipe?: boolean;
}

function findNextTagOutsideCode(
  raw: string,
  start: number,
): FoundTag | null {
  let i = start;
  let atLineStart = start === 0 || raw[start - 1] === '\n';
  let activeFence: { char: string; len: number } | null = null;

  while (i < raw.length) {
    const ch = raw[i];

    // Track fenced code blocks (``` or ~~~) at the start of a line (up to 3 leading spaces).
    if (atLineStart) {
      let ws = i;
      while (ws < raw.length && ws - i < 3 && raw[ws] === ' ') ws++;
      const fenceChar = raw[ws];
      if (fenceChar === '`' || fenceChar === '~') {
        let end = ws;
        while (end < raw.length && raw[end] === fenceChar) end++;
        const len = end - ws;
        if (len >= 3) {
          if (!activeFence) {
            activeFence = { char: fenceChar, len };
          } else if (fenceChar === activeFence.char && len >= activeFence.len) {
            let tail = end;
            while (tail < raw.length && raw[tail] === ' ') tail++;
            if (tail >= raw.length || raw[tail] === '\n' || raw[tail] === '\r') {
              activeFence = null;
            }
          }
          const nl = raw.indexOf('\n', end);
          if (nl === -1) return null;
          i = nl + 1;
          atLineStart = true;
          continue;
        }
      }
    }

    if (activeFence) {
      const nl = raw.indexOf('\n', i);
      if (nl === -1) return null;
      i = nl + 1;
      atLineStart = true;
      continue;
    }

    // Skip inline code spans delimited by N backticks.
    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < raw.length && raw[tickEnd] === '`') tickEnd++;
      const tickCount = tickEnd - i;
      const closeNeedle = '`'.repeat(tickCount);
      let search = tickEnd;
      let closed = false;
      while (search < raw.length) {
        const idx = raw.indexOf(closeNeedle, search);
        if (idx === -1) break;
        const beforeOk = raw[idx - 1] !== '`';
        const afterOk = raw[idx + tickCount] !== '`';
        if (beforeOk && afterOk) {
          i = idx + tickCount;
          atLineStart = false;
          closed = true;
          break;
        }
        search = idx + tickCount;
      }
      if (!closed) {
        i = tickEnd;
        atLineStart = false;
      }
      continue;
    }

    if (ch === '<') {
      if (raw.startsWith(PIPE_THINKING_OPEN, i)) {
        return {
          index: i,
          tagName: 'thinking',
          attrs: '',
          length: PIPE_THINKING_OPEN.length,
          pipe: true,
        };
      }
      const match = OPEN_TAG_REGEX.exec(raw.slice(i));
      if (match) {
        return {
          index: i,
          tagName: match[1].toLowerCase(),
          attrs: match[2] ?? '',
          length: match[0].length,
        };
      }
    }

    atLineStart = ch === '\n';
    i++;
  }

  return null;
}

/**
 * Incrementally parses assistant message content into structured UI segments:
 * markdown text, collapsible thinking blocks, interactive <file_edit> diff cards,
 * and <artifact> live-preview items. Gracefully handles unclosed tags while streaming
 * and ignores tags that appear inside Markdown fenced or inline code blocks.
 */
function findClosingTag(
  raw: string,
  tagName: string,
  innerStart: number,
): { index: number; length: number } | null {
  const closeRe =
    tagName === 'thinking'
      ? /<\/thinking\s*>|<\/\|thinking\|>/gi
      : new RegExp(`</${tagName}\\s*>`, 'gi');
  let activeFence: { char: string; len: number } | null = null;
  let i = innerStart;
  let atLineStart = innerStart === 0 || raw[innerStart - 1] === '\n';
  let firstOutsideFence: { index: number; length: number } | null = null;

  while (i < raw.length) {
    const ch = raw[i];
    if (atLineStart) {
      let ws = i;
      while (ws < raw.length && ws - i < 3 && raw[ws] === ' ') ws++;
      const fc = raw[ws];
      if (fc === '`' || fc === '~') {
        let end = ws;
        while (end < raw.length && raw[end] === fc) end++;
        const len = end - ws;
        if (len >= 3) {
          if (!activeFence) activeFence = { char: fc, len };
          else if (fc === activeFence.char && len >= activeFence.len) {
            let tail = end;
            while (tail < raw.length && raw[tail] === ' ') tail++;
            if (tail >= raw.length || raw[tail] === '\n' || raw[tail] === '\r') activeFence = null;
          }
          const nl = raw.indexOf('\n', end);
          if (nl === -1) break;
          i = nl + 1;
          atLineStart = true;
          continue;
        }
      }
    }
    if (activeFence) {
      const nl = raw.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      atLineStart = true;
      continue;
    }
    if (ch === '<') {
      closeRe.lastIndex = i;
      const m = closeRe.exec(raw);
      if (m && m.index === i) {
        const candidate = { index: i, length: m[0].length };
        if (atLineStart) return candidate;
        // Prefer a closing tag on its own line over inline `"</file_edit>"` strings in code.
        if (!firstOutsideFence) firstOutsideFence = candidate;
      }
    }
    atLineStart = ch === '\n';
    i++;
  }
  return firstOutsideFence;
}

export function parseAssistantContent(
  raw: string,
  messageId: string,
  isStreaming = true,
): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  let cursor = 0;
  let editIndex = 0;
  let artifactIndex = 0;

  while (cursor < raw.length) {
    const found = findNextTagOutsideCode(raw, cursor);

    if (!found) {
      const slice = raw.slice(cursor);
      if (slice.trim().length > 0) {
        segments.push({ type: 'markdown', content: slice });
      }
      break;
    }

    const { index: matchStart, tagName, attrs, length, pipe } = found;
    if (matchStart > cursor) {
      const before = raw.slice(cursor, matchStart);
      if (before.trim().length > 0) {
        segments.push({ type: 'markdown', content: before });
      }
    }

    const innerStart = matchStart + length;
    const closeInfo = findClosingTag(raw, tagName, innerStart);

    if (!closeInfo && !isStreaming) {
      const rest = raw.slice(matchStart);
      if (rest.trim().length > 0) {
        segments.push({ type: 'markdown', content: rest });
      }
      break;
    }

    const isOpen = !closeInfo;
    const innerEnd = closeInfo ? closeInfo.index : raw.length;
    const body = pipe
      ? raw.slice(innerStart, innerEnd).trim()
      : stripLeadingNewline(raw.slice(innerStart, innerEnd));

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

    cursor = closeInfo ? innerEnd + closeInfo.length : raw.length;
  }

  return segments;
}

/**
 * Extracts closed `<file_edit>` blocks by default (`isStreaming = false`) so
 * batch Accept/Reject never writes unclosed blocks that finished-message UI
 * renders as plain Markdown.
 */
export function extractFileEdits(
  raw: string,
  messageId = 'message',
  isStreaming = false,
): Array<{ id: string; path: string; content: string }> {
  return parseAssistantContent(raw, messageId, isStreaming)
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
  messageId = 'message',
  isStreaming = false,
): Array<{
  id: string;
  title: string;
  type: ArtifactType;
  content: string;
}> {
  return parseAssistantContent(raw, messageId, isStreaming)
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
