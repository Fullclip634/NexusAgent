# Independent Release Audit — NexusAgent v0.2.1

- **Audited commit:** `a55e1bea087681213f6bdecd074386c13550e686` (`a55e1be chore(release): v0.2.1 clean first-run experience without canned demo thread`)
- **Audited release artifact:** GitHub Release `v0.2.1` asset `NexusAgent_0.2.1_x64-setup.exe` (5,485,156 bytes)
- **Installer SHA-256:** `f55b568847f05bb4a80db14342e5a88c50376a5c41747c49671353b48a22ddce`
- **Audit date:** 2026-12-25 / 2026-12-26 (local time, GMT+8)
- **Method rule:** Project Markdown files (README, notes, prior completion logs) were **not** treated as evidence. Every finding below comes from source inspection, executed code tests, official documentation, or running the **shipped release binary**.

---

## 1. Executive Verdict

| Question | Verdict |
|---|---|
| Is NexusAgent 100% complete and fully working at every level? | **No.** Core paths are broken in the shipped `v0.2.1` release binary, not merely in edge cases. |
| Is it comparable to Codex, Claude Code, or Antigravity at a world-class standard? | **No.** It is a polished-looking prototype / early-beta wrapper lacking OS sandboxing, unified permission enforcement, real token streaming on key paths, reliable patch/diff semantics, deep tooling, caching, and release hardening. |
| Is the interface clean and responsive? | **Visually clean at ~1360px width, yes. Functionally responsive and coherent, only partially.** Real diff, file-tree, navigation, and state bugs interfere with daily work. |
| Are there signs of AI slop? | **Yes** — dead subsystems covered by self-referential tests, fake capability flags, contradictory prompts, version drift, suppressed warnings, mislabeled UI states, and borrowed brand identity. |
| Is it 100% ready to release and use? | **No — not for public release and not for unsupervised work on real repositories.** Usable only as a **supervised personal alpha** today. |

---

## 2. Evidence Base and Verification Boundaries

### What was executed and observed

1. **GitHub API (public repository metadata):**
   - `CI` workflow run (`51774242518`) and `Build Windows Installer` run (`51774250696`) on commit `a55e1bea` both reported `completed / success`.
   - Release `v0.2.1` is published (not draft, not prerelease) with asset `NexusAgent_0.2.1_x64-setup.exe` (5,485,156 bytes).
   - Downloading job logs via unauthenticated API returned HTTP 403 (`Must have admin rights to Repository`), so CI pass/fail status is verified from Actions metadata, not raw log text.
2. **Real shipped binary executed (not a dev server):**
   - Downloaded `setup.exe`, extracted with 7-Zip **without installing it**, and ran `nexus-agent.exe` via WebView2 DevTools Protocol (CDP).
   - Verified `window.__TAURI_INTERNALS__` exists, `get_runtime_info` returned `{ version: "0.2.1", os: "windows", arch: "x86_64" }`, and `location.href` was `http://tauri.localhost/`.
   - Executed real Rust IPC commands, real React UI clicks, real store persistence, real Monaco rendering, real `Input.dispatchMouseEvent` mouse clicks, and CDP `Log` collection.
   - Captured **17 native screenshots**.
   - Because WorkBuddy's outer sandbox conflicts with Chromium's default renderer sandbox, WebView2 had to be launched with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=... --no-sandbox --disable-gpu"`. That flag only disables Chromium's nested sandbox so the renderer can run inside our audit sandbox; it is **not** required on a normal Windows host.
3. **Source-level execution tests:**
   - Bundled the actual TypeScript modules with esbuild against controlled in-memory filesystems and mocked HTTP/SSE responses, and invoked the real Zustand store actions (`sendMessage`, `acceptFileEdit`, `rejectFileEdit`) and real `executeAgentTool`.
