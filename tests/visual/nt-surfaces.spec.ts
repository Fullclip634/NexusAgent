import { expect, test } from '@playwright/test';
import { installMockDesktop } from './mockTauri';

/**
 * The audit listed these surfaces as "never tested": the native dialogs
 * (workspace folder, attachment picker, export save dialog), the checkpoints
 * modal, and undo/redo driven from the UI. `mockTauri` now answers
 * `plugin:dialog|open|save` and the workspace file commands against a virtual
 * disk, so these flows run through the real components and the real store.
 */

const NOW = Date.now();

function exportThread() {
  return {
    activeThreadId: 't-export',
    threads: [
      {
        id: 't-export',
        title: 'QA export thread',
        providerId: 'openai-compatible:deepseek',
        model: 'deepseek-flash',
        openAiApiStyle: 'chat_completions',
        messages: [
          { id: 'u1', role: 'user', content: 'Why does login fail?', createdAt: NOW - 2000 },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Because the token expires.',
            model: 'deepseek-flash',
            createdAt: NOW - 1000,
          },
        ],
        workspacePath: null,
        createdAt: NOW - 3000,
        updatedAt: NOW - 1000,
      },
    ],
  };
}

function checkpointThread() {
  return {
    activeThreadId: 't-cp',
    threads: [
      {
        id: 't-cp',
        title: 'Checkpoint thread',
        providerId: 'openai-compatible:deepseek',
        model: 'deepseek-flash',
        openAiApiStyle: 'chat_completions',
        workspacePath: '/ws',
        messages: [
          { id: 'u1', role: 'user', content: 'Add a health endpoint', createdAt: NOW - 3000 },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Added it to both files.',
            model: 'deepseek-flash',
            createdAt: NOW - 2000,
            detectedFiles: [
              {
                relativePath: 'src/server.ts',
                status: 'modified',
                originalContent: 'old-server',
                currentContent: 'new-server',
                isNew: false,
              },
              {
                relativePath: 'src/health.ts',
                status: 'added',
                originalContent: '',
                currentContent: 'new-health',
                isNew: true,
              },
            ],
          },
        ],
        createdAt: NOW - 4000,
        updatedAt: NOW - 2000,
      },
    ],
  };
}

test.describe('export save dialog', () => {
  test('saves the thread as Markdown through the native save dialog', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    await page.evaluate(() => {
      (window as unknown as { __mockDialogSave: string }).__mockDialogSave =
        '/home/jo/exports/qa-export-thread.md';
    });

    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Commands' });
    await palette.getByRole('combobox').fill('markdown');
    await palette.getByRole('option', { name: /Export conversation to Markdown file/ }).click();

    await expect(page.getByText('Conversation saved to qa-export-thread.md.').first()).toBeVisible();

    const dialogCalls = await page.evaluate(
      () => (window as any).__mockDialogCalls as Array<{ kind: string; args: any }>,
    );
    const save = dialogCalls.find((call) => call.kind === 'save');
    expect(save).toBeTruthy();
    const options = JSON.stringify(save?.args ?? {});
    expect(options).toContain('qa-export-thread.md');
    expect(options).toContain('Markdown');
    expect(options).toContain('md');

    const exports = await page.evaluate(() => (window as any).__mockExports as any[]);
    expect(exports).toHaveLength(1);
    expect(exports[0].path).toBe('/home/jo/exports/qa-export-thread.md');
    expect(exports[0].content).toContain('# QA export thread');
    expect(exports[0].content).toContain('## User');
    expect(exports[0].content).toContain('Why does login fail?');
    expect(exports[0].content).toContain('## Assistant (deepseek-flash)');
    expect(exports[0].content).not.toContain('sk-visual-mock');
  });

  test('writes nothing when the save dialog is cancelled', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Commands' });
    await palette.getByRole('combobox').fill('markdown');
    await palette.getByRole('option', { name: /Export conversation to Markdown file/ }).click();

    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            ((window as any).__mockDialogCalls as any[]).filter((c) => c.kind === 'save').length,
        ),
      )
      .toBe(1);
    const exports = await page.evaluate(() => (window as any).__mockExports as any[]);
    expect(exports).toHaveLength(0);
    await expect(page.getByText('Conversation saved to').first()).toHaveCount(0);
  });
});

