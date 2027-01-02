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

  test('model picker stays above the right panel instead of being clipped by it', async ({
    page,
  }) => {
    // Open the right drawer so the center panel (react-resizable-panels clips
    // overflow) ends well inside the window, then open the model picker.
    await page.locator('#toggle-drawer-btn').click();
    await expect(page.locator('#drawer-tab-tasks')).toBeVisible();
    await page.locator('#model-switcher-btn').click();
    const menu = page.locator('#model-switcher-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByPlaceholder('Search models…')).toBeFocused();
    await page.waitForTimeout(200);

    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    const drawerLeft = await page.locator('#drawer-tab-tasks').evaluate((el) => {
      const panel = el.closest('[data-panel]');
      return panel ? panel.getBoundingClientRect().left : -1;
    });
    // The picker reaches past the center panel edge over the drawer ...
    expect(box!.x + box!.width).toBeGreaterThan(drawerLeft + 8);
    // ... and it is painted on top of the drawer, not clipped behind it.
    const topmostAtRightEdge = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return Boolean(el?.closest('#model-switcher-menu'));
      },
      { x: box!.x + box!.width - 12, y: box!.y + 40 },
    );
    expect(topmostAtRightEdge).toBe(true);

    // Clicks inside the portaled menu are not treated as outside clicks.
    await menu.getByRole('button', { name: /DeepSeek/ }).first().click();
    await expect(menu.getByText('DeepSeek-V4.1-Flash', { exact: true })).toBeVisible();

    // Escape closes the portaled menu and returns focus to the trigger.
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.locator('#model-switcher-btn')).toBeFocused();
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

  test('Cursor CLI and Grok Build CLI are listed as local AI apps with their install commands', async ({
    page,
  }, testInfo) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: /Local AI apps/ }).click();
    await expect(dialog.getByText('Cursor CLI').first()).toBeVisible();
    await expect(dialog.getByText('Grok Build CLI').first()).toBeVisible();
    // Both install-script CLIs keep a copyable official command (never run by the app).
    await expect(
      dialog.getByText('curl https://cursor.com/install -fsS | bash').first(),
    ).toBeVisible();
    await expect(
      dialog.getByText('curl -fsSL https://x.ai/cli/unified/install.sh | bash').first(),
    ).toBeVisible();
    await capture(page, testInfo, '05b-settings-cursor-grok');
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

  test('browser preview does not advertise desktop-only web tools', async ({ page }) => {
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
    expect(names).toEqual(expect.arrayContaining(['update_tasks', 'get_app_help']));
    expect(names).not.toContain('web_search');
    expect(names).not.toContain('web_fetch');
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
    // The composer footer omits the folder chip when no folder is open; the
    // title bar and onboarding card already make that state explicit.
    await expect(page.locator('#composer-workspace-chip')).toHaveCount(0);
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

  test('every prompt and reply has a copy button that copies the message text', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await seedStandards(page);

    // Copy buttons are quiet icons: hidden until the message is hovered (or focused).
    const replyCopy = page.getByRole('button', { name: 'Copy reply' }).first();
    const promptCopy = page.getByRole('button', { name: 'Copy message' }).first();
    await expect(replyCopy).toHaveCSS('opacity', '0');
    await expect(promptCopy).toHaveCSS('opacity', '0');

    // Assistant reply: hover reveals the icon; it copies the raw Markdown (fenced code included).
    await page.locator('article').first().hover();
    await expect(replyCopy).toHaveCSS('opacity', '1');
    await replyCopy.click();
    await expect(replyCopy.locator('svg.lucide-check')).toBeVisible();
    const copiedReply = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedReply).toContain('Added `GET /health`.');
    expect(copiedReply).toContain('```ts');

    // User prompt: hovering the sent bubble reveals its copy icon.
    await page.getByText('Add a /health endpoint and a test for it.').first().hover();
    await expect(promptCopy).toHaveCSS('opacity', '1');
    await promptCopy.click();
    await expect(promptCopy.locator('svg.lucide-check')).toBeVisible();
    const copiedPrompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedPrompt).toBe('Add a /health endpoint and a test for it.');

    // Code block copy is icon-only too (no visible text, accessible name only).
    const codeCopy = page.getByRole('button', { name: 'Copy code' }).first();
    await expect(codeCopy).toBeVisible();
    await expect(codeCopy).toHaveText('');
    await codeCopy.click();
    await expect(codeCopy.locator('svg.lucide-check')).toBeVisible();
    const copiedCode = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedCode).toContain("app.get('/health'");
  });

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

    // Mention picker (files + subagents) and slash command list stay touch sized.
    await page.locator('#composer-input').fill('@');
    await expect(
      page.getByRole('listbox', { name: 'Workspace files and subagents' }),
    ).toBeVisible();
    await expect(await smallTargets(page), 'mention picker').toEqual([]);
    await page.locator('#composer-input').fill('/');
    await expect(page.getByRole('listbox', { name: 'Slash commands' })).toBeVisible();
    await expect(await smallTargets(page), 'slash commands').toEqual([]);
    await page.locator('#composer-input').fill('');

    await page.locator('#sidebar-tab-workspace').click();
    await page.waitForTimeout(300);
    await expect(await smallTargets(page), 'workspace tree').toEqual([]);
    await page.locator('#sidebar-tab-threads').click();

    await page.locator('#toggle-drawer-btn').click();
    await page.waitForTimeout(250);
    for (const [tab, label] of [
      ['inspector', 'right panel: code'],
      ['git', 'right panel: git'],
      ['github', 'right panel: github'],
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


  test('backend failures show inline errors instead of crashing the app', async ({ page }) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
      localStorage.setItem('nexus-agent:__fault_inject', 'scan_workspace');
    });
    await page.goto('/');
    // Workspace scan rejects: the app stays usable and reports the failure.
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: /NexusAgent hit an unexpected UI error/ }),
    ).toHaveCount(0);
    await expect(page.getByText(/fault injection: scan_workspace/).first()).toBeVisible();

    // Git status rejects: the Git tab shows the error inline.
    await page.evaluate(() =>
      localStorage.setItem('nexus-agent:__fault_inject', 'git_status'),
    );
    await page.locator('#toggle-drawer-btn').click();
    await page.locator('#drawer-tab-git').click();
    await expect(page.getByText(/fault injection: git_status/).first()).toBeVisible();
    await expect(
      page.getByRole('heading', { name: /NexusAgent hit an unexpected UI error/ }),
    ).toHaveCount(0);

    // Git status returns null (malformed backend response): guarded, no crash.
    await page.evaluate(() =>
      localStorage.setItem('nexus-agent:__fault_inject', 'git_status:null'),
    );
    await page.locator('#drawer-tab-inspector').click();
    await page.locator('#drawer-tab-git').click();
    await expect(
      page.getByText('Git status returned an unexpected response.').first(),
    ).toBeVisible();
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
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

