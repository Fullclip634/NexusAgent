# NexusAgent

A desktop app for working with AI coding assistants. It runs on Windows, macOS, and Linux (Tauri v2) and connects either to the local AI apps you already have — Claude Code, Codex, GitHub Copilot, OpenCode, Kilo Code, CodeBuddy, Cline, Gemini, Pi, Hermes Agent, and Google Antigravity — or to direct API providers and local OpenAI-compatible servers.

Version: 0.21.3 · License: MIT ([LICENSE](LICENSE)) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

## Screenshots

![NexusAgent overview: chat with a task checklist and reviewable diff, workspace file tree, MCP server settings, and the model switcher](docs/screenshots/overview.png)

| Main view, light theme | MCP servers: stdio, Streamable HTTP, and legacy SSE |
| --- | --- |
| ![NexusAgent main view in light theme](docs/screenshots/main-light.png) | ![MCP server settings showing stdio, HTTP, and SSE transports](docs/screenshots/mcp-settings-dark.png) |
| **Project workspace** | **Model and CLI switcher** |
| ![Workspace tab with a project file tree](docs/screenshots/workspace-dark.png) | ![Model switcher listing local AI apps and direct API providers](docs/screenshots/model-switcher-dark.png) |

Screenshots show a sample workspace and conversation.

## What it does

