/** "low" → "Low" — for select options that sit next to capitalized labels like "Default". */
export function capitalizeLabel(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return trimmed[0].toUpperCase() + trimmed.slice(1);
}
