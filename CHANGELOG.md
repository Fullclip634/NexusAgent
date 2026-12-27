# Changelog

All notable changes to NexusAgent are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Release notes for `latest.json` and
the GitHub Release body are extracted from the matching section below.

## [0.8.0] - 2026-12-27

### Added

- **Attach files from your computer.** The attach menu uploads any file from disk (or drag files onto the composer, or paste images). Text and code files are inlined into the prompt; images are sent as vision input (for local CLIs they are saved to a temp folder and their paths passed to the agent); video, audio, PDF, and other binaries are passed to local CLI agents by absolute path, with a clear note when an API connection cannot read them.
- **Independent threads and message queue.** Each thread now owns its run state, CLI session, and approvals. Switching threads or starting another thread no longer stops a running agent. Sending while a turn is running queues the message (shown as removable chips) and runs it automatically when the current turn finishes. **Stop** cancels the active turn and clears its queue.
- **Token usage and CLI account limits.** The composer gauge opens a usage panel with the context-window limit and current usage (plus where that number came from), per-thread input/output/cached token totals, and account limit windows. Codex reads `account/rateLimits/read` through `codex app-server`, Antigravity runs `agy usage --json`, and Claude Code shows the 5-hour and weekly windows it reports live while a reply runs, alongside its `/usage` report. Live updates arrive during replies, snapshots persist across restarts, and each CLI has a refresh action and a context-window override in Settings.
- **Live progress timeline.** Assistant replies show tool, command, file, search, MCP, and task activity with running/done/error states, durations, and expandable history. Local CLI parsers and the Direct API agent loop emit these updates; approval prompts show the thread that triggered them.
- **Clear CLI connection states.** Every CLI reports **Connected**, **Sign in needed**, **Installed** (unverified), **Check failed**, or **Not installed** in the sidebar, Settings, and model switcher. The Sign in button is hidden once the CLI is confirmed signed in, and the onboarding checklist only counts connected CLIs.
- **Dynamic model and effort selection.** Removed the fixed `MODEL_PRESETS` catalog. Direct API connections fetch models from `/models` (cached 24h, refresh button in the switcher and Settings), merge discovered and user-added models, and support per-connection effort-level overrides. Local CLIs report models, effort levels, and model/effort flags from the installed binary, with user overrides for custom models, effort values, flag names, and run timeout.
- **Configurable reasoning and context.** API connections can force reasoning/thinking parameters on or off when a newly released model is not recognized automatically. The context meter uses a per-connection/CLI context-window setting or a model-family estimate, and the reasoning-effort picker is available per thread in the composer.
- **No default CLI timeout.** Local CLI runs wait until the CLI exits unless a timeout is configured (minutes) in Settings → Local CLIs, avoiding spurious Codex/Claude timeouts on long tasks.

### Changed

- The empty-thread welcome no longer shows the decorative "Works with" provider cloud; the setup checklist and composer switcher are the single source for what is available. The checklist's follow-up row is marked as a next step instead of a third numbered setup step.
- CLI names are consistent everywhere (for example "Claude Code CLI" instead of a bare "Claude" that collided with the Claude API entry), and duplicate "Not installed" labels were removed from the sidebar and Settings cards. The title bar shows a connection dot for the active CLI.
- After starting a CLI sign-in, NexusAgent re-checks connection state automatically (and whenever the window regains focus), so a completed login no longer leaves the Sign in button visible.
- Stopped replies are marked "Stopped before finishing" instead of looking like a normal empty answer, and an untouched New Thread moves to a usable provider once CLI detection finishes.
- CLI context windows discovered from the installed CLI's model catalog feed the composer context meter, falling back to the Settings override.
- New threads pick the first configured API connection (or first connected CLI) instead of a fixed DeepSeek/Claude default, and use that connection's configured or discovered model.
- Local CLI session IDs are mapped to their owning thread so CLI approval prompts are routed and denied correctly even with several runs active.
- `hydrate` refreshes stale API model catalogs silently in the background without blocking startup.

### Removed

- The "Try a sample preview" demo artifact button and the `demoWorkspace` module.

## [0.7.4] - 2026-12-27

### Fixed

- Restore frontend startup by disabling Tauri prototype freezing, which caused Monaco to throw while initializing and left the application window blank.

## [0.7.3] - 2026-12-27

### Security

- Require normal permission checks for every MCP tool. Server-provided `readOnlyHint` annotations no longer bypass approval or Plan mode restrictions.
- Create new workspace files exclusively so a dangling symlink cannot redirect file creation outside the workspace.

## [0.7.2] - 2026-12-27

### Fixed

- Regenerate all platform application icons from `public/nexus-icon.svg` so the Windows, macOS, and Linux installers, taskbar/Dock tiles, Store tiles, and app window use the current "N" brand mark instead of the old "M" mark.

## [0.7.1] - 2026-12-27

### Fixed

- Give the terminal viewport the theme background (`--bg-code`). xterm's stylesheet paints `.xterm-viewport` black, which showed through the terminal's padding as a thick black frame around the output in light themes.

## [0.7.0] - 2026-12-27

### Added

- Built-in interactive terminal. Toggle it from the title bar or with `Ctrl+Backquote` to dock a real PTY shell below the chat, running in the open project folder. Windows uses PowerShell; macOS and Linux use `$SHELL` (falling back to `/bin/bash`). Tabs, restart after exit, clickable links, and copy (`Ctrl+Shift+C`, or `Cmd+C` on macOS) are included.
- Terminal sessions stay alive while the panel is hidden, are closed when their tab closes, and are killed when the workspace changes or the app exits.

