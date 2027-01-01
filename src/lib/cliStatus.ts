import type { CliAuthState, CliStatus, CliToolKey } from '../types';

/**
 * One name per CLI used everywhere in the UI (sidebar, Settings, model menu).
 * Kept distinct from the API provider names ("Claude", "OpenAI") so the model
 * menu never shows two entries called "Claude".
 */
export const CLI_TOOL_LABELS: Record<CliToolKey, string> = {
  claude: 'Claude Code CLI',
  codex: 'OpenAI Codex CLI',
  antigravity: 'Antigravity CLI',
  opencode: 'OpenCode CLI',
  copilot: 'GitHub Copilot CLI',
  codebuddy: 'CodeBuddy / WorkBuddy CLI',
  cline: 'Cline CLI',
  gemini: 'Gemini CLI',
  kilo: 'Kilo Code CLI',
  pi: 'Pi CLI',
  hermes: 'Hermes Agent CLI',
  cursor: 'Cursor CLI',
  grok: 'Grok Build CLI',
};

/**
 * Official install command and documentation link per CLI. Shown when a CLI is
 * not installed so the user is never left with just "Not installed".
 */
export const CLI_INSTALL_INFO: Record<CliToolKey, { command: string; url: string }> = {
  claude: {
    command: 'npm install -g @anthropic-ai/claude-code',
    url: 'https://docs.anthropic.com/en/docs/claude-code/setup',
  },
  codex: {
    command: 'npm install -g @openai/codex',
    url: 'https://github.com/openai/codex',
  },
  antigravity: {
    command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    url: 'https://antigravity.google/',
  },
  opencode: {
    command: 'npm install -g opencode-ai',
    url: 'https://opencode.ai/docs',
  },
  copilot: {
    command: 'npm install -g @github/copilot',
    url: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
  },
  codebuddy: {
    command: 'npm install -g @tencent-ai/codebuddy-code',
    url: 'https://www.codebuddy.ai/',
  },
  cline: {
    command: 'npm install -g cline',
    url: 'https://docs.cline.bot/',
  },
  gemini: {
    command: 'npm install -g @google/gemini-cli',
    url: 'https://github.com/google-gemini/gemini-cli',
  },
  kilo: {
    command: 'npm install -g @kilocode/cli',
    url: 'https://kilocode.ai/docs',
  },
  pi: {
    command: 'npm install -g @earendil-works/pi-coding-agent',
    url: 'https://pi.dev/docs/latest',
  },
  hermes: {
    command: 'curl -fsSL https://hermesagent.com/install.sh | bash',
    url: 'https://hermesagent.com/docs/',
  },
  cursor: {
    command: 'curl https://cursor.com/install -fsS | bash',
    url: 'https://cursor.com/docs/cli',
  },
  grok: {
    command: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash',
    url: 'https://x.ai/docs/install',
  },
};

export type CliConnectionKey =
  | 'checking'
  | 'not_installed'
  | 'connected'
  | 'sign_in'
  | 'installed'
  | 'error';

export interface CliConnectionState {
  key: CliConnectionKey;
  label: string;
  /** Short explanation shown as a tooltip or under the status badge. */
  detail: string;
  tone: 'success' | 'warning' | 'danger' | 'muted';
  canSignIn: boolean;
}

function normalizeAuth(auth: CliAuthState | undefined): CliAuthState {
  if (auth === 'signed_in' || auth === 'signed_out' || auth === 'error') return auth;
  return 'unknown';
}

/**
 * True only when the probe confirmed an installed CLI is signed in. This is the
 * single definition used by every "connected" count in the UI, so the sidebar
 * and the onboarding checklist can never show two different numbers.
 */
export function isCliStatusConnected(
  status: Pick<CliStatus, 'installed' | 'auth'> | undefined,
): boolean {
  return Boolean(status?.installed) && normalizeAuth(status?.auth) === 'signed_in';
}

/**
 * Turns the raw CLI probe result into one unambiguous state the UI can show.
 * Never claims a CLI is connected unless the probe actually confirmed it.
 */
export function getCliConnectionState(
  status: CliStatus | undefined,
  isDetecting = false,
): CliConnectionState {
  // A status without a completed check (initial placeholder, checkedAt === 0)
  // is the only time "Checking…" is honest. Refreshes keep the last-known
  // state visible so the menu opens instantly with real values.
  if (!status || status.checkedAt === 0) {
    const checking = isDetecting || status?.checkedAt === 0;
    return {
      key: checking ? 'checking' : 'not_installed',
      label: checking ? 'Checking…' : 'Not detected',
      detail: checking
        ? 'Detecting local AI apps in the background…'
        : 'No detection result yet. Re-detect local AI apps.',
      tone: 'muted',
      canSignIn: false,
    };
  }
  if (!status.installed) {
    return {
      key: 'not_installed',
      label: 'Not installed',
      detail: status.authHint,
      tone: 'muted',
      canSignIn: false,
    };
  }
  const auth = normalizeAuth(status.auth);
  if (auth === 'signed_in') {
    const detail = [status.authDetail, status.authMethod, status.loginExpiresAt]
      .filter(Boolean)
      .join(' · ');
    return {
      key: 'connected',
      label: 'Connected',
      detail: detail || `Signed in${status.version ? ` · ${status.version}` : ''}`,
      tone: 'success',
      canSignIn: false,
    };
  }
  if (auth === 'signed_out') {
    return {
      key: 'sign_in',
      label: 'Sign in needed',
      detail: status.authDetail || status.authHint,
      tone: 'warning',
      canSignIn: true,
    };
  }
  if (auth === 'error') {
    return {
      key: 'error',
      label: 'Check failed',
      detail: status.authDetail || 'Could not verify sign-in status.',
      tone: 'danger',
      canSignIn: true,
    };
  }
  return {
    key: 'installed',
    label: 'Installed',
    detail:
      status.authDetail ||
      'Installed, but sign-in status could not be verified. Run the sign-in command to be sure.',
    tone: 'warning',
    canSignIn: true,
  };
}

/** Solid dot colour paired with a plain-text status label (no pill chrome). */
export function cliStatusDotClass(tone: CliConnectionState['tone']): string {
  switch (tone) {
    case 'success':
      return 'bg-[var(--success)]';
    case 'warning':
      return 'bg-[var(--warning)]';
    case 'danger':
      return 'bg-[var(--danger)]';
    default:
      return 'bg-[var(--text-muted)]';
  }
}
