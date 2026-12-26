# NexusAgent

A desktop AI coding and chat workbench built with **Tauri v2**, **Rust**, **React**, **TypeScript**, and **Tailwind CSS** — supporting **subscription logins via local CLI wrappers** (Claude Code, Codex, GitHub Copilot, OpenCode, CodeBuddy, Cline, and experimental Antigravity) alongside optional direct API keys and local OpenAI-compatible servers.

Version: **0.3.2** · License: **MIT** ([LICENSE](LICENSE))

## Features

- **Native Agent Tool Runtime**
  - Function-calling loop across OpenAI (Chat Completions & Responses), Anthropic, and Gemini with built-in workspace tools (`read_file`, `list_files`, `search_files`, `apply_patch`, `write_file`, `delete_file`, `run_command`) and enabled MCP tools registered as native tools.
  - `apply_patch` engine (`src/lib/agentPatch.ts`) supporting unified diffs (including real `git diff` output, C-quoted paths, and per-side `\ No newline at end of file`) and Codex `*** Begin Patch` envelopes. All hunks are preflighted in memory before any file is written; `Add File` on an existing path and `Update File` on a missing path are rejected.
  - Permission modes (**Plan**, **Ask**, **Auto-edit**, **Full-auto**) with an in-app approval modal (**Allow once / Always allow session / Deny**). Session grants are per-tool for MCP and separate `delete_file` from `write_file`/`apply_patch`.
  - **Plan mode is enforced**: only advertised read tools run, and reading `.env` / `.env.*` files always requires explicit per-read consent in every mode (no session grant).
  - Slash commands (`/compact`, `/clear`, `/review`, `/explain`, `/test`, `/fix`, `/help`), `@file` inline mentions, context-window token meter, per-turn **Rollback**, batch **Accept all / Reject all**, editable Monaco `DiffEditor`, image attachments for vision-capable providers, `reasoningEffort` and `maxToolRounds` settings, and GitHub Release update checks with specific error reporting.

- **Local Subscription CLI Wrappers (`src-tauri/src/cli_runner.rs`)**
  - Live detection badges (**Installed / Not Found / Checking…**) for all 7 CLIs with version probing, custom binary path overrides, and auto re-detection.
  - One-click **Login** buttons that launch the real login flow in an external terminal:

    | CLI | Login command |
    | --- | --- |
    | Claude Code (`claude`) | `claude auth login` |
    | Codex (`codex`) | `codex login` |
    | GitHub Copilot (`copilot`) | `copilot login` |
    | OpenCode (`opencode`) | `opencode auth login` |
    | CodeBuddy (`codebuddy`) | `codebuddy` then `/login` (or `CODEBUDDY_API_KEY`) |
    | Cline (`cline`) | `cline auth` |
    | Antigravity (`agy`) | `agy login` (experimental — binary unverified) |

  - Non-interactive subprocess streaming via `tokio::process::Command` with real-time stdout/stderr chunks, stdin or positional prompt delivery per provider, and process-group cancellation.
  - Verified headless invocations (see Settings → Local CLIs for the live preview built by the same Rust function that runs the CLI):
    - **Codex** ≥ 0.180: `codex exec -s <read-only|workspace-write|danger-full-access> -c approval_policy="never" --json [--skip-git-repo-check] -` (prompt via stdin); resume via `codex exec -s <sandbox> --json resume <id> ... -`.
    - **Claude Code** 2.x: `claude -p --output-format stream-json --verbose --include-partial-messages --permission-mode <mode>` (prompt via stdin), `--mcp-config <temp file>` for MCP.
    - **GitHub Copilot** 1.0.x: `copilot --output-format json --no-ask-user <permission flags>` (prompt via stdin), `--additional-mcp-config <json>` for MCP.
    - **OpenCode** 1.19.x: `opencode run --format json [--auto]` (prompt via stdin), permissions via `OPENCODE_PERMISSION`/`OPENCODE_CONFIG_CONTENT`.
    - **CodeBuddy** 2.x: `codebuddy -p --input-format stream-json --output-format stream-json --verbose` (stream-json stdin), `--mcp-config <temp file>` for MCP.
    - **Cline** 3.0.x: `cline --json <permission flags> "<prompt>"` — the prompt is always the final positional argument (stdin is rejected in `--json` mode) and Cline sessions are stateless (no headless resume).
  - Automatic fallback: stale resume ids are retried with a fresh session (and reported), unknown flags fall back to the plain variant, and custom args are normalized to stay non-interactive while keeping the selected permission flags enforced.
  - Runs inside your selected workspace folder and snapshots workspace state (`git status --porcelain -z -uall` with deterministic ordering, plus non-git directory snapshots) before/after to surface modified, new, and deleted files as interactive diff cards with disk **Revert** support. Truncation is reported explicitly in the UI.

