#!/usr/bin/env node
// Builds and merges Tauri updater manifests (`latest.json`) for multi-platform
// releases. Each build job writes a small fragment containing the platform
// entries it produced; the publish job merges them into one manifest.
//
// Usage:
//   node updater-manifest.mjs fragment --version 0.6.0 --repo owner/name \
//     --platform windows-x86_64=path/to/app.exe --out updater-fragment.json
//   node updater-manifest.mjs merge --version 0.6.0 --fragments dist \
//     --notes-file notes.md --out dist/latest.json
//   node updater-manifest.mjs notes --version 0.6.0 --changelog CHANGELOG.md \
//     --out notes.md

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_PLATFORMS = [
  'windows-x86_64',
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-x86_64',
];

export class ManifestError extends Error {}

function readSignature(artifactPath) {
  const sigPath = `${artifactPath}.sig`;
  if (!existsSync(sigPath)) {
    throw new ManifestError(`Missing updater signature: ${sigPath}`);
  }
  const signature = readFileSync(sigPath, 'utf8').trim();
  if (!signature) {
    throw new ManifestError(`Empty updater signature: ${sigPath}`);
  }
  return signature;
}

/**
 * Builds the `platforms` fragment for one or more updater platform keys.
 * A single fragment may map several keys to one artifact; the macOS release
 * builds one fragment per architecture (each with its own `.app.tar.gz`).
 */
export function buildPlatformEntries({ version, repo, platforms }) {
  if (!version) throw new ManifestError('version is required');
  if (!repo || !repo.includes('/')) {
    throw new ManifestError(`repo must look like owner/name, got: ${repo}`);
  }
  if (!platforms || platforms.length === 0) {
    throw new ManifestError('At least one --platform key=artifact is required');
  }
  const entries = {};
  for (const { key, artifactPath } of platforms) {
    if (!key) throw new ManifestError('Platform key is required');
    if (entries[key]) throw new ManifestError(`Duplicate platform key: ${key}`);
    if (!artifactPath || !existsSync(artifactPath)) {
      throw new ManifestError(`Updater artifact not found: ${artifactPath}`);
    }
    const fileName = basename(artifactPath);
    entries[key] = {
      signature: readSignature(artifactPath),
      url: `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(fileName)}`,
    };
  }
  return { platforms: entries };
}

/** Merges fragment objects into a single `latest.json` manifest. */
export function mergeManifest(fragments, { version, notes, pubDate, requiredPlatforms = REQUIRED_PLATFORMS }) {
  if (!version) throw new ManifestError('version is required');
  const platforms = {};
  for (const fragment of fragments) {
    if (!fragment || typeof fragment !== 'object' || !fragment.platforms) {
      throw new ManifestError('Fragment is missing a platforms object');
    }
    for (const [key, entry] of Object.entries(fragment.platforms)) {
      if (platforms[key]) {
        throw new ManifestError(`Platform ${key} appears in more than one fragment`);
      }
      if (!entry || typeof entry.signature !== 'string' || !entry.signature.trim()) {
        throw new ManifestError(`Platform ${key} has no signature`);
      }
      if (!entry.url || typeof entry.url !== 'string') {
        throw new ManifestError(`Platform ${key} has no URL`);
      }
      platforms[key] = { signature: entry.signature, url: entry.url };
    }
  }
  const missing = requiredPlatforms.filter((key) => !platforms[key]);
  if (missing.length > 0) {
    throw new ManifestError(`Missing updater platforms: ${missing.join(', ')}`);
  }
  return {
    version,
    notes: (notes ?? '').trim() || `NexusAgent v${version}.`,
    pub_date: pubDate ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    platforms,
  };
}

/** Extracts the `## [version]` section from CHANGELOG.md. */
export function extractReleaseNotes(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^## \\[v?${escaped}\\].*$`, 'm');
  const match = heading.exec(changelog);
  if (!match) {
    throw new ManifestError(`CHANGELOG.md has no "## [${version}]" section`);
  }
  const start = match.index + match[0].length;
  const rest = changelog.slice(start);
  const next = /^## \[/m.exec(rest);
  const body = (next ? rest.slice(0, next.index) : rest).trim();
  if (!body) {
    throw new ManifestError(`CHANGELOG.md section for ${version} is empty`);
  }
  return body;
}

