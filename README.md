# NexusAgent

A lightweight, unified desktop AI coding and chat workbench built with **Tauri v2**, **Rust**, **React**, **TypeScript**, and **Tailwind CSS** — supporting **existing subscription logins via local CLI wrappers** (`claude`, `codex`, `antigravity`) alongside optional direct API keys and local Ollama endpoints.

## Features

- **Native Agent Tool Runtime (v0.2.0)**
  - Native function-calling loop across OpenAI (Chat Completions & Responses), Anthropic, and Gemini with built-in workspace tools (`read_file`, `list_files`, `search_files`, `apply_patch`, `write_file`, `run_command`) and enabled MCP tools registered as native tools.
  - Atomic `apply_patch` engine (`src/lib/agentPatch.ts`) supporting unified diffs and Codex `*** Begin Patch` envelopes — all hunks are preflighted in memory before any file is written.
  - Permission modes (**Plan**, **Ask**, **Auto-edit**, **Full-auto**) with an in-app tool approval modal (**Allow once / Always allow session / Deny**) and read-only shell command detection.
  - Persistent **Claude CLI sessions** via captured `session_id` and `--resume` (with automatic fallback when a session expires).
  - Project instructions (`AGENTS.md`, `CLAUDE.md`), `SKILL.md` skills discovery (`.agents/skills`, `.codex/skills`, `.claude/skills` + user folders) and `/skill-name` invocation.
  - Slash commands (`/compact`, `/clear`, `/review`, `/explain`, `/test`, `/fix`, `/help`), `@file` inline mentions, context-window token meter, per-turn **Rollback** for tool-applied file changes, batch **Accept all / Reject all**, editable Monaco `DiffEditor`, 40ms batched streaming with memoized rendering, `ErrorBoundary`, and GitHub Release update checks.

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
  - Private LAN `http://` endpoints on `192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`, and IPv6 loopback `::1` are pre-allowed in capabilities and CSP so you can connect to an Ollama server on another machine on your network.
- **Model Context Protocol (MCP) Support (`src-tauri/src/mcp_client.rs`)**
  - Native stdio MCP client (JSON-RPC 2.0, initialize handshake, paginated `tools/list`, `tools/call`) written with zero extra Rust crates; keeps persistent sessions for reuse and cleans up child process trees on shutdown or disconnect.
  - **MCP Servers** tab in Settings to add/remove, enable/disable, and **Test & List Tools** for servers such as `npx -y @modelcontextprotocol/server-memory`.
  - Claude CLI receives enabled servers natively via temporary `--mcp-config <file>` JSON. Direct API providers (OpenAI, Anthropic, Gemini, Ollama/Custom) register enabled MCP tools as native function-calling tools alongside built-in workspace tools (up to 12 rounds, 24 KB MCP result cap); endpoints that do not support native tools fall back to standard prompt mode.
- **OS Keychain Credential Vault (`src-tauri/src/keyring_store.rs`)**
  - API keys are stored in **Windows Credential Manager**, **macOS Keychain** (`security`), or **Linux libsecret** (`secret-tool`) via Tauri commands — never written to `nexus-agent-state.json` or `localStorage` in desktop mode.
  - Automatically migrates legacy plaintext keys from `settings_v1` into the OS keychain on startup and scrubs the persisted JSON. Keys stay in memory for active requests and are debounced/flushed to the keychain as you edit them.
- **Fully Offline Code / Diff Inspector (`src/lib/monacoSetup.ts`)**
  - Monaco core `Editor`, `DiffEditor`, lightweight basic-language (Monarch) syntax grammars, and the core `editor.worker` Web Worker are bundled locally by Vite — no `cdn.jsdelivr.net` script fetches and no heavyweight language-server workers needed, and CDN script/style origins are removed from the CSP.
- **Local Persistence & Permissions**
  - `@tauri-apps/plugin-store` with `localStorage` fallback (for non-secret settings and threads).
  - Preconfigured Tauri v2 CSP (`src-tauri/tauri.conf.json`) and capabilities (`src-tauri/capabilities/default.json`) for `fs`, `dialog`, `shell`, `http`, and `store`.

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

Notes for contributors:
- `.npmrc` sets `legacy-peer-deps=true` to avoid an npm 10 arborist crash (`edgesOut`) while resolving Vitest 4’s optional browser/devtools peer sets; `package-lock.json` is generated with this setting so `npm ci` stays consistent.
- `vitest.config.ts` uses `pool: 'vmThreads'` so tests run through native ESM imports and avoid duplicate `@vitest/runner` instances when a Windows shell starts with a lowercase drive letter (`d:\...` vs `D:\...`).

## Remaining Limitations & Roadmap Notes

- **MCP scope:** stdio transport only (remote HTTP/SSE MCP servers are not yet supported). Native `--mcp-config` injection applies to Claude CLI; Codex/Antigravity CLI wrappers run without MCP injection, while Direct API mode supports MCP tool calls across all four API adapters.
- **Linux keyring:** requires `secret-tool` (`libsecret-tools` package) and a running, unlocked Secret Service keyring. If unavailable, NexusAgent shows an error toast rather than falling back to writing plaintext keys to disk.
- **Fonts offline:** Google Fonts (Inter / JetBrains Mono / Newsreader) load when online and fall back cleanly to system fonts when offline; Monaco code and diff rendering itself is 100% offline.
- **Custom CLI args on Windows:** default prompts for `.cmd`/`.bat` CLI shims are piped over `stdin` to avoid `cmd.exe` metacharacter parsing. If you configure custom args containing `{{prompt}}`, keep them free of untrusted shell syntax.
