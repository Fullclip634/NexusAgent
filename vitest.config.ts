import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify('0.2.0'),
  },
  test: {
    // Use VM-backed workers (native import mechanism) so ESM modules like
    // `@vitest/runner` are never loaded twice due to Windows drive-letter casing.
    pool: 'vmThreads',
  },
});
