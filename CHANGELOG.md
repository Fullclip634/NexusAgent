# Changelog

All notable changes to NexusAgent are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Release notes for `latest.json` and
the GitHub Release body are extracted from the matching section below.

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
