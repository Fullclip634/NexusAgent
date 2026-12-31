import { expect, test, type Route } from '@playwright/test';

const DESCRIPTION =
  'NexusAgent — Unified desktop AI coding and chat workbench for Claude, OpenAI Codex, Gemini, and local OpenAI-compatible models.';

function makeSnapshot(running: boolean) {
  const now = Date.now();
  return {
    threads: [
      {
        id: 't1',
        title: 'Mirrored desktop chat',
        providerId: 'openai-compatible:deepseek',
        model: 'deepseek-flash',
        openAiApiStyle: 'chat_completions',
        messages: [
          { id: 'u1', role: 'user', content: 'Hello from the desktop.', createdAt: now - 4000 },
          {
            id: 'a1',
            role: 'assistant',
            content: 'This is the real NexusAgent chat view.\n\n- rendered on the phone\n- mirrored from the desktop',
            createdAt: now - 1000,
          },
        ],
        workspacePath: null,
        createdAt: now - 5000,
        updatedAt: now - 1000,
      },
      {
        id: 't2',
        title: 'Second desktop thread',
        providerId: 'openai-compatible:deepseek',
        model: 'deepseek-flash',
        openAiApiStyle: 'chat_completions',
        messages: [],
        workspacePath: null,
        createdAt: now - 9000,
        updatedAt: now - 8000,
      },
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
    workspacePath: null,
    runningThreadIds: running ? ['t1'] : [],
    runStates: {},
    pendingApproval: null,
  };
}

test('phone gets the real NexusAgent UI mirrored from the desktop and forwards actions', async ({
  page,
}) => {
  let snapshot = makeSnapshot(false);
  const actions: Array<Record<string, unknown>> = [];

  // The mirror server injects this marker into the real index.html before serving it.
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
  await page.route('**/api/remote/state', async (route) => route.fulfill({ json: snapshot }));
  await page.route('**/api/remote/action', async (route: Route) => {
    const action = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
    actions.push(action);
    if (action.type === 'send_message' && typeof action.text === 'string') {
      snapshot.threads[0].messages.push(
        { id: 'u-remote', role: 'user', content: action.text, createdAt: Date.now() },
        {
          id: 'a-remote',
          role: 'assistant',
          content: `Remote reply: ${action.text}`,
          createdAt: Date.now(),
        },
      );
    }
    await route.fulfill({ json: { ok: true } });
  });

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
  await expect.poll(() => actions.some((a) => a.type === 'send_message')).toBe(true);
  expect(actions.find((a) => a.type === 'send_message')?.text).toBe('Ping from the phone');

  // The desktop processes it; the next snapshot poll updates the same chat view.
  await expect(page.getByText('Remote reply: Ping from the phone')).toBeVisible({
    timeout: 10_000,
  });

  // Stop appears while the desktop run is active and forwards the stop action.
  snapshot = { ...snapshot, runningThreadIds: ['t1'] };
  await expect(page.locator('#stop-stream-btn')).toBeVisible({ timeout: 10_000 });
  await page.locator('#stop-stream-btn').click();
  await expect.poll(() => actions.some((a) => a.type === 'stop')).toBe(true);

  // Thread management buttons forward to the desktop too.
  snapshot = { ...snapshot, runningThreadIds: [] };
  await page.getByRole('button', { name: 'New Thread' }).first().click();
  await expect.poll(() => actions.some((a) => a.type === 'new_thread')).toBe(true);
  expect(DESCRIPTION.length).toBeGreaterThan(0);
});
