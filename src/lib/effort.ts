/**
 * Display ordering/labels for reasoning-effort levels. The raw values stay
 * unchanged for API requests/catalog matching; only pickers sort and prettify.
 */
const EFFORT_RANK: Record<string, number> = {
  off: 0,
  none: 1,
  minimal: 2,
  low: 3,
  medium: 4,
  high: 5,
  xhigh: 6,
  max: 7,
};

const EFFORT_LABELS: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  off: 'Off',
};

export function sortEffortLevels(levels: string[]): string[] {
  return levels
    .map((level, index) => ({ level, index }))
    .sort((a, b) => {
      const ra = EFFORT_RANK[a.level.trim().toLowerCase()] ?? 100;
      const rb = EFFORT_RANK[b.level.trim().toLowerCase()] ?? 100;
      return ra - rb || a.index - b.index;
    })
    .map((entry) => entry.level);
}

export function effortLevelLabel(level: string): string {
  const trimmed = level.trim();
  const known = EFFORT_LABELS[trimmed.toLowerCase()];
  if (known) return known;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}
