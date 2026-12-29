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
    // Settings nav buttons expose just the provider name (status is a description).
    await expect(dialog.getByRole('button', { name: 'DeepSeek', exact: true })).toBeVisible();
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

test.describe('audit fixes (0.14.1)', () => {
  test.beforeEach(async ({ page }) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
  });

  test('switching a preset renames the default connection (DeepSeek → OpenRouter)', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: 'DeepSeek', exact: true }).click();
    const preset = dialog.locator('select').first();
    await expect(preset).toHaveValue('deepseek');
    await preset.selectOption('openrouter');
    await expect(dialog.locator('input[aria-label="Connection name"]')).toHaveValue('OpenRouter');
    await expect(dialog.getByRole('button', { name: 'OpenRouter', exact: true })).toBeVisible();
    await expect(dialog.locator('input[aria-label="Base URL"]')).toHaveValue(
      'https://openrouter.ai/api/v1',
    );
  });

});

test.describe('audit fixes — browser preview (no Tauri stub)', () => {
  test('Fetch Models does not mark an invalid API key as Verified', async ({ page }) => {
    await page.addInitScript(() => {
      const settings = {
        theme: 'dark',
        providers: {
          'openai-compatible:verify-or': {
            apiKey: 'sk-or-bad',
            baseUrl: 'https://openrouter.ai/api/v1',
            customModel: 'openrouter/free',
            openAiApiStyle: 'chat_completions',
            name: 'OpenRouter Verify',
            preset: 'openrouter',
            models: ['openrouter/free'],
            modelsFetchedAt: Date.now(),
          },
        },
      };
      localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
    });
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    await page.route('https://openrouter.ai/api/v1/models', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: cors })
        : route.fulfill({
            status: 200,
            headers: cors,
            contentType: 'application/json',
            body: JSON.stringify({ data: [{ id: 'openrouter/free' }, { id: 'acme/extra' }] }),
          }),
    );
    await page.route('https://openrouter.ai/api/v1/key', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: cors })
        : route.fulfill({
            status: 401,
            headers: cors,
            contentType: 'application/json',
            body: JSON.stringify({ error: { message: 'User not found.' } }),
          }),
    );
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: 'OpenRouter Verify', exact: true }).click();
    await dialog.getByRole('button', { name: 'Test connection', exact: true }).click();
    await expect(dialog.getByText(/Key rejected|Last check failed/i).first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Fetch Models', exact: true }).click();
    await expect(dialog.getByText(/models available · last refreshed (?!never)/)).toBeVisible();
    // The failed verification stays failed; fetching the public catalog never verifies a key.
    await expect(dialog.getByText(/Key rejected|Last check failed/i).first()).toBeVisible();
    await expect(dialog.getByText(/^Verified/)).toHaveCount(0);
  });

  test('built-in web tools are offered even without an open workspace folder', async ({ page }) => {
    await page.addInitScript(() => {
      const settings = {
        theme: 'dark',
        providers: {
          'openai-compatible:seed': {
            apiKey: 'sk-test',
            baseUrl: 'https://example.test/v1',
            customModel: 'test-model',
            openAiApiStyle: 'chat_completions',
            name: 'Seed',
            preset: 'custom',
            models: ['test-model'],
            modelsFetchedAt: Date.now(),
          },
        },
      };
      const threads = {
        activeThreadId: 't-seed',
        threads: [
          {
            id: 't-seed',
            title: 'Seed',
            providerId: 'openai-compatible:seed',
            model: 'test-model',
            messages: [],
            workspacePath: null,
            createdAt: Date.now() - 1000,
            updatedAt: Date.now() - 1000,
          },
        ],
      };
      localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
      localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(threads));
    });
    let body: { tools?: Array<{ function?: { name?: string } }> } | null = null;
    await page.route('https://example.test/v1/chat/completions', async (route) => {
      try {
        body = JSON.parse(route.request().postData() || '{}');
      } catch {
        body = null;
      }
      await route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.locator('#composer-input').fill('hello');
    await page.locator('#send-message-btn').click();
    await expect.poll(() => body).not.toBeNull();
    const names = (body?.tools ?? []).map((tool) => tool.function?.name);
    expect(names).toEqual(expect.arrayContaining(['web_search', 'web_fetch', 'update_tasks']));
    expect(names).not.toContain('read_file');
    expect(names).not.toContain('run_command');
  });
});