4. **Build, type, dependency, and test runs:**
   - `npx tsc -b --force` -> **0 errors** (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` enabled).
   - `npx vite build --outDir <fresh-temp-dir> --emptyOutDir=false` -> **passed** (3005 modules).
   - Plain `npm run build` failed locally **only** while Vite emptied `dist/`: stack trace shows WorkBuddy sandbox's `node-safe-delete-shim.cjs` -> `genie-trash.exe ... ETIMEDOUT`. This is a host sandbox tooling failure, **not** an application source defect.
   - `npm test` (Vitest 4.1.12) -> **47/47 tests passed** across 9 files (~0.16–0.2s actual test execution), but process exits with `close timed out after 10000ms / Tests closed successfully but something prevents Vite server from exiting`. Reproduced under **both** `pool: 'vmThreads'` and `pool: 'forks'`.
   - `npm audit --json` -> **0 known vulnerabilities** across all severities.
   - No ESLint or Prettier script/dependency is configured; `.npmrc` sets `legacy-peer-deps=true`.
   - Rust tests: **20 `#[test]`/`#[tokio::test]` functions** counted in `src-tauri/src`. `cargo`/`rustc` are **not installed locally**, so Rust behavior was verified through **compiled release-binary IPC** and CI status, not local `cargo test`.
5. **Official documentation cross-checks (fetched primary docs, not blogs):**
   - OpenAI Codex non-interactive docs: `codex exec` defaults to **read-only** sandbox, requires a **Git repository by default** (`--skip-git-repo-check` to override), edits require `--sandbox workspace-write`, JSONL requires `--json`, resume uses `codex exec resume <SESSION_ID>`, `--full-auto` is unsupported.
   - Claude Code CLI reference: login command is **`claude auth login`** (`claude login` is not listed); `--permission-mode` accepts `default`, `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`, `manual`; partial streaming `stream_event` messages require `--include-partial-messages` with `-p --output-format stream-json`.
   - Google Antigravity docs/installer layout and local binary: official CLI binary is **`agy`** (`agy.exe`), installed on Windows to `%LOCALAPPDATA%\agy\bin` (local version 1.6.1 supports `-p`, `--mode`, `--output-format stream-json`, `--conversation`, `login`).

### What was deliberately NOT done / NOT verified

- **No live paid/subscription model calls were made.** User Claude/Codex/Antigravity subscription tokens were not spent. CLI tests used an instrumented fake CLI through Nexus's **real** Rust spawn/stdin/event/git-diff pipeline.
- **No API keys existed in Windows Credential Manager** (`cmdkey /list` showed no NexusAgent entries), and none were written. Anthropic/OpenAI/Gemini live cloud endpoints were tested via **mocked SSE/HTTP**, not paid live calls.
- **Tool approval click-through E2E (Allow/Deny reaching tools) is not runtime-verified.** In native API runs, the local mock HTTP request failed before tool calls executed; generic error bubbles were observed. Permission policy functions and modal code were verified by source and pure-function tests only.
- **Stop button process kill:** one fake `.cmd` child PID was observed still running 2.1s after UI stopped (`stopSettledInMs: 608`, `childProcessStillAliveAfterStop: true` at ~2.1s) and later exited via its own script timer. A follow-up long-hang test could not run because subsequent WebView2/browser launches timed out in this host sandbox. Findings report that exact observation without generalizing a failure rate.
- **Later WebView2/browser launches failed under host sandbox load** (`HRESULT 0x800705B4` WebView2 creation timeout in Tauri `app.rs:1573`; `msedge.exe --version` `ETIMEDOUT`). Therefore pixel measurements below are from the **1360px client session** (client height ~844px at default 1360x860 window), while 960x620 layout statements are explicitly marked as CSS math projections, not screenshots.

---

## 3. P0 — Release-Blocking Defects

### P0-1. Live HTML Artifact Preview does not run JavaScript in the shipped release

- **Severity:** Blocker (flagship feature broken in production build)
- **Proof [Native E2E]:**
  - Opened `"Try a sample preview"` in the real release binary. Sample rendered statically (`0 clicks`, `"Ready — click Increment to test live interaction."`).
  - Executed both isolated-world DOM `.click()` and real CDP trusted mouse events (`Input.dispatchMouseEvent` mousePressed/mouseReleased at the button center). Counter remained `"0 clicks"`; `typeof btn.onclick` was `"object"` (i.e., `null` — handler never attached).
  - CDP `Log.entryAdded` recorded at `about:srcdoc`:
    > `Executing inline script violates the following Content Security Policy directive 'script-src 'self' 'unsafe-inline' 'sha256-...'. Note that 'unsafe-inline' is ignored if either a hash or nonce value is present in the source list. The action has been blocked.`
- **Cause:** Tauri adds `'sha256-...'` hashes to `script-src` while `src-tauri/tauri.conf.json:26` also lists `'unsafe-inline'`. Per CSP spec, hashes/nonces override `'unsafe-inline'`. `<iframe srcDoc={srcDoc}>` (`src/components/ArtifactPreview.tsx:117-122`) inherits the parent CSP, so all inline scripts and inline event handlers in `<artifact type="html">` are blocked.
- **Why it looked like it worked:** In browser/Vite dev (`vite` server), no Tauri CSP response header exists, so inline scripts run. Nobody tested the built binary's CSP against artifacts.
- **Contradictory copy:** Sample says `"This HTML/JavaScript runs locally inside a sandboxed iframe"` and `"Ready — click Increment to test live interaction"` (`src/lib/demoWorkspace.ts:62,68`); system prompt advertises `Live Preview drawer` (`src/providers/prompts.ts:17`).

### P0-2. Plan (read-only) mode is not enforced on CLI wrappers — files are modified

- **Severity:** Critical safety/trust bug
- **Proof [Native E2E + Store test]:**
  - Set composer `<select aria-label="Agent permission mode">` to `plan` (orange shield + `"Plan"` rendered in UI — see `d1` screenshot).
  - Sent a prompt on default `claude-cli`. Fake CLI process wrote `tracked-edit.txt` on disk (`fileOnDiskChangedByProcess: true`), and UI displayed `2 pending file change(s)` with `Keep Change` / `Revert` buttons.
  - Store-level test confirmed `permissionMode: 'plan'` still calls the CLI adapter with `modelConfig` having **no permission field** (`modelConfigHasPermissionField: false`).
- **Code:** `src/store/useAppStore.ts:1114-1158` CLI branch never reads `permissionMode`; built-in tools only use it in API branch at `:1208-1212`. Rust `cli_runner.rs:494-546` never passes Claude's supported `--permission-mode plan`.
- **Caveat hidden in fine print:** Chat message (`useAppStore.ts:885`) admits `/plan` applies "for built-in and MCP tools" and select `title` tooltip (`ComposerBar.tsx:335`) mentions it on hover, but visible UI shows an active orange Shield + `Plan` next to a Claude CLI model.

### P0-3. Codex CLI wrapper flags are broken for real editing

- **Severity:** Blocker for Codex subscription mode
- **Proof [Official docs + local `codex exec --help` + code]:**
  - Primary variant is `['exec', prompt]` or `['exec', '-']` (`src-tauri/src/cli_runner.rs:552-564`) — **no `--sandbox` flag**, so official default **read-only** sandbox applies. No `--skip-git-repo-check`, so non-git folders fail by default.
  - Fallback variants are `['--quiet']` and `['--quiet', prompt]` (`:556,567`): `--quiet` does not exist in installed `codex-cli 0.172.0` (`codex exec --help` and `codex --help` checked) and omits `exec`.
  - No `--json` (`codexCli.ts:40-46` pipes raw stdout to `text` and raw stderr to `thinking`, claiming `nativeThinking: true` at `:16`).
  - No session resume (`codex exec resume <SESSION_ID>` is supported upstream, unused; `useAppStore.ts:1121-1124` only reads `cliSessionIds` for `claude-cli`). Every Codex turn restarts from scratch with only last 6 messages x 1200 chars.

### P0-4. Antigravity CLI searches wrong binary name and misses standard install

- **Severity:** Blocker for Antigravity out-of-the-box experience
- **Proof [Native IPC + official installer layout + local machine]:**
  - Real `detect_cli_tools` on this machine returned Claude `Installed` (2.1.287) and Codex `Installed` (`codex-cli 0.172.0` on second probe), but Antigravity `installed: false`, `binaryName: "antigravity"`, `loginCommand: "antigravity login"`.
  - Actual official Antigravity CLI `agy.exe` 1.6.1 IS installed at `C:\Users\User\AppData\Local\agy\bin\agy.exe`. Passing it as `customPaths.antigravity` returned `installed: true`.
- **Code:** `cli_runner.rs:105-110` uses `default_bin: "antigravity"`. Even when custom `agy.exe` is used, `loginCommand` string stays `"antigravity login"` (`:315`).
- **Antigravity invocation issues:** Uses `-p` plain text only with fallback to bare positional `[prompt]` (`cli_runner.rs:588-593`), which risks starting interactive TUI (no overall CLI timeout in `run_agent_cli` select at `:1127-1134`). Does not use `--output-format stream-json`, `--mode`, or `--conversation`/`--resume`. `supportsThinking: true` in `registry.ts:101` is unsubstantiated.

### P0-5. Claude CLI "Login" button runs invalid command `claude login`

- **Severity:** High/Blocker for first-run subscription sign-in via UI button
- **Proof [Official docs + installed `claude --help`]:** Official docs list `claude auth login`; installed Claude Code `2.1.287 (Claude Code)` help Commands section lists `auth` and **no `login`**.
- **Code:** `cli_runner.rs:96` sets `login_args: &["login"]`; `detectCliTools` browser fallback repeats `claude login` (`src/providers/cliBridge.ts:41,50`); `auth_hint` also says `claude login` (`cli_runner.rs:97`).
- **Effect:** Clicking `Login` opens `cmd /K ... claude login`, which fails, while `launch_cli_login` returns `Ok("Opened terminal for ...")` so UI pushes an info/success-style toast.

### P0-6. Windows shell tool corrupts quoted commands and truncates away error tails

- **Severity:** Blocker for Direct API / Ollama agent execution on Windows
- **Proof [Native `agent_run_command` IPC on release binary]:**
  - `node -e "console.log(1+1)"` -> `exitCode: 0`, `stdout: ""`, `stderr: ""` — expected `2`, silently empty success.
  - `git log -1 --pretty=format:"%h %s"` -> `exitCode: 128`, `stderr: fatal: ambiguous argument '%s"': unknown revision or path not in the working tree.`
  - Simple `echo` worked (72ms warm; first cold `echo` 9.5s in sandbox).
- **Cause:** `src-tauri/src/agent_tools.rs:177-178` uses `Command::new("cmd").args(["/C", command.as_str()])`. Rust std escapes inner double quotes as `\"`, which `cmd.exe` does not interpret like a shell — so quoted arguments with spaces or quotes break. Use `raw_arg` (`/S /C`).
- **Output truncation drops the important part:** `read_stream_capped` (`agent_tools.rs:136-155`) keeps the **first** `20_000` bytes and discards everything after. Build/test error summaries are at the tail; agent sees early output and misses the failure reason.

### P0-7. `apply_patch` loses edits on same-file sections and is not atomic on disk

- **Severity:** Blocker (silent code loss while reporting success)
- **Proof [Executed real `executeAgentTool`]:**
  - **Two sections for same file in one Codex patch:** Patch with `*** Update File: f.ts` (`-one/+ONE`) followed by `*** Update File: f.ts` (`-four/+FOUR`):
    - Result: `returnedIsError: false`, `reportedSuccess: true`, `modifiedFilesEntriesReported: 2`
    - Final disk: `"one\ntwo\nthree\nFOUR\n"` -> **`ONE` lost** (`firstEditLost: true`).
    - Cause: preflight loop (`src/lib/agentTools.ts:282-313`) reads `disk` independently for each `fp` from original disk, builds separate `next` strings, then writes sequentially (`:333-343`), overwriting the first edit.
  - **Partial write failure:** Patch to `a.ts` and `b.ts` with simulated `EPERM` on `b.ts`:
    - `aTsActuallyChangedOnDisk: "new-a\n"`, `returnedModifiedFilesCount: 0`, `returnedIsError: true`, message `Tool error (apply_patch): EPERM simulated write failure: D:/repo/b.ts`.
    - Caller receives no `modifiedFiles` for changes already written — untracked partial mutation.
  - **Grammar gaps (`src/lib/agentPatch.ts`):** `*** Delete File:` and `*** Move to:` throw (`:102-105`); `/dev/null` deletion throws (`:116-118`); pure insertion `@@ -2,0 +3,1 @@` on `L1\nL2\nL3\nL4\n` produced `"L1\ninserted\nL2\nL3\nL4\n"` instead of `"L1\nL2\ninserted\nL3\nL4\n"` (`parseHunkHeader` `Math.max(1, ...)` at `:40` + `oldStart - 1` at `:243` off-by-one on 0-length old range). `inCodexBlock` dead variable suppressed with `void inCodexBlock` (`:158`).

### P0-8. Diff review, Keep/Revert, and Rollback misstate or corrupt real files

- **New files show an empty diff in Monaco [Native E2E]:**
  - `openDiffInInspector` (`useAppStore.ts:680`) does `if (diskContent !== null && !fallbackOriginal) originalContent = diskContent`. Empty `fallbackOriginal = ''` is falsy, so for new files already on disk it sets original = new content.
  - In `c1-new-file-diff.png`, Monaco showed `export const hello = "world";` on both original and modified models with **zero insertion/deletion classes** (`lineCount: 2`, all `view-line` with plain parent classes), while card claims `NEW` and `+2 -0`.
  - Control `<file_edit>` proposal diff (`c2-proposal-diff.png`) correctly rendered `line-delete` decorations — proving Monaco works, and the bug is specific to `originalContent` overwrite.
  - Line count inflation: `computeDiffStats('', 'only line\n')` returned `{ additions: 2, deletions: 0 }` (`src/lib/diffUtils.ts:70-73` splits on `\n` and counts trailing empty element). Visible in screenshots (`+2 -0` on 1-line files).
- **Keep overwrites newer user edits [Executed store test]:**
  - Agent `write_file` already wrote `V1`, then `V2` on disk. Simulated user formatter changing file to `V2-FORMATTED-BY-USER` on disk after agent finished. Calling `acceptFileEdit` on card 1 rewrote `currentContent` (`V2`) over it (`acceptCard1OverwroteNewerUserFormat: true`).
  - Root cause: `useAppStore.ts:1723` writes `content` even for `cliFile` (already-on-disk) changes; `acceptAllFileEdits` also loops `acceptFileEdit` on `detectedFiles` (`:1630-1632`). Keep/Accept on already-applied changes must be metadata-only.
- **Multi-round same-file Reject wipes later edits [Executed store test]:**
  - Two `write_file` calls on `a.ts` (`V0 -> V1 -> V2`) produced two flat `detectedFiles` entries. Rejecting card 0 reverted disk to `V0` (`afterRejectCard0Disk: "V0"`, `rejectCard0WipedRound2Change: true`) while card 1 status remained `accepted`. Rejecting card 0 after later edits destroys later work.
- **Rollback marks rejected even when disk reverts fail [Code]:**
  - `rollbackTurn` (`useAppStore.ts:1579-1603`) catches per-file revert errors and increments `reverted` only on success, but **unconditionally** sets every target status to `'rejected'` and `turnRolledBack: true`. UI disables Rollback button when `turnRolledBack` (`MessageItem.tsx:286`), so failed reverts can never be retried via button.
  - Reverts (`useAppStore.ts:1783` and `lib.rs:206`) overwrite disk without verifying current content matches expected post-edit content -> clobbers manual edits made after the turn.
- **Pre-existing dirty files misattributed as agent-created [Observed Native E2E]:**
  - In `d1`, `new-on-disk.ts` (created before the turn, never touched by fake CLI) appeared in `"2 pending file change(s)"` with `NEW` badge alongside `tracked-edit.txt`.
  - Mechanism: `collect_modified_files` uses `before.unwrap_or_default()` (`cli_runner.rs:707`). If `git status --porcelain -uall` times out (2s limit at `:642`) before run, `before` is `None`, `was_dirty_before` is false for all files, and every pre-existing untracked file is labeled `is_new: true, originalContent: ''`. Clicking **Revert** (`useAppStore.ts:1783-1788` with `delete_file = isNew`) **deletes a pre-existing user file**.
  - Also caps snapshots at 30 dirty files and results at **12 files** (`MAX_MODIFIED_RESULTS`, `cli_runner.rs:18-19,753`) and tracks nothing outside Git repos (`git_status_entries` returns `None` -> `modified_files: []`).

### P0-9. Claude CLI parser drops valid JSON answers and does not truly stream tokens

- **JSON answer silently swallowed [Native E2E]:**
  - `handleClaudeJsonLine` (`src/providers/claudeCli.ts:36-148`) parses any line starting with `{`. If JSON is valid but has no recognized `type` (`assistant`, `stream_event`, `result`, etc.), nothing is emitted.
  - Real test: fake CLI rejected `--output-format` with `error: unknown option '--output-format'`, so Rust retried 3 variants (confirmed in invocation log: `['-p','--output-format','stream-json','--verbose']` -> `['-p','--output-format','stream-json']` -> `['-p']`). Variant 3 output plain text `{"answer": 42, "status": "ok"}` (exit 0).
  - User bubble rendered **only**: `Completed with no text output. Check Thought / Tool Execution logs or workspace diffs.` (`jsonAnswerVisibleToUser: false`, `d2-json-fallback-dropped.png`).
- **Not token-level streaming:** Rust passes `--output-format stream-json --verbose` without `--include-partial-messages` (Grep: string absent from entire `src`). Official Claude docs require `--include-partial-messages` for partial `stream_event` deltas. Without it, text arrives in whole assistant-message chunks after generation, not live tokens.
- **Other CLI presentation bugs:**
  - Failed-attempt stderr is emitted immediately (`cli_runner.rs:1093`), so after fallback succeeds the collapsed Thought preview shows `error: unknown option '--output-format'` (seen in `d2`).
  - `--resume` prompts duplicate context: turn 2 real invocation args had `--resume sess-native-e2e-001` **and** stdin contained `Recent conversation context:\nUser: Edit tracked file in plan mode\n\nAssistant: Hello from real IPC!\n\nSecond turn message` (1,622 bytes). `buildCliPrompt` (`cliBridge.ts:91-120`) always prepends system prompt, file tree, and last 6 turns.
  - Nonzero exit error (`cliBridge.ts:207-211`) is generic ``exited with code N. If you are not signed in yet, click Login...`` — omits stderr tail, misleading for sandbox/git/rate-limit errors.
  - `run_agent_cli` has no timeout at all (`cli_runner.rs:1127-1134`).

### P0-10. MCP session cache crosses workspaces, and tool results drop images

- **Cross-workspace CWD leak [Native IPC E2E]:**
  - Real calls on release binary:
    1. `mcp_list_tools` for spec `mcp-cwd-test` with `workspacePath: .../mcp-ws-a`
    2. `mcp_list_tools` for identical spec with `workspacePath: .../mcp-ws-b`
    3. `mcp_call_tool` `get_cwd` (returns server `process.cwd()`)
  - Observed: `spawnCountAcrossTwoWorkspaces: 1`, `actualToolResultCwd: "CWD=C:\\Users\\User\\AppData\\Local\\Temp\\nexus-audit\\mcp-ws-a"`.
  - Cause: `McpSession.signature()` (`mcp_client.rs:49-57`) hashes command/args/env/name but **not `workspace_path`**, and `get_or_connect` (`:425-455`) reuses session on signature match despite spawning with `cmd.current_dir(ws)` (`:248-250`).
  - Consequence: after switching projects, agent MCP file/shell tools operate on the **previous workspace directory**.
- **Image results stripped [Executed test]:** `formatMcpToolResult` (`src/lib/mcpBridge.ts:91`) converts image blocks to text `"[Image content omitted: image/png]"` (verified output `"[Image content omitted: image/png]\ndone"`). Screenshot/browser MCP tools are blind to the model.
- **Settings UI cannot configure real-world env-based MCP servers [Native DOM]:**
  - Verified on Settings -> MCP Servers: input placeholders are only `Server name...`, `Command...`, `Arguments...` (`hasEnvInput: false`); server buttons are `Disable`, `Test & List Tools`, delete icon (`hasEditServerButton: false`).
  - `env` exists in `McpServerConfig` type and Rust spec, but has **no UI input** and is stored in settings JSON (not OS keychain). To change args, user must delete and recreate server.
- **MCP transport & lifecycle limits:**
  - Stdio only: `McpServerSpec` requires `command` (`mcp_client.rs:36-39`) and `spawn_session` resolves an executable (`:231`). No HTTP/SSE/OAuth remote MCP despite `mcpTransportSupported: true` in `lib.rs:131`.
  - `mcp_list_tools` loops servers **sequentially** (`mcp_client.rs:494`) with `INIT_TIMEOUT_MS = 45_000` (`:15`) — e.g. 4 unresponsive servers can block a turn ~3 minutes before first model token.
  - Rejects all server-initiated requests (`sampling/createMessage`, `roots/list`, `elicitation/create`) with `-32601` (`mcp_client.rs:319-335`).
  - Hard cap 80 MCP tools sent to model (`agentTools.ts:130`).
  - Unsupported-tools fallback (`useAppStore.ts:1309-1321`) switches to `baseSystemPrompt` (`AGENTIC_SYSTEM_PROMPT`), which contains no MCP tool definitions — enabled MCP servers become unavailable after fallback.
  - `mcp_call_tool` (`mcp_client.rs:533-541`) only checks `state.sessions` map, not `enabled` flag — cached sessions remain callable until disconnected.

### P0-11. Direct API providers break protocol fidelity and hide errors

- **Anthropic extended thinking is advertised but never enabled [Executed test]:**
  - `anthropic.ts:27` `nativeThinking: true`, `registry.ts:111,118` `supportsThinking: true`, yet request body has no `thinking` key (`anthropic.ts:59-69`). Verified captured body keys: `["model","max_tokens","temperature","system","messages","stream"]`.
  - System prompt asks model to emit `<thinking>` XML tags instead (`prompts.ts:26`), parsed visually by `parser.ts` as fake thinking — and unclosed tags swallow the answer (see Section 5).
  - If thinking were enabled, `formatAnthropicMessages` (`toolProtocol.ts:195-221`) drops prior thinking blocks and cryptographic signatures — Anthropic API rejects multi-turn tool use missing thinking signatures.
  - **No prompt caching:** Grep for `cache_control` in `src` -> 0 matches. Full system prompt + file tree + rules + skills + history is re-sent uncached each tool round.
- **Gemini multi-turn tool calling drops `thoughtSignature` [Executed test]:**
  - `formatGeminiContents` (`toolProtocol.ts:289-293`) emits only `{ functionCall: { name, args } }`; `extractGeminiFunctionCalls` (`:301-318`) does not capture signatures. Verified `geminiThoughtSignaturePreserved: false`. Thought-enabled Gemini models reject replayed tool calls lacking signatures.
  - `gemini.ts` puts API key in URL query (`:50`), ignores `finishReason` (safety/recitation blocks) and `promptFeedback` (`:90-131` — safety-blocked replies become silent `done`), and labels provider `"Antigravity / Gemini"` (`:25`).
- **OpenAI protocol & truncation bugs [Executed tests]:**
  - `streamChatCompletions` always sends `temperature` and `max_tokens` (`openai.ts:73-74`) — never `max_completion_tokens` (verified). Reasoning models on Chat Completions reject `temperature`/`max_tokens`.
  - `finish_reason: 'length'` emits `done` with no truncation error/warning (verified `emittedDoneChunk: true`, `emittedErrorChunk: false`).
  - Responses API ignores `status: 'incomplete'` / `incomplete_details.reason: 'max_output_tokens'`: test with zero text output emitted `done: true`, `hasTextChunk: false`, `emittedError: false`. With default `maxTokens: 4096` (`useAppStore.ts:96`), reasoning models can exhaust budget on reasoning and show a blank "completed" message.
  - Abort mid-stream emits `done`: `readSseStream` (`sse.ts:31-34`) returns normally on `signal.aborted`, then providers' `if (!sawError)` emits `done` (verified `openAiEmitsDoneAfterAbort: true`; same pattern in `anthropic.ts:123`, `gemini.ts:127`).
  - `formatResponsesInput` (`toolProtocol.ts:131-139`) drops `m.content` on messages with `toolResults` (verified).
  - Hardcoded `maxRounds = 12` (`useAppStore.ts:1265`), sequential tool execution (`:1343` `for...of await`), no retry/backoff on 429/503/529 anywhere.
- **Errors swallowed into generic strings [Observed Native E2E + code]:**
  - In native Custom provider tests against a local mock server, both turns failed before completing and rendered red bubbles saying only **`Request failed unexpectedly.`** (screenshots `e1-api-agent-loop-diff-and-mcp.png`, `e2-approval-modal.png`).
  - Code cause: `useAppStore.ts:1429` `err instanceof Error ? err.message : 'Request failed unexpectedly.'`. Tauri `invoke` rejections carry serialized strings/objects, not `Error` instances. `tauriFetch` (`@tauri-apps/plugin-http`) rethrows raw plugin errors. So transport failures (e.g. Ollama not running on default `http://localhost:11434/v1`) lose the real cause.
  - *(Boundary note: exact transport cause of the failure to our sandbox-local mock server was not isolated before WebView2 failed to restart. Under controlled in-process fetch mocks, the Direct API tool loop itself works — see Section 6 Positive Findings.)*
  - Compaction error handler has same `instanceof Error` pattern (`:1550`).

### P0-12. Release is unsigned and release pipeline is not production-hardened

- **Unsigned binaries [PE inspection]:** Both `setup.exe` and extracted `nexus-agent.exe` have PE data directory index 4 (Certificate Table) `size = 0` -> no embedded Authenticode signature. Windows SmartScreen will flag/block as unknown publisher. `build-windows.yml` has no signing step; `tauri.conf.json` has no publisher metadata.
- **No checksums or signed auto-updater [GitHub API + `Cargo.toml`]:**
  - Release assets list for `v0.2.1` contains **only** `NexusAgent_0.2.1_x64-setup.exe` — no `.sha256` checksum file, no `.sig`, no updater bundle/signature.
  - `Cargo.toml` does not include `tauri-plugin-updater`. Settings update check (`src/lib/updateCheck.ts`) only queries GitHub `/releases/latest` and opens release page via `shell.open` — manual download/install only.
- **Release not gated on tests, Windows code untested in CI:**
  - `build-windows.yml` triggers on `workflow_dispatch` or tag push `v*`, runs `npm ci` and `npm run tauri build -- --bundles nsis` — **no `npm test`, no `cargo test`** — and does not `needs:` the `CI` workflow (they are separate workflows).
  - `ci.yml` runs `Frontend (build & test)` and `Rust / Tauri (check & test)` only on `ubuntu-latest`. Windows-specific Rust (`win_cred` advapi32 FFI, `.cmd` wrappers, `taskkill`, `CREATE_NO_WINDOW`) is never unit-tested in CI.

---

## 4. Filesystem Security, Permissions, and Sandbox Issues

1. **Unrestricted plugin-fs scope + symlink escape (`capabilities/default.json:20-27`, `tauriBridge.ts:137-155`):**
   - `fs:scope` allows `"path": "**"` for `fs:allow-write-text-file`, `allow-read-text-file`, `allow-mkdir`, etc.
   - `writeWorkspaceFile` and `readWorkspaceFileByRelative` use `plugin-fs` directly and do **not** canonicalize paths. A symlink/junction inside the workspace pointing outside it is followed for writes. By contrast, `revertWorkspaceFile` calls Rust `resolve_contained_path` (`lib.rs:135-180`) which canonicalizes — two inconsistent security models.
2. **`resolveWorkspacePath` mangles absolute paths instead of rejecting them [Executed test]:**
   - `tauriBridge.ts:73` does `.replace(/^\/+/, '')` before checking only `'..'` segments:
     - `resolveWorkspacePath('D:/repo', '/etc/passwd')` -> `'D:/repo/etc/passwd'` (leading slash stripped, not rejected).
     - `resolveWorkspacePath('D:/repo', 'C:\\Windows\\win.ini')` -> `'D:/repo/C:/Windows/win.ini'` (drive colon retained mid-path).
3. **Read-only shell classifier bypass (`permissions.ts:26-39,58-71`):**
   - `READ_ONLY_PREFIXES` includes `'git diff'`.
   - Verified `isReadOnlyShellCommand('git diff --ext-diff') === true` -> `getToolRisk` `'read'` -> `evaluatePermission('plan'|'ask', 'read', false) === 'auto'`. `git diff --ext-diff` invokes external diff drivers configured in Git config — arbitrary code execution auto-approved in Plan mode.
   - Also `isReadOnlyShellCommand` operators regex (`:61`) lacks `%` cmd variable expansion and `^` escape character on Windows.
4. **Session grant scope is very broad (`agentTools.ts:150-159`):**
   - One `"Always allow (this session)"` on any non-read shell command adds `'workspace:run_command'`, auto-approving **all** subsequent shell commands (including destructive ones) for that session. Similarly `workspace:write` covers all file writes, and `mcp:${serverId}` covers all tools on that server. Modal button text says `"Always allow (this session)"` without stating scope is all commands of that category.
5. **CSP console errors on every load [Native `Log` capture]:**
   - Tauri response CSP `connect-src` includes 19 sources rejected by WebView2 as invalid (`It will be ignored`):
     - `http://[::1]:*`
     - `http://192.168.*:*`
     - `http://10.*:*`
     - `http://172.16.*:*` through `http://172.31.*:*`
   - These log **19 console errors on every page load and 19 more inside each artifact iframe** (`verify-csp-diff-results.json` has exact entries). Partial IPv4 octet wildcards (`192.168.*`) are invalid in CSP grammar.
   - *(Accuracy note: Nexus API calls use `tauriFetch` -> Rust reqwest, which is not subject to page CSP; so CSP entries do not block provider API calls in Tauri. They do pollute console and affect browser-context fetch inside iframes.)*
6. **Broad HTTP and `shell` permissions:** `http:default` allows `https://*` and `https://*/*` (any HTTPS endpoint) plus private ranges; `shell:allow-open` enabled. Least privilege is not enforced.

---

## 5. Additional High / Medium Findings by Subsystem

### 5.1 CLI runner & cancellation

- **Stop button declares stopped before process tree is verified dead:**
  - `stopStreaming` (`useAppStore.ts:1447-1458`) calls `cancelAgentCli` without awaiting and immediately `set({ isStreaming: false })`.
  - Native E2E (`hang` fake CLI via `fake-claude.cmd` -> child `node.exe`): Stop button disappeared after `608ms`; `1.5s` later `childProcessStillAliveAfterStop: true` for fake Node PID 2008. Later check confirmed PID 2008 eventually exited via its script's own 60s timer. `kill_process_tree` on Windows ignores `taskkill` status (`cli_runner.rs:282` `let _ = tk.status().await`) and runs `child.kill()` on outer `cmd.exe` — killing outer cmd can orphan inner Node process.
  - MCP `disconnect_all` and `mcp_test_server` shutdown **did** kill their direct `node.exe` child processes cleanly in native tests (`tempServerStillRunningAfterTestReturns.running: false`, `persistentPidRunningAfterDisconnectAll: false`). MCP spawns direct resolved binary, unlike `.cmd` wrapper chain.
- **`agent_run_command` cannot be cancelled:** `agentTools.ts:381-390` invokes `agent_run_command` without any abort/cancel handle; `agent_tools.rs:158-233` only supports timeout (up to 600s). Clicking Stop in UI does not kill running shell commands from Direct API tools.
- **Cancelled CLI runs hide partial file changes:** `cli_runner.rs:1200` `Some(dir) if !was_cancelled => collect_modified_files(...)` skips diff collection on cancel — any edits made before user hit Stop never appear in diff cards.
- **Canceller map race (`cli_runner.rs:911-920,1194`):** Starting a second run with the same `session_id` replaces map entry and signals first run; first run's cleanup `state.cancellers.lock().await.remove(&session_id)` then removes **the second run's** canceller, making second run uncancellable.
- **Temp MCP config secrets & cleanup (`cli_runner.rs:830-883,1195`):** MCP `env` values (tokens) are written to predictable temp path `nexus-agent-mcp-<session>.json` — `0o600` on Unix, default permissions on Windows — removed only after loop or spawn error, not on crash/exit. Key sanitization can collide (`foo bar` and `foo_bar` both become `foo_bar`, silently dropping one server).
- **Probe version flakiness (`cli_runner.rs:295`):** `probe_version` timeout is 2.5s; real `detect_cli_tools` returned Codex `version: null` on two probes and `"codex-cli 0.172.0"` on another (cold `.CMD` + node startup variance). `installed` is unaffected, so no user-facing break, but version display flickers.

### 5.2 Agent loop, tools, and edit tracking

- **Built-in toolset is minimal:** Exactly 6 tools in `agentTools.ts:44-120`: `read_file`, `list_files`, `search_files`, `apply_patch`, `write_file`, `run_command`. Missing: `delete_file`, rename/move file, git diff/status helper, web fetch/search, todo/task tracking, subagents, LSP/diagnostics, PTY terminal (only external OS terminal window for login), and image/vision attachments.
- **No image/vision input anywhere:** `AttachedFile` (`types.ts:93-99`) has only string `content`. Anthropic `formatAnthropicMessages`, OpenAI chat/Responses formatters, and Gemini `formatGeminiContents` all emit text strings only — screenshots/images can't be attached or returned to models.
- **`read_file` reads whole file before slicing:** `readWorkspaceFileByRelative` -> `readTextFile(fullPath)` (`tauriBridge.ts:134`) loads entire file into memory before slicing lines in `agentTools.ts:231-235`.
- **`list_files` / workspace tree depth and count caps:** `loadWorkspaceTree` uses `maxDepth: 5` (`tauriBridge.ts:95`); `list_files` flattens max 400 entries (`agentTools.ts:242`). Deep files invisible to both tree UI and model listing.
- **`search_files` primitive and main-thread sync:** Literal substring only (no regex/glob/path filter), skips dot-dirs except `.github` (`agent_tools.rs:99`), `pub fn agent_search_files` synchronous `std::fs` walk (`:117`) runs on main thread in Tauri v2 (non-async commands run on main thread).
- **Workspace path split-brain across threads:**
  - `sendMessage` uses global `state.workspacePath` (`useAppStore.ts:859`), while `rollbackTurn` and `acceptFileEdit` use `ownerThread?.workspacePath ?? get().workspacePath` (`:1567,1663`).
  - `clearWorkspace` clears global workspace only (`:598-602`) — leaves `thread.workspacePath` on threads, so re-selecting threads restores workspace you just closed.
  - `selectThread` (`:780-790`) only changes global workspace when `thread.workspacePath` is truthy — selecting a thread whose `workspacePath` is `null` leaves previous thread's workspace active. Agent can edit in folder A while rollback looks in folder B.
- **Global streaming and approval state across threads:** Module-level `activeAbortController`, `activeCliSessionId`, `approvalResolver`, `sessionGrants`, and store-wide `isStreaming` (`useAppStore.ts:117-120`) are global, while `selectThread` is unrestricted. Approval modal for thread A overlays thread B. When thread A finishes with an artifact, store auto-opens its artifact drawer over whichever thread user switched to (`:1406-1418`). Session grants survive thread switches across different workspaces (cleared only on folder pick, `clearWorkspace`, and `clearActiveThread`).

### 5.3 Model selection, context meter, compaction, skills

- **Settings `customModel` override is dead once thread has model [Executed store test]:**
  - Set `settings.providers.anthropic.customModel = 'claude-custom-from-settings-999'` via real `updateProviderSettings`; actual `model` sent to provider was `'claude-sonnet-4-5'`.
  - Code: `activeThread.model.trim() || apiCfg?.customModel.trim()` (`useAppStore.ts:957-959`) — thread model is never empty after any preset/custom selection.
  - Label/placeholder disagree: `"Default Custom Model Override"` vs `"Optional fallback model ID"` (`SettingsModal.tsx:942,966`).
- **`setThreadModel` wipes `openAiApiStyle` on custom IDs:** `useAppStore.ts:842` sets `openAiApiStyle: resolvedApiStyle` where `resolvedApiStyle` is `undefined` for non-preset model IDs. `sendMessage` then falls back to `apiCfg.openAiApiStyle` (default `'chat_completions'` for OpenAI), so a custom OpenAI reasoning model ID gets Chat Completions + `temperature` + `max_tokens` instead of Responses API.
- **Context meter is not real token usage:**
  - Grep confirmed zero `usage` parsing in providers. Meter estimates `chars * 0.25` over messages + attachments (`ComposerBar.tsx:142-158`, `slashCommands.ts:58-66`).
  - In Claude CLI `--resume`, Claude internally reads dozens of files that are not in Nexus messages -> meter can show tiny % while real context is nearly full.
  - Ollama/custom models without preset `contextWindow` default to `200,000` in meter (`ComposerBar.tsx:155`) — Ollama default `num_ctx` is much smaller (commonly 4k/8k unless configured).
  - Meter hits 85% red (`ComposerBar.tsx:546`) with **no automatic compaction** — compaction is manual only.
- **Compaction issues:**
  - `partitionForCompaction` (`compaction.ts:10-20`) slices last 4 messages without respecting turn boundaries. `/help` and `/plan` (no args) append standalone assistant messages (`useAppStore.ts:880-925`), so slicing can place summary `user` message adjacent to another `user` message or mid-exchange.
  - Compaction summarizes `m.content.slice(0, 6000)` and total `90_000` chars (`compaction.ts:28,34`) and `maxTokens: 1600` (`useAppStore.ts:1518`).
  - CLI compaction ignores `chunk.type === 'error'` (`:1526-1528`) -> failed compaction surfaces generic `'Compaction returned an empty summary.'` toast.
- **Skills integration bugs:**
  - `buildSkillsCatalogBlock` (`projectContext.ts:31-35`) tells model for user-global skills (`relativePath: null`) to use skill at absolute `s.path`, and header says read with `read_file` — but `read_file` joins relative paths to workspace root, so absolute `C:\Users\...` path becomes `D:\workspace\C:\Users\...` and fails.
  - `skills.rs:172-176` scans user-global `.agents/skills` and `.claude/skills` but **omits `~/.codex/skills`** (workspace `.codex/skills` is included at `:164`).
  - Hand-rolled YAML frontmatter parser (`skills.rs:14-100`) does not handle inline comments/escaped quotes robustly; scans symlinked dirs (`p.is_dir()` follows symlinks at `:113`).

### 5.4 Persistence

- **Store bloat:** `persistThreads` (`useAppStore.ts:307-319`) saves every message with `attachments` full file contents and `detectedFiles` entries holding both `originalContent` and `currentContent` in full. Long coding sessions store repeated copies of whole files in one `threads_v1` JSON.
- **Unsequenced fire-and-forget writes:** `persistSettings` and `persistThreads` use `void writePersistedValue(...)` (`storage.ts:35-50`); concurrent `store.set` + `store.save()` calls aren't queued — last disk writer to finish can persist stale state over newer actions.
- **localStorage fallback logic broken on missing key:** `readPersistedValue` (`storage.ts:20-25`) returns `value ?? null` inside `try` when Tauri store is present — it only falls through to `localStorage` on thrown exception, never when store key is absent.

### 5.5 Markdown / tag parser and editor bugs

- **Unclosed tag swallows remainder of answer [Executed test]:**
  - `parseAssistantContent` (`parser.ts:174-179`): when `closeMatch` is null, `innerEnd = raw.length`, `cursor = raw.length`.
  - Verified input `'Here is my answer:\n<thinking>thinking...\n\nFINAL ANSWER SHOULD BE VISIBLE'` -> final answer segment type `'thinking'`, `isOpen: true` — hidden inside collapsed thinking UI after stream finishes (`ThinkingBlock` collapses on complete).
- **Embedded closing tag inside file content terminates early [Executed test]:**
  - `closeRegex = new RegExp('</' + tagName + '\\s*>', 'i')` (`parser.ts:174`) ignores code fences/strings inside `<file_edit>`.
  - Input containing `const tag = "</file_edit>";\nexport const realCode = 123;` parsed file content as `const tag = "` and leaked rest into markdown (`fileEditEmbeddedCloseTag` proof).
- **Single-line language-less fenced block renders as inline pill [Native DOM + SSR]:**
  - `MessageItem.tsx:46-55` strips trailing newline before computing `raw.includes('\n')`. Verified in native DOM: `<code class="nexus-inline-code">const one = 1;\n</code>` with `parentTag: "DIV"` — no block container, header, or Copy button.
- **`InlineDiffCard` has no inline diff:** `InlineDiffCard.tsx:49-150` renders header, stats, badges, buttons only — no changed lines visible inline despite system prompt and Settings copy advertising inline diff cards.
- **Monaco model reuse and review state:**
  - `<Editor>` in `CodeDiffInspector.tsx:131-136` has no `path` prop -> single default Monaco model shared across all files -> Ctrl+Z undo history and cursor/view state cross files. `<DiffEditor>` (`:109`) also lacks explicit model paths.
  - Inspector Apply button remains active after user clicks Reject (`rejectFileEdit` doesn't update `inspector` object); `originalContent` in inspector isn't updated on Apply.
  - Only Monarch basic grammars loaded (`monacoSetup.ts`) — syntax highlighting only, no LSP/IntelliSense/diagnostics (code comment is honest about this).
- **XML code blocks get misleading Preview button:** `CodeBlock.tsx:16-17` includes `'xml'` in `isPreviewable` and `handlePreview` opens non-SVG XML as `type: 'html'`.

### 5.6 Thread and workspace UX friction

- **Delete thread has no confirmation or undo:** `LeftSidebar.tsx:183` calls `deleteThread` directly on hover trash icon click; `useAppStore.ts:808-829` permanently removes thread and persists immediately.
- **Workspace files hidden behind second tab after opening/reloading:** `LeftSidebar.tsx:36` initializes `activeSection = 'threads'`, and `selectWorkspaceFolder` (`useAppStore.ts:557-577`) does not switch it. Measured after reload with workspace open: `Threads` selected, `leftSidebarShowsFileButtons: false`.
- **Transient `Not Found` for installed CLIs on startup:** `cliStatuses` initial state sets `installed: false` (`useAppStore.ts:333-341`), and `CliStatusPanel.tsx:61` ignores `isDetectingClis` -> displays `Not Found` until `detectClis` finishes (observed in `a1`/`a2` screenshots after reload, later flipped to `Installed` in settled DOM).
- **Deep file tree folders appear empty when expanded [Native E2E]:**
  - Test file on disk: `src/main/java/com/example/deep/DeepFile.java`.
  - After clicking through chain to `deep`: `expandedChevronShown: true`, `wrapperChildCount: 1` (only button inside wrapper), `deepFileVisible: false`.
  - Cause: Rust `scan_dir` returns `children: Some(Vec::new())` at max depth (`lib.rs:82-86`, `tauriBridge.ts:95` passes 5), and `FileTree.tsx:73` only renders children already in memory (no lazy loading on expand).

### 5.7 Navigation, scroll, accessibility, performance

- **Markdown external links navigate main Tauri window away [Native E2E]:**
  - Clicked `<a href="https://example.com">` in chat -> `location.href` became `https://example.com/` (`linkNavigation.navigatedMainWindowAway: true`). Navigated back via CDP to restore app.
  - `MarkdownView` (`MessageItem.tsx:38-68`) has no custom `a` component and no `target` (`markdownLinkMarkup: '<a href="https://example.com">'`). Tauri default navigation permits leaving `tauri.localhost`, replacing the entire app UI with the remote site. `tauri.conf.json` has no `navigate-to` CSP directive or custom `on_navigation` handler.
- **Auto-scroll hijack every 40ms [Code]:** `CenterPane.tsx:41-48` runs `scrollIntoView` whenever `lastContentLen` changes with no `isNearBottom` check — user scrolling up to read during streaming is yanked back to bottom every 40ms.
- **Hover-only invisible keyboard focus:** `LeftSidebar.tsx:167` and `FileTree.tsx:108-112` action buttons use `opacity-0 group-hover:opacity-100` without `focus:opacity-100` or `focus-within:opacity-100` — keyboard tab reaches invisible buttons.
- **Popovers & modals lack keyboard/focus semantics:** Model switcher and attach menus close on outside `mousedown` only (no Escape, arrow navigation, `role="menu"`, or `aria-expanded` on triggers — `ComposerBar.tsx:95-107,254-263,356-369`). Modals handle Escape but have no focus trap or initial focus (`SettingsModal.tsx`, `ApprovalModal.tsx` code review).
- **No global keyboard shortcuts:** Only textarea keys and modal Escape — no `Ctrl+K`/`Ctrl+N`/`Ctrl+,`/`Ctrl+L` equivalents.
- **Settings modal fixed height:** `SettingsModal.tsx:241` uses `h-[600px]` (measured 600px in runtime DOM) with no `max-h` viewport bound. Tauri `minHeight` 620 leaves 10px margins (less than backdrop `p-4` 16px); smaller browser viewports clip modal.
- **Bundle size warning suppressed:** Vite output emitted `CodeDiffInspector` JS chunk **2,887.89 kB** (752.42 kB gzip) plus ~90 language chunks from importing all basic languages (`monacoSetup.ts:2`), while `vite.config.ts:34` sets `chunkSizeWarningLimit: 4000` to hide warning. Lazy-load boundary itself works (`RightDrawer.tsx:6`) and initial chunk is ~798 kB (239 kB gzip).

---

## 6. What Actually Works (Verified Positives — Fair Credit)

This is not a non-working toy: substantial parts run well when exercised on their happy paths.

1. **Real build & type pipeline:** Strict TypeScript check passes cleanly with **0 errors**; isolated production Vite build succeeds (3005 modules); Linux CI and Windows release builds pass on `a55e1be`; real Windows `nexus-agent.exe` launches and initializes Tauri, plugins, and IPC bridge without panicking under normal operation.
2. **Offline Monaco works in desktop release:** In real native app, opening Diff Inspector loaded Monaco from `http://tauri.localhost` — resource origins were only `http://tauri.localhost`, `https://fonts.googleapis.com`, `https://fonts.gstatic.com` (no CDN scripts). Control diff (`tracked-edit.txt` proposal) rendered correct `line-delete` lines and syntax tokens.
3. **Streaming text dedup & session capture work on structured Claude JSON:** Real E2E with fake `claude` emitting `stream_event` deltas followed by complete `assistant` frame produced **one** copy of `"Hello from real IPC!"` (`hasSingleHello: 1`), captured `session_id` into `thread.cliSessionIds['claude-cli']`, and turn 2 passed `--resume sess-native-e2e-001`.
4. **Direct API native tool loop works on happy path [Executed real modules]:** OpenAI Chat Completions SSE `tool_calls` split across two fragments -> accumulator -> `executeAgentTool('write_file')` -> `role: 'tool'` message with matching `tool_call_id: 'call_1'` -> second round -> `'Final summary after tool.'`. Verified 2 rounds, valid tool-call message structure, and mock disk content updated to `v1\n`.
5. **Permission policy pure functions behave as coded for tested cases:** 47/47 unit tests pass; Plan removes write/shell tool definitions from Direct API tool list; parse-error tool calls are converted into `isError` tool results rather than executed (`useAppStore.ts:1352-1364`).
6. **API keys are stripped from persisted settings and kept in OS keychain:** Code uses Windows Credential Manager native FFI (`CredWriteW`/`CredReadW`/`CredDeleteW` via advapi32 in `keyring_store.rs`), and `sanitizeSettingsForPersistence` zeroes `apiKey` on every `persistSettings` call. Verified real `nexus-agent-state.json` after native runs had all four `"apiKey": ""` entries. Platform backends exist for macOS (`security`) and Linux (`secret-tool`).
7. **Revert path canonicalization (Rust) is careful:** `resolve_contained_path` (`lib.rs:135-180`) canonicalizes workspace and target parents, rejects `..` and path prefixes and escapes, and has unit tests for traversal blocking. MCP direct child shutdown (`shutdown`, `shutdown_all`) cleanly terminated spawned test processes on Windows in live tests.
8. **UI visual polish at desktop width is genuinely good:** Warm dark/light token sets, consistent component spacing and typography, custom scrollbars, 40ms batched stream updates, memoized `MessageItem`, auto-growing textarea, outside-click menu dismissal, ErrorBoundary present (though off-palette).

---

## 7. AI Slop Assessment (Specific, Evidence-Backed)

| Slop type | Evidence |
|---|---|
| **Dead feature covered by its own tests** | `parseMcpToolCalls`, `buildMcpToolsPrompt`, `isMcpBridgeSupported` in `src/lib/mcpBridge.ts` are not imported anywhere in app code (Grep verified). All 4 tests in `src/__tests__/mcp.test.ts` test those dead XML functions, so "MCP tests green" tests a retired subsystem while the real native MCP path has session-CWD and image-loss bugs. Settings copy still says providers call MCP "through NexusAgent's MCP tool bridge" (`SettingsModal.tsx:488`). |
| **Dead variable silencing lint** | `inCodexBlock` toggled at `agentPatch.ts:77,82`, never used except `void inCodexBlock;` at `:158`. |
| **Fake capability flags** | `nativeThinking: true` for Anthropic (`anthropic.ts:27`) without ever sending `thinking`; `supportsThinking: true` for Codex/Antigravity (`registry.ts:95,101`) when stderr/raw text is labeled thinking; `get_runtime_info` returns hardcoded `"mcpTransportSupported": true` (`lib.rs:131`) for stdio-only client. |
| **Prompt XML hacks instead of native features** | `prompts.ts:26` asks model to emit `<thinking>` XML tags instead of wiring native reasoning — creating fake collapsible thinking blocks and tag-swallowing bugs. |
| **Contradictory prompt layers** | `AGENTIC_SYSTEM_PROMPT` (`prompts.ts:6-14`) instructs full-file `<file_edit>` blocks; `NATIVE_TOOLS_SYSTEM_NOTE` (`useAppStore.ts:122-127`) says changes are already on disk and not to emit `<file_edit>` for tool edits — appended together in native tool mode (`:1280`). |
| **Safety theater wording** | Orange shield + `"Plan"` in composer while CLI ignores it; `"Atomic preflight"` comment above non-atomic disk loop (`agentTools.ts:272,333`); generic `"If you are not signed in yet"` for every nonzero exit (`cliBridge.ts:210`). |
| **Mislabeled provenance** | Direct API native tool edits rendered under `"Files Modified by CLI"` with `"Keep Change"` (`MessageItem.tsx:258,273`). Component named `InlineDiffCard` has no inline diff lines. |
| **Suppressing signals instead of fixing root cause** | `chunkSizeWarningLimit: 4000` (`vite.config.ts:34`) to hide 2.89MB chunk warning; `.npmrc` `legacy-peer-deps=true` globally; Vitest 10s close timeout left as warning; Tauri `script-src` retains `'unsafe-inline'` that hashes silently defeat. |
| **Hardcoded version drift** | Package/Cargo/Tauri version `0.2.1`, but `'0.1.0'` hardcoded in browser `getRuntimeInfo` (`tauriBridge.ts:185`) and `'0.2.0'` fallbacks in `vite.config.ts:9`, `vitest.config.ts:5`, `updateCheck.ts:39`. |
| **Borrowed brand design + wrong monogram + off-theme fallback** | Accent `#d97757`, warm neutrals `#171715`/`#faf9f5`, `Newsreader` serif (`index.css:5,11-12,27,48`) are Claude's signature brand aesthetic. Logo SVG path `M36 92V36L64 68L92 36V92` (`public/nexus-icon.svg:4`) draws an **M** shape with a dot for **NexusAgent** (renders visibly as `M` in `native-initial-default.png`). `ErrorBoundary.tsx:25,33` uses hardcoded dark hexes and blue `bg-indigo-500` button unlike any other button in app. |
| **Product-name conflation** | OpenAI HTTP API `displayName: 'Codex / OpenAI'` (`openai.ts:305`) and Gemini HTTP API `displayName: 'Antigravity / Gemini'` (`gemini.ts:25`) — paying API tokens are not Codex/Antigravity CLI subscriptions. |
| **Outdated static presets, partial discovery** | Hardcoded 2025 model presets (`claude-sonnet-4-5`, `claude-opus-4-1`, `gpt-4.1`, `o4-mini`, `gemini-2.5-pro/flash`, `registry.ts:82-163`). `listModels` exists only for OpenAI-compatible providers (`openai.ts:299`); Anthropic and Gemini tabs have no model fetch. December 2026 web sources indicate multiple newer model generations exist now. |

**Balance on code hygiene:** Grep found **0** `TODO`, `FIXME`, `HACK`, `@ts-ignore`, `@ts-expect-error`, or `eslint-disable` markers in `src`. Slop here is **architectural drift, veneer over incomplete wiring, and missing integration tests**, not messy formatting.

---

## 8. Interface Cleanliness & Responsiveness Verdict

### Clean visually — with caveats
- Real screenshots at 1360px client width show a coherent, modern dark/light UI: warm neutral backgrounds, restrained borders, serif display heading, consistent monospace code chips, uniform Lucide icon sizing, clean Settings modal layout at 1360x844, working dark-to-light token switching (`applyThemeClass`).
- Three-column default at 1360px (`native-initial-default.png`) opens cleanly but puts **both** side panels open by default: right drawer occupies ~34% width showing an empty `"Code & Diff Inspector"` placeholder (`isDrawerOpen: true` in `useAppStore.ts:345`), squeezing center chat to ~46% (~620px). Double `NexusAgent` branding appears (native Windows window title `"NexusAgent"` above WebView, plus `NexusAgent / New Thread` header inside WebView at `TitleBar.tsx:50`; native caption bar is outside WebView screenshots).

### Responsiveness — engineering strengths vs UX friction
- **Strengths:** 40ms batched streaming flush (`useAppStore.ts:1052-1074`), memoized `MessageItem`/`MarkdownView`, `react-resizable-panels` with persisted `autoSaveId` layout, lazy-loaded Monaco chunk, non-blocking `invoke` for CLI streaming, smooth panel collapse buttons.
- **Friction & bugs that make it feel broken:**
  1. Empty new-file diffs in Monaco, `+2` on 1-line files, no inline diff lines, pre-existing files listed as `NEW`.
  2. Clicking external chat links navigates whole app window to external website.
  3. Deep folders expand to nothing past depth 5; files hidden behind Workspace tab after opening folder.
  4. Auto-scroll yanks user to bottom every 40ms during streaming (`CenterPane.tsx:41-48`).
  5. Misleading model/CLIs readiness states (`Not Found` flash while probing; `Plan` shield shown for unenforced CLI).
  6. Keyboard accessibility gaps: invisible focus buttons, no Escape for popovers, no focus trap in modals, no global shortcuts.
  7. Fixed 600px Settings modal height vs 620px minimum window height (10px margins).
  8. **960px minimum-width projection (analytical only — not screenshot-measured):** At `minWidth: 960` (`tauri.conf.json:18`) with default panel sizes (20% sidebar, 34% drawer), center panel is ~440px (~408px after `px-5`). Starter grid uses viewport `sm:grid-cols-3` (`CenterPane.tsx:69`) -> ~126px wide cards with `p-3.5` (~98px text width). Composer controls squeeze model label into truncation. Not captured in screenshot because later WebView2 launches timed out in host sandbox.

---

## 9. Comparison Against World-Class Peers (Codex / Claude Code / Antigravity)

| Dimension | World-class bar | NexusAgent v0.2.1 (verified state) |
|---|---|---|
| **Sandbox & permission model** | OS-backed sandbox policies (Codex `read-only`/`workspace-write`, Seatbelt/Landlock; Claude `--permission-mode` and permission rules; Antigravity `--mode`/`--sandbox`). Mode applies to agent execution itself. | TS prefix classifier for 6 API tools only; bypass on `git diff --ext-diff`; Plan ignored by all CLI wrappers; filesystem writes via `plugin-fs` scope `**` without symlink checks. |
| **Edit application & review** | Context/grammar-complete patch engine, atomic multi-file writes, per-turn file baselines, inline expandable diffs, safe rollback/undo. | Non-atomic write loop, same-file sections overwrite each other, Delete/Move unsupported, insertion off-by-one, Keep rewrites stale content, Reject clobbers later edits, new-file diff empty, cards show no lines. |
| **Streaming & tool observability** | Token-level streaming (`--include-partial-messages` or native SSE) and structured tool events (args, command, exit code, duration, diff). | Claude CLI misses `--include-partial-messages` (message bursts); Codex/Antigravity dump raw stdout/stderr into text/thinking; JSON lines dropped; stderr from failed retries persists. |
| **Context & cost management** | Real token `usage` reporting, aggressive prompt caching, automatic compaction near context limits. | Zero `usage` parsing, zero `cache_control`/prompt cache config, heuristic char meter (wrong for CLI and Ollama), manual compaction only, history truncation to 6x1200 chars for non-resumed CLIs. |
| **Tool ecosystem** | ripgrep/regex/glob search, git tools, PTY terminal, LSP diagnostics, web fetch/search, image/vision input, subagents, task/todo plans. | Literal substring search, depth-5 list, 6 basic tools, no regex/glob, no delete/move tool, no vision/image input, no LSP, no integrated terminal, no subagents. |
| **MCP & extensibility** | Stdio + remote HTTP/OAuth, secrets/env UX, elicitation/roots/progress, image support, workspace-aware lifecycle. | Stdio only, CWD cached across workspaces, images omitted as text, no env/Edit UI, ignores MCP for Codex/Antigravity CLIs, dead XML bridge still tested. |
| **Model integration correctness** | Thinking signatures round-tripped, reasoning params respected, `max_output_tokens`/`length` states surfaced, retries on overload. | Anthropic `thinking` never sent, Gemini `thoughtSignature` dropped, OpenAI sends `temperature`/`max_tokens` to reasoning models, `incomplete`/`length` treated as success, no 429/5xx retries. |
| **Release & security engineering** | Signed/notarized binaries, checksums, signed auto-updater, CI on target OSes, release gated on tests, E2E tests against built artifact CSP. | Unsigned NSIS & exe, no checksum asset, no updater plugin, Linux-only Rust CI, release workflow runs zero tests, tests run only pure helpers + dead XML code. |

---

## 10. Release Readiness and Prioritized Remediation Plan

### Release decision
- **Public release as a Codex / Claude / Antigravity-class tool:** **Do not release.**
- **Daily unsupervised coding on important repositories:** **Do not trust it unsupervised.**
- **Supervised personal experimentation:** Acceptable with clear caveats:
  - Use Claude CLI for basic chat knowing text arrives in chunks and Plan mode doesn't apply.
  - Use Direct API OpenAI-compatible loop only while manually reviewing every diff and every shell approval.
  - Do not rely on HTML artifact JS, new-file Monaco diff, multi-edit Revert on same file, or Keep after running formatters.
  - Manually run `claude auth login` and configure Antigravity custom binary path to `agy.exe`.

### Ordered P0 remediation plan (required before release candidate)

1. **Artifact preview isolation:**
   - Serve HTML/SVG artifacts from a separate origin/custom protocol route with its **own** `Content-Security-Policy` response header (e.g. `script-src 'unsafe-inline'`) in an iframe `src` — never attempt to relax main document CSP via `<meta>` (meta policies cannot loosen header policies).
   - Keep `sandbox="allow-scripts"` without `allow-same-origin`; restrict network inside preview if desired via its own CSP.
   - Add regression E2E that builds production frontend and asserts sample Increment changes `0 clicks` -> `1 click` under real Tauri CSP headers.
2. **Enforce permission modes across all providers:**
   - Map Nexus `PermissionMode` to provider flags in `run_agent_cli` (add `permissionMode` to `ModelConfig` / invoke args):
     - Claude: `--permission-mode plan` for plan; `--permission-mode acceptEdits` (or configured policy) for auto-edit; add `--include-partial-messages`.
     - Codex: `codex exec -s read-only` for plan, `-s workspace-write` for edit modes, pass `--skip-git-repo-check` only per policy, `--json` JSONL parser, `codex exec resume <id>` session continuity, remove `--quiet` fallback.
     - Antigravity: detect `agy` binary and `%LOCALAPPDATA%\agy\bin`; pass `--print --output-format stream-json --mode plan|accept-edits` and `--conversation` resume; wire MCP config if supported.
   - Fix `login_args` for Claude to `["auth", "login"]`.
   - Make composer permission selector visibly show scope (or disable/annotate for providers where sandboxed separately) — no orange Plan shield implying protection that isn't active.
3. **Fix Windows shell execution and cancellation:**
   - Use `CommandExt::raw_arg` / `/S /C` on Windows for `agent_run_command` so quoted commands reach `cmd.exe` intact. Add unit/integration tests running `node -e "console.log(1+1)"` and `git log --pretty=format:"%h %s"` on `windows-latest` CI.
   - Change output truncation to keep head + tail (preserve last ~20KB where errors live) and label byte caps accurately.
   - Add cancellation handle map to `agent_run_command` and wire `ctx.signal` to it so Stop kills shell commands.
   - Make Stop await verified process-tree termination before clearing streaming state; fix canceller map race with per-run unique keys/generation tokens; collect partial file diffs even when cancelled.
4. **Rebuild diff/turn model around per-turn baselines:**
   - One `TurnFileSnapshot` per normalized file path per turn (original pre-turn content + latest current content), not an array of per-edit records.
   - Fix `openDiffInInspector` (`fallbackOriginal === undefined` check, not falsy `!fallbackOriginal`) so new-file diff shows additions; fix `computeDiffStats` trailing newline count.
   - `Accept`/`Keep` on already-on-disk changes updates metadata only (never writes `currentContent` over newer disk state).
   - `Revert`/`Rollback` verify current disk content or do safe merge, never blindly overwrite; only mark reverted files `'rejected'` and never disable Rollback when some files failed; never attribute pre-existing dirty files when before-snapshot is unavailable (skip attribution and tell user instead of `unwrap_or_default()`).
   - Remove or explicitly report `MAX_MODIFIED_RESULTS` overflow; render actual inline diff lines in diff cards; label API vs CLI provenance accurately.
5. **Replace `apply_patch` engine with transactional, complete parser:**
   - Parse into an in-memory `Map<canonicalPath, content>` so multiple hunks/sections for same path compose sequentially on latest in-memory state.
   - Support (or cleanly isolate) `*** Delete File:` / `*** Move to:` and `/dev/null` semantics; fix `-0,0` pure-insertion offset math.
   - Write atomically (temp files + rename, or rollback all already-written files on error and report exact written state) and return complete `modifiedFiles`.
6. **Fix provider protocols and error propagation:**
   - Anthropic: wire native `thinking` with `signature` round-trip + `budget_tokens < max_tokens`, and `cache_control` prompt caching breakpoints — or turn off `supportsThinking`/`nativeThinking` honestly and remove `<thinking>` XML prompt instruction.
   - Gemini: round-trip `thoughtSignature` on functionCall parts; handle `finishReason`/`promptFeedback` blocks as explicit errors; move API key to `x-goog-api-key` header.
   - OpenAI: use `max_completion_tokens` and omit unsupported `temperature` for reasoning models (or default Responses API for them); surface `finish_reason: 'length'` and Responses `incomplete` as visible warnings; suppress `done` after `signal.aborted`; preserve `content` alongside `function_call_output` context.
   - Add retry with exponential backoff + jitter on 429/503/529/network resets; default `maxTokens` raised appropriately for coding (e.g. 16k–32k with model-aware limits).
   - Error normalization helper `toErrorMessage(err: unknown)` handling strings, `{message}`, JSON — used in `sendMessage`, compaction, tool calls — never generic `"Request failed unexpectedly."` when real text exists. Show stderr tail on CLI nonzero exit instead of defaulting to login hint.
7. **Fix MCP lifecycle and UI:**
   - Include canonicalized `workspacePath` in session cache key and signature (or key sessions by `(serverId, workspacePath)`).
   - Parallelize `mcp_list_tools` connection with overall timeout and cancellation; check `enabled` in `mcp_call_tool`; close sessions on server disable; support modern negotiated protocol version and handle essential server requests or document limits.
   - Preserve image content blocks into multimodal tool results for models supporting images (and explicitly report when current provider lacks vision).
   - Add `env` editor and Edit-server UI backed by OS keychain references (not plaintext env in store), remote HTTP/SSE transport, and fix Codex/Antigravity CLI MCP integration or label it Claude-only in Settings.
   - **Delete** dead `parseMcpToolCalls`/`buildMcpToolsPrompt` XML functions and replace their tests with real native-loop tests.
8. **Lock down filesystem and navigation security:**
   - Remove `fs:scope "**"` from capabilities (or narrow strictly to what UI uses) and route all agent `read_file`/`write_file`/`apply_patch` through canonicalizing Rust commands that enforce `resolve_contained_path` (extend to handle non-existent files safely and block symlink escapes).
   - Fix `resolveWorkspacePath` to reject leading `/`, drive prefixes, and `..` instead of silently stripping leading slashes.
   - Tighten `isReadOnlyShellCommand` (exclude `--ext-diff`, pager flags, `%` expansion or use an explicit argument allowlist parser); scope `"Always allow"` labels clearly to what they grant.
   - Clean CSP `connect-src`: remove invalid partial-IP wildcards (`192.168.*` etc.) and invalid `[::1]:*` form (or rely on `tauri-plugin-http` scope for native requests and `http://localhost:*`/`http://127.0.0.1:*` for WebView). Verify zero CSP console errors in production binary.
   - Override Markdown `<a>` rendering to call `shell.open(url)` for external URLs (and add `rel="noopener noreferrer"`), plus Tauri navigation guard preventing main window navigation away from `tauri.localhost`.
9. **Release engineering & CI gates:**
   - Obtain code-signing certificate and configure signing + publisher metadata; add macOS notarization if shipping macOS.
   - Publish `.sha256` checksums and integrate `tauri-plugin-updater` with signature verification if auto-updating.
   - Add a Windows test job in CI (`cargo test` and `npm test` on `windows-latest`); make release build `needs:` passing tests or run tests inside `build-windows.yml` before uploading release assets.
   - Fix Vitest 10s close timeout, add `npm run lint` (ESLint + TypeScript rules), address `legacy-peer-deps` root cause where feasible, unify version constants from package metadata.
   - Fix bundle warning suppression: import only needed Monaco basic languages, lower `chunkSizeWarningLimit` back toward defaults, add `path`/model path props to Monaco editors.
10. **UI/UX and state correctness polish:**
    - Default `isDrawerOpen: false` on clean start (open on demand when artifact/file/diff opens); switch sidebar to Workspace view on folder open (or unify tabs into one scroll view); replace two-value workspace state with single source of truth per thread.
    - Lazy-load or scan `.gitignore`-aware full depth tree (fix depth-5 empty expansions); prevent auto-scroll when user has scrolled up (`isNearBottom` guard).
    - Scope streaming state and approvals per thread/run (or block thread switching while approval pending with clear indicator); make session grants workspace-scoped.
    - Single model source of truth (fix `customModel` override so Settings actually applies); compute context meter from provider-reported `usage` and real model context sizes; implement threshold-based auto-compaction aligned to turn boundaries.
    - Focus traps + initial focus in modals, Escape & arrow-key menu navigation with `aria-expanded`/`role="menu"`, visible `focus-visible` styles on hover-revealed buttons, global shortcuts (`Ctrl+K`, `Ctrl+N`, `Ctrl+,`), non-blocking confirm/undo for thread deletion, version constant sync (`0.2.1` everywhere).
    - Add store integration tests, React component tests (Testing Library + jsdom/happy-dom), and Playwright/CDP E2E tests that run against **production-built frontend served with Tauri's CSP headers** (or built Tauri binary) so release-only CSP and bundling defects are caught before tagging.

---

## 11. Audit Artifacts and Reproducibility Notes

### Local evidence files (not committed to repository)
These remain on the audit machine for inspection:
- **Screenshots directory:** `C:\Users\User\AppData\Local\Temp\nexus-audit\shots\` (17 PNGs)
  - `native-initial-default.png` — first-run 3-panel default, CLI `Not Found` for Antigravity while Claude/Codex `Installed`, `M`-shaped logo badge.
  - `a1-reload-workspace-on-threads-tab.png` — workspace restored but sidebar still on `Threads` tab; transient `Not Found` flash for all CLIs.
  - `b1-deep-folder-real-expansion.png` — deep folder expanded state.
  - `c1-new-file-diff.png` and `c2-proposal-diff.png` — empty new-file diff vs working proposal diff control.
  - `a4-after-external-link-click.png` — main WebView navigated to `https://example.com/`.
  - `b4-artifact-trusted-click.png` — sample artifact still at `0 clicks` after real mouse click.
  - `d1-cli-stream-and-diff-under-plan.png` — composer shows `Plan`, yet CLI turn produced file changes including pre-existing untracked file labeled `NEW` with `+2`.
  - `d2-json-fallback-dropped.png` — generic `"Completed with no text output"` after 3 fallback attempts, JSON answer missing.
  - `e1-api-agent-loop-diff-and-mcp.png` / `e2-approval-modal.png` — Custom API transport failure rendered generic `"Request failed unexpectedly."` (approval modal itself not shown in `e2` because failure occurred first).
  - `e3-settings-mcp-panel.png` — MCP Settings form with only name/command/args and no env or Edit controls.
- **JSON result logs in `C:\Users\User\AppData\Local\Temp\nexus-audit\`:** `proof-results.json`, `verify-extra-results.json`, `verify-csp-diff-results.json`, `phase-a-results.json`, `phase-d-results.json`, `phase-ef-results.json` (contains failed-transport run results; do not treat its `directApiAgentLoop` fields as passing results).

### Machine hygiene notes from the audit
- **No project source files were modified** during auditing (`git diff --stat` was empty; `git status --short` matched the initial untracked paths before this report file was added).
- **NSIS installer was never executed** — extracted with 7-Zip only; no Start Menu shortcuts, uninstall entries, or program installs created by it.
- **No OS keychain entries were written or deleted** (none existed for NexusAgent before testing; verified all persisted settings `apiKey` values are `""`).
- **Test files were written only inside temporary folders** (`C:\Users\User\AppData\Local\Temp\nexus-audit\...`) plus first-run Tauri store files created automatically by running the binary:
  - `C:\Users\User\AppData\Roaming\com.nexusagent.desktop\nexus-agent-state.json` (contains only synthetic test threads/settings with empty API keys)
  - `C:\Users\User\AppData\Local\com.nexusagent.desktop\.cookies` (0 bytes)
  - Both folders were created during the audit and contained no prior user data. They can be deleted by the user after reviewing evidence.
