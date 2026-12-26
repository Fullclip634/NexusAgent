import { toErrorMessage } from './errors';

const RELEASES_LATEST_URL =
  'https://api.github.com/repos/Fullclip634/NexusAgent/releases/latest';

export function isNewerVersion(current: string, candidate: string): boolean {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(current);
  const b = parse(candidate);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (y > x) return true;
    if (y < x) return false;
  }
  return false;
}

export interface UpdateCheckResult {
  version: string;
  url: string;
  hasUpdate: boolean;
}

/**
 * Queries GitHub's latest release API. Throws a specific, actionable `Error`
 * on HTTP status, scope, rate-limit, TLS/proxy, or payload failures instead of
 * collapsing every failure into a generic connectivity message.
 */
export async function checkLatestRelease(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
  currentVersion?: string,
): Promise<UpdateCheckResult> {
  const current = currentVersion || __APP_VERSION__ || '0.0.0';
  let res: Response;
  try {
    res = await fetchImpl(RELEASES_LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
  } catch (err) {
    throw new Error(
      `Release check request failed (network, capability scope, or TLS certificate trust): ${toErrorMessage(err)}`,
    );
  }

  if (!res.ok) {
    if (res.status === 403) {
      throw new Error(
        'GitHub returned HTTP 403 (API rate limit exceeded or access forbidden by proxy/firewall).',
      );
    }
    if (res.status === 404) {
      throw new Error('GitHub returned HTTP 404 — no published release was found for this repository.');
    }
    throw new Error(`GitHub Releases API returned HTTP ${res.status} ${res.statusText}`.trim());
  }

  let data: { tag_name?: unknown; html_url?: unknown };
  try {
    data = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
  } catch (err) {
    throw new Error(`Release check returned invalid JSON: ${toErrorMessage(err)}`);
  }
  if (typeof data.tag_name !== 'string' || typeof data.html_url !== 'string' || !data.tag_name || !data.html_url) {
    throw new Error('Release check response was missing `tag_name` or `html_url`.');
  }
  return {
    version: data.tag_name.replace(/^v/i, ''),
    url: data.html_url,
    hasUpdate: isNewerVersion(current, data.tag_name),
  };
}
