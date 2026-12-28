/** "1 file" / "2 files" — avoids the "1 file(s)" shorthand in user-facing text. */
export function pluralize(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
