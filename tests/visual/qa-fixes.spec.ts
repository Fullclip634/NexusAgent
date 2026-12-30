import { test, expect } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

test.describe('QA follow-ups (0.21.5)', () => {
  test('"Set up in Settings" deep-links to the connection that is missing its key', async ({
    page,
  }) => {
    await installMockDesktop(page);
    // Registered after installMockDesktop's seed, so it mutates the mock state:
    // clear the DeepSeek connection's key and pin a thread to it.
    await page.addInitScript(() => {
      const settings = JSON.parse(localStorage.getItem('nexus-agent:settings_v1') || '{}');
      const conn = settings.providers?.['openai-compatible:deepseek'];
      if (conn) {
        conn.apiKey = '';
        conn.name = 'DeepSeek QA';
      }
      const now = Date.now();
      localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-qa',
          threads: [
            {
              id: 't-qa',
              title: 'QA deep link',
              providerId: 'openai-compatible:deepseek',
              model: 'deepseek-flash',
              openAiApiStyle: 'chat_completions',
              // A thread with history is not retargeted to a usable provider,
              // so the missing key stays visible as the composer banner.
              messages: [
                { id: 'u1', role: 'user', content: 'previous question', createdAt: now - 500 },
                { id: 'a1', role: 'assistant', content: 'previous answer', createdAt: now - 400 },
              ],
              workspacePath: null,
              createdAt: now - 1000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    // The composer banner names the actual connection, not the generic provider label.
    await expect(page.getByText('DeepSeek QA', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Set up in Settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    // The dialog opens on the DeepSeek QA connection, not the default landing tab.
    await expect(dialog.locator('nav button[aria-current="page"]')).toContainText('DeepSeek QA');
    await expect(dialog.locator('input[aria-label="API key"]')).toBeVisible();
  });

  test('slash menu lists all nine built-in commands, including /help, /test and /fix', async ({
    page,
  }) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.locator('#composer-input').fill('/');
    const listbox = page.getByRole('listbox', { name: 'Slash commands' });
    await expect(listbox).toBeVisible();
    for (const cmd of [
      '/compact',
      '/clear',
      '/plan',
      '/subagent',
      '/review',
      '/explain',
      '/test',
      '/fix',
      '/help',
    ]) {
      await expect(listbox.getByText(cmd, { exact: false }).first()).toBeVisible();
    }
    // 9 built-ins + the mock's deploy-staging skill.
    expect(await listbox.getByRole('option').count()).toBeGreaterThanOrEqual(9);
  });

  test('command palette includes Help and the folder command', async ({ page }) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Commands' });
    await expect(palette).toBeVisible();
    const input = palette.getByRole('combobox');
    await input.fill('help');
    await expect(
      palette.getByRole('option', { name: /Help & getting started/ }),
    ).toBeVisible();
    await input.fill('folder');
    await expect(
      palette.getByRole('option', { name: /Open project folder…/ }),
    ).toBeVisible();
    await input.fill('skills');
    await expect(
      palette.getByRole('option', { name: /Skills, subagents & permissions/ }),
    ).toBeVisible();
    await input.fill('mcp');
    await expect(palette.getByRole('option', { name: /MCP servers/ })).toBeVisible();
    await input.fill('detect');
    await expect(
      palette.getByRole('option', { name: /Detect local AI apps/ }),
    ).toBeVisible();
  });
  test('Settings → Diagnostics shows a copyable report without API keys; hydrate stamps the schema version', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    // The schema version label is written once the persisted state has been read/migrated.
    await expect
      .poll(async () => page.evaluate(() => localStorage.getItem('nexus-agent:schema_version')))
      .toBe('1');

    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await dialog.locator('#settings-tab-diagnostics').click();

    const report = dialog.locator('#diagnostics-report');
    await expect(report).toBeVisible();
    const text = await report.innerText();
    expect(text).toContain('NexusAgent diagnostics');
    expect(text).toContain('App version:');
    expect(text).toContain('DeepSeek');
    expect(text).toContain('key: present');
    expect(text).toContain('AI connections');
    expect(text).toContain('Local AI apps');
    expect(text).toContain('Recent errors');
    // API keys never appear in the report.
    expect(text).not.toContain('sk-visual-mock');
    expect(text).not.toContain('sk-ant-visual-mock');

    const copy = dialog.locator('#diagnostics-copy-btn');
    await expect(copy).toBeVisible();
    await copy.click();
    await expect(dialog.getByText('Copied to clipboard.').first()).toBeVisible();
  });
});