## [0.6.1] - 2026-12-27

### Security

- Block POSIX backslash-obfuscated secret reads (`cat .\env`, `cat .e\nv`) on Linux and macOS in both the TypeScript and Rust shell guards.
- Treat `.git/config`, `.git/config.worktree`, and Terraform state files (`*.tfstate`, `*.tfstate.backup`) as secret files that require explicit per-call consent.
- Require explicit consent for `git show` and `git log -p`/`--patch` output, since committed secrets remain readable in Git history.

### Fixed

- Run Vitest on forked workers so `vi.mock` state cannot leak between test files; the suite now passes reliably on single-core machines.
- Keep the Codex approval bridge hook options before the trailing `-` stdin marker.
- Publish the signed Linux `.AppImage` directly in `latest.json`; Tauri v2 signs the AppImage itself rather than a `.AppImage.tar.gz` wrapper, so the release staging step no longer fails looking for a tar.gz.
- Upload the macOS updater archive (`NexusAgent.app.tar.gz` and its `.sig`) with the release assets; Tauri names the universal archive without a version suffix, which the previous `NexusAgent_*` glob skipped.

### Changed

- Use the app's sans-serif heading on the welcome screen and show provider names next to their logos.
- Replace developer-facing Settings labels (`Local Subscription CLI Wrappers`, `Custom Binary Path`, `Custom Args Override`) with plain-language labels, shorter placeholders, and a collapsed **Technical details** section for raw flags.
- Move `cli_runner` unit tests into a separate module and add smoke tests for the welcome screen, Settings screen, and app shell.

## [0.6.0] - 2026-12-27

### Added

- Prebuilt installers for **macOS** (universal `.dmg` for Apple silicon and Intel) and **Linux** (`.AppImage` and `.deb`) alongside the Windows NSIS installer, all built and published from one tag-triggered release workflow.
- Multi-platform updater manifest (`latest.json`) covering `windows-x86_64`, `darwin-aarch64`, `darwin-x86_64`, and `linux-x86_64`, plus a combined `SHA256SUMS.txt`.
- Approval prompts for **CodeBuddy** (via a `PreToolUse` hook passed with `--settings`) and **Codex** (via a `PermissionRequest` hook passed with `-c`) in Ask and Auto-edit modes, using the same in-app approval dialog as Claude Code.
- First-run **Get started** checklist on empty threads: open a project folder, connect a local CLI or API key, and send the first message. Dismissible and remembered locally.
- `SECURITY.md`, GitHub issue forms, and Dependabot configuration for npm, Cargo, and GitHub Actions.
- Release notes in `latest.json` and on the GitHub Release now come from this changelog.

### Changed

- README install section now lists downloads and verification steps for Windows, macOS, and Linux.
- Settings → General copy describes the approval bridge as covering Claude Code, CodeBuddy, and Codex.
- The approval dialog understands Codex tool names (`shell`, `apply_patch`) in addition to Claude Code/CodeBuddy names.

### Fixed

- Codex `-c` overrides (MCP servers and permission hooks) are inserted before the trailing `-` stdin prompt marker instead of after it.
- The approval-bridge toggle copy no longer claims that only Claude Code can ask for permission.

## [0.5.1] - 2026-12-27

### Fixed

- The approval-bridge toggle knob now stays inside its track in dark and light themes; the ON travel scales with the root font size.

## [0.5.0] - 2026-12-27

### Added

- Claude Code Ask and Auto-edit permission prompts route to NexusAgent's approval dialog through a loopback MCP permission tool (`--permission-prompt-tool`), with a Settings → General toggle.

## [0.4.2] - 2026-12-27

### Fixed

- Slash-command highlighting resets from draft setters instead of a draft effect.
- The composer keeps its minimum height on first paint.

## [0.4.1] - 2026-12-26

### Added

- MCP Streamable HTTP and legacy SSE transports.
- MCP bridging for Codex and OpenCode.
- Verified Antigravity CLI integration (`agy` 1.6.4).

### Changed

- Refreshed screenshots and removed a stale IPv6 limit from the docs.

## [0.4.0] - 2026-12-26

### Added

- Official brand icons for models, CLIs, and connections.

## [0.3.9] - 2026-12-26

### Changed

- Removed remaining contradictory and developer-facing copy.

## [0.3.8] - 2026-12-26

### Fixed

- Honest permission labels and clearer action wording.

## [0.3.7] - 2026-12-26

### Added

- In-app update download, signature verification, install, and restart.

## [0.3.6] - 2026-12-26

### Added

- `update_tasks` checklist tool for multi-step work.

### Changed

- Context limits are no longer guessed.

## [0.3.5] - 2026-12-26

### Changed

- Unified Preview panel naming and simplified permission and MCP copy.

## [0.3.4] - 2026-12-26

### Fixed

- Dropped repeated CLI labels, stale copy, and audit leftovers.

## [0.3.3] - 2026-12-26

### Security

- Closed secret-glob and `.git` command-execution bypasses.

## [0.3.2] - 2026-12-26

### Fixed

- Audit remediation across the backend, providers, and UI.

## [0.3.1] - 2026-12-26

### Fixed

- Windows CI job, clippy lints, and a platform-local origin in the HTTP test.

### Added

- Lint and clippy checks in CI, and optional Authenticode signing in the Windows workflow.

## [0.3.0] - 2026-12-26

### Added

- Multi-provider API connections.
- OpenCode, GitHub Copilot, CodeBuddy, and Cline CLI integrations.
- Security hardening pass.

Earlier releases (0.2.x and older) are listed on
[GitHub Releases](https://github.com/Fullclip634/NexusAgent/releases).
