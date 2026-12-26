/**
 * Shared secret-file classification used by tool risk scoring, shell read-only
 * auto-approval, read/write/delete consent, and UI attachment prompts.
 *
 * Keep the rules in sync with `is_secret_file_path` in `src-tauri/src/agent_tools.rs`.
 */

/** Removes trailing dots/spaces (Windows ignores them in path components). */
function normalizeSegment(segment: string): string {
  const trimmed = segment.replace(/[. ]+$/g, '');
  return trimmed || segment;
}

function isSecretCleanedPath(cleaned: string): boolean {
  if (!cleaned) return false;
  const segments = cleaned
    .split('/')
    .filter(Boolean)
    .map(normalizeSegment);
  const base = segments[segments.length - 1] ?? '';
  if (!base) return false;

  if (base === '.env' || base.startsWith('.env.') || base === '.envrc') return true;

  // `.git/config` (and submodule/worktree configs) can embed remote URLs with
  // credentials. File tools already refuse `.git` internals; shell reads must
  // not treat them as harmless.
  const gitIndex = segments.indexOf('.git');
  if (gitIndex !== -1 && segments.length > gitIndex + 1) {
    if (base === 'config' || base === 'config.worktree') return true;
  }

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
  // Terraform state can contain plaintext credentials and provider tokens.
  if (base === 'terraform.tfstate' || base.endsWith('.tfstate') || base.includes('.tfstate.')) {
    return true;
  }
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(base)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)([._-].*)?$/.test(base) && !base.endsWith('.pub')) return true;
  return false;
}

/**
 * Removes POSIX shell quoting and backslash escapes from one shell word.
 * `.\env` and `.e\nv` both collapse to `.env` in a POSIX shell, which is why
 * treating backslashes only as Windows path separators missed them.
 */
function posixUnescapeWord(raw: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else out += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === '\\' && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          out += next;
          i += 1;
        } else {
          // Inside double quotes a backslash before other characters is literal.
          out += ch;
        }
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next !== '\n') out += next;
        i += 1;
      } else {
        out += ch;
      }
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Path interpretations for a shell word/path:
 * - Windows: backslash is a path separator.
 * - POSIX shell: backslash escapes the next character and quotes are removed.
 * Checking both keeps the guard conservative on every platform.
 */