test.describe('subagents (0.16.0)', () => {
  type ChatBody = {
    tools?: Array<{
      type?: string;
      function?: {
        name?: string;
        parameters?: { properties?: { subagent_type?: { enum?: string[] } } };
      };
    }>;
    messages?: Array<{ role?: string; content?: unknown }>;
  };

  async function seedDirectApi(page: Page, extraSettings: Record<string, unknown> = {}) {
    await page.addInitScript((extra: Record<string, unknown>) => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
          ...extra,
          providers: {
            'openai-compatible:seed': {
              apiKey: 'sk-test',
              baseUrl: 'https://example.test/v1',
              customModel: 'test-model',
              openAiApiStyle: 'chat_completions',
              name: 'Seed',
              preset: 'custom',
              models: ['test-model'],
              modelsFetchedAt: now,
            },
          },
        }),
      );
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-seed',
          threads: [
            {
              id: 't-seed',
              title: 'Seed',
              providerId: 'openai-compatible:seed',
              model: 'test-model',
              messages: [],
              workspacePath: '/home/user/projects/my-app',
              createdAt: now - 1000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
    }, extraSettings);
  }

  const toolNames = (body: ChatBody) => (body.tools ?? []).map((t) => t.function?.name);
  const systemText = (body: ChatBody) =>
    (body.messages ?? [])
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');

  test('direct API: Agent tool is offered only with an @agent mention or /subagent by default', async ({
    page,
  }) => {
    await seedDirectApi(page);
    const bodies: ChatBody[] = [];
    await page.route('https://example.test/v1/chat/completions', async (route) => {
      try {
        bodies.push(JSON.parse(route.request().postData() || '{}') as ChatBody);
      } catch {
        // ignore malformed fixture
      }
      await route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    const sendAndSettle = async (text: string): Promise<ChatBody> => {
      const before = bodies.length;
      await page.locator('#composer-input').fill(text);
      await page.locator('#send-message-btn').click();
      await expect.poll(() => bodies.length, { timeout: 8000 }).toBeGreaterThan(before);
      await expect(page.locator('#stop-stream-btn')).toHaveCount(0, { timeout: 8000 });
      return bodies[bodies.length - 1];
    };

    // Plain message: no Agent tool, and the model is told how to enable subagents.
    const plain = await sendAndSettle('hello');
    expect(toolNames(plain)).not.toContain('Agent');
    expect(toolNames(plain)).toEqual(
      expect.arrayContaining(['read_file', 'update_tasks', 'get_app_help']),
    );
    // Browser preview cannot run the Tauri-only web tools, so they are not advertised.
    expect(toolNames(plain)).not.toContain('web_search');
    expect(toolNames(plain)).not.toContain('web_fetch');
    expect(systemText(plain)).toContain('Subagents are disabled for this message');

    // @explore mention: Agent tool offered with the three built-ins; mention noted.
    const mentioned = await sendAndSettle('@explore find the health route');
    expect(toolNames(mentioned)).toContain('Agent');
    const agentTool = (mentioned.tools ?? []).find((t) => t.function?.name === 'Agent');
    // A mention restricts delegation to the mentioned agent(s).
    expect(agentTool?.function?.parameters?.properties?.subagent_type?.enum).toEqual(['explore']);
    expect(systemText(mentioned)).toContain('@explore');

    // /subagent <agent> <task> is normalized to an @mention the model can see.
    const slash = await sendAndSettle('/subagent plan outline the refactor');
    expect(toolNames(slash)).toContain('Agent');
    expect(
      (slash.messages ?? [])
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n'),
    ).toContain('@plan outline the refactor');
  });

  test('direct API: automatic delegation is opt-in through Settings', async ({ page }) => {
    await seedDirectApi(page, { subagentsAuto: true });
    const bodies: ChatBody[] = [];
    await page.route('https://example.test/v1/chat/completions', async (route) => {
      try {
        bodies.push(JSON.parse(route.request().postData() || '{}') as ChatBody);
      } catch {
        // ignore
      }
      await route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.locator('#composer-input').fill('hello');
    await page.locator('#send-message-btn').click();
    await expect.poll(() => bodies.length, { timeout: 8000 }).toBeGreaterThan(0);
    const body = bodies[0];
    expect(toolNames(body)).toContain('Agent');
    const agentTool = (body.tools ?? []).find((t) => t.function?.name === 'Agent');
    expect(agentTool?.function?.parameters?.properties?.subagent_type?.enum).toEqual([
      'explore',
      'plan',
      'general',
    ]);
    expect(systemText(body)).toContain('subagents are enabled for this thread');
    expect(systemText(body)).not.toContain('Subagents are disabled for this message');
  });

  test('activity row, @ picker, /subagent, composer chip and Settings list', async ({
    page,
  }, testInfo) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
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
              title: 'Security review',
              providerId: 'openai-compatible:demo',
              model: 'demo-model',
              workspacePath: '/home/user/projects/my-app',
              createdAt: now - 600_000,
              updatedAt: now - 5_000,
              messages: [
                {
                  id: 'm1',
                  role: 'user',
                  content: '@code-auditor review src/auth for security issues',
                  createdAt: now - 60_000,
                },
                {
                  id: 'm2',
                  role: 'assistant',
                  providerId: 'openai-compatible:demo',
                  model: 'demo-model',
                  createdAt: now - 5_000,
                  content: 'The audit found two issues in `src/auth.ts`.',
                  activities: [
                    {
                      id: 'tool-sub-1',
                      kind: 'subagent',
                      label: 'Subagent · code-auditor',
                      detail: 'Review src/auth for security issues',
                      status: 'done',
                      startedAt: now - 4_000,
                      finishedAt: now - 1_000,
                      subagent: {
                        name: 'code-auditor',
                        model: 'demo-model',
                        prompt: 'Review src/auth for security issues and missing tests.',
                        summary: 'Found 2 issues in src/auth.ts: missing rate limiting and no test for expired tokens.',
                        tokens: 1234,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      );
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    // Activity row: Bot icon, expandable task + result + tokens.
    // The timeline starts collapsed; expand the summary, then the subagent row.
    await page
      .locator('button[aria-expanded]')
      .filter({ hasText: /Activity/ })
      .first()
      .click();
    const subRow = page.getByRole('button', { name: /Subagent · code-auditor/ }).first();
    await expect(subRow).toBeVisible();
    await expect(subRow.locator('svg.lucide-bot').first()).toBeVisible();
    await subRow.click();
    await expect(subRow).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Review src/auth for security issues and missing tests.')).toBeVisible();
    await expect(page.getByText(/Found 2 issues in src\/auth\.ts/)).toBeVisible();
    await expect(page.getByText(/1,234 tokens/)).toBeVisible();

    // @ picker lists agents (custom agent comes from the mocked desktop bridge).
    await page.locator('#composer-input').fill('@');
    const picker = page.getByRole('listbox', { name: 'Workspace files and subagents' });
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('option', { name: /@explore/ })).toBeVisible();
    const customOption = picker.getByRole('option', { name: /@code-auditor/ });
    await expect(customOption).toBeVisible();
    await customOption.dispatchEvent('mousedown');
    await expect(page.locator('#composer-input')).toHaveValue('@code-auditor ');

    // /subagent slash command is suggested.
    await page.locator('#composer-input').fill('/sub');
    const slashList = page.getByRole('listbox', { name: 'Slash commands' });
    await expect(slashList.getByRole('option', { name: /\/subagent/ })).toBeVisible();
    await slashList.getByRole('option', { name: /\/subagent/ }).dispatchEvent('mousedown');
    await expect(page.locator('#composer-input')).toHaveValue('/subagent ');

    // Composer chip toggles the per-thread opt-in.
    await page.locator('#composer-input').fill('');
    const chip = page.locator('#composer-subagents-chip');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');

    // Settings → Agent & Behavior: Subagents card lists built-ins + custom agents.
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.locator('#settings-tab-general').click();
    const card = page.locator('#settings-subagents-card');
    await expect(card).toBeVisible();
    const agentList = card.getByRole('list');
    await expect(agentList.getByText('@explore', { exact: true })).toBeVisible();
    await expect(agentList.getByText('@plan', { exact: true })).toBeVisible();
    await expect(agentList.getByText('@general', { exact: true })).toBeVisible();
    await expect(agentList.getByText('@code-auditor', { exact: true })).toBeVisible();
    await expect(agentList.getByText('Project', { exact: true }).first()).toBeVisible();
    await expect(card.getByText('.agents/agents/code-auditor.md')).toBeVisible();
    const autoSwitch = page.locator('#settings-subagents-auto');
    await expect(autoSwitch).toHaveAttribute('aria-checked', 'false');
    await autoSwitch.click();
    await expect(autoSwitch).toHaveAttribute('aria-checked', 'true');
    await capture(page, testInfo, 'subagents-settings');
  });
});

test.describe('clarity follow-ups (0.16.2)', () => {
  type ChatBody = {
    tools?: Array<{ function?: { name?: string } }>;
  };
  const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
  };

  async function seedApi(page: Page, extraSettings: Record<string, unknown> = {}) {
    await page.addInitScript((extra: Record<string, unknown>) => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
          ...extra,
          providers: {
            'openai-compatible:seed': {
              apiKey: 'sk-test',
              baseUrl: 'https://example.test/v1',
              customModel: 'test-model',
              openAiApiStyle: 'chat_completions',
              name: 'Seed',
              preset: 'custom',
              models: ['test-model'],
              modelsFetchedAt: now,
            },
          },
        }),
      );
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-seed',
          threads: [
            {
              id: 't-seed',
              title: 'Seed',
              providerId: 'openai-compatible:seed',
              model: 'test-model',
              messages: [],
              workspacePath: '/home/user/projects/my-app',
              createdAt: now - 1000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
    }, extraSettings);
  }

  test('chat mode keeps tools off, explains it, and offers Switch to Agent mode', async ({
    page,
  }) => {
    await seedApi(page, { promptMode: 'chat' });
    const bodies: ChatBody[] = [];
    await page.route('https://example.test/v1/chat/completions', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: CORS });
      }
      try {
        bodies.push(JSON.parse(route.request().postData() || '{}') as ChatBody);
      } catch {
        // ignore
      }
      await route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    // The composer notice explains that tools are off — exactly once, not again
    // in the empty state — and the input placeholder no longer promises edits.
    const notice = page.locator('#chat-mode-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Chat mode: file, web, command and subagent tools are off');
    await expect(
      page.getByText(/Chat mode is on — file, web and command tools are off/),
    ).toHaveCount(0);
    await expect(page.locator('#composer-input')).toHaveAttribute(
      'placeholder',
      /explain or discuss/,
    );

    // Tools really are absent from the request.
    await page.locator('#composer-input').fill('hello');
    await page.locator('#send-message-btn').click();
    await expect.poll(() => bodies.length, { timeout: 8000 }).toBeGreaterThan(0);
    const toolNames = (bodies[0].tools ?? []).map((t) => t.function?.name ?? '');
    expect(toolNames).not.toContain('read_file');
    expect(toolNames).not.toContain('web_search');
    expect(toolNames).not.toContain('Agent');
    await expect(page.locator('#stop-stream-btn')).toHaveCount(0, { timeout: 8000 });

    // Switch to Agent mode from the notice.
    await page.locator('#chat-mode-switch-btn').click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Mode: Agent/ }).first()).toBeVisible();
  });

  test('wrong-model errors show the provider reason and a Choose another model button', async ({
    page,
  }) => {
    await seedApi(page);
    await page.route('https://example.test/**', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: CORS });
      }
      return route.fulfill({
        status: 400,
        headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          error: {
            message: 'The model `test-model` does not exist or you do not have access to it.',
            type: 'invalid_request_error',
            code: 'model_not_found',
          },
        }),
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.locator('#composer-input').fill('hello');
    await page.locator('#send-message-btn').click();

    await expect(
      page.getByText(/The selected model isn't available on this connection/),
    ).toBeVisible({ timeout: 8000 });
    await expect(
      page.getByText(/The model `test-model` does not exist or you do not have access to it/),
    ).toBeVisible();
    await expect(page.getByText(/Try a shorter prompt/i)).toHaveCount(0);

    const switchModel = page.getByRole('button', { name: 'Choose another model' });
    await expect(switchModel).toBeVisible();
    await switchModel.click();
    await expect(page.getByRole('dialog', { name: 'Select model' })).toBeVisible();
  });

  test('welcome screen is not clipped at short window sizes; starters wait for model + folder', async ({
    page,
  }) => {
    for (const [w, h] of [
      [1366, 660],
      [390, 667],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/');
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await expect(page.locator('#model-switcher-btn')).toBeVisible();
      await page.waitForTimeout(200);
      // Fresh install: no starter prompts until a model and folder are ready.
      const freshPrompts = await page.evaluate(() =>
        [...document.querySelectorAll('[aria-label="Conversation"] button')].filter((b) =>
          /Explain this project|Review for bugs|Run tests and fix/.test(b.textContent || ''),
        ).length,
      );
      expect(freshPrompts, `${w}x${h} fresh starter prompts hidden`).toBe(0);

      // Ready state (model configured + folder open): starters show and fit.
      await page.evaluate(() => {
        const now = Date.now();
        localStorage.setItem(
          'nexus-agent:settings_v1',
          JSON.stringify({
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
                modelsFetchedAt: now,
              },
            },
          }),
        );
        localStorage.setItem(
          'nexus-agent:threads_v1',
          JSON.stringify({
            activeThreadId: 't-seed',
            threads: [
              {
                id: 't-seed',
                title: 'Seed',
                providerId: 'openai-compatible:seed',
                model: 'test-model',
                messages: [],
                workspacePath: '/home/user/projects/my-app',
                createdAt: now - 1000,
                updatedAt: now - 1000,
              },
            ],
          }),
        );
        localStorage.setItem(
          'nexus-agent:workspace_v1',
          JSON.stringify('/home/user/projects/my-app'),
        );
      });
      await page.reload();
      await expect(page.locator('#model-switcher-btn')).toBeVisible();
      await page.waitForTimeout(250);
      const info = await page.evaluate(() => {
        const sc = document.querySelector('[aria-label="Conversation"]') as HTMLElement;
        const sr = sc.getBoundingClientRect();
        const inner = sc.firstElementChild as HTMLElement;
        const first = inner.firstElementChild as HTMLElement;
        const heading = sc.querySelector('h2') as HTMLElement;
        const before = {
          firstTop: Math.round(first.getBoundingClientRect().top),
          headingTop: Math.round(heading.getBoundingClientRect().top),
          scTop: Math.round(sr.top),
          scBottom: Math.round(sr.bottom),
        };
        sc.scrollTop = sc.scrollHeight;
        const prompts = [...sc.querySelectorAll('button')].filter((b) =>
          /Explain this project|Review for bugs|Run tests and fix/.test(b.textContent || ''),
        );
        const last = prompts[prompts.length - 1]?.getBoundingClientRect();
        return {
          ...before,
          lastBottom: last ? Math.round(last.bottom) : null,
          promptCount: prompts.length,
        };
      });
      expect(info.promptCount, `${w}x${h} starter prompts`).toBe(3);
      expect(info.firstTop, `${w}x${h} first element top`).toBeGreaterThanOrEqual(
        info.scTop - 1,
      );
      expect(info.headingTop, `${w}x${h} heading top`).toBeGreaterThanOrEqual(info.scTop - 1);
      expect(info.lastBottom, `${w}x${h} last prompt reachable`).not.toBeNull();
      expect(info.lastBottom!, `${w}x${h} last prompt bottom`).toBeLessThanOrEqual(
        info.scBottom + 1,
      );
    }
  });

  test('composer keeps one control row and one quiet footer line', async ({ page }) => {
    await seedApi(page);
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const layout = await page.evaluate(() => {
      const box = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) };
      };
      const comp = document.querySelector('#composer-input')!.closest('.rounded-xl')!.getBoundingClientRect();
      const compactBtn = [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Compact',
      );
      const hint = [...document.querySelectorAll('span')].find(
        (el) => (el.textContent || '').trim() === '@ file or subagent · / for commands',
      );
      const cr = compactBtn?.getBoundingClientRect();
      return {
        composer: { l: comp.left, r: comp.right, t: comp.top, b: comp.bottom },
        attach: box('#attach-context-btn'),
        perms: box('select[aria-label="Permissions"]'),
        subagents: box('#composer-subagents-chip'),
        model: box('#model-switcher-btn'),
        send: box('#send-message-btn'),
        workspace: box('#composer-workspace-chip'),
        ctx: box('#context-meter-btn'),
        compact: cr ? { t: cr.top, b: cr.bottom } : null,
        hintVisible: hint ? getComputedStyle(hint).display !== 'none' : false,
      };
    });
    // One control row inside the composer box.
    for (const part of [layout.attach, layout.perms, layout.subagents, layout.model, layout.send]) {
      expect(part).not.toBeNull();
    }
    expect(Math.abs(layout.attach!.t - layout.send!.t)).toBeLessThanOrEqual(2);
    expect(Math.abs(layout.attach!.t - layout.subagents!.t)).toBeLessThanOrEqual(2);
    expect(Math.abs(layout.attach!.t - layout.perms!.t)).toBeLessThanOrEqual(4);
    expect(layout.subagents!.l).toBeGreaterThan(layout.composer.l);
    expect(layout.subagents!.r).toBeLessThan(layout.composer.r);
    expect(layout.send!.r).toBeLessThanOrEqual(layout.composer.r - 8);
    // Footer is one quiet row below the composer: folder + context left, hints + Compact right.
    expect(layout.workspace!.t).toBeGreaterThan(layout.composer.b);
    expect(layout.ctx!.t).toBeGreaterThan(layout.composer.b);
    expect(Math.abs(layout.ctx!.t - layout.workspace!.t)).toBeLessThanOrEqual(2);
    expect(layout.compact).not.toBeNull();
    expect(Math.abs(layout.compact!.t - layout.workspace!.t)).toBeLessThanOrEqual(2);
    expect(layout.hintVisible).toBe(true);
    // The composer no longer carries its own Agent/Chat chip — only the title-bar indicator remains.
    expect(await page.getByRole('button', { name: /^Mode: (Agent|Chat)/ }).count()).toBe(1);

    // Compact mobile: inline pills move into the More popover, single row, no overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    const mobile = await page.evaluate(() => {
      const comp = document.querySelector('#composer-input')!.closest('.rounded-xl')!.getBoundingClientRect();
      const sub = document.querySelector('#composer-subagents-chip')!.getBoundingClientRect();
      const send = document.querySelector('#send-message-btn')!.getBoundingClientRect();
      return {
        compBottom: comp.bottom,
        compRight: comp.right,
        subW: sub.width,
        sendBottom: send.bottom,
        sendRight: send.right,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(mobile.subW).toBe(0);
    expect(mobile.sendBottom).toBeLessThanOrEqual(mobile.compBottom);
    expect(mobile.compRight - mobile.sendRight).toBeLessThanOrEqual(12);
    expect(mobile.overflow).toBe(0);
    await page.locator('#composer-more-btn').click();
    const popover = page.getByRole('dialog', { name: 'More composer options' });
    await expect(popover).toBeVisible();
    const sw = popover.getByRole('switch', { name: 'Subagents' });
    await expect(sw).toBeVisible();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
  });

});

