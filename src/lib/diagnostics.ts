/**
 * Pure builder for the Diagnostics report (Settings → Diagnostics): what
 * version is running, where, which connections are configured and verified,
 * which local AI apps are detected, and the recent user-visible errors.
 *
 * Security contract: API keys never enter the input. Callers pass only
 * booleans/status strings, and every free-text field (error messages, labels,
 * paths) is still passed through `redactSecrets` before it is written.
 */

import type { ConnectionCheck } from '../types';

export interface DiagnosticsErrorEntry {
  at: number;
  message: string;
}

export interface DiagnosticsProviderRow {
  id: string;
  label: string;
  kind: 'api' | 'cli';
  /** True when a credential is present (never the credential itself). */
  configured: boolean;
  check: ConnectionCheck | null;
  model: string | null;
}

export interface DiagnosticsCliRow {
  label: string;
  installed: boolean;
  auth: string;
  version: string | null;
  /** True while the placeholder row has never been probed (checkedAt === 0). */
  pending?: boolean;
}

export interface DiagnosticsRuntimeInfo {
  desktop: boolean;
  os: string | null;
  arch: string | null;
  runtimeVersion: string | null;
  mcpSupported: boolean | null;
}

export interface DiagnosticsInput {
  appVersion: string;
  runtime: DiagnosticsRuntimeInfo;
  keychain: { available: boolean; backend: string | null };
  workspacePath: string | null;
  providers: DiagnosticsProviderRow[];
  clis: DiagnosticsCliRow[];
  /** Last local-AI-app detection failure, when detection itself failed. */
  cliDetectionError?: string | null;
  activeModel: { provider: string; model: string } | null;
  recentErrors: DiagnosticsErrorEntry[];
  now?: number;
}

export function redactSecrets(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}\b/g, '[redacted-token]')
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{8,})\b/g, '[redacted-token]')
    .replace(/\b(AIza[0-9A-Za-z_-]{20,})\b/g, '[redacted-key]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, '$1[redacted]')
    .replace(/([?&](?:api[_-]?key|key|token|access_token)=)[^&\s]+/gi, '$1[redacted]');
}

function iso(at: number): string {
  try {
    return new Date(at).toISOString();
  } catch {
    return String(at);
  }
}

function describeCheck(check: ConnectionCheck | null): string {
  if (!check) return 'not checked';
  const when = iso(check.checkedAt);
  if (check.state === 'ok') {
    const detail = check.detail ? ` — ${check.detail}` : '';
    return `verified ${when}${detail}`;
  }
  const detail = check.detail ? `: ${check.detail}` : '';
  return `failed ${when}${detail}`;
}

export function buildDiagnosticsReport(input: DiagnosticsInput): string {
  const now = input.now ?? Date.now();
  const lines: string[] = [];
  lines.push('NexusAgent diagnostics');
  lines.push(`Generated: ${iso(now)}`);
  lines.push(`App version: ${input.appVersion}`);
  lines.push(
    `Runtime: ${input.runtime.desktop ? 'Desktop (Tauri)' : 'Browser preview'}`,
  );
  lines.push(
    `Platform: ${input.runtime.os ?? 'unknown'}/${input.runtime.arch ?? 'unknown'} · runtime ${
      input.runtime.runtimeVersion ?? input.appVersion
    } · MCP bridge: ${
      input.runtime.mcpSupported === null
        ? 'unknown'
        : input.runtime.mcpSupported
          ? 'supported'
          : 'unavailable'
    }`,
  );
  lines.push(`Workspace: ${input.workspacePath ?? '(none)'}`);
  lines.push(
    `Keychain: ${input.keychain.available ? 'available' : 'unavailable'}${
      input.keychain.backend ? ` (${input.keychain.backend})` : ''
    }`,
  );
  lines.push(
    `Active model: ${
      input.activeModel
        ? `${input.activeModel.provider} · ${input.activeModel.model}`
        : '(none)'
    }`,
  );
  lines.push('');
  lines.push(`AI connections (${input.providers.length}):`);
  if (input.providers.length === 0) {
    lines.push('- (none configured)');
  } else {
    for (const row of input.providers) {
      const kind = row.kind === 'cli' ? 'CLI' : 'API';
      const key = row.kind === 'cli'
        ? row.configured
          ? 'installed'
          : 'not installed'
        : row.configured
          ? 'key: present'
          : 'key: missing';
      const model = row.model ? ` · model: ${row.model}` : '';
      lines.push(
        `- [${kind}] ${row.label} — ${key} — check: ${describeCheck(row.check)}${model}`,
      );
    }
  }
  lines.push('');
  lines.push(`Local AI apps (${input.clis.length}):`);
  if (input.clis.length === 0) {
    lines.push('- (none detected)');
  } else {
    for (const cli of input.clis) {
      if (cli.pending) {
        // A placeholder row has never been probed; reporting it as "not
        // installed" would send bug reports chasing a detection failure.
        lines.push(`- ${cli.label}: detection pending (not checked yet)`);
        continue;
      }
      lines.push(
        `- ${cli.label}: ${cli.installed ? 'installed' : 'not installed'}${
          cli.version ? ` (${cli.version})` : ''
        } · auth: ${cli.auth}`,
      );
    }
  }
  if (input.cliDetectionError) {
    lines.push(`- detection failed: ${input.cliDetectionError}`);
  }
  lines.push('');
  lines.push(`Recent errors (${input.recentErrors.length}):`);
  if (input.recentErrors.length === 0) {
    lines.push('- (none)');
  } else {
    for (const entry of input.recentErrors) {
      lines.push(`- ${iso(entry.at)} ${entry.message}`);
    }
  }
  return redactSecrets(lines.join('\n'));
}