/** Adds the download table and install/verify guidance to the release notes. */
export function withInstallFooter(notes, version) {
  return `${notes.trim()}

## Downloads

| Platform | File | Notes |
| --- | --- | --- |
| Windows (x64) | \`NexusAgent_${version}_x64-setup.exe\` | NSIS installer; signed when a certificate secret is configured |
| macOS (Apple silicon) | \`NexusAgent_${version}_aarch64.dmg\` | Apple silicon build; unsigned, so right-click → Open the first time |
| macOS (Intel) | \`NexusAgent_${version}_x64.dmg\` | Intel build; unsigned, so right-click → Open the first time |
| Linux (x64) | \`NexusAgent_${version}_amd64.AppImage\` | Portable AppImage; also \`.deb\` for Debian/Ubuntu |

Every asset has a matching \`.sha256\` file and all hashes are collected in \`SHA256SUMS.txt\`.
Installed copies update from **Settings → Check for updates** using the signed \`latest.json\` manifest.

### Verify a download

\`\`\`bash
# macOS / Linux
sha256sum -c NexusAgent_${version}_amd64.AppImage.sha256   # or: shasum -a 256 -c ...
# Windows (PowerShell)
Get-FileHash .\\NexusAgent_${version}_x64-setup.exe -Algorithm SHA256
\`\`\`
`;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      const existing = flags[key];
      flags[key] = existing === undefined ? next : Array.isArray(existing) ? [...existing, next] : [existing, next];
      i += 1;
    }
  }
  return { positional, flags };
}

function parsePlatforms(values) {
  const list = Array.isArray(values) ? values : values === undefined ? [] : [values];
  return list.map((value) => {
    const idx = value.indexOf('=');
    if (idx <= 0) {
      throw new ManifestError(`--platform must be key=artifact, got: ${value}`);
    }
    return { key: value.slice(0, idx), artifactPath: value.slice(idx + 1) };
  });
}

function writeOut(path, content) {
  const target = resolve(path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

function main(argv) {
  const [command, ...rest] = argv;
  const { flags } = parseArgs(rest);
  if (command === 'fragment') {
    const fragment = buildPlatformEntries({
      version: flags.version,
      repo: flags.repo,
      platforms: parsePlatforms(flags.platform),
    });
    const out = writeOut(flags.out ?? 'updater-fragment.json', `${JSON.stringify(fragment, null, 2)}\n`);
    console.log(`Wrote ${out} (${Object.keys(fragment.platforms).join(', ')})`);
    return;
  }
  if (command === 'merge') {
    const dir = resolve(flags.fragments ?? '.');
    if (!existsSync(dir)) throw new ManifestError(`Fragments directory not found: ${dir}`);
    const files = readdirSync(dir)
      .filter((name) => name.startsWith('updater-fragment') && name.endsWith('.json'))
      .sort();
    if (files.length === 0) throw new ManifestError(`No updater fragments found in ${dir}`);
    const fragments = files.map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));
    const notesFile = flags['notes-file'];
    const notes = notesFile ? readFileSync(resolve(notesFile), 'utf8') : '';
    const manifest = mergeManifest(fragments, {
      version: flags.version,
      notes,
      pubDate: flags['pub-date'],
      requiredPlatforms: flags['allow-missing'] ? [] : REQUIRED_PLATFORMS,
    });
    const out = writeOut(flags.out ?? 'latest.json', `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Wrote ${out} (${Object.keys(manifest.platforms).join(', ')})`);
    return;
  }
  if (command === 'notes') {
    const changelog = readFileSync(resolve(flags.changelog ?? 'CHANGELOG.md'), 'utf8');
    const notes = withInstallFooter(extractReleaseNotes(changelog, flags.version), flags.version);
    const out = writeOut(flags.out ?? 'release-notes.md', `${notes}\n`);
    console.log(`Wrote ${out}`);
    return;
  }
  throw new ManifestError(`Unknown command: ${command ?? '(none)'}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
