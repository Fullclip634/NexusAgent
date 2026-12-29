import { defineConfig } from 'vitest/config';
import pkg from './package.json';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    // Forked workers isolate the module graph per test file. vmThreads can leak
    // vi.mock state between files on low-core machines, producing order-dependent
    // failures; forks also avoid the Windows drive-letter ESM double-load issue.
    pool: 'forks',
    // Playwright screenshot specs live in tests/visual and use @playwright/test,
    // not Vitest.
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
  },
});