function pathVariants(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const variants = new Set<string>();
  const unquoted = trimmed.replace(/^["']+|["']+$/g, '');
  variants.add(unquoted.replace(/\\/g, '/').toLowerCase());
  const posix = posixUnescapeWord(trimmed).toLowerCase();
  variants.add(posix);
  variants.add(posix.replace(/\\/g, '/'));
  return [...variants].filter(Boolean);
}

export function isSecretFilePath(relOrName: string): boolean {
  for (const variant of pathVariants(relOrName)) {
    if (isSecretCleanedPath(variant)) return true;
  }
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
  'terraform.tfstate',
  'terraform.tfstate.backup',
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
 * True when a single shell word (possibly quoted, braced, escaped, or globbed)
 * could name or expand to a secret file: `cat .env`, `cat ".env"`, `cat .e''nv`,
 * `cat .\env`, `cat .e\nv`, `cat .en*`, `cat .e?v`, `cat .[e]nv`, `cat *`,
 * `type .en*`, `.e{nv,}`.
 */
function wordCouldMatchSecret(rawWord: string): boolean {
  const trimmed = rawWord.trim();
  if (!trimmed) return false;
  for (const word of pathVariants(trimmed)) {
    for (const variant of expandBraces(word)) {
      const segments = variant
        .split('/')
        .filter(Boolean)
        .map(normalizeSegment);
      const base = segments[segments.length - 1] ?? '';
      if (!base) continue;
      if (isSecretCleanedPath(variant)) return true;
      if (/[*?[]/.test(base)) {
        if (globMatchesSecret(base)) return true;
        // Globs inside `.git/` can expand to config/config.worktree.
        const gitIndex = segments.indexOf('.git');
        if (gitIndex !== -1) {
          const re = globToRegExp(base);
          if (re && (re.test('config') || re.test('config.worktree'))) return true;
        }
      }
    }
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

/** Splits a command into top-level segments on `;`, `|`, `&`, and newlines. */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      current += ch + command[i + 1];
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

/** Tokenizes one segment while removing shell quotes and escapes. */
function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  const flush = () => {
    if (current) {
      tokens.push(current);
      current = '';
    }
  };
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === '\\' && i + 1 < segment.length) {
        const next = segment[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\' && i + 1 < segment.length) {
      current += segment[i + 1];
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    current += ch;
  }
  flush();
  return tokens;
}

function gitLogArgPrintsPatch(arg: string): boolean {
  const lower = arg.toLowerCase();
  if (
    lower === '-p' ||
    lower === '--patch' ||
    lower === '-u' ||
    lower === '--raw' ||
    lower === '--cc' ||
    lower === '--full-diff' ||
    lower === '--word-diff' ||
    lower.startsWith('--patch-') ||
    lower.startsWith('--word-diff=') ||
    arg.startsWith('-L')
  ) {
    return true;
  }
  if (lower.startsWith('-') && !lower.startsWith('--')) {
    const flags = lower.slice(1);
    if (flags.includes('p') || flags.includes('u')) return true;
  }
  return false;
}

/**
 * Git commands that print repository file contents or patches. A committed
 * `.env` or other secret stays readable in history even after deletion, so
 * `git show` and `git log -p` must require explicit secret-access consent.
 */
function commandMayPrintGitContent(command: string): boolean {
  for (const segment of splitShellSegments(command)) {
    const tokens = tokenizeShellSegment(segment);
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) {
      index += 1;
    }
    if (index >= tokens.length) continue;
    const program = tokens[index].split(/[\\/]/).pop() ?? tokens[index];
    if (program !== 'git' && program !== 'git.exe') continue;
    index += 1;
    while (index < tokens.length) {
      const token = tokens[index];
      if (token === '--') {
        index += 1;
        break;
      }
      if (
        token === '-C' ||
        token === '-c' ||
        token === '--git-dir' ||
        token === '--work-tree' ||
        token === '--namespace' ||
        token === '--config-env' ||
        token === '--exec-path'
      ) {
        index += 2;
        continue;
      }
      if (token.startsWith('-')) {
        index += 1;
        continue;
      }
      break;
    }
    if (index >= tokens.length) continue;
    const subcommand = tokens[index].toLowerCase();
    const args = tokens.slice(index + 1);
    if (subcommand === 'show') return true;
    if (subcommand === 'log' && args.some(gitLogArgPrintsPatch)) return true;
  }
  return false;
}

/**
 * Returns true when a shell command could read, copy, or modify secret files even
 * when it avoids naming a specific file literally (e.g. `grep -r KEY .`, `cat .*`,
 * `cat .en*`, `cat .e?v`, `cat .[e]nv`, `cat .\env`, `cat .e\nv`,
 * `grep -d recurse KEY .`, `git show`, `git log -p`).
 * Commands matching this must NEVER be treated as read-only auto-approved and must
 * never be covered by session "Always" grants or Full auto auto-approval.
 */
export function commandMayExposeSecrets(command: string): boolean {
  const clean = command.trim();
  if (!clean) return false;

  // Git patches/history can reveal committed secrets even after they are removed.
  if (commandMayPrintGitContent(clean)) return true;

  // Direct .env / .env.local / .envrc path references (not `process.env` or `import.meta.env`).
  if (DOTENV_IN_COMMAND_RE.test(clean)) return true;

  // Recursive content search over directories can read `.env` files inside the workspace.
  // Safe alternative: the `search_files` tool (which skips secret files).
  if (hasRecursiveContentSearch(clean)) return true;

  // Whole shell words catch globs, bracket patterns, quote concatenation, backslash
  // escapes, and brace expansion that would be destroyed by splitting on those
  // metacharacters below.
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