test.describe('skills & update-failure UX (0.18.0)', () => {
  test('skills browser: list, source, enable/disable, reload, slash menu and invocation chip', async ({
    page,
  }, testInfo) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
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
          activeThreadId: 't-skills',
          threads: [
            {
              id: 't-skills',
              title: 'Skills test',
              providerId: 'openai-compatible:demo',
              model: 'demo-model',
              workspacePath: '/home/user/projects/my-app',
              createdAt: now - 5000,
              updatedAt: now - 1000,
              messages: [
                {
                  id: 'm-skill',
                  role: 'user',
                  content: '/pdf-tools extract the tables from the report',
                  skillName: 'pdf-tools',
                  createdAt: now - 900,
                },
              ],
            },
          ],
        }),
      );
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    // Invoked skill is visible as a chip above the user message.
    await expect(page.getByText('Skill · pdf-tools')).toBeVisible();

    // Slash menu lists enabled skills with their description.
    await page.locator('#composer-input').fill('/');
    const slashList = page.getByRole('listbox', { name: 'Slash commands' });
    await expect(slashList).toBeVisible();
    const deployOption = slashList.getByRole('option', { name: /\/deploy-staging/ });
    await expect(deployOption).toBeVisible();
    await expect(deployOption).toContainText('Skill · Deploy the current branch');
    await expect(slashList.getByRole('option', { name: /\/pdf-tools/ })).toBeVisible();
    await page.locator('#composer-input').fill('');

    // Settings → Agent & Behavior → Skills card.
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.locator('#settings-tab-general').click();
    const card = page.locator('#settings-skills-card');
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeVisible();
    await expect(card).toContainText('/deploy-staging');
    await expect(card).toContainText('Project');
    await expect(card).toContainText('.claude/skills');
    await expect(card).toContainText('.claude/skills/deploy-staging/SKILL.md');
    await expect(card).toContainText('/pdf-tools');
    await expect(card).toContainText('User');
    await expect(card).toContainText('~/.agents/skills');
    await expect(card).toContainText('/home/user/.agents/skills/pdf-tools/SKILL.md');
    const deployToggle = card.getByRole('switch', { name: 'Skill deploy-staging' });
    await expect(deployToggle).toHaveAttribute('aria-checked', 'true');
    await deployToggle.click();
    await expect(deployToggle).toHaveAttribute('aria-checked', 'false');
    // Reload keeps the list available.
    await card.locator('#settings-skills-reload').click();
    await expect(card).toContainText('/deploy-staging');
    await capture(page, testInfo, 'skills-settings');

    await page.locator('[aria-label="Close settings"]').click();

    // A disabled skill disappears from the slash menu ...
    await page.locator('#composer-input').fill('/');
    await expect(slashList.getByRole('option', { name: /\/pdf-tools/ })).toBeVisible();
    await expect(slashList.getByRole('option', { name: /\/deploy-staging/ })).toHaveCount(0);

    // ... and invoking it is refused with a clear message (no run starts).
    await page.locator('#composer-input').fill('/deploy-staging ship it');
    await page.locator('#send-message-btn').click();
    await expect(
      page.getByText('Skill "deploy-staging" is turned off. Turn it on in Settings → Agent & Behavior → Skills.'),
    ).toBeVisible();
    await expect(page.locator('#stop-stream-btn')).toHaveCount(0);
  });

  test('update check failure shows an inline error with Retry; offline gets its own message', async ({
    page,
    context,
  }) => {
    let mode: 'fail' | 'ok' = 'fail';
    await page.route('https://api.github.com/repos/Fullclip634/NexusAgent/releases/latest', async (route) => {
      if (mode === 'fail') return route.abort();
      return route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({
          tag_name: 'v9.9.9',
          html_url: 'https://github.com/Fullclip634/NexusAgent/releases/tag/v9.9.9',
          body: 'Release notes',
          assets: [],
        }),
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.locator('#settings-tab-general').click();
    const card = page.locator('#settings-update-card');
    await card.scrollIntoViewIfNeeded();

    // Failed check: persistent inline error + Try again (not just a toast).
    await card.getByRole('button', { name: 'Check for updates' }).click();
    const alert = card.getByRole('alert');
    await expect(alert).toBeVisible({ timeout: 8000 });
    await expect(alert).toContainText(/Could not check for updates|appear to be offline/i);
    const retry = card.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeVisible();

    // Retry succeeds once the network is back.
    mode = 'ok';
    await retry.click();
    await expect(card.getByText('Update available: v9.9.9')).toBeVisible({ timeout: 8000 });
    await expect(card.getByRole('button', { name: 'Download v9.9.9' })).toBeVisible();

    // Offline check: explicit offline message.
    await page.locator('[aria-label="Close settings"]').click();
    await page.reload();
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.locator('#settings-tab-general').click();
    await card.scrollIntoViewIfNeeded();
    await context.setOffline(true);
    await card.getByRole('button', { name: 'Check for updates' }).click();
    await expect(card.getByRole('alert')).toContainText('You appear to be offline');
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
    await context.setOffline(false);
  });
});

