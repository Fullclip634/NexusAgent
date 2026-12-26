import { defineConfig } from 'vitest/config';
import pkg from './package.json';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    // Use VM-backed workers (native import mechanism) so ESM modules like
    // `@vitest/runner` are never loaded twice due to Windows drive-letter casing.
    pool: 'vmThreads',
  },
});
