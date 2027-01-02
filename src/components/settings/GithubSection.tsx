import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Trash2 } from 'lucide-react';
import { toErrorMessage } from '../../lib/errors';
import {
  githubClearToken,
  githubIdentity,
  githubSetToken,
  type GithubIdentity,
} from '../../lib/github';
import { isTauriRuntime } from '../../lib/tauriBridge';

const inputClass =
  'w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]';
const primaryButtonClass =
  'inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] transition-colors hover:bg-[var(--primary-hover)] disabled:opacity-50';
const ghostButtonClass =
  'inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)]/50 hover:text-[var(--text-primary)] disabled:opacity-50';

/**
 * Settings → GitHub: stores one personal access token in the OS keychain.
 * The token is verified against `GET /user` before it is saved and is never
 * written to settings, logs or the repository.
 */
export function GithubSection() {
  const desktop = isTauriRuntime();
  const [identity, setIdentity] = useState<GithubIdentity | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void githubIdentity()
      .then((next) => {
        if (!cancelled) setIdentity(next);
      })
      .catch((err) => {
        if (!cancelled) setError(toErrorMessage(err, 'Could not read the saved GitHub token.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    if (!token.trim()) return;
    setBusy(true);
    setError('');
    try {
      const next = await githubSetToken(token);
      setIdentity(next);
      setToken('');
    } catch (err) {
      setError(toErrorMessage(err, 'GitHub rejected this token.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      setIdentity(await githubClearToken());
    } catch (err) {
      setError(toErrorMessage(err, 'Could not remove the saved token.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-[560px]">
      <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">GitHub</h3>
      <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">
        One token powers fetch, push and pull requests for github.com remotes. Use a classic token
        with the <code className="font-mono">repo</code> scope, or a fine-grained token with
        Contents (read &amp; write) and Pull requests (read &amp; write).
      </p>

      {!desktop && (
        <p className="mt-3 rounded-md border border-[var(--border-subtle)] px-3 py-2 text-[12px] text-[var(--text-muted)]">
          GitHub actions run in the NexusAgent desktop app.
        </p>
      )}

      {identity?.hasToken && (
        <div className="mt-3 flex items-start gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
          <div className="min-w-0 text-[12px] text-[var(--text-secondary)]">
            <div>
              Connected{identity.login ? ` as ${identity.login}` : ''}.
            </div>
            {identity.scopes.length > 0 && (
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Scopes: {identity.scopes.join(', ')}
              </div>
            )}
            {identity.error && (
              <div className="mt-0.5 text-[11px] text-[var(--danger)]">{identity.error}</div>
            )}
          </div>
        </div>
      )}

      <div className="mt-3">
        <label
          htmlFor="github-token-input"
          className="block text-[12px] font-medium text-[var(--text-secondary)]"
        >
          Personal access token
        </label>
        <input
          id="github-token-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={identity?.hasToken ? 'Replace the saved token' : 'ghp_… or github_pat_…'}
          className={`mt-1 ${inputClass}`}
        />
        <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
          Stored in your OS keychain. It is verified before saving and never written to settings,
          logs or the repository.
        </p>
      </div>

      {error && <p className="mt-2 text-[12px] text-[var(--danger)]">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || !desktop || !token.trim()}
          className={primaryButtonClass}
        >
          <KeyRound className="h-3.5 w-3.5" />
          {busy ? 'Verifying…' : 'Verify and save'}
        </button>
        {identity?.hasToken && (
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy || !desktop}
            className={ghostButtonClass}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove token
          </button>
        )}
      </div>
    </div>
  );
}
