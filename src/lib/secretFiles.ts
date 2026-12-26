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

/**
 * Representative secret basenames used to test whether a shell glob pattern
 * (`cat .en*`, `cat .e?v`, `cat .[e]nv`, `cat *`, `type *`) could expand to a
 * secret file on either POSIX shells or Windows `cmd.exe` (where `*` also
 * matches dot-prefixed names).
 */
const SECRET_BASENAMES = [
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.env.test',
  '.envrc',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  '.pgpass',
  '.htpasswd',
  'credentials',
  'credentials.json',
  'credentials.yaml',
  'credentials.yml',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'server.pem',
  'private.key',
  'cert.p12',
  'app.pfx',
  'store.jks',
  'app.keystore',
];

function globToRegExp(pattern: string): RegExp | null {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      out += '.*';
    } else if (ch === '?') {
      out += '.';
    } else if (ch === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end === -1) {
        out += '\\[';
      } else {
        let cls = pattern.slice(i + 1, end);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        out += `[${cls.replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';
  try {
    return new RegExp(out, 'i');
  } catch {
    return null;
  }
}

function globMatchesSecret(pattern: string): boolean {
  const re = globToRegExp(pattern);
  if (!re) return false;
  return SECRET_BASENAMES.some((name) => re.test(name));
}

/** Expands simple shell brace groups (`{.env,.env.local}`, `.e{nv,}`) into alternatives. */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];
  const close = pattern.indexOf('}', open + 1);
  if (close === -1) return [pattern];
  const options = pattern.slice(open + 1, close).split(',');
  if (options.length < 2) return [pattern];
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  const results: string[] = [];
  for (const option of options) {
    for (const expanded of expandBraces(`${prefix}${option}${suffix}`)) {
      results.push(expanded);
      if (results.length >= 32) return results;
    }
  }
  return results;
}

/**
 * True when a single shell word (possibly quoted, braced, or globbed) could
 * name or expand to a secret file: `cat .env`, `cat ".env"`, `cat .e''nv`,
 * `cat .en*`, `cat .e?v`, `cat .[e]nv`, `cat *`, `type .en*`, `.e{nv,}`.
 */
function wordCouldMatchSecret(rawWord: string): boolean {
  const word = rawWord
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/\\/g, '/')
    .toLowerCase();
  if (!word) return false;
  for (const variant of expandBraces(word)) {
    const base = variant.split('/').filter(Boolean).pop() ?? '';
    if (!base) continue;
    if (isSecretFilePath(base)) return true;
    if (/[*?[]/.test(base) && globMatchesSecret(base)) return true;
  }
  return false;
}

function isContentPrintingCommand(command: string): boolean {
  return /(^|\s|;|&&|\|\|)(cat|type|head|tail|grep|findstr|rg|less|more|strings|sed|awk|python|python3|node|powershell|pwsh)(\s|$)/i.test(
    command,
  );
}

/**
 * Commands whose output is only file names/counts (never file contents), so a
 * glob that happens to match a secret name cannot leak its value.
 */
function isMetadataOnlyCommand(command: string): boolean {
  return (
    /^(?:ls|dir|pwd|wc|echo|git\s+(?:status|ls-files|rev-parse))\b/i.test(command) &&
    !/[;&|`]/.test(command)
  );
}

/**
 * Detects recursive content searches, including GNU grep's `-d recurse` /
 * `--directories=recurse` spellings, `rg`, `findstr /s`, and `git grep`.
 */
function hasRecursiveContentSearch(command: string): boolean {
  if (
    /\b(?:grep|egrep|fgrep)\b[^;&|\n]*(?:-[a-zA-Z]*[rR][a-zA-Z]*\b|--recursive\b|--dereference-recursive\b|--directories(?:=|\s+)recurse\b|-d\s*recurse\b)/i.test(
      command,
    )
  ) {
    return true;
  }
  if (/(^|[\s;&|])rg(\s|$)/i.test(command)) return true;
  if (/\bfindstr\b[^;&|\n]*\/s\b/i.test(command)) return true;
  if (/\bgit\s+grep\b/i.test(command)) return true;
  return false;
}

/**
 * Returns true when a shell command could read, copy, or modify secret files even
 * when it avoids naming a specific file literally (e.g. `grep -r KEY .`, `cat .*`,
 * `cat .en*`, `cat .e?v`, `cat .[e]nv`, `grep -d recurse KEY .`).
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
  if (hasRecursiveContentSearch(clean)) return true;

  // Whole shell words catch globs, bracket patterns, quote concatenation and brace
  // expansion that would be destroyed by splitting on those metacharacters below.
  if (!isMetadataOnlyCommand(clean)) {
    const rawWords = clean.split(/[\s;|&<>()`]+/).filter(Boolean);
    for (const rawWord of rawWords) {
      if (wordCouldMatchSecret(rawWord) || wordCouldMatchSecret(rawWord.replace(/["']/g, ''))) {
        return true;
      }
    }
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
