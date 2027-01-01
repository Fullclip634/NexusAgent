import { expect, test } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

/**
 * Sending must never fail silently: when the active thread has no usable model
 * (nothing chosen, a connection without its key, or a CLI that is not ready),
 * Enter and the Send button explain what is missing and open the control that
 * fixes it, keeping the typed text.
 */
test.describe('blocked send explains itself', () => {
  test('first run (no model chosen): Enter opens the model picker and keeps the draft', async ({
    page,
  }) => {
    await page.goto('/');
    const input = page.locator('#composer-input');
    await expect(input).toBeVisible();
    await expect(page.locator('#model-switcher-btn')).toContainText('Choose a model');

    await input.fill('hello there');
    const send = page.locator('#send-message-btn');
    // The button stays clickable so a mouse click can explain too; it is styled
    // as an idle control rather than the primary send action.
    await expect(send).toBeEnabled();
    await input.press('Enter');

    await expect(page.getByText('Choose a model before sending a message.').first()).toBeVisible();
    await expect(page.locator('#model-switcher-menu')).toBeVisible();
    await expect(input).toHaveValue('hello there');

    await page.keyboard.press('Escape');
    await expect(page.locator('#model-switcher-menu')).toHaveCount(0);
    await send.click();
    await expect(page.getByText('Choose a model before sending a message.').first()).toBeVisible();
    await expect(page.locator('#model-switcher-menu')).toBeVisible();
    await expect(input).toHaveValue('hello there');
  });

  test('a chosen connection without its API key explains and opens Settings', async ({ page }) => {
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem(
          'nexus-agent:settings_v1',
          JSON.stringify({
            theme: 'dark',
            promptMode: 'agentic',
            permissionMode: 'ask',
            providers: {
              'openai-compatible:deepseek': {
                apiKey: '',
                baseUrl: 'https://api.deepseek.com/v1',
                customModel: 'deepseek-chat',
                name: 'DeepSeek',
                preset: 'deepseek',
                models: ['deepseek-chat'],
              },
            },
            cliProviders: {},
            mcpServers: [],
          }),
        );
        window.localStorage.setItem(
          'nexus-agent:threads_v1',
          JSON.stringify({
            activeThreadId: 't-nokey',
            threads: [
              {
                id: 't-nokey',
                title: 'No key thread',
                providerId: 'openai-compatible:deepseek',
                model: 'deepseek-chat',
                messages: [{ id: 'm1', role: 'user', content: 'earlier message', createdAt: 1 }],
                workspacePath: null,
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }),
        );
      } catch {
        /* ignore */
      }
    });
    await page.goto('/');
    const input = page.locator('#composer-input');
    await expect(input).toBeVisible();
    await input.fill('hello missing key');
    await input.press('Enter');

    await expect(
      page.getByText('DeepSeek isn’t connected yet — add its API key in Settings to send messages.'),
    ).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(input).toHaveValue('hello missing key');
  });

  test('Antigravity without a chosen reasoning effort explains and focuses the effort picker', async ({
    page,
  }) => {
    await installMockDesktop(page);
    await page.goto('/');
    const input = page.locator('#composer-input');
    await expect(input).toBeVisible();
    await input.fill('Summarize the latest release notes.');
    const send = page.locator('#send-message-btn');
    await expect(send).toBeDisabled();
    await input.press('Enter');
    await expect(
      page.getByText('Choose a reasoning effort for this model before sending.'),
    ).toBeVisible();
    const effort = page.getByLabel('Reasoning effort (required)');
    await expect(effort).toHaveValue('');
    await expect(effort).toBeFocused();
    await expect(input).toHaveValue('Summarize the latest release notes.');
  });
});
