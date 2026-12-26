/**
 * Shared secret-file classification used by tool risk scoring, shell read-only
 * auto-approval, read/write/delete consent, and UI attachment prompts.
 *
 * Keep the rules in sync with `is_secret_file_path` in `src-tauri/src/agent_tools.rs`.
 */
export function isSecretFilePath(relOrName: string): boolean {
  const cleaned = relOrName
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/\\/g, '/')
    .toLowerCase();
  if (!cleaned) return false;
  const base = cleaned.split('/').filter(Boolean).pop() ?? '';

  if (base === '.env' || base.startsWith('.env.') || base === '.envrc') return true;
  if (
    base === '.npmrc' ||
    base === '.pypirc' ||
    base === '.netrc' ||
    base === '.git-credentials' ||
    base === '.pgpass' ||
    base === '.htpasswd'
  ) {
    return true;
  }
  if (
    base === 'credentials' ||
    base === 'credentials.json' ||
    base === 'credentials.yaml' ||
    base === 'credentials.yml' ||
    base === 'secrets.json' ||
    base === 'secrets.yaml' ||
    base === 'secrets.yml'
  ) {
    return true;
  }
  if (cleaned === '.docker/config.json' || cleaned.endsWith('/.docker/config.json')) {
    return true;
  }
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(base)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)([._-].*)?$/.test(base) && !base.endsWith('.pub')) return true;
  return false;
}

const DOTENV_IN_COMMAND_RE =
  /(?:^|[\s"'`=/\\:([])\.env(?:rc)?(?:\.[a-z0-9_-]+)?(?=$|[\s"'`=/\\,.;:)\]&|<>])/i;

function isContentPrintingCommand(command: string): boolean {
  return /(^|\s|;|&&|\|\|)(cat|type|head|tail|grep|findstr|rg|less|more|strings|sed|awk|python|python3|node|powershell|pwsh)(\s|$)/i.test(
    command,
  );
}

/**
 * Returns true when a shell command could read, copy, or modify secret files even
 * when it avoids naming a specific file literally (e.g. `grep -r KEY .`, `cat .*`).
 * Commands matching this must NEVER be treated as read-only auto-approved and must
 * never be covered by session "Always" grants or Full auto auto-approval.
 */
export function commandMayExposeSecrets(command: string): boolean {
  const clean = command.trim();
  if (!clean) return false;

  // Direct .env / .env.local / .envrc path references (not `process.env` or `import.meta.env`).
  if (DOTENV_IN_COMMAND_RE.test(clean)) return true;

  // Recursive content search over directories can read `.env` files inside the workspace.
  // Safe alternative: the `search_files` tool (which skips secret files).
  if (
    /\b(grep)\b[^;&|\n]*\s(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/i.test(clean) ||
    /(^|[\s;&|])rg(\s|$)/i.test(clean) ||
    /\bfindstr\b[^;&|\n]*\/s\b/i.test(clean)
  ) {
    return true;
  }

  const tokens = clean.split(/[\s;|&<>"'()[\]{},]+/).filter(Boolean);
  for (const token of tokens) {
    const variants = token.includes('=') ? [token, ...token.split('=')] : [token];
    for (const variant of variants) {
      if (isSecretFilePath(variant)) return true;
      // Glob patterns targeting secret extensions/names: `*.pem`, `.env*`, `id_rsa*`.
      if (/[*?]/.test(variant)) {
        const collapsed = variant.replace(/\*+/g, '').replace(/\?+/g, 'a');
        if (isSecretFilePath(collapsed)) return true;
        const base = collapsed.split(/[\\/]/).pop() ?? '';
        if (isSecretFilePath(base)) return true;
        if (variant === '.*' || variant === '.*/**') return true;
      }
      // git show HEAD:.env / git diff -- .env style pathspecs.
      const afterColon = variant.split(':').pop();
      if (afterColon && afterColon !== variant && isSecretFilePath(afterColon)) return true;
    }
  }

  if (isContentPrintingCommand(clean) && /(^|\s)\.\*(?:\s|$)/.test(clean)) return true;
  return false;
}
