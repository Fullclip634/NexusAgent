import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await mkdir(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, animations: 'disabled' });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test.describe('NexusAgent visual states (mocked desktop bridge)', () => {
  test.beforeEach(async ({ page }) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
  });

  test('Antigravity model requires an explicit effort before sending', async ({ page }, testInfo) => {
    await expect(
      page.getByRole('heading', { name: 'Visual test thread', level: 1 }),
    ).toBeVisible();
    const effort = page.getByLabel('Reasoning effort (required)');
    await expect(effort).toBeVisible();
    await expect(effort).toHaveValue('');
    await expect(effort.locator('option[value=""]')).toHaveText('Choose effort…');
    await expect(effort).toHaveAttribute('aria-required', 'true');

    await page.locator('#composer-input').fill('Summarize the latest release notes.');
    const send = page.locator('#send-message-btn');
    await expect(send).toBeDisabled();
    await capture(page, testInfo, '01-antigravity-effort-required');

    await effort.selectOption('high');
    await expect(effort).toHaveValue('high');
    await expect(send).toBeEnabled();
    await capture(page, testInfo, '02-antigravity-effort-selected');
  });

  test('model picker shows CLI effort tiers and DeepSeek catalog display names', async ({
    page,
  }, testInfo) => {
    await page.locator('#model-switcher-btn').click();
    const menu = page.locator('#model-switcher-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByText('Gemini 4 Neon', { exact: true })).toBeVisible();
    await expect(menu.getByText('4 efforts')).toBeVisible();
    await expect(menu.getByText('Orchestrator (Neon)', { exact: true })).toBeVisible();
    await capture(page, testInfo, '03-model-picker-cli');

    // API provider group: click the DeepSeek header to expand its models.
    await menu.getByRole('button', { name: /DeepSeek/ }).first().click();
    await expect(menu.getByText('DeepSeek-V4.1-Flash', { exact: true })).toBeVisible();
    await expect(menu.getByText('DeepSeek-V4-Pro', { exact: true })).toBeVisible();
    await expect(menu.getByText('3 efforts').first()).toBeVisible();
    await capture(page, testInfo, '04-model-picker-deepseek');
  });

  test('settings shows sign out / switch account for connected CLIs and sign in when signed out', async ({
    page,
  }, testInfo) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /Local AI apps/ }).click();
    await expect(dialog.getByText('Connected').first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign out' }).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Switch account' }).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
    expect(await dialog.getByRole('button', { name: 'Sign out' }).count()).toBeGreaterThanOrEqual(3);
    await capture(page, testInfo, '05-settings-local-clis');
  });

  test('Claude connection exposes the provider-native web search toggle', async ({
    page,
  }, testInfo) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: /^Claude/ }).first().click();
    await dialog.locator('summary', { hasText: 'Advanced settings' }).click();
    const toggle = dialog.getByRole('checkbox', { name: 'Use provider-native web search' });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
    await capture(page, testInfo, '06-claude-native-web-search');
  });
});
