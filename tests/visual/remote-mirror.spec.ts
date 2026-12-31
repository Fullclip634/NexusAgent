import { expect, test, type Page } from '@playwright/test';

interface MirrorThread {
  id: string;
  title: string;
  providerId: string;
  model: string;
  openAiApiStyle: string;
  messages: Array<{ id: string; role: string; content: string; createdAt: number }>;
  workspacePath: string | null;
  createdAt: number;
  updatedAt: number;
  permissionMode?: string;
  effort?: string;
  goal?: Record<string, unknown>;
}

interface MirrorSnapshot {
  threads: MirrorThread[];
  activeThreadId: string;
  settings: Record<string, unknown>;
  cliStatuses: unknown[];
  workspacePath: string | null;
  runningThreadIds: string[];
  runStates: Record<string, unknown>;
  pendingApproval: Record<string, unknown> | null;
}

function thread(id: string, title: string, messages: MirrorThread['messages']): MirrorThread {
  const now = Date.now();
  return {
    id,
    title,
    providerId: 'openai-compatible:deepseek',
    model: 'deepseek-flash',
    openAiApiStyle: 'chat_completions',
    messages,
    workspacePath: '/work/demo-app',
    createdAt: now - 9000,
    updatedAt: now - 1000,
  };
}

function makeSnapshot(running = false): MirrorSnapshot {
  const now = Date.now();
  return {
    threads: [
      thread('t1', 'Mirrored desktop chat', [
        { id: 'u1', role: 'user', content: 'Hello from the desktop.', createdAt: now - 4000 },
        {
          id: 'a1',
          role: 'assistant',
          content:
            'This is the real NexusAgent chat view.\n\n- rendered on the phone\n- mirrored from the desktop',
          createdAt: now - 1000,
        },
      ]),
      thread('t2', 'Second desktop thread', [
        { id: 'u2', role: 'user', content: 'Second thread question.', createdAt: now - 8000 },
        { id: 'a2', role: 'assistant', content: 'Answer in the second thread.', createdAt: now - 7000 },
      ]),
    ],
    activeThreadId: 't1',
    settings: {
      theme: 'dark',
      promptMode: 'agentic',
      temperature: 0.2,
      maxTokens: 16384,
      customSystemPrompt: '',
      permissionMode: 'ask',
      providers: {
        'openai-compatible:deepseek': {
          apiKey: 'remote-connected',
          baseUrl: 'https://api.deepseek.com/v1',
          customModel: 'deepseek-flash',
          openAiApiStyle: 'chat_completions',
          name: 'DeepSeek',
          preset: 'deepseek',
          models: ['deepseek-flash'],
        },
      },
      mcpServers: [],
    },
    cliStatuses: [],
    workspacePath: '/work/demo-app',
    runningThreadIds: running ? ['t1'] : [],
    runStates: {},
    pendingApproval: null,
  };
}

interface MirrorHarness {
  snapshot: MirrorSnapshot;
  actions: Array<Record<string, unknown>>;
  offline: boolean;
}

