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

  test('slash menu lists all ten built-in commands, including /goal, /help, /test and /fix', async ({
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
      '/goal',
      '/subagent',
      '/review',
      '/explain',
      '/test',
      '/fix',
      '/help',
    ]) {
      await expect(listbox.getByText(cmd, { exact: false }).first()).toBeVisible();
    }
    // 10 built-ins + the mock's deploy-staging skill.
    expect(await listbox.getByRole('option').count()).toBeGreaterThanOrEqual(10);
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
    await input.fill('export');
    await expect(
      palette.getByRole('option', { name: /Export conversation to Markdown file/ }),
    ).toBeVisible();
    await input.fill('automation');
    await expect(
      palette.getByRole('option', { name: /Remote control & scheduled tasks/ }),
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
  test('Ctrl+N starts a new thread', async ({ page }) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-ctrl-n',
          threads: [
            {
              id: 't-ctrl-n',
              title: 'Thread with history',
              providerId: 'openai-compatible:deepseek',
              model: 'deepseek-flash',
              openAiApiStyle: 'chat_completions',
              // A thread with history is not reused by New thread.
              messages: [
                { id: 'u1', role: 'user', content: 'hello', createdAt: now - 2000 },
                {
                  id: 'a1',
                  role: 'assistant',
                  content: 'hi there',
                  model: 'deepseek-flash',
                  createdAt: now - 1000,
                },
              ],
              workspacePath: null,
              createdAt: now - 3000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Threads (1)' })).toBeVisible();
    await page.keyboard.press('Control+n');
    await expect(page.getByRole('tab', { name: 'Threads (2)' })).toBeVisible();
  });

  test('command palette copies the open thread as Markdown', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-export',
          threads: [
            {
              id: 't-export',
              title: 'QA export thread',
              providerId: 'openai-compatible:deepseek',
              model: 'deepseek-flash',
              openAiApiStyle: 'chat_completions',
              messages: [
                { id: 'u1', role: 'user', content: 'Why does login fail?', createdAt: now - 2000 },
                {
                  id: 'a1',
                  role: 'assistant',
                  content: 'Because the token expires.',
                  model: 'deepseek-flash',
                  createdAt: now - 1000,
                },
              ],
              workspacePath: null,
              createdAt: now - 3000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Commands' });
    await expect(palette).toBeVisible();
    await palette.getByRole('combobox').fill('markdown');
    const option = palette.getByRole('option', { name: /Copy conversation as Markdown/ });
    await expect(option).toBeVisible();
    await option.click();
    await expect(page.getByText('Conversation copied as Markdown.').first()).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain('# QA export thread');
    expect(clip).toContain('## User');
    expect(clip).toContain('Why does login fail?');
    expect(clip).toContain('## Assistant (deepseek-flash)');
    expect(clip).toContain('Because the token expires.');
    expect(clip).not.toContain('sk-visual-mock');
  });

  test('legacy unversioned data is backed up before the schema upgrade', async ({ page }) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      // Simulate an install from before schema versioning existed.
      localStorage.removeItem('nexus-agent:schema_version');
      localStorage.removeItem('nexus-agent:backup_pre_migration');
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-legacy',
          threads: [
            {
              id: 't-legacy',
              title: 'Legacy chat',
              providerId: 'openai-compatible:deepseek',
              model: 'deepseek-flash',
              openAiApiStyle: 'chat_completions',
              messages: [
                { id: 'u1', role: 'user', content: 'old question', createdAt: now - 2000 },
                { id: 'a1', role: 'assistant', content: 'old answer', createdAt: now - 1000 },
              ],
              workspacePath: null,
              createdAt: now - 3000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect
      .poll(async () => page.evaluate(() => localStorage.getItem('nexus-agent:schema_version')))
      .toBe('1');
    const backup = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('nexus-agent:backup_pre_migration') || 'null'),
    );
    expect(backup).not.toBeNull();
    expect(backup.schemaVersion).toBe(0);
    expect(typeof backup.createdAt).toBe('number');
    expect(backup.appVersion).toBeTruthy();
    expect(backup.threads.threads[0].title).toBe('Legacy chat');
    expect(backup.threads.threads[0].messages).toHaveLength(2);
    // Keys never enter the backup snapshot.
    const serialized = JSON.stringify(backup);
    expect(serialized).not.toContain('sk-visual-mock');
    expect(serialized).not.toContain('sk-ant-visual-mock');
    // The legacy chat is still there after the upgrade.
    await expect(page.getByText('Legacy chat').first()).toBeVisible();
  });

  test('Settings → Automation schedules a task (persisted) and starts remote control with a QR code', async ({
    page,
  }) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    const openAutomation = async () => {
      await page.getByRole('button', { name: 'Settings' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      await expect(dialog).toBeVisible();
      await dialog.locator('#settings-tab-automation').click();
      return dialog;
    };

    let dialog = await openAutomation();
    const section = dialog.locator('[data-testid="automation-section"]');
    await expect(section).toBeVisible();

    await section.getByLabel('Scheduled task name').fill('Morning summary');
    await section.getByLabel('Scheduled task prompt').fill('Summarize the workspace changes.');
    await section.getByRole('button', { name: 'Add scheduled task' }).click();
    const row = section.locator('[data-testid="scheduled-task-row"]');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Morning summary');
    await expect(row).toContainText('Every 1 hour');
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const raw = localStorage.getItem('nexus-agent:scheduled_tasks_v1');
          const list = raw ? JSON.parse(raw) : [];
          return Array.isArray(list) && list.length === 1 ? list[0].prompt : '';
        }),
      )
      .toBe('Summarize the workspace changes.');

    // Survives a reload (persisted with the rest of the local state).
    await page.reload();
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    dialog = await openAutomation();
    const rowAfter = dialog.locator('[data-testid="scheduled-task-row"]');
    await expect(rowAfter).toHaveCount(1);
    await expect(rowAfter).toContainText('Morning summary');

    // Pause, then delete.
    const toggle = rowAfter.getByRole('switch');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(rowAfter).toContainText('paused');
    await rowAfter.getByRole('button', { name: 'Delete Morning summary' }).click();
    await expect(dialog.locator('[data-testid="scheduled-task-row"]')).toHaveCount(0);

    // Primary buttons must remain legible (not white text on near-white surface).
    const startBtn = dialog.getByRole('button', { name: 'Start remote control' });
    const btnColors = await startBtn.evaluate((el) => {
      const style = getComputedStyle(el);
      return { color: style.color, bg: style.backgroundColor };
    });
    expect(btnColors.color).not.toBe(btnColors.bg);

    // Remote control: start shows QR + HTTPS tokenized LAN link + fingerprint.
    await startBtn.click();
    const active = dialog.locator('[data-testid="remote-control-active"]');
    await expect(active).toBeVisible();
    const qr = active.locator('[data-testid="remote-qr"]');
    await expect(qr).toBeVisible();
    await expect(qr).toHaveAttribute('src', /^data:image\/svg\+xml/);
    await expect
      .poll(async () => qr.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
      .toBe(true);
    const initialLink = await active.locator('[data-testid="remote-link"]').innerText();
    expect(initialLink).toContain('https://192.168.1.10:8765/?token=');
    await expect(active.locator('[data-testid="remote-fingerprint"]')).toContainText('AA:BB:CC');
    await expect(active).toContainText('Encrypted (HTTPS)');
    await expect(active).toContainText('Anyone with');
    await expect(active).toContainText('change the model or permissions');
    await expect(active).toContainText('approve tool actions');

    // Closing and reopening Settings preserves the QR code, link, and fingerprint.
    await dialog.getByRole('button', { name: 'Close settings' }).click();
    await expect(dialog).toBeHidden();
    dialog = await openAutomation();
    const reopened = dialog.locator('[data-testid="remote-control-active"]');
    await expect(reopened).toBeVisible();
    await expect(reopened.locator('[data-testid="remote-qr"]')).toBeVisible();
    await expect(reopened.locator('[data-testid="remote-link"]')).toHaveText(initialLink);
    await expect(reopened.locator('[data-testid="remote-fingerprint"]')).toContainText('AA:BB:CC');

    await dialog.getByRole('button', { name: 'Stop remote control' }).click();
    await expect(reopened).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Start remote control' })).toBeVisible();
  });
});
