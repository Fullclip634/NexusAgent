# NexusAgent

A lightweight, unified desktop AI coding and chat workbench built with **Tauri v2**, **Rust**, **React**, **TypeScript**, and **Tailwind CSS** — supporting **existing subscription logins via local CLI wrappers** (`claude`, `codex`, `antigravity`) alongside optional direct API keys and local Ollama endpoints.

## Features

- **Local Subscription CLI Wrappers (`src-tauri/src/cli_runner.rs`)**
  - Live detection badges (**Installed / Not Found**) for `claude`, `codex`, and `antigravity` with version probing and custom binary path overrides.
  - One-click **Login** buttons that launch `claude login`, `codex login`, or `antigravity login` in an external terminal window (Windows, macOS, Linux).
  - Non-interactive subprocess streaming via `tokio::process::Command` (with `CREATE_NO_WINDOW` on Windows) emitting real-time stdout/stderr chunks over Tauri `"cli-stream"` events, plus race-free cancellation (`cancel_agent_cli`).
  - Automatic CLI flag fallback (`claude --output-format stream-json` → plain `-p`, `codex exec` → `--quiet`, configurable `antigravity` args with `{{prompt}}`).
  - Executes inside your selected workspace folder so CLIs inherit project context automatically, and snapshots `git status --porcelain` before/after to surface modified files as interactive diff cards.
- **Unified 3-Pane Desktop Layout (`react-resizable-panels`)**
  - **Left Sidebar:** New Thread button, **Local Subscription CLIs** status & login panel, parallel threads list (create/rename/delete/switch), workspace folder picker with expandable file tree, and settings trigger.
  - **Center Pane:** Streaming Markdown, collapsible **Thinking / Tool Execution** blocks, copyable code blocks, interactive **Inline Diff Cards** (`View Diff`, `Accept & Write to Disk`, `Reject`), auto-expanding composer (`Enter`/`Shift+Enter`), context file attachment popover, and **Unified Agent & Auth Switcher** (`Claude (Subscription CLI)`, `Codex (Subscription CLI)`, `Antigravity (Subscription CLI)`, `Direct API / Local Ollama (Optional)`).
  - **Right Contextual Drawer:** Live **Artifact / Preview** (sandboxed HTML/JS/SVG iframe + Markdown) and **Code / Diff Inspector** powered by Monaco `Editor` and `DiffEditor`.
- **Optional Direct API & Local Ollama Mode (`src/providers/`)**
  - Direct SSE streaming via `@tauri-apps/plugin-http` (no CORS errors) for Anthropic Messages API, OpenAI Chat Completions & Responses API, Google Gemini API, and Custom / Local OpenAI-compatible servers (Ollama, LM Studio, OpenRouter, Groq) with `/models` discovery.
- **Local Persistence & Permissions**
  - `@tauri-apps/plugin-store` with `localStorage` fallback.
  - Preconfigured Tauri v2 capabilities in `src-tauri/capabilities/default.json` for `fs`, `dialog`, `shell`, `http`, and `store`.

## Run Locally

```bash
cd nexus-agent
npm install
npm run tauri dev
```

## Verify Builds

```bash
npm run build
cd src-tauri && cargo check
```