- Chat in threads with streaming replies, Markdown, code blocks, **copy buttons on every prompt and reply** (hover a message to reveal the copy icon; always visible on touch), **edit & resend / regenerate / fork / delete** actions on messages, file and image attachments, and a context-window meter. Edit & resend rewrites that user turn and drops later turns; regenerate reruns from the previous prompt; fork copies the conversation up to that message into a new thread. Attach files from your computer with the attach menu (one picker for text, images up to 1.8 MB each, PDF and Office files up to 10 MB each, and other files; up to 4 images, 4 PDFs and 12 attachments per message), drag and drop anywhere in the window, or paste: text files and Word/Excel/PowerPoint text are inlined, images are sent as vision input, PDFs are sent natively to Claude and Gemini (and as extracted text to other API providers), and video/audio files are passed to local AI apps by path.
- Run threads independently: start a task in one thread, switch to another and keep working, or send follow-up messages while the current turn is still running. Follow-ups are queued (and can be removed before they run); **Stop** cancels the active turn and clears its queue.
- Run a thread in its own Git worktree: the branch button next to **New Thread** creates a linked worktree (and branch) next to the repository so parallel threads edit separate folders. The thread list and title bar show the worktree branch, and deleting the thread removes the worktree when it is clean while always keeping the branch.
- Pick a model or CLI from a switcher that shows each provider's official mark — Claude, Claude Code, OpenAI/Codex, Gemini, DeepSeek, Antigravity, OpenCode, Kilo Code, Copilot, CodeBuddy, Cline, Pi, Hermes Agent, Groq, OpenRouter, Ollama, LM Studio, and more. The same icons carry through Settings, the sidebar CLI panel, message headers, and the thread list.
- See what the agent is doing: each reply shows a live activity timeline of tools, commands, file edits, searches, MCP calls, and task updates, with running/done/error states and durations. Approvals show which thread they belong to.
- Monitor token usage and limits: the composer gauge opens a usage panel with the context-window limit and current usage (and whether it came from Settings, the CLI model catalog, a runtime report, or a family estimate), per-thread input/output/cached totals, and account limit windows for Claude Code, Codex, and Antigravity CLI — updated live during replies and refreshable on demand.
- Model, effort, and flag choices adapt to what is actually available. Direct API connections load their model catalog from the provider's `/models` endpoint (refresh on demand, cached for 24h) and keep user-added model IDs. Local CLIs report installed models, effort levels, and supported flags from the installed binary's own `--help`/catalog output. Anything a provider does not expose can be added in Settings — custom models, effort levels, model/effort flag overrides, run timeout, context window, and a reasoning-parameters mode — so new CLI releases and API models do not require a code change.
- Connection status is explicit: the sidebar and Settings show **Connected**, **Sign in needed**, **Installed** (unverified), **Check failed**, or **Not installed** for every CLI. A connected CLI shows **Sign out** and **Switch account** buttons with a progress indicator; sign-out runs the CLI's logout command (`claude auth logout`, `codex logout`, `agy logout`, `hermes logout`), opens the interactive logout in a terminal for OpenCode/Kilo Code/Pi (`auth logout`), or clears stored credential files for CLIs without a logout command, then re-probes auth, models and usage.
- Install a missing CLI without leaving Settings: NexusAgent checks whether npm is available and, after you confirm, runs the official `npm install -g` command for Claude Code, Codex, OpenCode, Kilo Code, Copilot, CodeBuddy, Cline, Gemini, or Pi — streaming the npm output with a Cancel button, then re-detecting the CLI automatically. If npm is missing, the card links to Node.js; CLIs distributed as vendor install scripts (Antigravity, Hermes Agent) keep the copyable command and docs link instead of running a remote script.
- Follow multi-step work with a live task checklist in the chat; it updates as the agent works and is saved with the thread.
- Work in a project folder you choose. The assistant can read, search, edit, and run commands through built-in tools; direct API chats also get built-in `web_search` and `web_fetch` tools (keyless DuckDuckGo search and a Rust-side page fetcher that blocks local/private addresses, with a 10s timeout, 2 MB cap and HTML-to-text) behind the same approval flow as `run_command`. Anthropic, OpenAI (Responses API) and Gemini connections can optionally use the provider's server-side web search instead (Settings → Claude (or OpenAI / Gemini) → Advanced settings → **Use provider-native web search**); when unsupported or off, the built-in tools are used. Edits appear as reviewable diffs you can apply, undo, or edit by hand.
- **Subagents in direct API chats:** mention `@explore`, `@plan`, `@general` or a custom `@agent`, use `/subagent <agent> <task>`, or switch on the **Subagents** chip in the composer. Subagents run in their own fresh context with a scoped tool list, inherit the thread's permission mode and workspace, and return a summary shown as an expandable row in the activity timeline (task, steps, result, model, tokens, worktree). **Off by default for automatic delegation:** turn on Settings → Agent & Behavior → *Let the model spawn subagents automatically* to let the model delegate on its own. Custom agents are Markdown files in `.agents/agents/<name>.md` (project, shared with Antigravity) or `~/.nexus/agents/<name>.md` (user) with `name`, `description`, optional `tools`, `model`, `permissionMode`, `maxTurns`, `isolation: worktree`, `mcpServers` (allow-list) and `skills` (preloaded into the subagent prompt). **Background runs:** the Agent tool's `run_in_background: true` returns immediately, shows the subagent in the Active agents strip until it finishes, then posts its result to the thread. **Nesting:** a subagent can delegate one level deeper (max depth 2). **Isolation:** `isolation: worktree` runs the subagent in a fresh Git worktree and reports the branch/path (kept when it has changes, removed when clean). Prompt approvals inside a subagent show "Subagent: <name>", subagent token usage counts toward the turn, and up to 4 run in parallel. Local AI apps manage their own subagents; NexusAgent only displays them ("Subagent · <name>" rows) from Claude Code `Task`/`Agent`, Codex `collab_tool_call` and Antigravity `invoke_subagent`.
- **Skills:** `SKILL.md` workflows are discovered from `.agents/skills`, `.codex/skills`, `.claude/skills`, `.nexus/skills` and `.gemini/skills` in the workspace and home folder. Settings → Agent & Behavior → **Skills** lists each skill with its scope (Project/User), source folder, path and description, lets you turn skills on or off, copy the path, reveal the folder and reload; the composer `/` menu lists enabled skills, and running `/skill-name` shows a **Skill · name** chip above the message. Disabled skills are hidden from the model catalog, the slash menu and invocation.
- Choose how much the assistant may do without asking: Plan (read-only), Ask, Auto-edit, or Full auto (asks only for sensitive actions). Direct API chats, Claude Code, CodeBuddy, and Codex ask in the approval dialog; other local AI apps run headless and deny unapproved actions. Settings → Agent & Behavior shows a plain summary for each mode, with per-CLI flags under Details.
- Open the right panel for **Artifacts** (live HTML/SVG/Markdown previews), **Code** (file editor and diff viewer for workspace files and proposed edits), **Git** (status, branches, worktrees) and **Tasks** (background shell commands). Toggle it with `Ctrl/Cmd + Shift + B`; `Ctrl/Cmd + Shift + C` is left to terminal/browser copy.
- Open a built-in terminal at the bottom of the chat with the title-bar button or `Ctrl+Backquote`: a real PTY shell in the project folder (PowerShell on Windows, `$SHELL` on macOS/Linux) with tabs, restart, clickable links, and copy.
- Press `Ctrl/Cmd + K` for the command palette (search commands, threads, files and workspace text; shortcut keycaps shown inline); `Ctrl/Cmd + Shift + K` focuses the message box.
- Add MCP servers — local stdio processes or remote Streamable HTTP / legacy SSE endpoints — to give Direct API chats and the Claude Code, CodeBuddy, GitHub Copilot, Codex, and OpenCode CLIs extra tools; Gemini, Kilo, Pi, Hermes, Antigravity, and Cline keep their own MCP configuration. Servers you name after a known service (GitHub, Slack, Notion, PostgreSQL, Playwright, …) show that service's mark in Settings and in the activity timeline, with a generic plug for anything unrecognized.
- Add a browser in one click: Settings → MCP Servers → **Browser automation** adds **Playwright Browser** or **Chrome DevTools** (both open source, run locally through `npx`) so the assistant can open pages, click, take screenshots, and read console logs under the normal approval prompt. The MCP client starts them in the active thread's workspace, including worktree threads.
- Store API keys in the OS keychain (Windows Credential Manager, macOS Keychain, Linux libsecret) rather than the app's JSON state or localStorage (the browser preview used for UI development stores keys in localStorage only).
- Start from a first-run checklist on an empty thread: open a project folder, connect a local AI app or API key, then send the first message. An installed CLI only counts as ready once its sign-in state is not reported as signed out or failed.
- Get unstuck without a model: **Help & getting started** opens from the checklist, the setup banner, and Settings, and covers setup, providers vs. CLIs, permission modes, panels, MCP, shortcuts, Settings tab by tab, a glossary, and common problems. Settings itself explains its jargon fields and, until a model is connected, opens with a two-option starting point (local AI app or API key). The assistant can look up the same guide on demand through its `get_app_help` tool, so asking how NexusAgent works gets accurate answers without carrying the whole guide in every prompt.
- Update in-app from Settings → Agent & Behavior → Check for updates on Windows, macOS, and Linux: NexusAgent checks the latest release, downloads the signed package for your platform, verifies its signature, installs it, and restarts.

