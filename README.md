# NexusAgent

A lightweight, unified desktop AI coding and chat workbench built with **Tauri v2**, **Rust**, **React**, **TypeScript**, and **Tailwind CSS** — supporting **existing subscription logins via local CLI wrappers** (`claude`, `codex`, `antigravity`) alongside optional direct API keys and local Ollama endpoints.

## Features

- **Local Subscription CLI Wrappers (`src-tauri/src/cli_runner.rs`)**
  - Live detection badges (**Installed / Not Found**) for `claude`, `codex`, and `antigravity` with Unix executable verification, version probing, custom binary path overrides (with native file picker), and auto re-detection.
  - One-click **Login** buttons that launch `claude login`, `codex login`, or `antigravity login` in an external terminal window (Windows, macOS, Linux) with shell-safe escaping.
  - Non-interactive subprocess streaming via `tokio::process::Command` (with `CREATE_NO_WINDOW` on Windows) emitting real-time stdout/stderr chunks over Tauri `"cli-stream"` events, large-prompt `stdin` delivery, and process-group cancellation (`cancel_agent_cli`).
  - Automatic CLI flag fallback (`claude --output-format stream-json --verbose` → `--output-format stream-json` → plain `-p`, `codex exec` → `--quiet`, configurable `antigravity` args with `{{prompt}}` or `stdin`).
  - Executes inside your selected workspace folder so CLIs inherit project context automatically, and snapshots `git status --porcelain -uall` plus already-dirty file contents before/after to surface modified, new, and deleted files as interactive diff cards with disk **Revert** support (`revert_workspace_file`).
- **Unified 3-Pane Desktop Layout (`react-resizable-panels`)**
  - **Left Sidebar:** New Thread button, **Local Subscription CLIs** status & login panel, parallel threads list (create/rename/delete/switch), workspace folder picker with expandable file tree, and settings trigger.
  - **Center Pane:** Streaming Markdown (code-block-aware `<file_edit>` / `<artifact>` / `<thinking>` parsing), collapsible **Thinking / Tool Execution** blocks, copyable code blocks, interactive **Inline Diff Cards** (`View Diff`, `Accept & Write to Disk` / `Keep Change`, `Reject` / `Revert`), auto-expanding composer (`Enter`/`Shift+Enter`), context file attachment popover, and **Unified Agent & Auth Switcher** (`Claude (Subscription CLI)`, `Codex (Subscription CLI)`, `Antigravity (Subscription CLI)`, `Direct API / Local Ollama (Optional)`).
  - **Right Contextual Drawer:** Theme-aware live **Artifact / Preview** (sandboxed HTML/JS/SVG iframe + Markdown) and **Code / Diff Inspector** powered by Monaco `Editor` and `DiffEditor`.
- **Optional Direct API & Local Ollama Mode (`src/providers/`)**
  - Direct SSE streaming via `@tauri-apps/plugin-http` (no CORS errors) for Anthropic Messages API, OpenAI Chat Completions & Responses API (per-preset protocol selection), Google Gemini API, and Custom / Local OpenAI-compatible servers (Ollama, LM Studio, OpenRouter, Groq) with `/models` discovery.
- **Local Persistence & Permissions**
  - `@tauri-apps/plugin-store` with `localStorage` fallback.
  - Preconfigured Tauri v2 CSP (`src-tauri/tauri.conf.json`) and capabilities (`src-tauri/capabilities/default.json`) for `fs`, `dialog`, `shell`, `http` (HTTPS + loopback), and `store`.

## Run Locally

```bash
cd NexusAgent
npm install
npm run tauri dev
```

## Verify Builds & Tests

```bash
npm test
npm run build
cd src-tauri && cargo test
```

## Known Roadmap Items

- MCP server transport (`mcpTransportSupported` is currently `false` in `src-tauri/src/lib.rs`).
- OS keychain / Stronghold storage for API keys (currently stored locally in `nexus-agent-state.json`).
- Bundled local Monaco assets for fully offline Code/Diff inspection.
- `http://` LAN endpoints outside `localhost`/`127.0.0.1` require adding the host pattern to `src-tauri/capabilities/default.json`.
