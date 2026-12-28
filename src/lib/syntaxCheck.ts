export interface SyntaxCheckResult {
  ok: boolean;
  /** Human-readable parse error when `ok` is false. */
  message?: string;
}

export type SyntaxLanguage = 'javascript' | 'json' | 'python';

const JS_EXTENSIONS = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts']);
const PYTHON_EXTENSIONS = new Set(['py']);

/** Which lightweight syntax check applies to a path, if any. */
export function syntaxLanguageForPath(relativePath: string): SyntaxLanguage | null {
  const ext = relativePath.toLowerCase().split('.').pop() ?? '';
  if (JS_EXTENSIONS.has(ext)) return 'javascript';
  if (ext === 'json') return 'json';
  if (PYTHON_EXTENSIONS.has(ext)) return 'python';
  return null;
}

/** Strips // and /* *\/ comments plus trailing commas so tsconfig-style JSONC parses. */
function stripJsonComments(source: string): string {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  // Trailing commas before } or ] are valid in JSONC but not JSON.
  return out.replace(/,\s*([}\]])/g, '$1');
}

function checkJson(content: string): SyntaxCheckResult {
  try {
    JSON.parse(content);
    return { ok: true };
  } catch (strictError) {
    try {
      JSON.parse(stripJsonComments(content));
      return { ok: true };
    } catch {
      return {
        ok: false,
        message: strictError instanceof Error ? strictError.message : String(strictError),
      };
    }
  }
}

type BabelPlugin = import('@babel/parser').ParserPlugin;

async function checkJavaScript(
  relativePath: string,
  content: string,
): Promise<SyntaxCheckResult> {
  const lower = relativePath.toLowerCase();
  const isTs = /\.(ts|tsx|mts|cts)$/.test(lower);
  const isJsx = !isTs || lower.endsWith('.tsx');
  const plugins: BabelPlugin[] = [
    'decorators-legacy',
    'classProperties',
    'classPrivateProperties',
    'classPrivateMethods',
    'importMeta',
    'topLevelAwait',
    'importAttributes',
    'explicitResourceManagement',
  ];
  if (isTs) plugins.push('typescript');
  if (isJsx) plugins.push('jsx');
  try {
    // Loaded on demand so the parser only ships to sessions that edit code.
    const parser = await import('@babel/parser');
    parser.parse(content, {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      errorRecovery: false,
      plugins,
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Python has no bundled parser, so this checks the error class that matters
 * most for generated edits: unbalanced brackets and unterminated strings.
 * Comments and all three string quoting styles are respected.
 */
function checkPython(content: string): SyntaxCheckResult {
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const stack: Array<{ char: string; line: number }> = [];
  let line = 1;
  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < content.length && content[i] !== '\n') i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const triple = content.slice(i, i + 3) === quote.repeat(3);
      const startLine = line;
      i += triple ? 3 : 1;
      let closed = false;
      while (i < content.length) {
        const c = content[i];
        if (c === '\\') {
          if (content[i + 1] === '\n') line++;
          i += 2;
          continue;
        }
        if (c === '\n') {
          line++;
          if (!triple) break;
          i++;
          continue;
        }
        if (triple && content.slice(i, i + 3) === quote.repeat(3)) {
          i += 3;
          closed = true;
          break;
        }
        if (!triple && c === quote) {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        return {
          ok: false,
          message: `Unterminated string starting on line ${startLine}`,
        };
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push({ char: ch, line });
      i++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = stack.pop();
      if (!open) {
        return { ok: false, message: `Unexpected "${ch}" on line ${line}` };
      }
      if (open.char !== pairs[ch]) {
        return {
          ok: false,
          message: `Mismatched "${ch}" on line ${line} (opened "${open.char}" on line ${open.line})`,
        };
      }
      i++;
      continue;
    }
    i++;
  }
  if (stack.length > 0) {
    const open = stack[stack.length - 1];
    return { ok: false, message: `Unclosed "${open.char}" from line ${open.line}` };
  }
  return { ok: true };
}

/** Best-effort parse check after an agent writes a code file. */
export async function checkSyntax(
  relativePath: string,
  content: string,
): Promise<SyntaxCheckResult> {
  const language = syntaxLanguageForPath(relativePath);
  if (!language) return { ok: true };
  if (language === 'json') return checkJson(content);
  if (language === 'python') return checkPython(content);
  return checkJavaScript(relativePath, content);
}
