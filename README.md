# NexusAgent

A desktop app for working with AI coding assistants. It runs on Windows, macOS, and Linux (Tauri v2) and connects either to local CLI subscriptions you already have — Claude Code, Codex, GitHub Copilot, OpenCode, CodeBuddy, Cline, and Google Antigravity — or to direct API providers and local OpenAI-compatible servers.

Version: 0.5.0 · License: MIT ([LICENSE](LICENSE))

## Screenshots

![NexusAgent overview: chat with a task checklist and reviewable diff, workspace file tree, MCP server settings, and the model switcher](docs/screenshots/overview.png)

| Main view, light theme | MCP servers: stdio, Streamable HTTP, and legacy SSE |
| --- | --- |
| ![NexusAgent main view in light theme](docs/screenshots/main-light.png) | ![MCP server settings showing stdio, HTTP, and SSE transports](docs/screenshots/mcp-settings-dark.png) |
| **Project workspace** | **Model and CLI switcher** |
| ![Workspace tab with a project file tree](docs/screenshots/workspace-dark.png) | ![Model switcher listing local CLIs and direct API providers](docs/screenshots/model-switcher-dark.png) |

Screenshots show a sample workspace and conversation.

## What it does

- Chat in threads with streaming replies, Markdown, code blocks, file and image attachments, and a context-window meter.
- Pick a model or CLI from a switcher that shows each provider's official mark — Claude, Claude Code, OpenAI/Codex, Gemini, DeepSeek, Antigravity, OpenCode, Copilot, CodeBuddy, Cline, Groq, OpenRouter, Ollama, LM Studio, and more. The same icons carry through Settings, the sidebar CLI panel, message headers, and the thread list.
- Follow multi-step work with a live task checklist in the chat; it updates as the agent works and is saved with the thread.
- Work in a project folder you choose. The assistant can read, search, edit, and run commands through built-in tools, and edits appear as reviewable diffs you can apply, undo, or edit by hand.
- Choose how much the assistant may do without asking: Plan (read-only), Ask, Auto-edit, or Full auto (asks only for sensitive actions). Direct API chats and Claude Code ask in the approval dialog; other local CLIs run headless and deny unapproved actions. Settings → General shows a plain summary for each mode, with per-CLI flags under Details.
- Open a Preview panel on the right for live HTML/Markdown artifacts and a code/diff viewer for workspace files and proposed edits.
- Add MCP servers — local stdio processes or remote Streamable HTTP / legacy SSE endpoints — to give Direct API chats and the Claude Code, CodeBuddy, GitHub Copilot, Codex, and OpenCode CLIs extra tools.
- Store API keys in the OS keychain (Windows Credential Manager, macOS Keychain, Linux libsecret) rather than the app's JSON state or localStorage.
- Update in-app from Settings → Check for updates: NexusAgent checks the latest release, downloads the signed installer, verifies its signature, installs it, and restarts.

## Install

On Windows, download `NexusAgent_<version>_x64-setup.exe` and its `.sha256` from [Releases](https://github.com/Fullclip634/NexusAgent/releases), then verify the hash before running:

```powershell
Get-FileHash .\NexusAgent_*_x64-setup.exe -Algorithm SHA256
```

The installer is unsigned unless a signing certificate is configured, so Windows SmartScreen may warn you; choose More info → Run anyway after checking the hash. The WebView2 bootstrapper is embedded and only downloads the runtime if it is missing.

macOS and Linux have no prebuilt installers yet. Build from source:

```bash
npm install
npm run tauri dev      # run in development
npm run tauri build    # build an installer/bundle
```

Requires Node.js 22+, Rust stable, and the Tauri v2 system dependencies for your platform (on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev pkg-config`; `bubblewrap` is optional).

## Limits

- Claude Code's Ask and Auto-edit modes open NexusAgent's approval dialog by default, through a loopback MCP permission tool; turn the bridge off in Settings → General to restore headless auto-deny. Other local CLIs run headless, so their approval prompts are denied by the CLI and reported in chat. Direct API chats use the same approval dialog.
- Antigravity CLI integration is verified against `agy` 1.6.4: stream-json stdin/stdout, `--mode accept-edits|auto|plan`, `--dangerously-skip-permissions`, and `--conversation` resume. Older builds fall back to `-p` prompt delivery.
- MCP supports local stdio servers and remote Streamable HTTP or legacy SSE endpoints. NexusAgent passes its servers to Claude Code, CodeBuddy, GitHub Copilot, Codex, and OpenCode; Antigravity (`agy mcp add`) and Cline (`cline mcp`) keep their own MCP configuration.
- Legacy SSE MCP servers are not bridged to Codex because Codex configures streamable HTTP only.
- Secret-file protection is best-effort. NexusAgent asks before most secret access (`.env`, keys, `.npmrc`, and shell commands that reference them), but this is not a guarantee for every route and not a sandbox.
- `run_command` uses a bubblewrap sandbox only on Linux when `bwrap` is installed; elsewhere it runs in the workspace folder with path checks and is not an OS sandbox.
- The Linux keyring needs `secret-tool` and an unlocked Secret Service keyring. Without it, saving keys fails with an error instead of writing plaintext.
- Paid APIs and real CLI binaries are not exercised in CI; tests use fixtures and loopback servers.

## Brand icons

Provider icons are bundled inline SVGs, so they render offline, follow the light/dark theme, and stay within the app's CSP. Monochrome marks (OpenAI, OpenCode, Cline, LM Studio, Ollama) use `currentColor`; color marks keep their official brand colors and gradients.

All marks remain trademarks of their respective owners and are used only to identify the provider a thread is talking to. NexusAgent is not affiliated with or endorsed by them. Sources and licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development

```bash
npm run lint
npm test
npm run build
cd src-tauri && cargo fmt --all -- --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked
```

CI runs lint, tests, and the production build on Linux, plus the Rust checks on Linux and Windows.
