const AGENT_METADATA_PREFIX = '[Agent] Native tool mode:';

/**
 * Builds a readable, non-mid-word preview for the collapsed thinking block.
 * Skips the internal agent metadata line so the actual reasoning is shown,
 * and only appends an ellipsis when the text genuinely exceeds the budget.
 */
export function thinkingPreview(content: string, maxChars = 180): string {
  const text = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith(AGENT_METADATA_PREFIX))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text || text.length <= maxChars) return text;

  const slice = text.slice(0, maxChars);
  const sentenceBoundary = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('! '),
    slice.lastIndexOf('? '),
  );
  const wordBoundary = slice.lastIndexOf(' ');
  const cut =
    sentenceBoundary >= maxChars * 0.5
      ? sentenceBoundary + 1
      : wordBoundary > 0
        ? wordBoundary
        : maxChars;

  return `${text.slice(0, cut).trimEnd()}…`;
}
