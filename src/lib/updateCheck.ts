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

export async function checkLatestRelease(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<UpdateCheckResult | null> {
  try {
    const res = await fetchImpl(RELEASES_LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { tag_name?: string; html_url?: string };
    if (!data.tag_name || !data.html_url) return null;
    const currentVersion = __APP_VERSION__ || '0.2.0';
    return {
      version: data.tag_name.replace(/^v/i, ''),
      url: data.html_url,
      hasUpdate: isNewerVersion(currentVersion, data.tag_name),
    };
  } catch {
    return null;
  }
}
