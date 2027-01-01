import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { installMockDesktop, MOCK_CLI_STATUSES } from './mockTauri';

/**
 * Visual check that the Cursor CLI and Grok Build CLI show up wherever the
 * other local AI apps do (Settings → Local AI apps, Diagnostics, the model
 * switcher). With `UPDATE_README_SCREENSHOTS=1` the same steps also refresh the
 * matching screenshots embedded in README.md:
 *
 *   UPDATE_README_SCREENSHOTS=1 npx playwright test tests/visual/readme-capture.spec.ts
 */

const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/screenshots',
);
const updateReadmeScreenshots = process.env.UPDATE_README_SCREENSHOTS === '1';

async function save(page: Page, testInfo: TestInfo, name: string) {
  if (!updateReadmeScreenshots) return;
  await mkdir(OUT, { recursive: true });
  await page.waitForTimeout(350);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, animations: 'disabled' });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

/** Signed-in fixture for Cursor CLI and Grok Build CLI, shaped like a real detect result. */
function cliStatus(overrides: Record<string, unknown>) {
  return {
    provider: 'cursor',
    binaryName: 'cursor-agent',
    resolvedPath: '/usr/local/bin/cursor-agent',
    installed: true,
    version: '2026.12.10',
    loginCommand: 'cursor-agent login',
    authHint: '',
    auth: 'signed_in',
    authDetail: 'Signed in as dev@example.com',
    authMethod: 'Cursor account',
    loginExpiresAt: null,
    models: [],
    modelsError: null,
    capabilities: {
      modelFlag: '--model',
      effortFlag: null,
      effortValues: [],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
    checkedAt: Date.now(),
    ...overrides,
  };
}

const CONNECTED_WITH_CURSOR_GROK = [
  ...MOCK_CLI_STATUSES.filter((item) => item.provider !== 'cursor' && item.provider !== 'grok'),
  cliStatus({
    provider: 'cursor',
    binaryName: 'cursor-agent',
    models: [
      { id: 'auto', label: 'Auto', effortLevels: [], defaultEffort: null },
      { id: 'gpt-5.3-codex-low', label: 'Codex 5.3 Low', effortLevels: [], defaultEffort: null },
    ],
  }),
  cliStatus({
    provider: 'grok',
    binaryName: 'grok',
    resolvedPath: '/usr/local/bin/grok',
    version: '1.0.112',
    loginCommand: 'grok login',
    authDetail: 'Credentials found at ~/.grok/auth.json',
    authMethod: 'Grok Build credentials',
    capabilities: {
      modelFlag: '-m',
      effortFlag: '--reasoning-effort',
      effortValues: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
    models: [
      { id: 'grok-4.7', label: 'Default', effortLevels: [], defaultEffort: null },
      { id: 'grok-build', label: null, effortLevels: [], defaultEffort: null },
    ],
  }),
];

test.describe('Cursor CLI and Grok Build CLI appear like the other local AI apps', () => {
  test('Settings → Local AI apps lists both with their install commands, and Diagnostics names them', async ({
    page,
  }, testInfo) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: /Local AI apps/ }).click();
    const cursorCard = dialog.getByText('Cursor CLI').first();
    await cursorCard.scrollIntoViewIfNeeded();
    await expect(cursorCard).toBeVisible();
    await expect(dialog.getByText('Grok Build CLI').first()).toBeVisible();
    await expect(
      dialog.getByText('curl https://cursor.com/install -fsS | bash').first(),
    ).toBeVisible();
    await expect(
      dialog.getByText('curl -fsSL https://x.ai/cli/unified/install.sh | bash').first(),
    ).toBeVisible();
    await save(page, testInfo, 'local-apps-dark');

    // Diagnostics lists every local AI app, including the two new ones.
    await dialog.locator('#settings-tab-diagnostics').click();
    const report = dialog.locator('#diagnostics-report');
    await expect(report).toContainText('Cursor CLI');
    await expect(report).toContainText('Grok Build CLI');
    await report.scrollIntoViewIfNeeded();
    await expect(report).toBeVisible();
    await save(page, testInfo, 'diagnostics-dark');
  });

  test('the model switcher lists Cursor CLI and Grok Build CLI among connected local AI apps', async ({
    page,
  }, testInfo) => {
    await installMockDesktop(page, { cliStatuses: CONNECTED_WITH_CURSOR_GROK });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.locator('#model-switcher-btn').click();
    const menu = page.locator('#model-switcher-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByText('Cursor CLI').first()).toBeVisible();
    await expect(menu.getByText('Grok Build CLI').first()).toBeVisible();
    await save(page, testInfo, 'model-switcher-dark');
  });
});