/** Serves the built app as the LAN mirror server would (marker + cookie-auth APIs mocked). */
async function installMirror(page: Page, harness: MirrorHarness) {
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        '<head>',
        '<head><meta name="nexus-remote" content="1">',
      );
      await route.fulfill({
        response,
        body: html,
        headers: { ...response.headers(), 'content-type': 'text/html; charset=utf-8' },
      });
    },
  );
  await page.route('**/api/remote/state', async (route) => {
    if (harness.offline) {
      await route.fulfill({ status: 503, json: { error: 'offline' } });
      return;
    }
    await route.fulfill({ json: harness.snapshot });
  });
  await page.route('**/api/remote/action', async (route) => {
    const action = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
    harness.actions.push(action);
    if (action.type === 'send_message' && typeof action.text === 'string') {
      harness.snapshot.threads[0].messages.push(
        { id: 'u-remote', role: 'user', content: action.text, createdAt: Date.now() },
        {
          id: 'a-remote',
          role: 'assistant',
          content: `Remote reply: ${action.text}`,
          createdAt: Date.now(),
        },
      );
    }
    if (action.type === 'select_thread' && typeof action.threadId === 'string') {
      harness.snapshot = { ...harness.snapshot, activeThreadId: action.threadId };
    }
    if (action.type === 'new_thread') {
      harness.snapshot.threads.unshift(
        thread('t3', 'New Thread', [{ id: 'u3', role: 'user', content: 'Fresh thread.', createdAt: Date.now() }]),
      );
      harness.snapshot = { ...harness.snapshot, activeThreadId: 't3' };
    }
    const activeThread =
      typeof action.threadId === 'string'
        ? harness.snapshot.threads.find((t) => t.id === action.threadId)
        : undefined;
    if (action.type === 'set_permission' && activeThread) {
      activeThread.permissionMode = String(action.mode);
    }
    if (action.type === 'set_model' && activeThread) {
      activeThread.providerId = String(action.providerId);
      activeThread.model = String(action.model);
    }
    if (action.type === 'set_effort' && activeThread) {
      activeThread.effort = String(action.effort) || undefined;
    }
    if (
      action.type === 'send_message' &&
      typeof action.text === 'string' &&
      action.text.startsWith('/goal ')
    ) {
      const objective = action.text.slice('/goal '.length).trim();
      const now = Date.now();
      harness.snapshot.threads[0].goal = {
        objective,
        status: 'active',
        steps: 0,
        createdAt: now,
        updatedAt: now,
      };
      harness.snapshot.threads[0].messages.push({
        id: 'a-goal',
        role: 'assistant',
        content: 'Goal accepted. Checkpoint 1 completed and verified.',
        createdAt: now,
      });
    }
    if (action.type === 'set_prompt_mode') {
      harness.snapshot.settings = { ...harness.snapshot.settings, promptMode: action.mode };
    }
    if (
      action.type === 'approval' &&
      harness.snapshot.pendingApproval &&
      harness.snapshot.pendingApproval.id === action.approvalId
    ) {
      harness.snapshot = { ...harness.snapshot, pendingApproval: null };
    }
    await route.fulfill({ json: { ok: true } });
  });
}

