import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import pkg from './package.json';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target:
      process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    // Monaco core (~2.9 MB) and PDF.js are intentionally lazy-loaded on demand;
    // keep the warning threshold above those optional feature chunks.
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep Rollup's preload helper out of the lazily-loaded Monaco chunks;
          // otherwise the entry statically imports Monaco just to get __vitePreload.
          if (id.includes('vite/preload-helper') || id.includes('vite/modulepreload-polyfill')) {
            return 'vite-helpers';
          }
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('monaco-editor/esm/vs/languages/')) return 'monaco-languages';
          if (id.includes('monaco-editor')) return 'monaco-core';
          if (id.includes('@monaco-editor')) return 'monaco-react';
          if (
            id.includes('react-markdown') ||
            id.includes('remark-') ||
            id.includes('rehype-') ||
            id.includes('highlight.js') ||
            id.includes('micromark') ||
            id.includes('mdast-') ||
            id.includes('unified') ||
            id.includes('hast-') ||
            id.includes('unist-')
          ) {
            return 'markdown-vendor';
          }
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (id.includes('lucide-react')) return 'icons';
          return undefined;
        },
      },
    },
  },
});