test.describe('QA audit fixes (0.19.0)', () => {
  test('Ctrl+Shift+C is not hijacked; Ctrl+Shift+B opens Artifacts', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const drawer = page.locator('#toggle-drawer-btn');
    const before = (await drawer.getAttribute('aria-pressed')) === 'true';
    await page.keyboard.press('Control+Shift+C');
    await expect(drawer).toHaveAttribute('aria-pressed', String(before));
    await page.keyboard.press('Control+Shift+B');
    await expect(drawer).toHaveAttribute('aria-pressed', String(!before));
    if (!before) {
      await expect(page.locator('#drawer-tab-preview')).toHaveAttribute('aria-selected', 'true');
    }
  });

  test('OpenRouter quick-add, labelled provider form and keyless local-server copy', async ({ page }) => {
    await page.addInitScript(() => {
      const settings = {
        theme: 'dark',
        providers: {
          'openai-compatible:local-ollama': {
            apiKey: '',
            baseUrl: 'http://localhost:11434/v1',
            customModel: 'qwen2.5-coder:7b',
            openAiApiStyle: 'chat_completions',
            name: 'Local Ollama',
            preset: 'ollama',
            models: ['qwen2.5-coder:7b'],
          },
        },
      };
      localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });

    // OpenRouter is a top-level quick add (no buried preset dropdown search).
    const addOpenRouter = dialog.getByRole('button', { name: 'Add OpenRouter…' });
    await expect(addOpenRouter).toBeVisible();
    await addOpenRouter.click();
    await expect(dialog.locator('#new-connection-preset')).toHaveValue('openrouter');
    await expect(dialog.locator('input[aria-label="Base URL"]')).toHaveValue(
      'https://openrouter.ai/api/v1',
    );
    await expect(dialog.locator('input[aria-label="Default model"]')).toHaveValue('openrouter/free');

    // Existing connection form: labels, autocomplete/spellcheck, keyless copy,
    // and Test connection next to the API key (before Base URL in the DOM).
    await dialog.getByRole('button', { name: 'Local Ollama', exact: true }).click();
    await expect(dialog.locator('label[for="settings-api-key-input"]')).toBeVisible();
    await expect(dialog.locator('label[for="settings-base-url-input"]')).toBeVisible();
    await expect(dialog.locator('label[for="settings-default-model-input"]')).toBeVisible();
    const keyInput = dialog.locator('#settings-api-key-input');
    await expect(keyInput).toHaveAttribute('autocomplete', 'off');
    await expect(keyInput).toHaveAttribute('spellcheck', 'false');
    await expect(dialog.locator('#settings-base-url-input')).toHaveAttribute('autocomplete', 'off');
    await expect(dialog.locator('#settings-default-model-input')).toHaveAttribute(
      'spellcheck',
      'false',
    );
    await expect(
      dialog.getByText('Local server — no key required. Use Test connection to verify.'),
    ).toBeVisible();
    const baseUrlHandle = await dialog.locator('#settings-base-url-input').elementHandle();
    const testButtonBeforeBaseUrl = await dialog
      .getByRole('button', { name: 'Test connection', exact: true })
      .evaluate(
        (btn, other) =>
          Boolean(
            btn.compareDocumentPosition(other as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
        baseUrlHandle,
      );
    expect(testButtonBeforeBaseUrl).toBe(true);
  });

  test('switching a preset does not mutate the active thread model', async ({ page }) => {
    await page.addInitScript(() => {
      const now = Date.now();
      const settings = {
        theme: 'dark',
        providers: {
          'openai-compatible:deepseek': {
            apiKey: 'sk-ds-test',
            baseUrl: 'https://api.deepseek.com/v1',
            customModel: 'deepseek-flash',
            openAiApiStyle: 'chat_completions',
            name: 'DeepSeek',
            preset: 'deepseek',
            models: ['deepseek-flash'],
          },
        },
      };
      const threads = {
        activeThreadId: 't-deepseek',
        threads: [
          {
            id: 't-deepseek',
            title: 'DeepSeek thread',
            providerId: 'openai-compatible:deepseek',
            model: 'deepseek-flash',
            openAiApiStyle: 'chat_completions',
            messages: [],
            workspacePath: null,
            createdAt: now - 1000,
            updatedAt: now - 1000,
          },
        ],
      };
      localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
      localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(threads));
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: 'DeepSeek', exact: true }).click();
    const preset = dialog.locator('select').first();
    await expect(preset).toHaveValue('deepseek');
    await preset.selectOption('openrouter');
    await expect(dialog.locator('input[aria-label="Connection name"]')).toHaveValue('OpenRouter');

    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('nexus-agent:threads_v1') || '{}'),
    );
    const thread = stored.threads?.find((t: { id: string }) => t.id === 't-deepseek');
    expect(thread?.model).toBe('deepseek-flash');
    expect(thread?.openAiApiStyle).toBe('chat_completions');
  });

  test('OpenRouter sends slim prompt + reasoning headers, adds get_app_help and shows the routed model', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const now = Date.now();
      const settings = {
        theme: 'dark',
        providers: {
          'openai-compatible:openrouter': {
            apiKey: 'sk-or-test',
            baseUrl: 'https://openrouter.ai/api/v1',
            customModel: 'openrouter/free',
            openAiApiStyle: 'chat_completions',
            name: 'OpenRouter',
            preset: 'openrouter',
            models: ['openrouter/free'],
          },
        },
      };
      const threads = {
        activeThreadId: 't-openrouter',
        threads: [
          {
            id: 't-openrouter',
            title: 'OpenRouter thread',
            providerId: 'openai-compatible:openrouter',
            model: 'openrouter/free',
            openAiApiStyle: 'chat_completions',
            messages: [],
            workspacePath: null,
            createdAt: now - 1000,
            updatedAt: now - 1000,
          },
        ],
      };
      localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(settings));
      localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(threads));
    });
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    let captured: {
      messages?: Array<{ role?: string; content?: string }>;
      tools?: Array<{ function?: { name?: string } }>;
      model?: string;
    } | null = null;
    await page.route('https://openrouter.ai/api/v1/chat/completions', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: cors });
      }
      captured = JSON.parse(route.request().postData() || '{}');
      const routed = 'nvidia/nemotron-3-ultra-550b-a55b:free';
      const body = [
        `data: ${JSON.stringify({ model: routed, choices: [{ delta: { content: 'Routed reply' } }] })}`,
        `data: ${JSON.stringify({
          model: routed,
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        })}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'text/event-stream' },
        body,
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.locator('#composer-input').fill('hello');
    await page.locator('#send-message-btn').click();
    await expect(page.getByText('Routed reply')).toBeVisible({ timeout: 10000 });
    await expect.poll(() => captured).not.toBeNull();
    expect(captured?.model).toBe('openrouter/free');
    const system = captured?.messages?.[0]?.content ?? '';
    expect(system).toContain('get_app_help');
    expect(system).not.toContain('NexusAgent product guide (authoritative');
    expect((captured?.tools ?? []).some((tool) => tool.function?.name === 'get_app_help')).toBe(
      true,
    );
    await expect(page.getByText('nvidia/nemotron-3-ultra-550b-a55b:free').first()).toBeVisible();
    // Token footer segments are separated (in · out · turn total · cost).
    const total = page.getByText(/16 turn total/);
    await expect(total).toBeVisible();
    const footerText = (await total.locator('xpath=..').textContent()) ?? '';
    expect(footerText).toMatch(/12 in\s*·\s*4 out\s*·\s*16 turn total/);
  });

  test('browser preview marks local AI apps as desktop-only instead of 0 connected', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const panel = page.locator('#cli-status-panel');
    await expect(panel.getByText('Desktop app only')).toBeVisible();
    await expect(panel.getByRole('button', { name: /Re-detect local AI apps/ })).toBeDisabled();
    await panel.locator('button[aria-controls="cli-status-list"]').click();
    await expect(panel.locator('#cli-status-list')).toBeVisible();
    await expect(panel.getByText('Not installed')).toHaveCount(0);
    await expect(panel.locator('#cli-status-list').getByText('Desktop app only').first()).toBeVisible();

    // Model switcher does not advertise "Show not installed (11)" in browser preview.
    await page.locator('#model-switcher-btn').click();
    const menu = page.locator('#model-switcher-menu');
    await expect(menu).toBeVisible();
    await expect(
      menu.getByText('Local AI apps are detected in the NexusAgent desktop app only.'),
    ).toBeVisible();
    await expect(menu.getByText(/Show not installed/)).toHaveCount(0);
    await page.locator('#model-switcher-btn').click();

    // Settings opens on an AI provider form (not the desktop-only apps tab) in browser preview.
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog.getByRole('button', { name: 'DeepSeek', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await dialog.getByRole('button', { name: /Local AI apps/ }).click();
    await expect(dialog.getByRole('note')).toContainText(
      'Local AI apps are detected in the NexusAgent desktop app only.',
    );
    await expect(dialog.getByText('Not installed')).toHaveCount(0);
    await expect(dialog.getByText('Desktop app only', { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Re-detect' })).toBeDisabled();
  });
});

test.describe('QA audit fixes (0.20.0)', () => {
  test('toasts render above an open Settings modal', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
          providers: {
            'openai-compatible:toast': {
              apiKey: 'sk-test',
              baseUrl: 'https://toast.test/v1',
              customModel: 'test-model',
              openAiApiStyle: 'chat_completions',
              name: 'Toast Provider',
              preset: 'custom',
              models: [],
            },
          },
        }),
      );
    });
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    await page.route('https://toast.test/v1/models', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: cors })
        : route.fulfill({
            status: 200,
            headers: { ...cors, 'content-type': 'application/json' },
            body: JSON.stringify({ data: [{ id: 'test-model' }] }),
          }),
    );
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: 'Toast Provider', exact: true }).click();
    await dialog.getByRole('button', { name: 'Fetch Models', exact: true }).click();
    const notifications = page.getByRole('region', { name: 'Notifications' });
    await expect(notifications.getByText(/Found 1 model/)).toBeVisible();
    const z = await notifications.evaluate((el) => Number(getComputedStyle(el).zIndex));
    const modalZ = await page
      .locator('#settings-modal-backdrop')
      .evaluate((el) => Number(getComputedStyle(el).zIndex));
    expect(z).toBeGreaterThan(modalZ);
    // Dismiss works while the modal is open.
    await notifications.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(notifications).toHaveCount(0);
  });

  test('subagent @mention names stay readable next to their descriptions', async ({ page }) => {
    await installMockDesktop(page);
    await page.addInitScript(() => {
      const raw = localStorage.getItem('nexus-agent:threads_v1');
      const payload = raw ? JSON.parse(raw) : { activeThreadId: 't', threads: [] };
      payload.threads = payload.threads.map((thread: { id: string; [key: string]: unknown }) =>
        thread.id === payload.activeThreadId
          ? { ...thread, workspacePath: '/home/user/projects/my-app' }
          : thread,
      );
      localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(payload));
      localStorage.setItem(
        'nexus-agent:workspace_v1',
        JSON.stringify('/home/user/projects/my-app'),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const composer = page.locator('#composer-input');
    await composer.fill('@');
    const listbox = page.getByRole('listbox', { name: 'Workspace files and subagents' });
    await expect(listbox).toBeVisible();
    const agents = await listbox.locator('button', { hasText: 'Subagent' }).evaluateAll((buttons) =>
      buttons.map((button) => {
        const spans = [...button.querySelectorAll('span')];
        const name = spans.find(
          (span) => span.children.length === 0 && span.textContent?.trim().startsWith('@'),
        );
        return {
          name: name?.textContent?.trim() ?? '',
          truncated: name ? name.scrollWidth > name.clientWidth + 1 : true,
          flexShrink: name ? getComputedStyle(name).flexShrink : '',
        };
      }),
    );
    const names = agents.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['@explore', '@plan', '@general']));
    for (const agent of agents) {
      expect(agent.truncated, `${agent.name} should not be truncated`).toBe(false);
      expect(agent.flexShrink).toBe('0');
    }
  });

  test('Ctrl+K opens the command palette with shortcut keycaps; Ctrl+Shift+K focuses composer', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.keyboard.press('Control+K');
    const palette = page.getByRole('dialog', { name: 'Commands' });
    await expect(palette).toBeVisible();
    await expect(page.locator('#palette-option-cmd-settings kbd')).toHaveText(/(Ctrl|⌘)\+?,/);
    await expect(page.locator('#palette-option-cmd-drawer kbd')).toContainText('Shift+B');
    await expect(page.getByRole('combobox', { name: 'Type a command…' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await page.keyboard.press('Control+Shift+K');
    await expect(page.locator('#composer-input')).toBeFocused();
  });

  test('first run hides premature meters, starter prompts and the Subagents chip', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect(page.locator('#context-meter-btn')).toHaveCount(0);
    await expect(page.locator('#composer-subagents-chip')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Explain this project' })).toHaveCount(0);
    await expect(page.locator('#model-switcher-btn')).toContainText('Choose a model');
    await expect(page.getByText('No model selected')).toBeVisible();
    const titleChoice = page.locator('#nexus-titlebar button', { hasText: 'Choose a model' });
    await expect(titleChoice).toBeVisible();
    const box = await titleChoice.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(31);
    await expect(page.locator('#mode-indicator-btn')).toHaveAttribute(
      'title',
      /Permissions in the composer/,
    );
  });

  test('Settings opens wider on AI providers; OpenRouter quick-add highlights itself and footer is accurate', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const models = Array.from({ length: 30 }, (_, i) => `acme/model-${i}`);
      const modelCatalog = Object.fromEntries(
        models.map((id) => [id, { displayName: `Acme Model ${id.split('-').pop()}`, contextLength: 128000 }]),
      );
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
          providers: {
            'openai-compatible:openrouter': {
              apiKey: 'sk-or-test',
              baseUrl: 'https://openrouter.ai/api/v1',
              customModel: 'openrouter/free',
              openAiApiStyle: 'chat_completions',
              name: 'OpenRouter',
              preset: 'openrouter',
              models: ['openrouter/free', ...models],
              modelCatalog,
            },
          },
        }),
      );
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    // Browser preview opens on an AI provider, not the desktop-only apps tab.
    await expect(dialog.getByRole('button', { name: 'DeepSeek', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const modalBox = await page.locator('#settings-modal').boundingBox();
    expect(modalBox?.width ?? 0).toBeGreaterThanOrEqual(960);

    await dialog.getByRole('button', { name: 'OpenRouter', exact: true }).click();
    await expect(dialog.getByLabel('Filter available models')).toBeVisible();
    const listBox = dialog.locator('div.max-h-64.overflow-y-auto');
    await expect(listBox).toBeVisible();
    expect((await listBox.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(200);

    const addOpenRouter = dialog.locator('#settings-add-openrouter');
    const addCompatible = dialog.getByRole('button', {
      name: 'Add OpenAI-compatible…',
      exact: true,
    });
    await addOpenRouter.click();
    await expect(addOpenRouter).toHaveAttribute('aria-current', 'page');
    await expect(addCompatible).not.toHaveAttribute('aria-current', 'page');
    await expect(dialog.locator('#new-connection-preset')).toHaveValue('openrouter');
    await expect(dialog.getByText('New connections are added after you click Add Connection.')).toBeVisible();
    await expect(dialog.getByText('Changes are saved automatically to this device.')).toHaveCount(0);
    expect(await addOpenRouter.locator('span').last().evaluate((el) => getComputedStyle(el).whiteSpace)).toBe(
      'nowrap',
    );
    const protocol = dialog.locator('select[aria-label="API protocol"]');
    expect(await protocol.locator('option').allTextContents()).toEqual([
      'Chat Completions API',
      'Responses API',
    ]);
  });
});

test.describe('QA audit fixes (0.21.0)', () => {
  test('mobile Agent/Chat access, permissions locked in Chat, no duplicate toast', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const mode = page.locator('#mode-indicator-btn');
    await expect(mode).toBeVisible();
    await expect(mode).toHaveAttribute('aria-label', /Mode: Agent/);
    const permissions = page.locator('select[aria-label="Permissions"]');
    await expect(permissions).toBeEnabled();
    await mode.click();
    await expect(page.locator('#chat-mode-notice')).toBeVisible();
    await expect(permissions).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0);
    await mode.click();
    await expect(page.locator('#chat-mode-notice')).toHaveCount(0);
    await expect(permissions).toBeEnabled();
  });

  test('first-run guards: @ requires folder, /subagent visible, detect/terminal/MCP browser notes', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    const composer = page.locator('#composer-input');
    await composer.fill('@');
    await expect(
      page.getByText('Open a project folder to mention workspace files or subagents.'),
    ).toBeVisible();
    await expect(page.getByRole('listbox', { name: 'Workspace files and subagents' })).toHaveCount(0);

    await composer.fill('/');
    const slash = page.getByRole('listbox', { name: 'Slash commands' });
    await expect(slash).toBeVisible();
    await expect(slash.getByText('/subagent', { exact: true })).toBeVisible();
    await composer.fill('');

    await page.getByRole('button', { name: 'Detect local AI apps', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Notifications' })).toContainText(
      'Local AI apps are detected in the NexusAgent desktop app.',
    );

    await page.locator('#toggle-terminal-btn').click();
    await expect(page.getByText('The terminal runs in the NexusAgent desktop app.')).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    // Background content is inert while a modal is open.
    await expect(page.locator('[inert]')).toHaveCount(1);
    await dialog.getByRole('button', { name: /MCP Servers/ }).click();
    await expect(dialog.getByRole('note')).toContainText(
      'MCP servers are managed by the NexusAgent desktop app.',
    );
    await expect(page.getByRole('button', { name: /Add Playwright Browser/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: /Add Chrome DevTools/ })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Add Server', exact: true })).toBeDisabled();
    await dialog.locator('[aria-label="Close settings"]').click();
    await expect(page.locator('[inert]')).toHaveCount(0);
  });

  test('edit & resend, regenerate, fork and delete message actions work end-to-end', async ({ page }) => {
    await page.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
          providers: {
            'openai-compatible:actions': {
              apiKey: 'sk-test',
              baseUrl: 'https://actions.test/v1',
              customModel: 'test-model',
              openAiApiStyle: 'chat_completions',
              name: 'Actions Provider',
              preset: 'custom',
              models: ['test-model'],
              modelsFetchedAt: now,
            },
          },
        }),
      );
      localStorage.setItem(
        'nexus-agent:threads_v1',
        JSON.stringify({
          activeThreadId: 't-actions',
          threads: [
            {
              id: 't-actions',
              title: 'Actions thread',
              providerId: 'openai-compatible:actions',
              model: 'test-model',
              openAiApiStyle: 'chat_completions',
              providerUnset: false,
              messages: [
                { id: 'u1', role: 'user', content: 'first prompt', createdAt: now - 2000 },
                { id: 'a1', role: 'assistant', providerId: 'openai-compatible:actions', model: 'test-model', content: 'first reply', createdAt: now - 1000 },
              ],
              workspacePath: null,
              createdAt: now - 3000,
              updatedAt: now - 1000,
            },
          ],
        }),
      );
    });
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    const bodies: Array<{ messages?: Array<{ role?: string; content?: string }> }> = [];
    let responseIndex = 0;
    await page.route('https://actions.test/v1/chat/completions', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: cors });
      }
      bodies.push(JSON.parse(route.request().postData() || '{}'));
      const replies = ['fresh answer', 'second answer'];
      const reply = replies[Math.min(responseIndex, replies.length - 1)];
      responseIndex += 1;
      const body = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'text/event-stream' },
        body,
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await expect(page.getByText('first reply')).toBeVisible();

    // Edit & resend the user message.
    await page.getByRole('button', { name: 'Edit & resend' }).click();
    const editBox = page.getByLabel('Edit message');
    await expect(editBox).toHaveValue('first prompt');
    await editBox.fill('edited prompt');
    await page.getByRole('button', { name: 'Save & resend' }).click();
    await expect(page.getByText('fresh answer')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('first reply')).toHaveCount(0);
    const firstBody = bodies[0];
    const firstUserMsgs = (firstBody.messages ?? []).filter((m) => m.role === 'user');
    expect(firstUserMsgs.map((m) => m.content)).toEqual(['edited prompt']);

    // Regenerate the assistant reply.
    await page.getByRole('button', { name: 'Regenerate reply' }).click();
    await expect(page.getByText('second answer')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('fresh answer')).toHaveCount(0);
    expect(bodies.length).toBe(2);

    // Fork from this reply.
    await page.getByRole('button', { name: 'Fork from this reply' }).click();
    const sidebar = page.locator('[aria-label="Threads and workspace"]');
    await expect(sidebar.getByText('Actions thread (fork)')).toBeVisible();
    await expect(page.getByText('second answer')).toBeVisible();

    // Delete the reply in the fork.
    await page.getByRole('button', { name: 'Delete reply' }).click();
    await expect(page.getByText('second answer')).toHaveCount(0);
    await expect(page.getByText('edited prompt')).toBeVisible();
  });

  test('settings verification placement, fetch dedupe, max tokens validity, new-connection test flow', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'nexus-agent:settings_v1',
        JSON.stringify({
          theme: 'dark',
          providers: {
            'openai-compatible:or-verify': {
              apiKey: 'sk-or-valid',
              baseUrl: 'https://openrouter.ai/api/v1',
              customModel: 'openrouter/free',
              openAiApiStyle: 'chat_completions',
              name: 'OpenRouter Verify',
              preset: 'openrouter',
              models: ['openrouter/free', 'acme/paid'],
              modelCatalog: {
                'openrouter/free': { contextLength: 200000 },
                'acme/paid': {
                  displayName: 'Acme Paid Model',
                  contextLength: 1048576,
                  promptPricePerToken: 0.0000003,
                  completionPricePerToken: 0.0000015,
                },
              },
              modelsFetchedAt: Date.now(),
            },
          },
        }),
      );
    });
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    let modelHits = 0;
    await page.route('https://openrouter.ai/api/v1/key', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: cors })
        : route.fulfill({
            status: 200,
            headers: { ...cors, 'content-type': 'application/json' },
            body: JSON.stringify({ data: { label: 'ok' } }),
          }),
    );
    await page.route('https://openrouter.ai/api/v1/models', (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      modelHits += 1;
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({
          data: [
            { id: 'openrouter/free', context_length: 200000, pricing: { prompt: '0', completion: '0' } },
            {
              id: 'acme/paid',
              name: 'Acme Paid Model',
              context_length: 1048576,
              pricing: { prompt: '0.0000003', completion: '0.0000015' },
              architecture: { output_modalities: ['text'] },
            },
          ],
        }),
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: 'OpenRouter Verify', exact: true }).click();

    // Verification badge sits under the API key, before Base URL in the DOM.
    await dialog.getByRole('button', { name: 'Test connection', exact: true }).click();
    const verified = dialog.locator('p', { hasText: /^Verified/ });
    await expect(verified).toBeVisible();
    const verifiedBeforeBaseUrl = await verified.evaluate(
      (node, baseUrl) =>
        Boolean(node.compareDocumentPosition(baseUrl as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
      await dialog.locator('#settings-base-url-input').elementHandle(),
    );
    expect(verifiedBeforeBaseUrl).toBe(true);

    // Fetch Models right after Test connection reuses the fresh catalog.
    await dialog.getByRole('button', { name: 'Fetch Models', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Notifications' })).toContainText(
      'Models were refreshed a moment ago',
    );
    expect(modelHits).toBe(1);
    // Paid price shows direction (input per 1M tokens).
    await expect(dialog.getByText('$0.30/M in')).toBeVisible();
    await expect(dialog.getByText(/OpenRouter’s free tier/)).toBeVisible();

    // Max output tokens default passes HTML5 validation with step 256.
    await dialog.getByRole('tab').count();
    await dialog.locator('#settings-tab-general').click();
    const maxTokens = dialog.locator('#settings-max-output-tokens');
    await expect(maxTokens).toHaveValue('16384');
    await expect(maxTokens).toHaveAttribute('step', '256');
    expect(await maxTokens.evaluate((el) => (el as HTMLInputElement).validity.valid)).toBe(true);
    await expect(dialog.getByText(/Default is 16384/)).toBeVisible();

    // New connection flow: prefilled name, key eye toggle, Test connection before Add.
    await dialog.locator('#settings-add-openrouter').click();
    await expect(dialog.locator('input[aria-label="Connection name"]')).toHaveValue('OpenRouter');
    const newKey = dialog.locator('#new-connection-api-key');
    await expect(newKey).toHaveAttribute('type', 'password');
    await dialog.getByRole('button', { name: 'Test connection', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Enter an API key first.');
    await newKey.fill('sk-or-new');
    await dialog.getByRole('button', { name: 'Show API key' }).click();
    await expect(newKey).toHaveAttribute('type', 'text');
    await dialog.getByRole('button', { name: 'Test connection', exact: true }).click();
    await expect(dialog.getByText(/Connection works — Key accepted/)).toBeVisible();
  });
});