## Install

Download the file for your platform from [Releases](https://github.com/Fullclip634/NexusAgent/releases). Every asset has a matching `.sha256` file, and all hashes are collected in `SHA256SUMS.txt`.

| Platform | Download | Notes |
| --- | --- | --- |
| Windows (x64) | `NexusAgent_<version>_x64-setup.exe` | NSIS installer. The WebView2 bootstrapper is embedded and only downloads the runtime if it is missing. |
| macOS (Apple silicon + Intel) | `NexusAgent_<version>_universal.dmg` | Universal app. Not Developer ID signed, so right-click → **Open** the first time. |
| Linux (x64) | `NexusAgent_<version>_amd64.AppImage` or `.deb` | AppImage is portable; the `.deb` installs on Debian/Ubuntu. |

Verify the download before running it:

```powershell
# Windows (PowerShell)
Get-FileHash .\NexusAgent_*_x64-setup.exe -Algorithm SHA256
```

```bash
# Linux
sha256sum -c NexusAgent_*_amd64.AppImage.sha256
# macOS
shasum -a 256 -c NexusAgent_*_universal.dmg.sha256
```

Compare the output with the matching `.sha256` file or `SHA256SUMS.txt`.

The Windows installer is Authenticode-signed only when a signing certificate is configured; macOS builds are unsigned and not notarized. Expect Windows SmartScreen ("More info → Run anyway") or Gatekeeper ("right-click → Open") on unsigned builds. Neither warning means the download is unsafe, but verify the checksum before overriding it.

In-app updates use **Settings → Agent & Behavior → Check for updates**: NexusAgent reads the signed `latest.json` from the latest GitHub release, downloads the package for your platform, verifies its signature, installs it, and restarts.

### Build from source

Requires Node.js 22+, Rust stable, and the Tauri v2 system dependencies for your platform (on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev pkg-config`; `bubblewrap` is optional).

```bash
npm install
npm run tauri dev      # run in development
npm run tauri build    # build an installer/bundle
```

npm 12+ blocks remote tarball dependencies and dependency install scripts by default. This repo's `.npmrc` sets `allow-remote=root` for the SheetJS CDN tarball, and `package.json` `allowScripts` approves the three trusted install scripts (`@biomejs/biome`, `esbuild`, `fsevents`) from the lockfile, so `npm ci` / `npm install` work without extra flags on npm 10–12 (on npm `< 11.14`, such as npm 10 bundled with Node 22 LTS or older npm 11, expect a harmless `Unknown project config "allow-remote"` warning).

## Limits

- Claude Code, CodeBuddy, and Codex route Ask and Auto-edit permission prompts to NexusAgent's approval dialog by default through a loopback bridge (MCP permission tool for Claude Code, `PreToolUse` hook for CodeBuddy, `PermissionRequest` hook for Codex). Turn the bridge off in Settings → Agent & Behavior to restore headless auto-deny. Other local AI apps run headless, so their approval prompts are denied by the CLI and reported in chat. Direct API chats use the same approval dialog.
- Antigravity CLI integration is verified against `agy` 1.6.4: stream-json stdin/stdout, `--mode accept-edits|auto|plan`, `--dangerously-skip-permissions`, and `--conversation` resume. Older builds fall back to `-p` prompt delivery. `agy models` effort slugs (`<model>-<effort>`) are grouped into one model plus its effort tiers, and runs pass a base model with `--effort` so the two never conflict. Account limits read the grouped `agy usage --json` format (`command.data.groups[].buckets[]`) as well as legacy flat buckets, and sign-in checks fall back to stored credentials when the CLI probe times out.
- Kilo Code CLI is an OpenCode fork: `kilo run --format json` shares OpenCode's event stream, `kilo models --verbose` its catalog (including `~` alias ids and reasoning variants), and `-s` / `--variant` / `--auto` its session, effort and permission flags.
- Pi CLI runs as `pi -p --mode json`, with `--thinking` effort levels from `--help`, `pi --list-models` for the catalog, and `--session-id` resume. Pi has no permission system: every permission mode runs tools with your user permissions.
- Hermes Agent CLI uses `hermes chat --format stream-json` when the installed build supports it and falls back to plain `-Q` output on builds without `--format`. Non-interactive runs set `HERMES_INTERACTIVE=1` so dangerous-command prompts fail closed (denied) instead of auto-approving; Full auto passes `--yolo`.
- Codex reasoning effort comes from `codex debug models` and is passed as `--effort` when `codex exec --help` lists it, otherwise as the `-c model_reasoning_effort=<level>` config override.
- Gemini CLI models are read from `gemini --list-models -o json` (text-table fallback, then built-in aliases when the probe fails), and API effort tiers come from the model catalog (`reasoning.supported_efforts`, or DeepSeek's `effort.supported_levels`) before falling back to family defaults. Catalog display names are shown in pickers, and typed aliases such as `DeepSeek V4.1 Flash` resolve to the provider's API model id.
- OpenCode sign-in is detected from `opencode auth list --format json`, the text table, the legacy `providers list`, or `auth.json`, so a terminal `opencode auth login` is recognized in the app.
- CLI model/effort/flag discovery is best-effort against the installed version. When a CLI changes its flags or a model is not reported, set the flag overrides, custom models, or effort levels in Settings → Local AI apps. Local AI apps run without a default timeout; set a per-app timeout in minutes if you want one.
- MCP supports local stdio servers and remote Streamable HTTP or legacy SSE endpoints. NexusAgent passes its servers to Claude Code, CodeBuddy, GitHub Copilot, Codex, and OpenCode; Antigravity (`agy mcp add`), Cline (`cline mcp`), Gemini, Kilo (`kilo mcp`), Pi (`pi mcp`), and Hermes (`hermes mcp`) keep their own MCP configuration.
- Legacy SSE MCP servers are not bridged to Codex because Codex configures streamable HTTP only.
- Sign-out fallbacks when no terminal/CLI logout is available clear only credential data: OpenCode/Kilo `auth.json` under the data directory, Copilot `~/.copilot/config.json`, CodeBuddy `.credentials.json`/`credentials.json`, Cline removes only secret fields from `~/.cline/data/settings/providers.json`, Gemini `~/.gemini/oauth_creds.json` and `google_accounts.json`, Pi `~/.pi/agent/auth.json`.
- Secret-file protection is best-effort. NexusAgent asks before most secret access (`.env`, keys, `.npmrc`, and shell commands that reference them), but this is not a guarantee for every route and not a sandbox.
- `run_command` uses a bubblewrap sandbox only on Linux when `bwrap` is installed; elsewhere it runs in the workspace folder with path checks and is not an OS sandbox.
- The built-in terminal is a full shell running as your user, not a sandbox: commands you type there are not filtered by the permission mode or the agent shell guards. Switching or clearing the workspace closes its terminals, and all shells are killed when the app exits.
- The Linux keyring needs `secret-tool` and an unlocked Secret Service keyring. Without it, saving keys fails with an error instead of writing plaintext.
- Paid APIs and real CLI binaries are not exercised in CI; tests use fixtures and loopback servers.
- Subagents in direct API chats need an open workspace folder, run at most 4 foreground turns at a time, can nest one level deep (max depth 2), and inherit the thread's permission mode and workspace (a custom agent can only request the stricter Plan mode). Automatic delegation is off by default; custom agents load only from `.agents/agents/` and `~/.nexus/agents/`. Background subagents keep running after the parent turn and post their result as a new thread message; an isolated worktree is kept when it has changes (review/merge from its branch) and removed when clean; subagent edits outside an isolated worktree become pending diffs on the turn. Resuming or messaging a finished subagent and per-agent hooks/memory are not supported; `mcpServers` only narrows the parent's enabled MCP servers. Local AI apps manage their own subagents and NexusAgent only displays their activity rows.
- OpenRouter requests send optional app attribution headers (`HTTP-Referer`, `X-OpenRouter-Title`), show the actual routed model reported in the stream (e.g. for `openrouter/free`), replay `reasoning_details` blocks on assistant tool-call turns, and honor catalog `expiration_date` (expired models get an **Expired** badge), `reasoning.mandatory` and `reasoning.default_enabled`.
- Skills are files only (no in-app marketplace/installer): add a `SKILL.md` under one of the supported workspace or home folders and press Reload. Disabling a skill hides it from the model catalog, the `/` menu and `/skill-name`; the restriction is stored in settings by `SKILL.md` path.
- Spreadsheet attachments (`.xlsx`) are parsed with SheetJS CE 0.20.3 installed from SheetJS's official CDN tarball (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`), not the outdated npm registry build; this fixes GHSA-4r6h-8v6p-xvw6 and GHSA-5pgg-2g8v-p4x9 and `npm audit --omit=dev` reports 0 vulnerabilities.
- Linux packages are built on Ubuntu 22.04 (glibc 2.35) so the AppImage and `.deb` run on distributions at least that recent. macOS builds are universal but unsigned and not notarized.

## Brand icons

Provider icons are bundled inline (SVGs, plus one 48 px PNG data URI for the Hermes Agent mascot), so they render offline and stay within the app's CSP. Monochrome marks (OpenAI, OpenCode, Kilo Code, Pi, Cline, LM Studio, Ollama) use `currentColor`; color marks keep their official brand colors and gradients.

All marks remain trademarks of their respective owners and are used only to identify the provider a thread is talking to. NexusAgent is not affiliated with or endorsed by them. Sources and licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development

```bash
npm run lint
npm test
npm run build
cd src-tauri && cargo fmt --all -- --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked
```

CI runs lint, tests (including the accessibility smoke test), the production build, and a bundle smoke check on Linux, plus formatting, Clippy, and tests on Linux, macOS, and Windows. To run the same bundle smoke check locally after `npm run build`, run `node .github/scripts/verify-frontend-build.mjs` to confirm `dist/index.html` still points at a real bundle.

## Releasing

1. Update the version in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.lock`, and add the matching `## [x.y.z]` section to `CHANGELOG.md`.
2. Commit, then push a tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The **Build & Release** workflow builds the Windows NSIS installer, the macOS universal dmg, and the Linux AppImage/deb, smoke-checks each package, merges their updater fragments into `latest.json`, and publishes the GitHub Release. The tag must match the version in `package.json`.
4. Signing is optional and driven by repository secrets. Windows Authenticode uses `WINDOWS_CERTIFICATE_BASE64` and `WINDOWS_CERTIFICATE_PASSWORD`; macOS Developer ID signing and notarization use `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`. Without them the workflow builds unsigned installers and prints a warning explaining what users will see.