test.describe('narrow viewport and touch targets' , () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('model picker fits the viewport and the composer placeholder is not clipped', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const textarea = await page.locator('#composer-input').evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      placeholder: el.getAttribute('placeholder'),
    }));
    expect(textarea.placeholder).toBe('Message NexusAgent…');
    expect(textarea.scrollHeight).toBeLessThanOrEqual(textarea.clientHeight);

    await page.locator('#model-switcher-btn').click();
    const menu = page.locator('#model-switcher-menu');
    await expect(menu).toBeVisible();
    await page.waitForTimeout(150);
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  });

  test('getting-started buttons meet the 24px minimum target size', async ({ page }) => {
    await page.goto('/');
    const dismiss = page.getByRole('button', { name: 'Dismiss getting started checklist' });
    await expect(dismiss).toBeVisible();
    for (const locator of [
      dismiss,
      page.getByRole('button', { name: 'Open project folder' }),
      page.getByRole('button', { name: 'Add a key or CLI' }),
      page.getByRole('button', { name: 'Detect local AI apps' }),
      page.getByRole('button', { name: 'Help' }),
      page.getByRole('button', { name: 'Focus composer' }),
    ]) {
      const box = await locator.first().boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
    }
  });

  test('composer controls meet the 24px minimum target size', async ({ page }) => {
    await installMockDesktop(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    for (const locator of [
      page.locator('#attach-context-btn'),
      page.locator('#model-switcher-btn'),
      page.locator('#composer-more-btn'),
      page.locator('#send-message-btn'),
      page.locator('#context-meter-btn'),
      page.getByRole('button', { name: /^Mode:/ }),
      page.getByRole('button', { name: 'Compact', exact: true }),
    ]) {
      const box = await locator.first().boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
    }
    // Compact mode folds permissions/effort into the More popover; its controls must be touch sized too.
    await page.locator('#composer-more-btn').click();
    const popover = page.getByRole('dialog', { name: 'More composer options' });
    await expect(popover).toBeVisible();
    const perm = await popover.getByLabel('Permissions').boundingBox();
    expect(perm).not.toBeNull();
    expect(perm!.width).toBeGreaterThanOrEqual(24);
    expect(perm!.height).toBeGreaterThanOrEqual(24);
  });
});

test.describe('workspace clarity', () => {
  test('fresh preview makes "no folder open" explicit', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const titleChip = page.locator('#workspace-chip');
    await expect(titleChip).toBeVisible();
    await expect(titleChip).toHaveText('No folder');
    await expect(titleChip).toHaveAttribute('aria-label', /No project folder open/i);
    const composerChip = page.locator('#composer-workspace-chip');
    await expect(composerChip).toBeVisible();
    await expect(composerChip).toHaveText('Open folder');
    await expect(page.getByText('Open a project folder, pick a model, and describe what you need.')).toBeVisible();
  });

  test('names the active folder in the title bar, composer, empty state and thread list', async ({
    page,
  }) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const ws = '/home/user/projects/my-app';
      const raw = localStorage.getItem('nexus-agent:threads_v1');
      const payload = raw ? JSON.parse(raw) : { activeThreadId: 't', threads: [] };
      payload.threads = payload.threads.map((thread: { id: string; [key: string]: unknown }) =>
        thread.id === payload.activeThreadId ? { ...thread, workspacePath: ws } : thread,
      );
      payload.threads.push({
        id: 'thread-other',
        title: 'Older project thread',
        providerId: 'antigravity-cli',
        model: 'gemini-4-neon',
        messages: [],
        workspacePath: '/home/user/projects/other-app',
        createdAt: Date.now() - 120_000,
        updatedAt: Date.now() - 120_000,
      });
      localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(payload));
      localStorage.setItem('nexus-agent:workspace_v1', JSON.stringify(ws));
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    const titleChip = page.locator('#workspace-chip');
    await expect(titleChip).toBeVisible();
    await expect(titleChip).toHaveText('my-app');
    await expect(titleChip).toHaveAttribute('title', /\/home\/user\/projects\/my-app/);
    await expect(page.locator('#composer-workspace-chip')).toHaveText('my-app');
    // Empty-state subtitle names the folder.
    await expect(page.getByText('Working in my-app')).toBeVisible();
    // A thread from a different folder shows its folder in the thread list.
    const sidebar = page.locator('[aria-label="Threads and workspace"]');
    const folderLabel = sidebar.getByText('other-app');
    await expect(folderLabel).toBeVisible();
    // The folder label must be fully legible, not squeezed to an ellipsis by the model line.
    const folderBox = await folderLabel.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    expect(folderBox.scroll).toBeLessThanOrEqual(folderBox.client);
    // The active thread's own folder is not repeated in the list.
    await expect(sidebar.getByText('my-app')).toHaveCount(0);
  });

  test('keeps the title bar and composer inside the viewport at 390px with a folder open', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const ws = '/home/user/projects/very-long-project-name';
      localStorage.setItem('nexus-agent:workspace_v1', JSON.stringify(ws));
      const raw = localStorage.getItem('nexus-agent:threads_v1');
      const payload = raw ? JSON.parse(raw) : { activeThreadId: 't', threads: [] };
      payload.threads = payload.threads.map((thread: { id: string; [key: string]: unknown }) =>
        thread.id === payload.activeThreadId ? { ...thread, workspacePath: ws } : thread,
      );
      localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(payload));
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect(page.locator('#workspace-chip')).toBeVisible();
    const layout = await page.evaluate(() => {
      const chip = document.querySelector('#workspace-chip')!.getBoundingClientRect();
      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        chipLeft: chip.left,
        chipRight: chip.right,
      };
    });
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
    expect(layout.chipLeft).toBeGreaterThanOrEqual(0);
    expect(layout.chipRight).toBeLessThanOrEqual(layout.innerWidth);
  });
});