test.describe('checkpoints and undo/redo', () => {
  test('restores a reply from the checkpoints modal and redoes it', async ({ page }) => {
    await installMockDesktop(page, {
      threads: checkpointThread(),
      files: { 'src/server.ts': 'new-server', 'src/health.ts': 'new-health' },
      filesWorkspace: '/ws',
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    await page.keyboard.press('Control+Shift+H');
    const modal = page.getByRole('dialog', { name: 'Checkpoints and rewind' });
    await expect(modal).toBeVisible();
    await expect(modal.getByText('Reply #2')).toBeVisible();
    await expect(modal.getByText('Applied')).toBeVisible();
    await expect(modal.getByText('· 2 files')).toBeVisible();

    await modal.getByRole('button', { name: 'Restore' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Undo all changes from this reply?' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('Revert 2 files to their content before this reply.');
    await expect(confirm).toContainText('• src/server.ts');
    await expect(confirm).toContainText('• src/health.ts');
    await confirm.getByRole('button', { name: 'Undo all' }).click();

    await expect
      .poll(async () =>
        page.evaluate(() =>
          Array.from((window as any).__mockFiles as Map<string, string>)
            .map(([key, value]) => `${key.split('\u0000').pop()}=${value}`)
            .sort(),
        ),
      )
      .toEqual(['src/server.ts=old-server']);

    // The created file is deleted by the restore, so it must be gone from disk.
    const afterRestore = await page.evaluate(() =>
      Array.from((window as any).__mockFiles as Map<string, string>).map(
        ([key, value]) => `${key.split('\u0000').pop()}=${value}`,
      ),
    );
    expect(afterRestore).toEqual(['src/server.ts=old-server']);

    await expect(modal.getByText('Restored')).toBeVisible();

    await modal.getByRole('button', { name: 'Redo last restore' }).click();
    await expect
      .poll(async () =>
        page.evaluate(() =>
          Array.from((window as any).__mockFiles as Map<string, string>)
            .map(([key, value]) => `${key.split('\u0000').pop()}=${value}`)
            .sort(),
        ),
      )
      .toEqual(['src/health.ts=new-health', 'src/server.ts=new-server']);
  });

  test('previews a checkpoint diff without touching disk', async ({ page }) => {
    await installMockDesktop(page, {
      threads: checkpointThread(),
      files: { 'src/server.ts': 'new-server', 'src/health.ts': 'new-health' },
      filesWorkspace: '/ws',
    });
    await page.goto('/');
    await expect(page.locator('#model-switcher-btn')).toBeVisible();

    await page.keyboard.press('Control+Shift+H');
    const modal = page.getByRole('dialog', { name: 'Checkpoints and rewind' });
    await modal.getByRole('button', { name: 'Show files' }).click();
    // The button's accessible name is its text; the per-file path lives in `title`.
    await modal.getByRole('button', { name: 'Preview diff' }).first().click();

    await expect(page.getByText('Checkpoint preview — left is now, right is after restore')).toBeVisible();
    const files = await page.evaluate(() =>
      Array.from((window as any).__mockFiles as Map<string, string>).map(
        ([key, value]) => `${key.split('\u0000').pop()}=${value}`,
      ),
    );
    expect(files.sort()).toEqual(['src/health.ts=new-health', 'src/server.ts=new-server']);
  });
});

test.describe('native folder picker', () => {
  test('opens the workspace through the OS dialog', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#workspace-chip')).toBeVisible();

    await page.evaluate(() => {
      (window as unknown as { __mockDialogOpen: string }).__mockDialogOpen =
        '/home/jo/projects/nexus';
    });
    await page.locator('#workspace-chip').click();

    await expect(page.getByText('Opened workspace: nexus').first()).toBeVisible();
    const calls = await page.evaluate(() => (window as any).__mockDialogCalls as any[]);
    const open = calls.find((call) => call.kind === 'open');
    expect(open).toBeTruthy();
    const options = JSON.stringify(open?.args ?? {});
    expect(options).toContain('Select Workspace Folder');
    expect(options).toContain('"directory":true');
  });

  test('does nothing when the folder dialog is cancelled', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#workspace-chip')).toBeVisible();
    await page.locator('#workspace-chip').click();
    await expect
      .poll(async () =>
        page.evaluate(
          () => ((window as any).__mockDialogCalls as any[]).filter((c) => c.kind === 'open').length,
        ),
      )
      .toBe(1);
    await expect(page.getByText('Opened workspace:').first()).toHaveCount(0);
  });
});

test.describe('native attachment picker', () => {
  test('attaches a file chosen in the OS dialog', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#attach-context-btn')).toBeVisible();

    await page.evaluate(() => {
      const w = window as any;
      w.__mockDialogOpen = ['/tmp/notes.md'];
      w.__mockExternalFiles = {
        '/tmp/notes.md': {
          name: 'notes.md',
          path: '/tmp/notes.md',
          size: 5,
          mimeType: 'text/markdown',
          kind: 'text',
          text: 'hello',
          base64: null,
        },
      };
    });

    await page.locator('#attach-context-btn').click();
    await page.getByRole('menuitem', { name: /Upload files from computer/ }).click();

    await expect(page.getByText('Attached notes.md').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove attachment notes.md' })).toBeVisible();

    const calls = await page.evaluate(() => (window as any).__mockCalls as any[]);
    const read = calls.find((call) => call.cmd === 'read_external_file');
    expect(read?.args?.path).toBe('/tmp/notes.md');
    const open = (await page.evaluate(() => (window as any).__mockDialogCalls as any[])).find(
      (call) => call.kind === 'open',
    );
    expect(JSON.stringify(open?.args ?? {})).toContain('Attach files');
  });

  test('reports a file the OS dialog returned but Rust cannot read', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#attach-context-btn')).toBeVisible();
    await page.evaluate(() => {
      (window as any).__mockDialogOpen = ['/tmp/missing.md'];
      (window as any).__mockExternalFiles = {};
    });
    await page.locator('#attach-context-btn').click();
    await page.getByRole('menuitem', { name: /Upload files from computer/ }).click();
    // `toErrorMessage` prefers the Rust error text over the fallback.
    await expect(page.getByText(/Cannot read/).first()).toBeVisible();
  });
});

test.describe('clipboard and drag-and-drop attachments', () => {
  test('pasting an image attaches it as a pending image', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    const composer = page.locator('#composer-input');
    await expect(composer).toBeVisible();

    await composer.evaluate((el) => {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
      const file = new File([bytes], 'pasted.png', { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
      );
    });

    await expect(page.getByRole('button', { name: 'Remove image pasted.png' })).toBeVisible();
    const previewSrc = await page.locator('img[alt="pasted.png"]').getAttribute('src');
    expect(previewSrc?.startsWith('data:image/png;base64,')).toBe(true);
  });

  test('dropping a text file anywhere in the window attaches it', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    await expect(page.locator('#composer-input')).toBeVisible();

    await page.evaluate(() => {
      const file = new File(['dropped body'], 'dropped.md', { type: 'text/markdown' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      window.dispatchEvent(
        new DragEvent('dragenter', { dataTransfer: transfer, bubbles: true, cancelable: true }),
      );
      window.dispatchEvent(
        new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
      );
    });

    await expect(page.getByText('Attached dropped.md').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove attachment dropped.md' })).toBeVisible();
  });

  test('refuses an oversize pasted image with a specific message', async ({ page }) => {
    await installMockDesktop(page, { threads: exportThread() });
    await page.goto('/');
    const composer = page.locator('#composer-input');
    await expect(composer).toBeVisible();

    await composer.evaluate((el) => {
      const file = new File([new Uint8Array(1_800_001)], 'huge.png', { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
      );
    });

    await expect(page.getByText('huge.png is too large (max 1.8 MB per image).').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove image huge.png' })).toHaveCount(0);
  });
});
