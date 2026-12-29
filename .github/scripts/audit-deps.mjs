#!/usr/bin/env node
// Dependency audit gate: fails on high/critical production npm advisories,
// except the documented xlsx exceptions (no fixed release exists on npm).
import { spawnSync } from 'node:child_process';

const ALLOWED = new Map([
  ['xlsx', new Set(['GHSA-4r6h-8v6p-xvw6', 'GHSA-5pgg-2g8v-p4x9'])],
]);

const result = spawnSync('npm', ['audit', '--json', '--omit=dev'], {
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
});
let data;
try {
  data = JSON.parse(result.stdout || '{}');
} catch {
  console.error('Could not parse npm audit output.');
  console.error(result.stderr || result.stdout);
  process.exit(1);
}
if (data.error) {
  console.error(`npm audit failed: ${data.error.summary || data.error.message || 'unknown error'}`);
  process.exit(1);
}

const failures = [];
let allowed = 0;
for (const [name, info] of Object.entries(data.vulnerabilities ?? {})) {
  if (!['high', 'critical'].includes(info.severity)) continue;
  const via = Array.isArray(info.via) ? info.via : [];
  const ghsas = via
    .filter((item) => item && typeof item === 'object' && item.url)
    .map((item) => String(item.url).split('/').pop());
  const allowlist = ALLOWED.get(name);
  if (ghsas.length > 0 && allowlist && ghsas.every((id) => allowlist.has(id))) {
    allowed += 1;
    console.log(`ALLOWED ${name} (${info.severity}): ${ghsas.join(', ')} — documented in SECURITY.md`);
    continue;
  }
  const detail = via
    .map((item) => (typeof item === 'string' ? item : item.title || item.url || 'unknown advisory'))
    .join('; ');
  failures.push(`${name} (${info.severity}): ${detail}`);
}

if (failures.length > 0) {
  console.error(`Dependency audit failed with ${failures.length} un-allowlisted high/critical advisor${failures.length === 1 ? 'y' : 'ies'}:`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`Dependency audit passed (${allowed} documented exception${allowed === 1 ? '' : 's'}).`);