test.describe('standards (0.15.0)', () => {
  async function seedStandards(page: Page, theme: 'dark' | 'light' = 'dark') {
    await installMockDesktop(page);
    await page.addInitScript((themeName: 'dark' | 'light') => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: themeName,
          providers: {
            'openai-compatible:demo': {
              apiKey: 'sk-demo',
              baseUrl: 'https://example.test/v1',
              customModel: 'demo-model',
              openAiApiStyle: 'chat_completions',
              name: 'Demo AI',
              preset: 'custom',
              models: ['demo-model'],
              modelsFetchedAt: now,
            },
          },
        }),
      );
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-main',
          threads: [
            {
              id: 't-main',
              title: 'Add health endpoint',
              providerId: 'openai-compatible:demo',
              model: 'demo-model',
              workspacePath: '/home/user/projects/my-app',
              createdAt: now - 600_000,
              updatedAt: now - 6_000,
              messages: [
                {
                  id: 'm1',
                  role: 'user',
                  content: 'Add a /health endpoint and a test for it.',
                  createdAt: now - 60_000,
                },
                {
                  id: 'm2',
                  role: 'assistant',
                  providerId: 'openai-compatible:demo',
                  model: 'demo-model',
                  createdAt: now - 5_000,
                  content:
                    'Added `GET /health`.\n\n```ts\napp.get(\'/health\', (_req, res) => res.json({ status: \'ok\' }));\n```\n\nRun `npm test -- health` to verify.',
                  tasks: [
                    { id: 'task-1', content: 'Inspect routes', status: 'done' },
                    { id: 'task-2', content: 'Add /health', status: 'in_progress' },
                  ],
                  activities: [
                    {
                      id: 'a1',
                      kind: 'file',
                      label: 'read_file',
                      detail: 'src/server.ts',
                      status: 'done',
                      startedAt: now - 4_000,
                      finishedAt: now - 3_980,
                    },
                    {
                      id: 'a2',
                      kind: 'command',
                      label: 'run_command',
                      detail: 'npm test -- health',
                      status: 'done',
                      startedAt: now - 3_500,
                      finishedAt: now - 1_360,
                    },
                  ],
                },
              ],
            },
            {
              id: 't-other',
              title: 'Billing export bug',
              providerId: 'openai-compatible:demo',
              model: 'demo-model',
              workspacePath: '/home/user/projects/other-app',
              createdAt: now - 900_000,
              updatedAt: now - 360_000,
              messages: [],
            },
          ],
        }),
      );
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
    }, theme);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect(page.locator('#send-message-btn')).toBeVisible();
    await page.waitForTimeout(400);
  }

  /** Visible controls smaller than 24x24 CSS px (WCAG 2.5.8 AA), with the inline/label exemptions. */
  async function smallTargets(page: Page): Promise<string[]> {
    return page.evaluate(() => {
      const rendered = (el: Element) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        let cur: Element | null = el;
        while (cur && cur !== document.documentElement) {
          const s = getComputedStyle(cur);
          if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) {
            return false;
          }
          cur = cur.parentElement;
        }
        return true;
      };
      const labelOf = (el: Element) => {
        const aria = el.getAttribute('aria-label');
        if (aria && aria.trim()) return aria.trim();
        const labelledby = el.getAttribute('aria-labelledby');
        if (labelledby) {
          const t = labelledby
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
            .trim();
          if (t) return t;
        }
        const text = (el as HTMLElement).innerText?.replace(/\s+/g, ' ').trim() ?? '';
        if (text) return text.slice(0, 48);
        const title = el.getAttribute('title');
        if (title && title.trim()) return title.trim();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          return (el.getAttribute('placeholder') ?? el.value ?? '').trim().slice(0, 48);
        }
        return el.tagName.toLowerCase();
      };
      const selector =
        'button, a[href], select, textarea, input:not([type="hidden"]), [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"], summary';
      const out: string[] = [];
      for (const el of document.querySelectorAll(selector)) {
        if (!rendered(el) || el.closest('[aria-hidden="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width >= 24 && r.height >= 24) continue;
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
          const label = el.closest('label');
          const lr = label?.getBoundingClientRect();
          if (label && lr && lr.width >= 24 && lr.height >= 24) continue;
        }
        if (el.tagName === 'A' && el.closest('.nexus-prose')) continue;
        out.push(`${labelOf(el)} (${Math.round(r.width)}x${Math.round(r.height)})`);
      }
      return [...new Set(out)];
    });
  }

  async function noOverflow(page: Page): Promise<number> {
    return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  }

  test('attachments: one attach entry accepts images and enforces one documented size limit', async ({
    page,
  }) => {
    await seedStandards(page);
    await expect(page.locator('#attach-image-btn')).toHaveCount(0);
    await expect(page.locator('#attach-context-btn')).toHaveCount(1);
    await expect(page.locator('input[type="file"]')).toHaveCount(1);

    await page.locator('#attach-context-btn').click();
    const upload = page.getByRole('menuitem', { name: /Upload files from computer/ });
    await expect(upload).toBeVisible();
    await expect(upload).toContainText('up to 1.8 MB each');
    await expect(upload).toContainText('up to 10 MB each');
    await page.keyboard.press('Escape');

    // An image under the documented 1.8 MB cap attaches through the unified picker.
    await page.locator('input[type="file"]').setInputFiles({
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(1_500_000, 7),
    });
    await expect(page.locator('button[title="Preview shot.png"]')).toBeVisible();

    // Over the cap: rejected once, with the same 1.8 MB wording as the menu copy.
    await page.locator('input[type="file"]').setInputFiles({
      name: 'huge.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(3_000_000, 7),
    });
    await expect(page.getByText('huge.png is too large (max 1.8 MB per image).')).toBeVisible();
  });

  test('desktop panels meet the 24px target minimum', async ({ page }) => {
    await seedStandards(page);
    await expect(await smallTargets(page), 'chat').toEqual([]);

    await page.locator('#sidebar-tab-workspace').click();
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'workspace tree').toEqual([]);
    await page.locator('#sidebar-tab-threads').click();

    await page.locator('#toggle-drawer-btn').click();
    await page.waitForTimeout(250);
    for (const [tab, label] of [
      ['inspector', 'right panel: code'],
      ['git', 'right panel: git'],
      ['tasks', 'right panel: tasks'],
      ['preview', 'right panel: artifacts'],
    ] as const) {
      await page.locator(`#drawer-tab-${tab}`).click();
      await page.waitForTimeout(250);
      await expect(await smallTargets(page), label).toEqual([]);
    }
    await page.locator('#toggle-drawer-btn').click();

    await page.locator('#context-meter-btn').click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'usage popover').toEqual([]);
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+Shift+P');
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'command palette').toEqual([]);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'settings: local AI apps').toEqual([]);
    await page.locator('#settings-tab-mcp').click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'settings: MCP servers').toEqual([]);
    await dialog.getByRole('button', { name: /^Claude/ }).first().click();
    await page.waitForTimeout(250);
    await dialog.locator('summary', { hasText: 'Advanced settings' }).click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'settings: Claude advanced').toEqual([]);
    await page.locator('#settings-tab-general').click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'settings: Agent & Behavior').toEqual([]);

    await page.locator('[aria-label="Open help"]').first().click();
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'help').toEqual([]);
    await page.locator('[aria-label="Close help"]').first().click();
    await page.waitForTimeout(200);
    const closeSettings = page.locator('[aria-label="Close settings"]');
    if (await closeSettings.count()) await closeSettings.first().click();

    await page.locator('#toggle-terminal-btn').click();
    await page.waitForTimeout(500);
    await expect(await smallTargets(page), 'terminal panel').toEqual([]);
    await expect.poll(() => noOverflow(page)).toBe(0);
  });

  test('mobile composer stays on one row at 320-430px and mobile panels meet 24px targets', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedStandards(page);
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(150);
      const layout = await page.evaluate(() => {
        const rect = (sel: string) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width };
        };
        const composer = document
          .querySelector('#composer-input')
          ?.closest('.rounded-xl')
          ?.getBoundingClientRect();
        return {
          composerRight: composer?.right ?? null,
          attach: rect('#attach-context-btn'),
          model: rect('#model-switcher-btn'),
          more: rect('#composer-more-btn'),
          send: rect('#send-message-btn'),
          compact: getComputedStyle(document.querySelector('#composer-more-btn')!).display !== 'none',
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(layout.compact, `compact layout at ${width}px`).toBe(true);
      expect(layout.overflow, `overflow at ${width}px`).toBe(0);
      expect(layout.attach).not.toBeNull();
      expect(layout.model).not.toBeNull();
      expect(layout.more).not.toBeNull();
      expect(layout.send).not.toBeNull();
      // Single row: attach, model, more and send share the same vertical band.
      expect(Math.abs(layout.attach!.t - layout.send!.t), `row at ${width}px`).toBeLessThanOrEqual(2);
      // Send stays pinned to the composer's trailing padding (10px).
      expect(layout.composerRight! - layout.send!.r, `send right edge at ${width}px`).toBeLessThanOrEqual(12);
      // No overlap between the flex siblings.
      expect(layout.attach!.r).toBeLessThanOrEqual(layout.model!.l + 1);
      expect(layout.model!.r).toBeLessThanOrEqual(layout.more!.l + 1);
      expect(layout.more!.r).toBeLessThanOrEqual(layout.send!.l + 1);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#composer-more-btn').click();
    await page.waitForTimeout(250);
    const popover = page.getByRole('dialog', { name: 'More composer options' });
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('Permissions');
    await expect(popover).toContainText('Settings → Agent & Behavior');
    await expect(await smallTargets(page), 'mobile: more popover').toEqual([]);
    await capture(page, testInfo, 'standards-mobile-more-popover');
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    await page.locator('#context-meter-btn').click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'mobile: usage').toEqual([]);
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+Shift+P');
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'mobile: palette').toEqual([]);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'mobile: settings Local AI apps').toEqual([]);
    await page.locator('#settings-tab-general').click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'mobile: settings Agent & Behavior').toEqual([]);
    await page.locator('[aria-label="Open help"]').first().click();
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'mobile: help').toEqual([]);
    expect(await noOverflow(page)).toBe(0);
  });

  test('light theme keeps targets, overflow and structure in parity', async ({ page }) => {
    await seedStandards(page, 'light');
    await expect(page.locator('html')).toHaveClass(/light/);
    await expect(await smallTargets(page), 'light: chat').toEqual([]);
    expect(await noOverflow(page)).toBe(0);

    await page.locator('#toggle-drawer-btn').click();
    await page.waitForTimeout(250);
    await page.locator('#drawer-tab-git').click();
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'light: git').toEqual([]);
    expect(await noOverflow(page)).toBe(0);
    await page.locator('#toggle-drawer-btn').click();

    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'light: settings Local AI apps').toEqual([]);
    await page.locator('#settings-tab-general').click();
    await page.waitForTimeout(250);
    await expect(await smallTargets(page), 'light: settings Agent & Behavior').toEqual([]);
    expect(await noOverflow(page)).toBe(0);
  });
});
