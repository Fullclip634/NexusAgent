import { expect, test, type Page } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

/**
 * The v0.22.4 audit could not verify light-mode parity for the diff viewer and
 * the terminal. This spec opens both in the light theme and fails on any
 * visible text whose contrast against its nearest opaque background is below
 * 3:1 — the point where text stops being readable.
 */

async function lowContrastText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const parse = (value: string): [number, number, number, number] | null => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match) return null;
      const parts = match[1].split(',').map((part) => Number(part.trim()));
      if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    };
    const channel = (value: number) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: [number, number, number, number]) =>
      0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const contrast = (
      a: [number, number, number, number],
      b: [number, number, number, number],
    ) => {
      const la = luminance(a);
      const lb = luminance(b);
      const light = Math.max(la, lb);
      const dark = Math.min(la, lb);
      return (light + 0.05) / (dark + 0.05);
    };
    const rendered = (el: Element) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      let cur: Element | null = el;
      while (cur && cur !== document.documentElement) {
        const style = getComputedStyle(cur);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity) === 0
        ) {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    };
    const backgroundOf = (el: Element): [number, number, number, number] => {
      let cur: Element | null = el;
      while (cur) {
        const parsed = parse(getComputedStyle(cur).backgroundColor);
        if (parsed && parsed[3] > 0.95) return parsed;
        cur = cur.parentElement;
      }
      // Fall back to the page background rather than assuming white.
      const page = parse(getComputedStyle(document.documentElement).backgroundColor);
      return page && page[3] > 0 ? page : [255, 255, 255, 1];
    };

    const problems: string[] = [];
    const seen = new Set<string>();
    for (const el of document.querySelectorAll('body *')) {
      if (!rendered(el)) continue;
      const hasOwnText = Array.from(el.childNodes).some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 0,
      );
      if (!hasOwnText) continue;
      const style = getComputedStyle(el);
      const fg = parse(style.color);
      if (!fg) continue;
      const ratio = contrast(fg, backgroundOf(el));
      if (ratio >= 3) continue;
      const label = `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(' ')[0]}` : ''}`;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const entry = `${label}: "${text}" (${ratio.toFixed(2)}:1)`;
      if (!seen.has(entry)) {
        seen.add(entry);
        problems.push(entry);
      }
    }
    return problems;
  });
}

test.describe('light theme parity', () => {
  test('the diff viewer and the terminal stay readable in light mode', async ({ page }) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      try {
        const raw = window.localStorage.getItem('nexus-agent:settings_v1');
        if (raw) {
          const settings = JSON.parse(raw) as Record<string, unknown>;
          settings.theme = 'light';
          window.localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
        }
        window.localStorage.setItem(
          'nexus-agent:workspace_v1',
          JSON.stringify('/home/user/projects/my-app'),
        );
      } catch {
        // localStorage unavailable on about:blank; the app origin seeds again.
      }
    });

    await page.goto('/');
    await expect(page.locator('html')).toHaveClass(/light/);
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    // Diff viewer: open a changed file from the Git tab.
    await page.locator('#toggle-drawer-btn').click();
    await page.locator('#drawer-tab-git').click();
    await expect(page.getByText('src/server.ts').first()).toBeVisible();
    await page.getByTitle('View diff for src/server.ts').click();
    await page.waitForTimeout(400);
    // The diff really is on screen before the contrast scan runs.
    await expect(page.locator('#drawer-tab-inspector')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('/health').first()).toBeVisible();
    expect(await lowContrastText(page), 'light: diff viewer').toEqual([]);

    // Terminal panel.
    await page.locator('#toggle-terminal-btn').click();
    await expect(page.locator('#terminal-panel')).toBeVisible();
    await page.waitForTimeout(600);
    expect(await lowContrastText(page), 'light: terminal').toEqual([]);
  });
});
