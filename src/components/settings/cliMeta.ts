import type { CliToolKey } from '../../types';

/** Human-facing metadata + default invocation hints for each local AI CLI. */
export const CLI_META: Record<
  CliToolKey,
  { title: string; defaultCmd: string; argsHint: string }
> = {
  claude: {
    title: 'Claude Code CLI',
    defaultCmd: 'claude -p --output-format stream-json --verbose --include-partial-messages --permission-mode <mode> (prompt via stdin)',
    argsHint: '-p --output-format stream-json --verbose (prompt via stdin unless {{prompt}} is set; permission flags are still enforced)',
  },
  codex: {
    title: 'OpenAI Codex CLI',
    defaultCmd: 'codex exec -s <read-only|workspace-write|danger-full-access> -c approval_policy="never" --json [--skip-git-repo-check] - (prompt via stdin)',
    argsHint: 'exec --json - (omit {{prompt}} for stdin; -s sandbox is managed from permission mode)',
  },
  antigravity: {
    title: 'Antigravity CLI',
    defaultCmd: 'agy --input-format stream-json --output-format stream-json --mode <accept-edits|auto|plan> (prompt via stdin NDJSON)',
    argsHint: '--input-format stream-json --output-format stream-json (omit {{prompt}} for stdin; verified against agy 1.6.4)',
  },
  opencode: {
    title: 'OpenCode CLI',
    defaultCmd: 'opencode run --format json [--auto] (prompt via stdin)',
    argsHint: 'run --format json (omit {{prompt}} for stdin; --auto is added for Full auto; -m provider/model optional)',
  },
  copilot: {
    title: 'GitHub Copilot CLI',
    defaultCmd: 'copilot --output-format json --no-ask-user <permission flags> (prompt via stdin)',
    argsHint: '--output-format json (omit {{prompt}} for stdin; --allow-tool/--deny-tool managed from mode; --yes is never used)',
  },
  codebuddy: {
    title: 'CodeBuddy / WorkBuddy CLI',
    defaultCmd: 'codebuddy -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose <permission flags> (prompt via stdin NDJSON)',
    argsHint: '-p --output-format stream-json (omit {{prompt}} for stdin; binary aliases codebuddy / cbc)',
  },
  cline: {
    title: 'Cline CLI',
    defaultCmd: 'cline --json <permission flags> "{{prompt}}" (prompt appended as the final positional argument)',
    argsHint: '--json (prompt is always appended as the final positional argument or placed at {{prompt}}; Cline does not read prompts from stdin; --plan / --auto-approve managed from mode)',
  },
  gemini: {
    title: 'Gemini CLI',
    defaultCmd: 'gemini --output-format stream-json --approval-mode <plan|default|auto_edit|yolo> --skip-trust -p "{{prompt}}"',
    argsHint: '--output-format stream-json -p {{prompt}} (omit {{prompt}} for stdin; --approval-mode is managed from mode)',
  },
  kilo: {
    title: 'Kilo Code CLI',
    defaultCmd: 'kilo run --format json [--auto | --agent plan|ask] (prompt via stdin)',
    argsHint: 'run --format json (omit {{prompt}} for stdin; --agent plan/ask or --auto is managed from mode; -m provider/model optional)',
  },
  pi: {
    title: 'Pi CLI',
    defaultCmd: 'pi -p --mode json -- "{{prompt}}" (prompt via stdin for large messages)',
    argsHint: '-p --mode json -- (prompt is appended after -- or sent via stdin; --thinking is managed from the effort picker)',
  },
  hermes: {
    title: 'Hermes Agent CLI',
    defaultCmd: 'hermes chat --format stream-json -q "{{prompt}}" (older builds fall back to -Q plain output)',
    argsHint: 'chat --format stream-json -q {{prompt}} (omit {{prompt}} for stdin via --query-file -; --yolo is managed from mode)',
  },
  cursor: {
    title: 'Cursor CLI',
    defaultCmd: 'cursor-agent -p --output-format stream-json --stream-partial-output --trust <mode flags> -- "{{prompt}}"',
    argsHint: '-p --output-format stream-json --trust (prompt is the positional argument after --; --mode plan|ask and --force are managed from mode; binary aliases cursor-agent / agent)',
  },
  grok: {
    title: 'Grok Build CLI',
    defaultCmd: 'grok --output-format streaming-json --no-auto-update <mode flags> --single="{{prompt}}"',
    argsHint: '--output-format streaming-json --single={{prompt}} (prompt is attached with = so a leading "-" is never parsed as a flag; --permission-mode plan, --allow Edit --allow Write and --always-approve are managed from mode; --resume <id> continues a session)',
  },
};

export interface CliPreview {
  binary: string;
  args: string[];
  stdinPrompt?: string | null;
  promptTransport: string;
}
