/**
 * Built-in product guide for NexusAgent itself.
 *
 * New users ask the assistant how to use the app ("How do I add a provider?",
 * "What does Plan mode do?"). The model has no training knowledge of this
 * product, so the same curated guide is used in two places:
 *  - the Help panel, which works before any model is connected;
 *  - the system prompt, so app questions get accurate answers.
 *
 * Keep entries factual and short; update this file when UI labels change.
 */
export interface HelpSection {
  id: string;
  title: string;
  summary: string;
  points: string[];
}

export const APP_HELP_SECTIONS: HelpSection[] = [
  {
    id: 'getting-started',
    title: 'Getting started',
    summary: 'Two steps before you can send a message.',
    points: [
      'Open your project folder. NexusAgent only reads and changes files inside it.',
      'Connect an AI model. Sign in to an AI app on your computer, or paste an API key in Settings (Ctrl/Cmd + ,).',
      'Until then, the message box shows "Not set up" and you cannot send. Click "Set up in Settings" to fix it.',
      'The getting-started checklist and starter prompts disappear after your first message.',
    ],
  },
  {
    id: 'settings',
    title: 'Settings, tab by tab',
    summary: 'What each group in the left column is for.',
    points: [
      'Local AI apps — CLI assistants already on your computer (Claude Code, Codex, CodeBuddy, Copilot, and others). NexusAgent detects them; a CLI counts as ready only when it is installed and not signed out. "Re-detect" refreshes the list.',
      'MCP Servers — external tools the assistant may call (filesystem, browser automation, APIs). Optional; safe to skip on day one.',
      'AI providers — direct API connections: Anthropic, OpenAI, Gemini, DeepSeek (the default), and any extra OpenAI-compatible endpoint added with "+". Each needs an API key from that provider; keys live in your OS keychain (browser preview uses local storage).',
      'Agent & Behavior — permission mode, the approval bridge for local apps, desktop notifications, monthly budget warnings, app updates, Agent vs Chat mode, temperature, output length, reasoning effort, tool-round limit, and extra system instructions.',
      'Dots next to a provider: green = verified with Test connection, amber = key saved but not verified yet, red = last check or keychain save failed, gray = no key yet. Hover a dot for the exact message.',
      'Changes apply as you edit, so closing Settings with Esc keeps them. The ? button in the Settings header opens this guide.',
    ],
  },
  {
    id: 'providers',
    title: 'API providers and local AI apps',
    summary: 'Two ways to get an AI model. You only need one.',
    points: [
      'API providers: DeepSeek, OpenRouter, Groq, Ollama (local), LM Studio (local), and any custom OpenAI-compatible endpoint. On desktop, keys are stored in your OS keychain; browser preview uses local storage.',
      'Local AI apps: Claude Code, OpenAI Codex, Antigravity, OpenCode, GitHub Copilot, CodeBuddy / WorkBuddy, Cline, Gemini, Kilo Code, Pi, and Hermes Agent. NexusAgent detects them and shows whether each is installed, signed in, or needs a sign-in.',
      'Use "Test connection" to verify an API key. A red dot in Settings means the key failed to save or the last check failed.',
      'Model lists come from the provider and are cached for 24 hours. Add custom model IDs in Settings if a model is missing.',
    ],
  },
  {
    id: 'modes',
    title: 'Permission modes and approvals',
    summary: 'You decide how much the agent may do without asking.',
    points: [
      'Plan (read-only) — the agent may read and search, but cannot edit files or run commands.',
      'Ask before edits (default) — file writes and shell commands open an approval dialog.',
      'Auto-edit — edits apply automatically; shell commands still ask.',
      'Full auto — only sensitive actions ask, such as commands touching secrets or paths outside the workspace.',
      'Approval dialog: Allow once, Always allow for this session, or Deny. Claude Code, CodeBuddy, and Codex CLI permission prompts can route to the same dialog through the approval bridge.',
      'Switch modes from the permission selector in the composer, or in Settings → Agent & Behavior.',
    ],
  },
  {
    id: 'subagents',
    title: 'Subagents (direct API chats)',
    summary: 'Delegate a focused task to a helper agent with its own context.',
    points: [
      'Trigger subagents explicitly: mention @explore, @plan, @general or a custom @agent-name in your message (an @mention restricts delegation to the mentioned agents), use /subagent <agent> <task>, or switch on the Subagents chip in the composer meta row for the whole thread.',
      'Automatic delegation is off by default. Turn on Settings → Agent & Behavior → Subagents → "Let the model spawn subagents automatically" to let the model decide when to delegate.',
      'Built-in agents: explore (read-only: read_file, list_files, search_files, web_search, web_fetch), plan (read-only planner), general (all workspace tools allowed by the permission mode).',
      'Custom agents are Markdown files with YAML frontmatter (name, description, optional tools, model, permissionMode, maxTurns) in .agents/agents/<name>.md (project, shared with Antigravity) or ~/.nexus/agents/<name>.md (user). Project agents override user agents and built-ins with the same name; the available list is shown in Settings → Agent & Behavior.',
      'Each subagent starts with a fresh context, inherits the thread workspace and permission mode, and returns a summary. Up to 4 run in parallel and subagents can nest one level deeper (max depth 2). The model can set run_in_background: true to return immediately; the result is posted to the thread when it finishes and the running subagent stays in the Active agents strip above the composer with a Stop button. Its activity row expands to show the task, tool steps, result, model, tokens and any isolated worktree.',
      'Custom agents can also set isolation: worktree (runs in a fresh Git worktree; kept with its branch when it has changes, removed when clean), mcpServers (allow-list of the parent MCP servers) and skills (skill names preloaded into the subagent prompt).',
      'Approvals raised inside a subagent show "Subagent: <name>" in the approval dialog. Subagent token usage counts toward the thread total.',
      'Local AI apps (CLI providers) manage their own subagents. NexusAgent shows their subagent calls as "Subagent · <name>" rows in the activity timeline (Claude Code Task/Agent, Codex collab_tool_call, Antigravity invoke_subagent) without controlling them.',
    ],
  },
  {
    id: 'workspace',
    title: 'Workspace, panels, and diffs',
    summary: 'What each part of the window is for.',
    points: [
      'Sidebar — threads, the workspace file tree, local AI app status, and Settings.',
      'Chat — replies stream with thinking rows, tool steps, and diff cards. Accept & Write to Disk or Reject each proposed change; applied edits can be undone.',
      'Right panel — Preview (HTML/SVG/Markdown artifacts), Inspector (file editor with Monaco), Git (status, branches, worktrees), and Tasks (agent checklist).',
      'Terminal — a built-in shell in the workspace folder; toggle with Ctrl/Cmd + `.',
      'Attachments — use the paperclip (one picker: text, images up to 1.8 MB each, PDF and Office files up to 10 MB each; up to 4 images, 4 PDFs and 12 attachments per message), drag and drop files anywhere in the window, or paste. Text files and Word/Excel/PowerPoint text are inlined; PDFs are sent natively to Claude and Gemini and as extracted text to other API models; images go to vision models; video and audio are passed to local CLI agents by path.',
      'Checkpoints — per-turn file snapshots; open with Ctrl/Cmd + Shift + H to compare or restore.',
      'Git worktrees — the branch button next to New Thread creates a separate worktree for parallel work. Clean worktrees are removed when the thread is deleted; branches are kept.',
    ],
  },
  {
    id: 'mcp',
    title: 'MCP servers',
    summary: 'Connect external tools the agent can call.',
    points: [
      'Settings → MCP Servers → add a stdio, Streamable HTTP, or legacy SSE server.',
      'Browser automation presets add Playwright Browser or Chrome DevTools with one click (run through npx; no account or key needed).',
      'Secrets for environment variables and headers are stored in the OS keychain, not in the settings file.',
      'MCP tool calls follow the same approval rules as built-in tools.',
    ],
  },
  {
    id: 'shortcuts',
    title: 'Keyboard shortcuts',
    summary: 'On macOS use Cmd; on Windows and Linux use Ctrl.',
    points: [
      'Ctrl/Cmd + K — focus the composer',
      'Ctrl/Cmd + P — quick open files; Ctrl/Cmd + Shift + P — command palette; Ctrl/Cmd + Shift + F — search in files',
      'Ctrl/Cmd + Shift + C — toggle the right panel; Ctrl/Cmd + Shift + G — open the Git tab',
      'Ctrl/Cmd + Shift + L — toggle the sidebar; Ctrl/Cmd + ` — toggle the terminal',
      'Ctrl/Cmd + Shift + H — checkpoints; Ctrl/Cmd + W — close the active editor tab',
      'Ctrl/Cmd + , — open Settings; Esc closes dialogs and collapses an open thinking row',
    ],
  },
  {
    id: 'commands',
    title: 'Slash commands and @ files',
    summary: 'Type / or @ in the composer.',
    points: [
      '/help — list commands; /clear — clear the current thread; /compact — summarize older turns to free context space',
      '/plan [task] — switch to Plan mode; /review, /explain, /test, and /fix — prompt templates for common tasks',
      '/subagent <agent> <task> — run one task through a subagent (same as mentioning @<agent>; see the Subagents section)',
      '/skill-name [args] — run a skill from .agents/skills, .codex/skills, .claude/skills, .nexus/skills, or .gemini/skills; enabled skills also appear in the / menu. Manage and toggle them in Settings → Agent & Behavior → Skills (the invoked skill shows as a Skill pill above your message).',
      '@filename or @"path with spaces" — attach workspace files to the message',
      '@explore, @plan, @general or @custom-agent — enable subagents for that message and restrict delegation to the mentioned agents',
    ],
  },
  {
    id: 'glossary',
    title: 'What the settings words mean',
    summary: 'Plain-language definitions for the terms used in Settings.',
    points: [
      'API key — the secret code from your provider\'s dashboard that lets NexusAgent use your account. Paste it once into Settings; it is stored in your OS keychain.',
      'Base URL — the address requests are sent to. Presets fill it in; only change it for a self-hosted server or proxy.',
      'OpenAI-compatible — a service that speaks the same API format as OpenAI, so one connection type works for many providers.',
      'Local AI app (CLI) — a command-line assistant installed on your computer that you sign in to in its own terminal; NexusAgent runs it for you and shows its steps.',
      'MCP (Model Context Protocol) — a standard way to give the assistant extra tools, such as reading a database or driving a browser.',
      'Token — a chunk of text the model reads or writes, roughly ¾ of an English word. Costs and limits are measured in tokens.',
      'Context window — how much conversation, files, and tool output fits in one request. /compact summarizes older turns when you approach it.',
      'Temperature — 0 to 1. Lower is more focused and repeatable; higher is more varied. 0.2–0.7 suits most coding work.',
      'Reasoning effort — how long a reasoning-capable model may think before answering. Higher is slower and usually better on hard tasks; leave it on Default if unsure.',
      'Max tool rounds — the most tool steps (read → edit → test) the agent may take in one reply before it must stop and answer.',
      'Approval bridge — routes a local CLI\'s permission prompts into NexusAgent\'s approval dialog instead of blocking them.',
    ],
  },
  {
    id: 'troubleshooting',
    title: 'Common problems',
    summary: 'Quick fixes for the usual blockers.',
    points: [
      'Send is disabled — no model is connected. Open Settings and add an API key or connect a CLI.',
      'A CLI shows "Sign in needed" — open Settings → Local AI apps, use Sign in, then re-detect.',
      'Rate limited (429) or a failed turn — the failed prompt is not sent again; retry or switch models, then continue.',
      'Keychain error on save — the key was not stored. Use Retry save; on Linux make sure a Secret Service (gnome-keyring or KWallet) is unlocked.',
      'An answer about NexusAgent looks wrong — open the NexusAgent repository as the workspace, or attach README.md; the assistant also receives this guide.',
      'Updates — Settings → Agent & Behavior → Check for updates (desktop app).',
    ],
  },
];

/** Plain-text version injected into every system prompt. */
export const APP_HELP_PROMPT = [
  'NexusAgent product guide (authoritative for questions about this app; use it instead of guessing):',
  ...APP_HELP_SECTIONS.map(
    (section) => `${section.title}\n${section.points.map((point) => `- ${point}`).join('\n')}`,
  ),
].join('\n\n');
