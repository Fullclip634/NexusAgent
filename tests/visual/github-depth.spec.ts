import { expect, test } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

/**
 * GitHub depth: CI checks, inline review comments and issues. The panel is
 * driven through the real components against the mocked bridge, so these
 * assertions cover the wiring (command names, payload shapes, rendering) that
 * the Rust unit tests cannot see.
 */

const NOW = Date.now();

function githubThread() {
  return {
    activeThreadId: 't-gh',
    threads: [
      {
        id: 't-gh',
        title: 'GitHub thread',
        providerId: 'openai-compatible:deepseek',
        model: 'deepseek-flash',
        openAiApiStyle: 'chat_completions',
        workspacePath: '/home/user/projects/my-app',
        messages: [{ id: 'u1', role: 'user', content: 'ship it', createdAt: NOW - 1000 }],
        createdAt: NOW - 2000,
        updatedAt: NOW - 1000,
      },
    ],
  };
}

async function openGithubPanel(page: import('@playwright/test').Page) {
  await installMockDesktop(page, { threads: githubThread(), github: true });
  await page.goto('/');
  await expect(page.locator('#model-switcher-btn')).toBeVisible();
  await page.locator('#toggle-drawer-btn').click();
  await page.locator('#drawer-tab-github').click();
  await expect(page.getByText('Fullclip634/NexusAgent').first()).toBeVisible();
}

test.describe('GitHub panel depth', () => {
  test('shows a pull request’s CI checks and inline review comments', async ({ page }) => {
    await openGithubPanel(page);

    const row = page.locator('li', { hasText: 'fix: camelCase the attachment payload' });
    await expect(row).toBeVisible();

    await row.getByRole('button', { name: 'Details' }).click();

    await expect(row.getByText('Frontend (build & test)')).toBeVisible();
    await expect(row.getByText('success')).toBeVisible();
    // A run that has not finished reports its status, never a fake conclusion.
    await expect(row.getByText('Rust / Tauri (windows-latest)')).toBeVisible();
    await expect(row.getByText('in progress')).toBeVisible();

    await expect(row.getByText('src-tauri/src/lib.rs:571 · reviewer')).toBeVisible();
    await expect(row.getByText('This needs a contract test.')).toBeVisible();
  });

  test('comments on a pull request, anchored to a line when one is given', async ({ page }) => {
    await openGithubPanel(page);
    const row = page.locator('li', { hasText: 'fix: camelCase the attachment payload' });
    await row.getByRole('button', { name: 'Details' }).click();

    await row
      .getByRole('textbox', { name: 'Comment on pull request #124', exact: true })
      .fill('Good catch.');
    await row
      .getByRole('textbox', { name: 'File path for an inline comment on pull request #124' })
      .fill('src-tauri/src/lib.rs');
    await row
      .getByRole('spinbutton', { name: 'Line number for an inline comment on pull request #124' })
      .fill('571');
    await row.getByRole('button', { name: 'Comment' }).click();

    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            ((window as any).__mockCalls as any[]).filter((c) => c.cmd === 'github_pr_comment')
              .length,
        ),
      )
      .toBe(1);
    const call = await page.evaluate(
      () =>
        ((window as any).__mockCalls as any[]).find((c) => c.cmd === 'github_pr_comment') as any,
    );
    expect(call.args.number).toBe(124);
    expect(call.args.body).toBe('Good catch.');
    expect(call.args.path).toBe('src-tauri/src/lib.rs');
    expect(call.args.line).toBe(571);
  });

  test('sends a conversation comment when no anchor is given', async ({ page }) => {
    await openGithubPanel(page);
    const row = page.locator('li', { hasText: 'fix: camelCase the attachment payload' });
    await row.getByRole('button', { name: 'Details' }).click();

    await row
      .getByRole('textbox', { name: 'Comment on pull request #124', exact: true })
      .fill('Ship it.');
    await row.getByRole('button', { name: 'Comment' }).click();

    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            ((window as any).__mockCalls as any[]).filter((c) => c.cmd === 'github_pr_comment')
              .length,
        ),
      )
      .toBe(1);
    const call = await page.evaluate(
      () =>
        ((window as any).__mockCalls as any[]).find((c) => c.cmd === 'github_pr_comment') as any,
    );
    expect(call.args.path).toBeNull();
    expect(call.args.line).toBeNull();
  });

  test('lists issues and opens a new one', async ({ page }) => {
    await openGithubPanel(page);

    await page.getByRole('tab', { name: /Issues/ }).click();
    await expect(page.getByText('Crash on startup')).toBeVisible();
    await expect(page.getByText('#7 · open · reporter · 2 comments')).toBeVisible();
    await expect(page.getByText('bug')).toBeVisible();

    await page.getByRole('button', { name: 'New issue' }).click();
    await page.getByRole('textbox', { name: 'Issue title' }).fill('Attachment MIME is wrong');
    await page.getByRole('textbox', { name: 'Issue description' }).fill('JPEG sent as PNG.');
    await page.getByRole('button', { name: 'Create issue' }).click();

    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            ((window as any).__mockCalls as any[]).filter((c) => c.cmd === 'github_issue_create')
              .length,
        ),
      )
      .toBe(1);
    const call = await page.evaluate(
      () =>
        ((window as any).__mockCalls as any[]).find((c) => c.cmd === 'github_issue_create') as any,
    );
    expect(call.args.title).toBe('Attachment MIME is wrong');
    expect(call.args.body).toBe('JPEG sent as PNG.');
  });

  test('comments on an issue', async ({ page }) => {
    await openGithubPanel(page);
    await page.getByRole('tab', { name: /Issues/ }).click();

    const row = page.locator('li', { hasText: 'Crash on startup' });
    await row.getByRole('button', { name: 'Comment' }).click();
    await row
      .getByRole('textbox', { name: 'Comment on issue #7', exact: true })
      .fill('Reproduced on Linux.');
    await row.getByRole('button', { name: 'Send comment' }).click();

    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            ((window as any).__mockCalls as any[]).filter((c) => c.cmd === 'github_issue_comment')
              .length,
        ),
      )
      .toBe(1);
    const call = await page.evaluate(
      () =>
        ((window as any).__mockCalls as any[]).find((c) => c.cmd === 'github_issue_comment') as any,
    );
    expect(call.args.number).toBe(7);
    expect(call.args.body).toBe('Reproduced on Linux.');
  });
});
