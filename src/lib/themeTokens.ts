/**
 * CSS custom properties read from JS (xterm, Monaco, etc.). Defaults live
 * here only so the values can be read before styles resolve (SSR/tests);
 * components never carry their own colour literals.
 */
export const THEME_TOKEN_DEFAULTS = {
  '--bg-canvas': '#13151b',
  '--bg-code': '#0f1116',
  '--text-primary': '#e8eaf0',
  '--accent': '#e2683f',
  '--accent-soft': 'rgba(226, 104, 63, 0.3)',
  '--danger': '#e07b7b',
  '--success': '#55b183',
} as const;

export type ThemeToken = keyof typeof THEME_TOKEN_DEFAULTS;

export function readThemeToken(name: ThemeToken): string {
  if (typeof window === 'undefined') return THEME_TOKEN_DEFAULTS[name];
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || THEME_TOKEN_DEFAULTS[name];
}
