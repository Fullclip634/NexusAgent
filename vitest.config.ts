import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Use VM-backed workers (native import mechanism) so ESM modules like
    // `@vitest/runner` are never loaded twice due to Windows drive-letter casing.
    pool: 'vmThreads',
  },
});