- **Unified 3-Pane Desktop Layout (`react-resizable-panels`)**
  - **Left Sidebar:** New Thread button, **Local Subscription CLIs** status & login panel, thread list (create/rename/delete/switch; one active agent run at a time — thread/workspace switching is locked during a run), workspace folder picker with expandable file tree, and settings trigger.
  - **Center Pane:** Streaming Markdown (fence-aware `<file_edit>` / `<artifact>` / `<thinking>` parsing), collapsible **Thinking / Tool Execution** blocks, copyable code blocks, interactive **Inline Diff Cards** with compact line previews, auto-expanding composer (`Enter`/`Shift+Enter`), file & image attachment popover, model switcher, and permission-mode selector with per-CLI labels.
  - **Right Contextual Drawer:** Theme-aware live **Artifact / Preview** (sandboxed iframe + Markdown) and **Code / Diff Inspector** powered by Monaco `Editor` and `DiffEditor`.

- **Optional Direct API & Local Ollama Mode (`src/providers/`)**
  - Direct SSE streaming via `@tauri-apps/plugin-http` (no CORS errors) for Anthropic Messages API, OpenAI Chat Completions & Responses API (per-preset protocol selection), Google Gemini API, and Custom / Local OpenAI-compatible servers (Ollama, LM Studio, OpenRouter, Groq) with `/models` discovery.
  - Stream integrity checks: truncated streams without a terminal event (`[DONE]`/`finish_reason`/`message_stop`/`response.completed`/`finishReason`) are reported as errors instead of silent `done`; `length`/`max_tokens`/`MAX_TOKENS`/`incomplete` responses show a visible truncation notice; OpenAI Responses `response.failed`/`response.incomplete` are surfaced.
  - Native tool/thinking replay: Anthropic signed thinking blocks, Gemini `thoughtSignature`, and OpenAI Responses `responseOutputItems` are preserved across turns.

- **Model Context Protocol (MCP) Support (`src-tauri/src/mcp_client.rs`)**
  - Native **stdio** MCP client (JSON-RPC 2.0, initialize handshake, paginated `tools/list`, `tools/call`) with persistent sessions and child-process cleanup on shutdown or disconnect.
  - **MCP Servers** tab in Settings to add/remove, enable/disable, and **Test & List Tools**.
  - MCP tools are bridged into **Direct API** runs, **Claude Code**, **CodeBuddy** (`--mcp-config <file>`), and **GitHub Copilot** (`--additional-mcp-config <json>`). Other CLIs keep their own MCP configuration and show an info notice.
  - MCP tools are treated as read-only only when the server explicitly advertises `annotations.readOnlyHint: true`; otherwise they are command-risk and require approval. MCP image results are capped (≤ 4 images, ≤ 2.5 MB base64 each, ≤ 6 MB total) and oversized images are replaced with a text note.

- **OS Keychain Credential Vault (`src-tauri/src/keyring_store.rs`)**
  - API keys are stored in **Windows Credential Manager**, **macOS Keychain** (`security`), or **Linux libsecret** (`secret-tool`) via Tauri commands — never written to `nexus-agent-state.json` or `localStorage` in desktop mode.
  - Automatically migrates legacy plaintext keys into the OS keychain on startup and scrubs the persisted JSON.

- **Fully Offline Code / Diff Inspector (`src/lib/monacoSetup.ts`)**
  - Monaco core `Editor`, `DiffEditor`, only the language grammars actually needed (plus an inline JSON Monarch grammar with no JSON worker), and the core `editor.worker` Web Worker are bundled locally by Vite. The inspector is lazy-loaded; no CDN scripts or language-server workers are used.
  - Inter and JetBrains Mono are self-hosted WOFF2 files in `public/fonts/` loaded via `@font-face`; the UI makes no third-party font or CDN requests.

- **File Safety & Persistence**
  - File reads/writes go through contained Rust commands (`resolve_contained_path`), not the Tauri `fs` plugin. Writes are atomic (same-directory temp file + rename), reads decode UTF-8, UTF-8 BOM, UTF-16LE/BE BOM, and BOM-less UTF-16LE, and binary files can be deleted/reverted via base64 snapshots.
  - `@tauri-apps/plugin-store` with `localStorage` fallback; writes are serialized through a per-key promise queue. Thread snapshots are compacted on save (only the latest assistant message keeps full `detectedFiles`).

## Permission Modes

The labels shown in the UI reflect each provider's **actual headless behavior** (see `src/lib/permissions.ts`):

| Provider | Plan | Ask | Auto-edit | Full auto |
| --- | --- | --- | --- | --- |
| Direct API (native tools) | read tools only, `.env` needs consent | writes/shell prompt | edits auto, shell prompts | no prompts (`.env` still prompts) |
| Claude Code | `--permission-mode plan` | headless prompts auto-denied | `acceptEdits`, shell prompts auto-denied | `bypassPermissions` |
| CodeBuddy | `--permission-mode plan` | headless prompts auto-denied | `acceptEdits`, shell auto-denied | `--dangerously-skip-permissions` |
| Codex | `-s read-only` | `-s read-only`, no prompts | `-s workspace-write` | `-s danger-full-access` |
| Copilot | `--plan --deny-tool write --deny-tool shell` | write/shell hard-denied | `--allow-tool write --deny-tool shell` | `--allow-all-tools` |
| Cline | `--plan` | `--auto-approve false` | `-y` (limited auto-approve) | `--auto-approve true` |
| OpenCode | `edit`/`bash`/`webfetch` denied | `edit`/`bash` ask (auto-reject headless) | edits allow, bash ask | `--auto` |

