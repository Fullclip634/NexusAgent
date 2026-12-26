# Changelog

All notable changes to NexusAgent are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Release notes for `latest.json` and
the GitHub Release body are extracted from the matching section below.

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
