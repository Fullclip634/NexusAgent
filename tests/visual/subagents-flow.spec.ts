/*
 * End-to-end verification of the nested subagent loop: mocked desktop bridge +
 * mocked OpenAI-compatible SSE (parent Agent call → subagent tool call → summary
 * → parent answer). Also covers the failing-subagent path.
 */
import { test, expect, type Page } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sse = (events: unknown[]) =>
  events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') +
  '\n\n';

const toolCallSSE = (id: string, name: string, args: unknown) =>
  `data: ${JSON.stringify({
    choices: [
      {
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
  })}\n\ndata: ${JSON.stringify({
    choices: [{ delta: {}, finish_reason: 'tool_calls' }],
  })}\n\ndata: [DONE]\n\n`;

const textSSE = (text: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content: text } }] })}\n\n` +
  `data: ${JSON.stringify({
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  })}\n\n` +
  'data: [DONE]\n\n';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
};

async function setup(page: Page, options: { subagentsAuto?: boolean } = {}) {
  await installMockDesktop(page);
  await page.addInitScript((subagentsAuto: boolean) => {
    const now = Date.now();
    localStorage.setItem(
      'nexus-agent:settings_v1',
      JSON.stringify({
        theme: 'dark',
        subagentsAuto,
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
        activeThreadId: 't-sub',
        threads: [
          {
            id: 't-sub',
            title: 'Health route research',
            providerId: 'openai-compatible:demo',
            model: 'demo-model',
            messages: [],
            workspacePath: '/home/user/projects/my-app',
            createdAt: now - 60_000,
            updatedAt: now - 60_000,
          },
        ],
      }),
    );
    localStorage.setItem('nexus-agent:workspace_v1', JSON.stringify('/home/user/projects/my-app'));

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const internals = (window as any).__TAURI_INTERNALS__;
    if (!internals) return;
    const origTransform = internals.transformCallback;
    const channelCallbacks = new Map<number, (payload: unknown) => void>();
    internals.transformCallback = (cb: (payload: unknown) => void, once = false) => {
      const id = origTransform(cb, once);
      channelCallbacks.set(id, cb);
      return id;
    };
    const b64ToBytes = (b64: string) => {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    };
    const bytesToB64 = (bytes: Uint8Array) => {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };
    const origInvoke = internals.invoke;
    internals.invoke = async (cmd: string, args?: Record<string, any>) => {
      if (cmd === 'read_workspace_file_safe') {
        return 'export function app() {}\n\napp.get("/health", (_req, res) => {\n  res.json({ status: "ok" });\n});\n';
      }
      if (cmd === 'api_http_fetch') {
        const channelId = Number(
          args?.onEvent && typeof args.onEvent === 'object'
            ? args.onEvent.id
            : String(args?.onEvent ?? '').split(':')[1],
        );
        let index = 0;
        const send = (message: unknown) => {
          const cb = channelCallbacks.get(channelId);
          if (cb) cb({ index: index++, message });
        };
        (async () => {
          try {
            const init: RequestInit = { method: args?.method || 'GET' };
            if (Array.isArray(args?.headers)) init.headers = args.headers;
            if (args?.bodyBase64) init.body = b64ToBytes(args.bodyBase64);
            const res = await fetch(args.url, init);
            send({
              type: 'head',
              status: res.status,
              statusText: res.statusText,
              headers: [...res.headers.entries()],
            });
            const reader = res.body?.getReader();
            if (reader) {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) send({ type: 'data', data: bytesToB64(value) });
              }
            }
            send({ type: 'end' });
          } catch (err) {
            send({ type: 'error', message: String((err as Error)?.message ?? err) });
          }
        })();
        return null;
      }
      return origInvoke(cmd, args);
    };
  }, Boolean(options.subagentsAuto));
}

type CapturedBody = {
  messages?: Array<{ role?: string; content?: unknown; tool_calls?: unknown }>;
  tools?: Array<{ function?: { name?: string } }>;
};

test.describe('subagent end-to-end flow', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('parent model delegates via Agent tool and the nested loop returns a summary', async ({ page }) => {
    const errs: string[] = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
    await setup(page);
    const bodies: CapturedBody[] = [];
    await page.route('https://example.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (!req.url().endsWith('/chat/completions')) return route.abort();
      const body = JSON.parse(req.postData() || '{}') as CapturedBody;
      bodies.push(body);
      const n = bodies.length;
      const headers = { ...CORS, 'content-type': 'text/event-stream' };
      if (n === 1) {
        return route.fulfill({
          status: 200,
          headers,
          body: toolCallSSE('call-agent-1', 'Agent', {
            subagent_type: 'explore',
            description: 'Find the health route',
            prompt: 'Find the /health route in src/server.ts and report the file and line.',
          }),
        });
      }
      if (n === 2) {
        // Subagent turn 1: read a file.
        return route.fulfill({
          status: 200,
          headers,
          body: toolCallSSE('call-read-1', 'read_file', { path: 'src/server.ts' }),
        });
      }
      if (n === 3) {
        // Subagent turn 2: final summary (delayed so the running strip is observable).
        await sleep(1800);
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('Found the /health route in src/server.ts at line 3.'),
        });
      }
      if (n === 4) {
        // Parent turn 2: final answer with the summary.
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('The /health route is defined in src/server.ts (line 3).'),
        });
      }
      return route.abort();
    });

    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await page.locator('#composer-input').fill('@explore find the health route');
    await page.locator('#send-message-btn').click();

    // While the subagent runs, the Active agents strip shows name, model, elapsed time and Stop.
    const strip = page.locator('#active-subagents-strip');
    await expect(strip).toBeVisible({ timeout: 8000 });
    await expect(strip).toContainText('Subagent · explore');
    await expect(strip).toContainText('demo-model');
    await expect(strip).toContainText(/\d+s/);
    await expect(strip.getByRole('button', { name: 'Stop Subagent · explore' })).toBeVisible();

    await expect(page.getByText('The /health route is defined in src/server.ts (line 3).')).toBeVisible({ timeout: 12000 });
    await expect(strip).toHaveCount(0);

    // 1. Parent turn 1 offered the Agent tool restricted to the mentioned agent.
    const parentTools = (bodies[0].tools ?? []).map((t) => t.function?.name);
    expect(parentTools).toContain('Agent');
    expect(parentTools).toEqual(expect.arrayContaining(['read_file', 'write_file', 'run_command']));

    // 2. Subagent request: fresh context (system + one user task), read-only explore tools (no Agent).
    const subBody = bodies[1];
    const subTools = (subBody.tools ?? []).map((t) => t.function?.name);
    expect(subTools).toEqual([
      'read_file',
      'list_files',
      'search_files',
      'web_search',
      'web_fetch',
    ]);
    expect(subTools).not.toContain('Agent');
    expect(subTools).not.toContain('write_file');
    const subSystem = String(subBody.messages?.[0]?.content ?? '');
    expect(subSystem).toContain('"explore" subagent');
    expect(subSystem).toContain('isolated context');
    expect(subSystem).toContain('Do not spawn or delegate to other subagents');
    expect(subSystem).toContain('Workspace folder: /home/user/projects/my-app');
    const subUserMsgs = (subBody.messages ?? []).filter((m) => m.role === 'user');
    expect(subUserMsgs).toHaveLength(1);
    expect(String(subUserMsgs[0].content)).toContain('Find the /health route in src/server.ts');

    // 3. Subagent turn 2 received the read_file result.
    const subTurn2 = bodies[2];
    const readResult = (subTurn2.messages ?? []).find((m) => m.role === 'tool');
    expect(String(readResult?.content ?? '')).toContain('app.get("/health"');

    // 4. Parent turn 2 received the subagent summary as the Agent tool result.
    const parentTurn2 = bodies[3];
    const agentResult = (parentTurn2.messages ?? []).find((m) => m.role === 'tool');
    expect(String(agentResult?.content ?? '')).toContain('Found the /health route in src/server.ts at line 3.');

    // 5. UI: activity row → expand → task & result summary.
    await page
      .locator('button[aria-expanded]')
      .filter({ hasText: /Activity/ })
      .first()
      .click();
    const subRow = page.getByRole('button', { name: /Subagent · explore/ }).first();
    await expect(subRow).toBeVisible();
    await expect(subRow.locator('svg.lucide-bot').first()).toBeVisible();
    await subRow.click();
    await expect(page.getByText('Find the /health route in src/server.ts and report the file and line.')).toBeVisible();
    await expect(page.getByText(/Found the \/health route in src\/server\.ts at line 3\./)).toBeVisible();
    expect(errs).toEqual([]);
  });

  test('Stop cancels one running subagent and the parent continues with the stopped result', async ({ page }) => {
    await setup(page);
    const bodies: CapturedBody[] = [];
    await page.route('https://example.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (!req.url().endsWith('/chat/completions')) return route.abort();
      bodies.push(JSON.parse(req.postData() || '{}') as CapturedBody);
      const n = bodies.length;
      const headers = { ...CORS, 'content-type': 'text/event-stream' };
      if (n === 1) {
        return route.fulfill({
          status: 200,
          headers,
          body: toolCallSSE('call-agent-stop', 'Agent', {
            subagent_type: 'explore',
            description: 'Long research',
            prompt: 'Search the whole repository.',
          }),
        });
      }
      if (n === 2) {
        // Subagent first turn hangs long enough for the user to stop it.
        await sleep(5000);
        return route.fulfill({ status: 200, headers, body: textSSE('too late') }).catch(() => undefined);
      }
      if (n === 3) {
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('Okay, I stopped the subagent and continued without it.'),
        });
      }
      return route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await page.locator('#composer-input').fill('@explore research everything');
    await page.locator('#send-message-btn').click();

    const strip = page.locator('#active-subagents-strip');
    await expect(strip).toBeVisible({ timeout: 8000 });
    await strip.getByRole('button', { name: 'Stop Subagent · explore' }).click();
    await expect(page.getByText('Okay, I stopped the subagent and continued without it.')).toBeVisible({ timeout: 12000 });
    await expect(strip).toHaveCount(0);

    // The parent received the stopped result as a tool error.
    const parentTurn2 = bodies[bodies.length - 1];
    const agentResult = (parentTurn2.messages ?? []).find((m) => m.role === 'tool');
    expect(String(agentResult?.content ?? '')).toContain('Subagent was stopped by the user');

    await page
      .locator('button[aria-expanded]')
      .filter({ hasText: /Activity/ })
      .first()
      .click();
    const subRow = page
      .locator('button[aria-expanded]')
      .filter({ hasText: /Subagent · explore/ })
      .filter({ hasNotText: /Activity ·/ })
      .first();
    await expect(subRow).toBeVisible();
    await expect(subRow).toContainText('Stopped by you');
  });

  test('a failing subagent surfaces an error row and the parent still answers', async ({ page }) => {
    await setup(page);
    const bodies: CapturedBody[] = [];
    await page.route('https://example.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (!req.url().endsWith('/chat/completions')) return route.abort();
      bodies.push(JSON.parse(req.postData() || '{}') as CapturedBody);
      const n = bodies.length;
      const headers = { ...CORS, 'content-type': 'text/event-stream' };
      if (n === 1) {
        return route.fulfill({
          status: 200,
          headers,
          body: toolCallSSE('call-agent-2', 'Agent', {
            subagent_type: 'explore',
            description: 'Impossible audit',
            prompt: 'Audit the auth module.',
          }),
        });
      }
      if (n === 2) {
        // Subagent request fails with an SSE error event.
        return route.fulfill({
          status: 200,
          headers,
          body:
            `data: ${JSON.stringify({ error: { message: 'Subagent model quota exceeded' } })}\n\n` +
            'data: [DONE]\n\n',
        });
      }
      if (n === 3) {
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('The subagent could not finish, so I answered without it.'),
        });
      }
      return route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await page.locator('#composer-input').fill('@explore audit the auth module');
    await page.locator('#send-message-btn').click();
    await expect(
      page.getByText('The subagent could not finish, so I answered without it.'),
    ).toBeVisible({ timeout: 12000 });
    const parentTurn2 = bodies[2];
    const agentResult = (parentTurn2.messages ?? []).find((m) => m.role === 'tool');
    expect(String(agentResult?.content ?? '')).toContain('Subagent failed: Subagent model quota exceeded');

    await page
      .locator('button[aria-expanded]')
      .filter({ hasText: /Activity/ })
      .first()
      .click();
    const subRow = page.getByRole('button', { name: /Subagent · explore/ }).first();
    await expect(subRow).toBeVisible();
    await expect(subRow).toContainText('Subagent model quota exceeded');
  });

  test('background subagents finish after the parent answers and post their result', async ({ page }) => {
    await setup(page);
    await page.route('https://example.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (!req.url().endsWith('/chat/completions')) return route.abort();
      const body = JSON.parse(req.postData() || '{}') as CapturedBody;
      const sys = String(body.messages?.[0]?.content ?? '');
      const headers = { ...CORS, 'content-type': 'text/event-stream' };
      if (sys.includes('subagent inside NexusAgent')) {
        await sleep(1700);
        return route.fulfill({ status: 200, headers, body: textSSE('Background finding: the health route is fine.') });
      }
      if (JSON.stringify(body.messages ?? []).includes('started in the background')) {
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('Started a background subagent; I will report when it finishes.'),
        });
      }
      return route.fulfill({
        status: 200,
        headers,
        body: toolCallSSE('call-agent-bg', 'Agent', {
          subagent_type: 'explore',
          description: 'Background research',
          prompt: 'Research the health route in the background.',
          run_in_background: true,
        }),
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await page.locator('#composer-input').fill('@explore research the health route');
    await page.locator('#send-message-btn').click();

    // The parent answers immediately while the background subagent is still running.
    await expect(
      page.getByText('Started a background subagent; I will report when it finishes.'),
    ).toBeVisible({ timeout: 10000 });
    const strip = page.locator('#active-subagents-strip');
    await expect(strip).toBeVisible();
    await expect(strip).toContainText('Subagent · explore');

    // The result is posted to the thread when it finishes, and the strip clears.
    await expect(page.getByText(/Background subagent · explore/)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Background finding: the health route is fine\./).first()).toBeVisible();
    await expect(strip).toHaveCount(0);

    await page.locator('button[aria-expanded]').filter({ hasText: /Activity/ }).first().click();
    const subRow = page.getByRole('button', { name: /Subagent · explore/ }).first();
    await expect(subRow).toBeVisible();
    await subRow.click();
    await expect(page.getByText(/Background finding: the health route is fine\./).last()).toBeVisible();
    await expect(page.getByText(/background ·/).first()).toBeVisible();
  });

  test('agents with isolation: worktree run in an isolated worktree and report the branch', async ({ page }) => {
    await setup(page);
    const bodies: CapturedBody[] = [];
    await page.route('https://example.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (!req.url().endsWith('/chat/completions')) return route.abort();
      const body = JSON.parse(req.postData() || '{}') as CapturedBody;
      bodies.push(body);
      const sys = String(body.messages?.[0]?.content ?? '');
      const headers = { ...CORS, 'content-type': 'text/event-stream' };
      if (sys.includes('"isolated-fixer" subagent')) {
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('Applied the fix inside the isolated worktree.'),
        });
      }
      if ((body.messages ?? []).some((m) => m.role === 'tool')) {
        return route.fulfill({ status: 200, headers, body: textSSE('Done — the fix is in the worktree.') });
      }
      return route.fulfill({
        status: 200,
        headers,
        body: toolCallSSE('call-agent-wt', 'Agent', {
          subagent_type: 'isolated-fixer',
          description: 'Fix in worktree',
          prompt: 'Fix the bug in an isolated worktree.',
        }),
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await page.locator('#composer-input').fill('@isolated-fixer fix the bug');
    await page.locator('#send-message-btn').click();

    await expect(page.getByText('Done — the fix is in the worktree.')).toBeVisible({ timeout: 10000 });
    const subBody = bodies.find((b) => String(b.messages?.[0]?.content ?? '').includes('"isolated-fixer" subagent'));
    expect(subBody).toBeTruthy();
    const subSystem = String(subBody!.messages?.[0]?.content ?? '');
    expect(subSystem).toContain('Workspace folder: /home/user/projects/.nexus-worktrees/isolated-fixer');
    // Preloaded skills from the agent definition are injected into the subagent prompt.
    expect(subSystem).toContain('--- Skill: deploy-staging ---');
    // The parent tool result reports the isolated worktree instead of touching the main workspace.
    const parentTurn2 = bodies[bodies.length - 1];
    const agentResult = (parentTurn2.messages ?? []).find((m) => m.role === 'tool');
    expect(String(agentResult?.content ?? '')).toContain('Isolated worktree: changes are on branch nexus-agent/isolated-fixer');

    await page.locator('button[aria-expanded]').filter({ hasText: /Activity/ }).first().click();
    const subRow = page.getByRole('button', { name: /Subagent · isolated-fixer/ }).first();
    await expect(subRow).toBeVisible();
    await subRow.click();
    await expect(subRow).toContainText('Worktree nexus-agent/isolated-fixer');
    await expect(subRow).toContainText('(kept)');
    await expect(subRow).toContainText('Isolated worktree: changes are on branch');
  });

  test('subagents can delegate one level deeper (nested subagents, depth limit 2)', async ({ page }) => {
    await setup(page, { subagentsAuto: true });
    const bodies: CapturedBody[] = [];
    await page.route('https://example.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (!req.url().endsWith('/chat/completions')) return route.abort();
      const body = JSON.parse(req.postData() || '{}') as CapturedBody;
      bodies.push(body);
      const sys = String(body.messages?.[0]?.content ?? '');
      const headers = { ...CORS, 'content-type': 'text/event-stream' };
      if (sys.includes('"explore" subagent')) {
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('Nested explore result: 42 routes found.'),
        });
      }
      if (sys.includes('"general" subagent')) {
        if ((body.messages ?? []).some((m) => m.role === 'tool')) {
          return route.fulfill({
            status: 200,
            headers,
            body: textSSE('General summary: nested agent found 42 routes.'),
          });
        }
        return route.fulfill({
          status: 200,
          headers,
          body: toolCallSSE('call-nested-1', 'Agent', {
            subagent_type: 'explore',
            description: 'Count routes',
            prompt: 'Count the routes as a nested subagent.',
          }),
        });
      }
      if ((body.messages ?? []).some((m) => m.role === 'tool')) {
        return route.fulfill({
          status: 200,
          headers,
          body: textSSE('Final answer with nested help.'),
        });
      }
      return route.fulfill({
        status: 200,
        headers,
        body: toolCallSSE('call-agent-nested', 'Agent', {
          subagent_type: 'general',
          description: 'Map routes',
          prompt: 'Map the routes using a nested agent.',
        }),
      });
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await page.locator('#composer-input').fill('map the routes');
    await page.locator('#send-message-btn').click();

    await expect(page.getByText('Final answer with nested help.')).toBeVisible({ timeout: 12000 });
    const generalBody = bodies.find((b) => String(b.messages?.[0]?.content ?? '').includes('"general" subagent'));
    const exploreBody = bodies.find((b) => String(b.messages?.[0]?.content ?? '').includes('"explore" subagent'));
    expect(generalBody).toBeTruthy();
    expect(exploreBody).toBeTruthy();
    // Depth 1 general can nest (Agent advertised + allowed in prompt); depth 2 at the limit cannot.
    const generalTools = (generalBody!.tools ?? []).map((t) => t.function?.name);
    const exploreTools = (exploreBody!.tools ?? []).map((t) => t.function?.name);
    expect(generalTools).toContain('Agent');
    expect(exploreTools).not.toContain('Agent');
    expect(String(generalBody!.messages?.[0]?.content ?? '')).toContain(
      'You may delegate one self-contained subtask to a nested subagent',
    );
    expect(String(exploreBody!.messages?.[0]?.content ?? '')).toContain(
      'Do not spawn or delegate to other subagents',
    );
    const parentTurn2 = bodies[bodies.length - 1];
    const agentResult = (parentTurn2.messages ?? []).find((m) => m.role === 'tool');
    expect(String(agentResult?.content ?? '')).toContain('General summary: nested agent found 42 routes.');

    await page.locator('button[aria-expanded]').filter({ hasText: /Activity/ }).first().click();
    const subRow = page.getByRole('button', { name: /Subagent · general/ }).first();
    await expect(subRow).toBeVisible();
    await subRow.click();
    await expect(subRow).toContainText('Subagent · explore');
    await expect(subRow).toContainText('Count routes');
  });

});