`run_command` sandboxing: on **Linux with `bubblewrap` installed**, commands run in a bubblewrap sandbox confined to the workspace (read-only commands are additionally network-isolated with a read-only workspace). On other platforms, or when `bwrap` is unavailable, commands run with the workspace as cwd plus lexical/canonical path and symlink checks — this is **not a full OS sandbox**, and the tool output says so explicitly.

## Run Locally

```bash
npm install
npm run tauri dev
```

Prerequisites: Node.js 22+, Rust stable, and the Tauri v2 system dependencies for your platform (on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev pkg-config` and optionally `bubblewrap`).

## Verify Builds, Lint & Tests

```bash
npm run lint        # Biome (recommended rules + pragmatic overrides in biome.json)
npm test            # Vitest
npm run build       # tsc -b && vite build
cd src-tauri
cargo fmt --all -- --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

CI (`.github/workflows/ci.yml`) runs lint, tests, and the production build on Linux, plus `cargo fmt --check`, `clippy -D warnings`, and `cargo test` on Linux and Windows.

## Installer, Signing & Updates

- **Windows NSIS `.exe`** is the primary prebuilt artifact (`.github/workflows/build-windows.yml`). A matching `.sha256` file is published with each release. Verify with `Get-FileHash <installer>.exe -Algorithm SHA256` or `certutil -hashfile <installer>.exe SHA256`.
- **WebView2 bootstrapper is embedded** (`bundle.windows.webviewInstallMode: embedBootstrapper`, silent). The installer stays small (~6–10 MB) and downloads the WebView2 runtime at install time only when it is missing, so a first-time install on a machine without WebView2 needs internet access.
- **Authenticode signing** happens only when repository secrets `WINDOWS_CERTIFICATE_BASE64` (PFX base64) and `WINDOWS_CERTIFICATE_PASSWORD` are configured. Otherwise the build logs a warning and the installer is unsigned — Windows SmartScreen may show a warning; choose **More info → Run anyway** after verifying the SHA-256 checksum.
- **No built-in auto-updater**: **Settings → Check for updates** queries GitHub Releases, reports specific failures (rate limit, 404, scope/TLS, invalid payload), and opens the release page for a manual download.
- **Platform status:** macOS and Linux are supported from source but no prebuilt macOS/Linux artifacts are published yet; build them locally with `npm run tauri build` and report issues.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + ,` | Open Settings |
| `Ctrl/Cmd + K` | Focus composer |
| `Ctrl/Cmd + Shift + C` | Toggle right drawer |
| `Ctrl/Cmd + Shift + L` | Toggle left sidebar |

## Known Limitations & Unverified Boundaries

- **Antigravity (`agy`)** integration exists but its CLI flags could not be verified against a public binary — treat it as experimental and check `agy --help` locally.
- **MCP transport:** stdio only (remote HTTP/SSE MCP servers are not supported). MCP bridging applies to Direct API runs plus Claude Code, CodeBuddy, and GitHub Copilot CLI runs.
- **Linux keyring:** requires `secret-tool` (`libsecret-tools`) and a running, unlocked Secret Service keyring. If unavailable, NexusAgent shows an error toast rather than writing plaintext keys to disk.
- **IPv6 literal endpoints:** `tauri-plugin-http`'s URLPattern parser rejects bracketed IPv6 literals such as `http://[::1]:*` (including them invalidates the entire scope list). Use `localhost` or `127.0.0.1` for local servers; private IPv4 LAN ranges and `https:` are allowed in `src-tauri/capabilities/default.json`.
- **Headless CLI "Ask" is not interactive:** `-p`/stdin/JSON modes cannot display approval prompts, so unapproved tool calls are denied by the CLI itself (surfaced in chat) rather than prompting a NexusAgent modal.
- **Windows `.cmd` shims:** prompts are piped via stdin and arguments are passed with batch-safe escaping; custom args containing `{{prompt}}` should still avoid untrusted shell syntax.
- **Live paid API subscriptions and CLI binaries** are not exercised in CI; unit tests cover protocol/parser behavior with local fixtures and loopback servers.

## Contributing Notes

- `biome.json` enables the recommended lint rules with a few deliberate stylistic overrides (e.g. `noNonNullAssertion`, `useTemplate`, `noExplicitAny`, `noArrayIndexKey`) and disables formatting/organize-imports so the existing code style is preserved.
- `vitest.config.ts` uses `pool: 'vmThreads'` so tests run through native ESM imports and avoid duplicate `@vitest/runner` instances when a Windows shell starts with a lowercase drive letter (`d:\...` vs `D:\...`).
- `.npmrc` keeps `legacy-peer-deps=true` to avoid an npm 10 arborist crash while resolving Vitest 4's optional peer sets.