test('phone gets the real NexusAgent UI mirrored from the desktop and forwards actions', async ({
  page,
}) => {
  const harness: MirrorHarness = { snapshot: makeSnapshot(), actions: [], offline: false };
  await installMirror(page, harness);

  await page.goto('/');
  await expect(page.locator('#model-switcher-btn')).toBeVisible();

  // It is the real app shell: sidebar, thread list, chat messages and composer —
  // not the old text-only remote page.
  await expect(page.getByText('Mirrored desktop chat').first()).toBeVisible();
  await expect(page.getByText('Hello from the desktop.')).toBeVisible();
  await expect(page.getByText('This is the real NexusAgent chat view.')).toBeVisible();
  await expect(page.locator('#composer-input')).toBeVisible();
  await expect(page.locator('pre#log')).toHaveCount(0);
  // Desktop threads are listed for switching.
  await expect(page.getByText('Second desktop thread').first()).toBeVisible();

  // Sending happens through the real composer and is forwarded to the desktop.
  await page.locator('#composer-input').fill('Ping from the phone');
  await page.locator('#send-message-btn').click();
  await expect.poll(() => harness.actions.some((a) => a.type === 'send_message')).toBe(true);
  expect(harness.actions.find((a) => a.type === 'send_message')?.text).toBe('Ping from the phone');

  // The desktop processes it; the next snapshot poll updates the same chat view.
  await expect(page.getByText('Remote reply: Ping from the phone')).toBeVisible({
    timeout: 10_000,
  });

  // `/goal` typed on the phone is sent to the desktop like any prompt; the mirrored
  // thread then shows the durable goal strip the desktop stored on the thread.
  await page.locator('#composer-input').fill('/goal make no mistakes research everything');
  await page.locator('#send-message-btn').click();
  await expect
    .poll(() =>
      harness.actions.some(
        (a) => a.type === 'send_message' && a.text === '/goal make no mistakes research everything',
      ),
    )
    .toBe(true);
  const goalStrip = page.locator('[data-testid="goal-strip"]');
  await expect(goalStrip).toBeVisible({ timeout: 10_000 });
  await expect(goalStrip).toContainText('Goal · active · checkpoint 0/25');
  await expect(goalStrip).toContainText('make no mistakes research everything');
  await expect(page.getByText('Goal accepted. Checkpoint 1 completed and verified.')).toBeVisible();

  // Permission mode chosen on the phone is sent to the desktop for this thread.
  const permissions = page.getByLabel('Permissions');
  await expect(permissions).toHaveValue('ask');
  await permissions.selectOption('plan');
  await expect
    .poll(() => harness.actions.find((a) => a.type === 'set_permission'))
    .toEqual({ type: 'set_permission', threadId: 't1', mode: 'plan' });
  // The desktop applied it; the phone shows the synced value after the next snapshot.
  await expect(permissions).toHaveValue('plan', { timeout: 10_000 });

  // Agent/Chat mode switches on the phone are sent to the desktop too.
  const modeButton = page.locator('#mode-indicator-btn');
  await expect(modeButton).toHaveAttribute('aria-label', /Mode: Agent/);
  await modeButton.click();
  await expect
    .poll(() => harness.actions.find((a) => a.type === 'set_prompt_mode'))
    .toEqual({ type: 'set_prompt_mode', mode: 'chat' });
  await expect(modeButton).toHaveAttribute('aria-label', /Mode: Chat/, { timeout: 10_000 });
  await modeButton.click();
  await expect
    .poll(() =>
      harness.actions.filter((a) => a.type === 'set_prompt_mode').map((a) => a.mode),
    )
    .toEqual(['chat', 'agentic']);
  await expect(modeButton).toHaveAttribute('aria-label', /Mode: Agent/, { timeout: 10_000 });

  // The model menu is read-only for provider settings on the phone: models can be
  // picked (synced) but custom model IDs / API keys are desktop-only.
  await page.locator('#model-switcher-btn').click();
  const modelMenu = page.getByRole('dialog', { name: /Models|model/i }).first();
  await expect(modelMenu).toBeVisible();
  await expect(
    modelMenu.getByText('Custom models and API keys are managed on the desktop app.'),
  ).toBeVisible();
  await expect(modelMenu.locator('input[aria-label^="Add a custom model ID"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(modelMenu).toBeHidden();

  // Approval prompts are mirrored and the phone's answer is bound to that request id.
  harness.snapshot = {
    ...harness.snapshot,
    pendingApproval: {
      id: 'apr-1',
      toolName: 'run_command',
      title: 'Run npm test',
      detail: 'npm test -- --run',
      actionLabel: 'Run a command',
    },
  };
  const approvalDialog = page.getByRole('dialog', { name: 'Approve agent tool call' });
  await expect(approvalDialog).toBeVisible({ timeout: 10_000 });
  await approvalDialog.getByRole('button', { name: 'Allow once' }).click();
  await expect
    .poll(() => harness.actions.find((a) => a.type === 'approval'))
    .toEqual({ type: 'approval', approvalId: 'apr-1', choice: 'allow' });
  await expect(approvalDialog).toBeHidden({ timeout: 10_000 });

  // Stop appears while the desktop run is active and forwards the stop action.
  harness.snapshot = { ...harness.snapshot, runningThreadIds: ['t1'] };
  await expect(page.locator('#stop-stream-btn')).toBeVisible({ timeout: 10_000 });
  await page.locator('#stop-stream-btn').click();
  await expect.poll(() => harness.actions.some((a) => a.type === 'stop')).toBe(true);

  // Thread management buttons forward to the desktop too.
  harness.snapshot = { ...harness.snapshot, runningThreadIds: [] };
  await page.getByRole('button', { name: 'New Thread' }).first().click();
  await expect.poll(() => harness.actions.some((a) => a.type === 'new_thread')).toBe(true);
  await expect(page.getByText('Fresh thread.')).toBeVisible({ timeout: 10_000 });
});

test.describe('mirrored UI on a phone-sized screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('fits the viewport, keeps the composer usable and switches threads from the overlay', async ({
    page,
  }) => {
    const harness: MirrorHarness = { snapshot: makeSnapshot(), actions: [], offline: false };
    await installMirror(page, harness);
    await page.goto('/');
    await expect(page.locator('#composer-input')).toBeVisible();
    await expect(page.getByText('Hello from the desktop.')).toBeVisible();

    const layout = await page.evaluate(() => {
      const composer = document.querySelector('#composer-input')!.getBoundingClientRect();
      const send = document.querySelector('#send-message-btn')!.getBoundingClientRect();
      const titlebar = document.querySelector('#nexus-titlebar')!.getBoundingClientRect();
      const composerBox = document.querySelector('#nexus-composer')!.getBoundingClientRect();
      const style = getComputedStyle(document.querySelector('#composer-input')!);
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        composerBottom: Math.round(composer.bottom),
        composerBoxBottom: Math.round(composerBox.bottom),
        sendWidth: Math.round(send.width),
        sendHeight: Math.round(send.height),
        titlebarHeight: Math.round(titlebar.height),
        composerFontSize: style.fontSize,
      };
    });
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
    expect(layout.composerBottom).toBeLessThanOrEqual(layout.innerHeight);
    expect(layout.composerBoxBottom).toBeLessThanOrEqual(layout.innerHeight);
    expect(layout.sendWidth).toBeGreaterThanOrEqual(24);
    expect(layout.sendHeight).toBeGreaterThanOrEqual(24);
    expect(layout.titlebarHeight).toBeLessThanOrEqual(48);
    // 16px keeps iOS from zooming the page when the composer gets focus.
    expect(layout.composerFontSize).toBe('16px');

    // The sidebar starts collapsed on a phone; the overlay lists desktop threads.
    await expect(page.getByRole('dialog', { name: 'Threads and workspace' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show sidebar' }).click();
    const sidebar = page.getByRole('dialog', { name: 'Threads and workspace' });
    await expect(sidebar).toBeVisible();
    await sidebar.getByRole('button', { name: /^Second desktop thread/ }).click();
    await expect
      .poll(() => harness.actions.some((a) => a.type === 'select_thread' && a.threadId === 't2'))
      .toBe(true);
    // The desktop switches threads; the phone follows on the next snapshot.
    await expect(page.getByText('Answer in the second thread.')).toBeVisible({ timeout: 10_000 });
  });

  test('shows a persistent banner while the desktop is unreachable and clears it on reconnect', async ({
    page,
  }) => {
    const harness: MirrorHarness = { snapshot: makeSnapshot(), actions: [], offline: false };
    await installMirror(page, harness);
    await page.goto('/');
    await expect(page.getByText('Hello from the desktop.')).toBeVisible();
    await expect(page.locator('[data-testid="remote-disconnected-banner"]')).toHaveCount(0);

    harness.offline = true;
    const banner = page.locator('[data-testid="remote-disconnected-banner"]');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('Remote desktop unreachable');
    // The last mirrored conversation stays readable (not blanked) while offline.
    await expect(page.getByText('Hello from the desktop.')).toBeVisible();

    harness.offline = false;
    await expect(banner).toHaveCount(0, { timeout: 10_000 });
  });

  test('Settings are read-only on the phone and never accept API keys', async ({ page }) => {
    const harness: MirrorHarness = { snapshot: makeSnapshot(), actions: [], offline: false };
    await installMirror(page, harness);
    await page.goto('/');
    await expect(page.locator('#composer-input')).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('data-testid', 'remote-settings-notice');
    await expect(dialog).toContainText('Settings are managed on the desktop');
    await expect(dialog).toContainText('API keys are never accepted or shown from remote control.');
    // No editable settings surface at all on the phone: no fields, no tabs, no key inputs.
    await expect(dialog.locator('input, textarea, select')).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    await expect(dialog.locator('#settings-tab-automation')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Connection' })).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
  });
});
