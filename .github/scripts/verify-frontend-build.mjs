#!/usr/bin/env node
// Smoke-checks the production frontend bundle produced by `vite build`.
// Runs in CI right after the build so a broken entry point fails the job
// before any desktop installer is produced.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dist = resolve(process.cwd(), 'dist');
const htmlPath = join(dist, 'index.html');
const failures = [];

if (!existsSync(htmlPath)) {
  failures.push('dist/index.html is missing');
} else {
  const html = readFileSync(htmlPath, 'utf8');
  if (!html.includes('<div id="root">')) {
    failures.push('index.html has no #root mount point');
  }
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  if (scripts.length === 0) {
    failures.push('index.html references no JS bundle');
  }
  for (const src of scripts) {
    const rel = src.replace(/^\//, '');
    if (!existsSync(join(dist, rel))) {
      failures.push(`missing bundle referenced by index.html: ${rel}`);
    }
  }
  if (html.includes('/src/main.tsx')) {
    failures.push('index.html still points at the dev entry');
  }
  // Monaco/PDF are lazy-loaded on demand; they must not be preloaded by index.html.
  if (/rel=["']modulepreload["'][^>]*monaco-(?:core|languages)/i.test(html)) {
    failures.push('index.html eagerly modulepreloads Monaco');
  }
  if (/rel=["']stylesheet["'][^>]*monaco-core/i.test(html)) {
    failures.push('index.html eagerly loads Monaco CSS');
  }
}

const assetsDir = join(dist, 'assets');
if (!existsSync(assetsDir) || readdirSync(assetsDir).length === 0) {
  failures.push('dist/assets is empty');
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`build smoke: ${failure}`);
  process.exit(1);
}
console.log(`build smoke: OK (${statSync(htmlPath).size} bytes index.html)`);
