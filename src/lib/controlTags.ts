/**
 * Provider control tags that sometimes leak into streamed assistant text
 * (for example `<system_warning>…</system_warning>` or a stray `</response>`).
 * They are protocol noise, not part of the reply, so they are removed before
 * rendering and before the message is persisted to history.
 */
const CONTROL_TAG_PATTERNS: Array<[RegExp, string]> = [
  [/<system_warning>[\s\S]*?<\/system_warning>/gi, ''],
  [/<system_warning>[\s\S]*$/gi, ''],
  [/<\/?system_warning[^>]*>/gi, ''],
  [/<system[_-]reminder>[\s\S]*?<\/system[_-]reminder>/gi, ''],
  [/<\/?response[^>]*>/gi, ''],
  [/<\/?system[_-](?:prompt|instruction)[^>]*>/gi, ''],
];

export function stripControlTags(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [pattern, replacement] of CONTROL_TAG_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  if (out === text) return text;
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
}

/** True when the text contains a known provider control tag. */
export function hasControlTags(text: string): boolean {
  return CONTROL_TAG_PATTERNS.some(([pattern]) => {
    pattern.lastIndex = 0;
    const found = pattern.test(text);
    pattern.lastIndex = 0;
    return found;
  });
}
