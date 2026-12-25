# Independent Release Audit — NexusAgent v0.2.1

- **Audited commit:** `a55e1bea087681213f6bdecd074386c13550e686` (`a55e1be chore(release): v0.2.1 clean first-run experience without canned demo thread`)
- **Audited release artifact:** GitHub Release `v0.2.1` asset `NexusAgent_0.2.1_x64-setup.exe` (5,485,156 bytes)
- **Installer SHA-256:** `f55b568847f05bb4a80db14342e5a88c50376a5c41747c49671353b48a22ddce` (matches GitHub API asset `digest` field: `sha256:f55b568847f05bb4a80db14342e5a88c50376a5c41747c49671353b48a22ddce`)
- **Audit date:** 2026-12-25 (first pass) / 2026-12-26 (second-pass full re-verification, local GMT+8)
- **Method rule:** Project Markdown files (README, notes, prior completion logs) were **not** treated as evidence. Findings come from source inspection, executed code tests, official documentation, or running the **shipped release binary**.
- **Re-verification note:** Section 12 lists every correction made during the 2026-12-26 second-pass re-verification and separates claims into explicit certainty tiers. First-pass commit was `6e00aeb`.

---

## 1. Executive Verdict

| Question | Verdict |
|---|---|
| Is NexusAgent 100% complete and fully working at every level? | **No.** Core paths are broken in the shipped `v0.2.1` release binary, not merely in edge cases. |
| Is it comparable to Codex, Claude Code, or Antigravity at a world-class standard? | **No.** It is a polished-looking prototype / early-beta wrapper lacking OS sandboxing, unified permission enforcement, real token streaming on key paths, reliable patch/diff semantics, deep tooling, caching, and release hardening. |
| Is the interface clean and responsive? | **Visually clean at the tested CSS viewport (1360×844 CSS px), yes. Functionally responsive and coherent, only partially.** Real diff, file-tree, navigation, and state bugs interfere with daily work. |
| Are there signs of AI slop? | **Yes** — dead subsystems covered by self-referential tests, fake capability flags, contradictory prompts, version drift, suppressed warnings, mislabeled UI states, and borrowed brand identity. |
| Is it 100% ready to release and use? | **No — not for public release and not for unsupervised work on real repositories.** Usable only as a **supervised personal alpha** today. |

---

## 2. Evidence Base and Verification Boundaries

### What was executed and observed

1. **GitHub API (public repository metadata):**
   - `CI` workflow run (`51774242518`) and `Build Windows Installer` run (`51774250696`) on commit `a55e1bea` both reported `completed / success` (re-checked via API on 2026-12-26).
   - Release `v0.2.1` is published (not draft, not prerelease) with one asset: `NexusAgent_0.2.1_x64-setup.exe` (5,485,156 bytes). GitHub API exposes its computed `digest` (`sha256:f55b...`), matching our local downloaded file hash byte-for-byte. There are **no separate `.sha256` or `.sig` asset files** attached.
   - Downloading job logs via unauthenticated API returned HTTP 403 (`Must have admin rights to Repository`), so CI pass/fail status is verified from Actions metadata, not raw log text.
2. **Real shipped binary executed (not a dev server):**
   - Downloaded `setup.exe`, extracted with 7-Zip **without installing it**, and ran `nexus-agent.exe` via WebView2 DevTools Protocol (CDP).
   - Verified `window.__TAURI_INTERNALS__` exists, `get_runtime_info` returned `{ version: "0.2.1", os: "windows", arch: "x86_64" }`, and `location.href` was `http://tauri.localhost/`.
   - Executed real Rust IPC commands, real React UI clicks, real store persistence, real Monaco rendering, real `Input.dispatchMouseEvent` mouse clicks, and CDP `Log` collection.
   - Captured **17 native screenshots**. Verified PNG IHDR headers in Node: **all 17 PNGs are `1700 × 1055` physical pixels**. CDP `window.innerWidth`/`innerHeight` measured **`1360 × 844` CSS pixels** (`1360 × 1.25 = 1700`, `844 × 1.25 = 1055` — host display DPI scaling is 125%). Layout statements in "CSS px" refer to DOM CSS pixels.
   - Because WorkBuddy's outer sandbox conflicts with Chromium's default renderer sandbox, WebView2 had to be launched with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=... --no-sandbox --disable-gpu"`. That only disables Chromium's nested sandbox so the renderer can run inside our audit sandbox; it is not required on a normal Windows host.
3. **Source-level execution tests:**
   - Bundled the actual TypeScript modules with esbuild against controlled in-memory filesystems and mocked HTTP/SSE responses, and invoked the real Zustand store actions (`sendMessage`, `acceptFileEdit`, `rejectFileEdit`) and real `executeAgentTool`.
   - **Re-run from fresh bundles on 2026-12-26:** all core pure-function and store assertions reproduced identically (full outputs in Section 12).
4. **Build, type, dependency, and test runs:**
   - `npx tsc -b --force` -> **0 errors** (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` enabled).
   - `npx vite build --outDir <fresh-temp-dir> --emptyOutDir=false` -> **passed** (3005 modules).
   - Plain `npm run build` failed locally **only** while Vite emptied `dist/`: stack trace shows WorkBuddy sandbox's `node-safe-delete-shim.cjs` -> `genie-trash.exe ... ETIMEDOUT`. Host sandbox tooling failure, **not** an application source defect.
   - `npm test` (Vitest 4.1.12) -> **47/47 tests passed** across 9 files (test body ~0.19–0.2s), with `close timed out after 10000ms / Tests closed successfully but something prevents Vite server from exiting`. First reproduced under both `vmThreads` and `forks` pools, and **re-run fresh on 2026-12-26** (`47 passed (47)`, same 10s close-timeout message).
   - `npm audit --json` -> **0 known vulnerabilities** across all severities.
   - No ESLint or Prettier script/dependency is configured; `.npmrc` sets `legacy-peer-deps=true`.
   - Rust tests: **20 `#[test]`/`#[tokio::test]` functions** counted in `src-tauri/src`. `cargo`/`rustc` are **not installed locally**, so Rust behavior was verified through **compiled release-binary IPC**, Node/libuv command-line quoting reproduction, and CI status — not local `cargo test`.
5. **Official documentation cross-checks (canonical URLs):**
   - OpenAI Codex non-interactive docs (`https://developers.openai.com/codex/noninteractive/`): `codex exec` defaults to **read-only** sandbox, requires a **Git repository by default** (`--skip-git-repo-check` to override), edits require `--sandbox workspace-write`, JSONL requires `--json`, resume uses `codex exec resume <SESSION_ID>`, `--full-auto` is unsupported. Local binary version checked: `codex-cli 0.172.0`.
   - Claude Code CLI reference (`https://code.claude.com/docs/en/cli-reference`) and installed binary `2.1.287 (Claude Code)` `--help`: documented login command is `claude auth login` (confirmed by `claude auth --help` and `claude auth login --help` exit 0); `--permission-mode` values `default`, `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`, `manual`; local `--help` states verbatim for `--include-partial-messages`: `"Include partial message chunks as they arrive (only works with --print and --output-format=stream-json)"`.
   - Google Antigravity CLI: official Google Codelabs (`https://codelabs.developers.google.cn/getting-started-google-antigravity`) names Antigravity CLI binary `agy`; local machine has `agy.exe` 1.6.1 at `C:\Users\User\AppData\Local\agy\bin\agy.exe` (verified `--version` -> `1.6.1` and `--help` flags `-p`, `--mode`, `--output-format stream-json`, `--conversation`, `login`).
   - Anthropic Thinking docs (canonical `https://platform.claude.com/docs/en/build-with-claude/thinking`, plus `/extended-thinking`):
     - Current parameter is `thinking: {"type": "adaptive"}` (optional `display: "summarized"` to include readable summary text; default thinking block text is `""` with a `signature`). Official page example model: `claude-opus-5-6`.
     - Official page states `thinking.type: "enabled"` with `budget_tokens` is **deprecated/legacy** and Claude 4.7+ rejects it with 400.
     - Verbatim official rule on replay: `"Add the whole response to messages, thinking blocks included... Send the blocks unchanged, even the empty ones. The blocks are required when you return tool results"`.
     - Default behavior note from official docs: on models where thinking is on by default, text is omitted by default unless summary display requested; on models where it is off by default, `thinking` field enables it.
   - Google Gemini Thinking docs (`https://ai.google.dev/gemini-api/docs/thinking`, canonical `https://aistudio.google.com/docs/thinking`): `"Thought signatures are encrypted representations of the model’s internal reasoning. They are required to maintain reasoning continuity across multi-turn interactions."`

### What was deliberately NOT done / NOT verified

- **No live paid/subscription model calls were made.** User Claude/Codex/Antigravity subscription tokens were not spent. CLI tests used an instrumented fake CLI through Nexus's **real** Rust spawn/stdin/event/git-diff pipeline.
- **No API keys existed in Windows Credential Manager** (`cmdkey /list` showed no NexusAgent entries), and none were written. Anthropic/OpenAI/Gemini live cloud endpoints were tested via **mocked HTTP/SSE**, not paid live calls. Consequently, server-side HTTP 400 responses (e.g., Gemini missing `thoughtSignature` rejection, Anthropic thinking-block replay rejection) are **code-verified on Nexus's side (fields are dropped) + documented upstream requirements**, not observed live from Google/Anthropic servers.
- **Tool approval click-through E2E (Allow/Deny reaching tools) is not runtime-verified.** In native API runs, the local mock HTTP request failed before tool calls executed; generic error bubbles were observed. Permission policy functions and modal code were verified by source and pure-function tests only.
- **Stop button process kill:** one fake `.cmd` child PID was observed still running 2.1s after UI stopped (`stopSettledInMs: 608`, `childProcessStillAliveAfterStop: true` at ~2.1s) and later exited via its own script timer. Follow-up long-hang test could not run because subsequent WebView2/browser launches timed out in this host sandbox. Reported as a single observed instance, not a measured failure rate.
- **`claude login` without `--help` was NOT executed interactively** (to avoid opening an interactive TUI or OAuth browser flow). Its non-subcommand argument parsing is proven via `--help` usage output (see P0-5).
- **Later WebView2/browser launches failed under host sandbox load** (`HRESULT 0x800705B4` WebView2 creation timeout in Tauri dependency crate source `tauri-2.13.1` `app.rs:1573` per panic message; `msedge.exe --version` `ETIMEDOUT`). CSS px measurements come from the live `1360×844` CSS viewport session; 960×620 layout statements are explicitly labeled CSS math projections, not screenshots.

---

## 3. P0 — Release-Blocking Defects

### P0-1. Live HTML Artifact Preview does not run JavaScript in the shipped release

- **Severity:** Blocker (flagship feature broken in production build)
- **Proof [Native E2E]:**
  - Opened `"Try a sample preview"` in the real release binary. Sample rendered statically (`0 clicks`, `"Ready — click Increment to test live interaction."`).
  - Executed both isolated-world DOM `.click()` and real CDP trusted mouse events (`Input.dispatchMouseEvent` mousePressed/mouseReleased at the button center). Counter remained `"0 clicks"`; `typeof btn.onclick` was `"object"` (`null` — handler never attached).
  - CDP `Log.entryAdded` recorded at `about:srcdoc`:
    > `Executing inline script violates the following Content Security Policy directive 'script-src 'self' 'unsafe-inline' 'sha256-...'. Note that 'unsafe-inline' is ignored if either a hash or nonce value is present in the source list. The action has been blocked.`
  - Re-verified in saved log JSON on 2026-12-26: 1 exact script-block violation message present.
- **Cause:** Tauri adds `'sha256-...'` hashes to `script-src` while `src-tauri/tauri.conf.json:26` also lists `'unsafe-inline'`. Per CSP spec, hashes/nonces override `'unsafe-inline'`. `<iframe srcDoc={srcDoc}>` (`src/components/ArtifactPreview.tsx:117-122`) inherits parent CSP, so all inline scripts and inline event handlers in `<artifact type="html">` are blocked.
- **Why it looked like it worked:** In browser/Vite dev (`vite` server), no Tauri CSP response header exists, so inline scripts run.
- **Contradictory copy:** Sample says `"This HTML/JavaScript runs locally inside a sandboxed iframe"` and `"Ready — click Increment to test live interaction"` (`src/lib/demoWorkspace.ts:62,68`); system prompt advertises `Live Preview drawer` (`src/providers/prompts.ts:17`).

### P0-2. Plan (read-only) mode is not enforced on CLI wrappers — files are modified

- **Severity:** Critical safety/trust bug
- **Proof [Native E2E + Store test, both re-run/re-checked]:**
  - Set composer `<select aria-label="Agent permission mode">` to `plan` (orange shield + `"Plan"` visible on screen — `d1` screenshot).
  - Sent a prompt on default `claude-cli`. CLI process wrote `tracked-edit.txt` on disk (`fileOnDiskChangedByProcess: true` re-verified from saved log), and UI displayed `2 pending file change(s)` with `Keep Change` / `Revert` buttons (`detectedFilesCount: 2`).
  - Store-level test (re-run fresh 2026-12-26) confirmed `permissionMode: 'plan'` still calls CLI adapter (`cliCalled: true`) with **no permission field** in `modelConfig` (`hasPermissionKey: false`).
- **Code:** `src/store/useAppStore.ts:1114-1158` CLI branch never reads `permissionMode`; built-in tools only use it in API branch at `:1208-1212`. Rust `cli_runner.rs:494-546` never passes Claude's supported `--permission-mode plan`.
- **Scope caveat exists but only as fine print:** Chat bubble (`useAppStore.ts:885`) says `/plan` applies "for built-in and MCP tools"; select `title` tooltip (`ComposerBar.tsx:335`) and Settings General label (`SettingsModal.tsx:646-650`) also state it applies to Direct API built-in/MCP tools and CLI wrappers follow their own settings. However visible composer control is an unqualified orange Shield + `Plan` next to default Claude CLI.

### P0-3. Codex CLI wrapper flags are broken for real editing

- **Severity:** Blocker for Codex subscription mode
- **Proof [Official docs + executed `--help` probes + code]:**
  - Primary variant `['exec', prompt]` or `['exec', '-']` (`src-tauri/src/cli_runner.rs:552-564`) passes **no `--sandbox` flag** -> official default **read-only** sandbox applies. No `--skip-git-repo-check` -> non-git folders fail by default (official docs `https://developers.openai.com/codex/noninteractive/`).
  - Fallback variants `['--quiet']` and `['--quiet', prompt]` (`:556,567`): **re-verified by executing `codex exec --quiet --help`** -> **exit code 2**, stderr verbatim: `error: unexpected argument '--quiet' found` with `Usage: codex exec [OPTIONS] [PROMPT]`. Installed binary is `codex-cli 0.172.0`.
  - No `--json` (`codexCli.ts:40-46` pipes raw stdout to `text` and raw stderr to `thinking`, claiming `nativeThinking: true` at `:16`).
  - No session resume (`codex exec resume <SESSION_ID>` supported upstream, unused; `useAppStore.ts:1121-1124` only reads `cliSessionIds` for `claude-cli`). Every Codex turn restarts with last 6 messages x 1200 chars.

### P0-4. Antigravity CLI searches wrong binary name and misses standard install

- **Severity:** Blocker for Antigravity out-of-the-box experience
- **Proof [Native IPC + official Codelabs + local binary]:**
  - Real `detect_cli_tools` on this machine returned Claude `Installed` (2.1.287) and Codex `Installed`, but Antigravity `installed: false`, `binaryName: "antigravity"`, `loginCommand: "antigravity login"`.
  - Official Antigravity CLI `agy.exe` 1.6.1 IS installed at `C:\Users\User\AppData\Local\agy\bin\agy.exe`. Passing it as `customPaths.antigravity` returned `installed: true`.
  - `agy` IS the official binary name (Google Codelabs, local `agy.exe --help` showing Google Antigravity CLI flags/subcommands `login`, `mcp`, `--mode`, etc.).
- **Code:** `cli_runner.rs:105-110` uses `default_bin: "antigravity"`. Even when custom `agy.exe` is used, `loginCommand` string stays `"antigravity login"` (`:315`). Settings default command text `"antigravity -p "{{prompt}}"` (`SettingsModal.tsx:61`).
- **Antigravity invocation issues:** Uses `-p` plain text only with fallback to bare positional `[prompt]` (`cli_runner.rs:588-593` — note lines 588-589 build `['-p', prompt]`? Check: lines 587-588 are `args: vec!["-p", prompt]` and fallback at `:591-592` is `vec![prompt]`; the non-stdin `else` branch lines 585-594 has primary `['-p', prompt]` and fallback `[prompt]` — range `585-594` covers both variants, `:588` and `:592` exact args) risking interactive TUI on fallback with no overall timeout (`run_agent_cli` select at `:1127-1134`). Does not use `--output-format stream-json`, `--mode`, or `--conversation`/`--resume`. `supportsThinking: true` at `registry.ts:102` is unsubstantiated.

### P0-5. Claude CLI "Login" button runs `claude login` instead of `claude auth login` — does not invoke authentication

- **Severity:** High (Login button does not trigger the login flow; verified argument grammar without launching TUI/OAuth)
- **Proof [Official docs + three safe `--help` probes executed on installed Claude `2.1.287`]:**
  1. `claude auth login --help` -> **exit 0**, stdout begins:
     ```
     Usage: claude auth login [options]

     Sign in to your Anthropic account
     ```
  2. `claude auth --help` -> **exit 0**, stdout:
     ```
     Usage: claude auth [options] [command]
     ...
     Commands:
       help [command]    display help for command
       login [options]   Sign in to your Anthropic account
       logout            Log out from your Anthropic account
       status [options]  Show authentication status
     ```
  3. `claude login --help` -> **exit 0**, but stdout begins:
     ```
     Usage: claude [options] [command] [prompt]

     Claude Code - starts an interactive session by default, use -p/--print for
     non-interactive output
     ```
     This is **root** usage, NOT `Usage: claude login ...` subcommand usage. In Commander.js (which this help format belongs to), passing `--help` after a valid subcommand prints that subcommand's usage. Printing root usage proves `login` was parsed as the optional positional `[prompt]` and global `--help` printed root help — `login` is **not** a registered subcommand alias in this binary.
- **Code:** `cli_runner.rs:96` sets `login_args: &["login"]`; `loginCommand` format at `:315` produces `claude login`; browser fallback hardcodes `loginCommand: 'claude login'` (`src/providers/cliBridge.ts:41`); `auth_hint` at `cli_runner.rs:97` also says `claude login`. `launch_cli_login` (`cli_runner.rs:387-394`) opens `cmd /C start "" cmd /K ...` running `<resolved_claude> login` **without** `--help`.
- **Effect (precisely bounded):** Running `claude login` without `--help` is parsed as prompt text (`login`) to the interactive CLI, so it launches a normal interactive Claude session seeded with prompt `"login"` rather than `auth login` sign-in. *(We did not execute `claude login` without `--help` to avoid spawning interactive TUI/OAuth side effects; non-subcommand dispatch is proven by `claude login --help` returning root usage while `claude auth login --help` returns `Usage: claude auth login [options]`.)* `launch_cli_login` returns `Ok("Opened terminal for ...")` regardless, which frontend turns into an info toast.
- **Correction from first report:** First-pass text loosely said the command "fails" — exact behavior is wrong-argument routing to positional prompt rather than subcommand execution.

### P0-6. Windows shell tool corrupts quoted commands and truncates away error tails

- **Severity:** Blocker for Direct API / Ollama agent execution on Windows
- **Proof 1 [Native `agent_run_command` IPC on release binary]:**
  - `node -e "console.log(1+1)"` -> `exitCode: 0`, `stdout: ""`, `stderr: ""` — expected `2`, silently empty success.
  - `git log -1 --pretty=format:"%h %s"` -> `exitCode: 128`, `stderr: fatal: ambiguous argument '%s"': unknown revision or path not in the working tree.`
  - Simple `echo` worked (72ms warm; first cold `echo` 9.5s in sandbox).
- **Proof 2 [Independent mechanism reproduction on 2026-12-26 via Node/libuv `spawnSync`]:**
  - Rust `std::process::Command` on Windows and Node/libuv use the same MSVC-compatible `argv -> command line` quoting rules when spawning `cmd.exe` with `args: ['/C', commandString]`. Reproduced outside Tauri:
    - `spawnSync('cmd', ['/C', 'node -e "console.log(1+1)"'])` -> `status: 0`, `stdout: ""`, `stderr: ""` (exact same failure!).
    - `spawnSync('cmd', ['/C', 'git log -1 --pretty=format:"%h %s"'])` -> `status: 128`, `stderr: fatal: ambiguous argument '%s"...` (exact same error!).
  - **Verbatim control (`windowsVerbatimArguments: true`, raw `/d /s /c` string):**
    - `node` command -> `status: 0`, `stdout: "2\n"`.
    - `git` command -> `status: 0`, `stdout: "4ccf940 init"` (commit hash printed correctly).
  - This proves with mechanism-level certainty that `cmd /C` argv re-quoting is the cause, and `raw_arg` verbatim passing is the fix.
- **Code:** `src-tauri/src/agent_tools.rs:177-178` `Command::new("cmd"); c.args(["/C", command.as_str()]);`.
- **Output truncation drops the important part:** `read_stream_capped` (`agent_tools.rs:136-155`) keeps the **first** `20_000` bytes and discards everything after. Build/test error summaries are at the tail; agent sees early output and misses failure reason.

### P0-7. `apply_patch` loses edits on same-file sections and is not atomic on disk

- **Severity:** Blocker (silent code loss while reporting success)
- **Proof [Executed real `executeAgentTool` — re-run fresh on 2026-12-26, identical]:**
  - **Two sections for same file in one Codex patch:** Patch with `*** Update File: f.ts` (`-one/+ONE`) followed by `*** Update File: f.ts` (`-four/+FOUR`):
    - Result: `reportedSuccess: true`, `modifiedFiles` length 2.
    - Final disk: `"one\ntwo\nthree\nFOUR\n"` -> **`ONE` lost** (`disk: "one\ntwo\nthree\nFOUR\n"` in fresh run).
    - Cause: preflight loop (`src/lib/agentTools.ts:282-313`) reads `disk` independently for each `fp` from original disk, builds separate `next` strings, then writes sequentially (`:333-343`), overwriting first edit.
  - **Partial write failure (simulated `EPERM` via in-memory FS):** Patch to `a.ts` and `b.ts` with file 2 write throwing:
    - `aDisk: "new-a\n"` written on disk, `modifiedCount: 0` (`modifiedFiles` undefined), `isError: true`.
    - Caller receives no `modifiedFiles` for changes already written — untracked partial mutation.
  - **Grammar gaps (`src/lib/agentPatch.ts`):** `*** Delete File:` throws (re-verified `deleteFileThrows: true`; code at `:102-105`, Move at `:102`, `/dev/null` at `:116-118`); pure insertion `@@ -2,0 +3,1 @@` on `L1\nL2\nL3\n` produced `"L1\nins\nL2\nL3\n"` instead of `"L1\nL2\nins\nL3\n"` in fresh run (`parseHunkHeader` `Math.max(1, ...)` at `:40` + `oldStart - 1` at `:243` off-by-one on 0-length old range). `inCodexBlock` dead variable suppressed with `void inCodexBlock` (`:158`).

### P0-8. Diff review, Keep/Revert, and Rollback misstate or corrupt real files

- **New files show an empty diff in Monaco [Native E2E]:**
  - `openDiffInInspector` (`useAppStore.ts:680`) does `if (diskContent !== null && !fallbackOriginal) originalContent = diskContent`. Empty `fallbackOriginal = ''` is falsy, so for new files already on disk it sets original = new content.
  - In `c1-new-file-diff.png`, Monaco showed `export const hello = "world";` on both original and modified models with **zero insertion/deletion classes** (`lineCount: 2`, plain parent classes), while card claims `NEW` and `+2 -0`.
  - Control `<file_edit>` proposal diff (`c2-proposal-diff.png`) rendered `line-delete` decorations — Monaco works; bug is `originalContent` overwrite.
  - Line count inflation: `computeDiffStats('', 'only line\n')` returned `{ additions: 2, deletions: 0 }` (re-verified fresh `diff1Line: { additions: 2 }`, `src/lib/diffUtils.ts:70-73` splits on `\n` counting trailing empty element).
- **Keep overwrites newer user edits [Executed store test, re-run fresh]:**
  - Agent `write_file` wrote `V1` then `V2` on disk. Simulated user formatter changing disk to `V2-FORMATTED-BY-USER` after agent finished. Calling `acceptFileEdit` on card 1 produced `afterAccept: "V2\n"` — overwrote user's formatted text with stale `currentContent`.
  - Root cause: `useAppStore.ts:1723` writes `content` even for `cliFile` (already-on-disk) changes; `acceptAllFileEdits` also loops `acceptFileEdit` on `detectedFiles` (`:1630-1632`). Keep/Accept on already-applied changes must be metadata-only.
- **Multi-round same-file Reject wipes later edits [Executed store test, re-run fresh]:**
  - Two `write_file` calls on `a.ts` (`V0 -> V1 -> V2`) produced two flat `detectedFiles` entries. Rejecting card 0 produced `afterRejectCard0: "V0\n"` (wiped `V2`), and earlier status check confirmed card 1 status remained `accepted`.
- **Rollback marks rejected even when disk reverts fail [Code]:**
  - `rollbackTurn` (`useAppStore.ts:1579-1603`) catches per-file revert errors and increments `reverted` only on success, but **unconditionally** sets every target status to `'rejected'` and `turnRolledBack: true`. UI disables Rollback button when `turnRolledBack` (`MessageItem.tsx:286`), so failed reverts cannot be retried via button.
  - Reverts (`useAppStore.ts:1783` and `lib.rs:206`) overwrite disk without checking current content matches post-edit expectation -> clobbers manual edits after the turn.
- **Pre-existing dirty files misattributed as agent-created [Observed Native E2E + deterministic code trace]:**
  - Both `new-on-disk.ts` and `tracked-edit.txt` existed on disk as untracked files **before** the turn (created in earlier setup, never committed); only `tracked-edit.txt` was modified by fake CLI. Both rendered with `NEW` badges and `pending file changes` in `d1`.
  - Logical proof: `cli_runner.rs:744` computes `is_new = !was_dirty_before && code == "??"`. For two pre-existing untracked files to both receive `isNew == true`, `was_dirty_before` must be `false` for both -> pre-run `statuses` map was **empty** while after-run map contained them. That occurs when `take_workspace_snapshot` returned `None` (`git_status_entries` timeout 2s at `:642` or non-zero exit -> `.ok()?` returns `None` at `:644-648`) and `collect_modified_files` uses `before.unwrap_or_default()` at `:707`.
  - Consequence: Clicking **Revert** (`useAppStore.ts:1783-1788` with `delete_file = isNew`) calls `revert_workspace_file(..., delete_file=true)` -> **deletes a pre-existing user file**. *(Boundary: Rust swallows timeout vs non-zero exit without logging which one occurred, so pre-snapshot `statuses` being empty is proven, exact reason it was empty is not logged.)*
  - Also caps snapshots at 30 dirty files and results at **12 files** (`MAX_MODIFIED_RESULTS`, `cli_runner.rs:18-19,753`) and tracks nothing outside Git repos.

### P0-9. Claude CLI parser drops valid JSON answers and does not stream partial message chunks

- **JSON answer silently swallowed [Native E2E + fresh pure test]:**
  - `handleClaudeJsonLine` (`src/providers/claudeCli.ts:36-148`) parses any line starting with `{`. Valid JSON with no recognized `type` emits nothing (fresh test `claudeJsonDropped: { textChunks: 0, fallback: 0 }`).
  - Real native test forcing fallback to `['-p']`: fake CLI rejected `--output-format` with `error: unknown option '--output-format'`, Rust retried exact 3 arg lists `['-p','--output-format','stream-json','--verbose']` -> `['-p','--output-format','stream-json']` -> `['-p']` (re-verified in saved log `invBArgs`). Variant 3 output plain text `{"answer": 42, "status": "ok"}` (exit 0).
  - User bubble rendered **only**: `Completed with no text output. Check Thought / Tool Execution logs or workspace diffs.` (`jsonAnswerVisibleToUser: false`, `d2-json-fallback-dropped.png`).
- **Not token-level streaming:**
  - Installed `claude --help` verbatim: `--include-partial-messages` = `"Include partial message chunks as they arrive (only works with --print and --output-format=stream-json)"`.
  - Rust passes `--output-format stream-json --verbose` without `--include-partial-messages` (string absent from `src`). Without it, partial chunks are not included, so text arrives in whole assistant-message chunks rather than live token deltas, despite `capabilities.streaming: true`.
- **Other CLI presentation bugs:**
  - Failed-attempt stderr is emitted immediately (`cli_runner.rs:1093`), so after fallback succeeds the collapsed Thought preview shows `error: unknown option '--output-format'` (seen in `d2` and saved `bubbleB`).
  - `--resume` prompts duplicate context: turn 2 real invocation args included `--resume sess-native-e2e-001` (`inv2Args` verified) **and** `inputLen: 1622` stdin containing `Recent conversation context:\nUser: Edit tracked file in plan mode\n\nAssistant: Hello from real IPC!\n\nSecond turn message` (re-verified `inv2InputTail`). `buildCliPrompt` (`cliBridge.ts:91-120`) always prepends system prompt, file tree, and last 6 turns.
  - Nonzero exit error (`cliBridge.ts:207-211`, message at `:210`) is generic ``exited with code N. If you are not signed in yet, click Login...`` — omits stderr tail.
  - `run_agent_cli` has no timeout at all (`cli_runner.rs:1127-1134`).

### P0-10. MCP session cache crosses workspaces, and tool results drop images

- **Cross-workspace CWD leak [Native IPC E2E — re-verified from saved log]:**
  - Real calls on release binary:
    1. `mcp_list_tools` for spec `mcp-cwd-test` with `workspacePath: .../mcp-ws-a`
    2. `mcp_list_tools` for identical spec with `workspacePath: .../mcp-ws-b`
    3. `mcp_call_tool` `get_cwd` (returns server `process.cwd()`)
  - Observed (re-verified): `spawnCountAcrossTwoWorkspaces: 1`, `actualToolResultCwd: "CWD=C:\\Users\\User\\AppData\\Local\\Temp\\nexus-audit\\mcp-ws-a"`.
  - Cause: `McpSession.signature()` (`mcp_client.rs:49-57`) hashes command/args/env/name but **not `workspace_path`**, and `get_or_connect` (`:425-455`) reuses session on signature match despite spawning with `cmd.current_dir(ws)` (`:248-250`).
  - Consequence: after switching projects, agent MCP file/shell tools operate on the **previous workspace directory**.
- **Image results stripped [Executed test, re-run fresh]:** `formatMcpToolResult` (`src/lib/mcpBridge.ts:91`) converts image blocks to text (`mcpImgFmt: "[Image content omitted: image/png]"`). Screenshot/browser MCP tools are blind to the model.
- **Settings UI cannot configure real-world env-based MCP servers [Native DOM + code]:**
  - Verified on Settings -> MCP Servers: input placeholders only `Server name...`, `Command...`, `Arguments...` (`hasEnvInput: false`); server buttons `Disable`, `Test & List Tools`, remove (`hasEditServerButton: false`). Add form JSX at `SettingsModal.tsx:598-633` contains only those 3 inputs and Add button.
  - `env` exists in `McpServerConfig` and Rust spec, but has **no UI input** and is stored in settings JSON (not OS keychain). To change args, user must delete and recreate server.
- **MCP transport & lifecycle limits:**
  - Stdio only: `McpServerSpec` requires `command` (`mcp_client.rs:36-39`, `pub command: String` at `:39`) and `spawn_session` resolves executable (`:231`). No HTTP/SSE/OAuth remote MCP despite `mcpTransportSupported: true` in `lib.rs:131`.
  - `mcp_list_tools` loops servers **sequentially** (`mcp_client.rs:494`) with `INIT_TIMEOUT_MS = 45_000` (`:15`).
  - Rejects all server-initiated requests (`sampling`, `roots`, `elicitation`) with `-32601` (`mcp_client.rs:319-335`).
  - Hard cap 80 MCP tools (`agentTools.ts:130`).
  - Unsupported-tools fallback (`useAppStore.ts:1309-1321`) switches to `baseSystemPrompt` without MCP tool definitions — MCP unavailable after fallback.
  - `mcp_call_tool` (`mcp_client.rs:533-541`) only checks `state.sessions` map, not `enabled` flag.

### P0-11. Direct API providers break protocol fidelity and hide errors

- **Anthropic thinking configuration and replay are missing despite `supportsThinking: true` [Executed tests + current official docs]:**
  - `anthropic.ts` `nativeThinking: true` (`:26`), `registry.ts` `supportsThinking: true` (`:111,118`), yet request body (`anthropic.ts:59-69`) never includes `thinking` (verified `anthropicHasThinkingParam: false`) nor `display: "summarized"`.
  - **Precise claim per current official docs (`https://platform.claude.com/docs/en/build-with-claude/thinking`):**
    - On models where thinking is off by default, omitting `thinking` means thinking is not enabled. On models where thinking is **on by default**, docs state text is omitted by default (`thinking: ""` with `signature`) unless summary display is configured; Nexus never requests summaries.
    - So regardless of model default, Nexus's `anthropic.ts` request cannot intentionally configure reasoning effort/type or request readable summaries — yet `supportsThinking` is true and UI has thinking blocks. Instead `prompts.ts:26` asks model for `<thinking>` XML tags in normal text.
    - **Replay bug (verified code):** Stream parser handles `thinking_delta` (`anthropic.ts:110`) but ignores `signature` and `content_block` thinking data structure, and `formatAnthropicMessages` (`toolProtocol.ts:195-221`) never emits `thinking` blocks at all. Official Anthropic doc rule verbatim: `"Send the blocks unchanged, even the empty ones. The blocks are required when you return tool results"`. If thinking blocks are emitted, dropping them on tool-result rounds violates this requirement (upstream 400 enforcement documented by Anthropic; live 400 not called without API key).
    - Note for remediation: `thinking: {"type": "enabled"}` with `budget_tokens` is **legacy/deprecated** (`https://platform.claude.com/docs/en/build-with-claude/extended-thinking` — Claude 4.7+ rejects it with 400); current API uses `{"type": "adaptive"}`.
  - **No prompt caching:** Grep for `cache_control` in `src` -> 0 matches. Full system prompt + file tree + rules + skills + history is re-sent each tool round.
- **Gemini multi-turn tool calling drops `thoughtSignature` [Executed test + official docs]:**
  - `formatGeminiContents` (`toolProtocol.ts:289-293`) emits only `{ functionCall: { name, args } }`; `extractGeminiFunctionCalls` (`:301-318`) doesn't capture signatures. Re-verified `geminiSigKept: false` — 100% proven code bug.
  - Official Google docs (`https://aistudio.google.com/docs/thinking`): thought signatures are required to maintain reasoning continuity across multi-turn interactions. Upstream enforcement returns 400 for missing `thought_signature` on function-call turns on strict models (documented/reported; **live Google API 400 not executed** because no API key).
  - Also `gemini.ts` puts API key in URL query (`:50`), ignores `finishReason` (safety/recitation blocks) and `promptFeedback` (`:90-131`), and labels provider `"Antigravity / Gemini"` (`:25`).
- **OpenAI protocol & truncation bugs [Executed tests, re-run fresh]:**
  - `streamChatCompletions` always sends `temperature` and `max_tokens` (`openai.ts:73-74`) — never `max_completion_tokens` (fresh `openAiLen: { maxTokens: true, maxCompletionTokens: false, temp: 0.2 }`). Reasoning models on Chat Completions reject `temperature`/`max_tokens` (upstream API rule; mock test verifies what Nexus sends, not live 400).
  - `finish_reason: 'length'` emits `done` with no truncation warning (fresh `done: true, err: false`).
  - Responses API ignores `status: 'incomplete'` / `reason: 'max_output_tokens'`: fresh test emitted `done: true`, `textCount: 0`, `err: false`. With default `maxTokens: 4096` (`useAppStore.ts:96`), reasoning models can exhaust budget on reasoning and show blank "completed" message. Official Anthropic thinking docs also warn thinking tokens count toward `max_tokens` (`thinking` consumes output budget).
  - Abort mid-stream emits `done`: `readSseStream` (`sse.ts:31-34`) returns normally on `signal.aborted`, then `if (!sawError)` emits `done` (fresh `abortEmitsDone: true`; same pattern `anthropic.ts:123`, `gemini.ts:127`).
  - `formatResponsesInput` (`toolProtocol.ts:131-139`) drops `m.content` on messages with `toolResults` (fresh `respContentKept: false`).
  - Hardcoded `maxRounds = 12` (`useAppStore.ts:1265`), sequential tool execution (`:1343`), no retry/backoff on 429/503/529 anywhere.
- **Errors swallowed into generic strings [Observed Native E2E + code]:**
  - In native Custom provider tests against a local mock server, turns failed before completing and rendered red bubbles saying only **`Request failed unexpectedly.`** (`shots/e1`, `e2`; saved `lastBubbleGeneric` string re-verified).
  - Code cause: `useAppStore.ts:1429` `err instanceof Error ? err.message : 'Request failed unexpectedly.'`. Tauri `invoke` rejections carry serialized strings/objects, not `Error` instances; `tauriFetch` rethrows raw plugin errors. So transport failures (e.g. Ollama not running on default `http://localhost:11434/v1`) lose the real cause.
  - *(Boundary note: exact transport cause of the failure to our sandbox-local mock server was not isolated before WebView2 failed to restart. Under controlled in-process fetch mocks, Direct API tool loop itself works — Section 6.)*
  - Compaction error handler has same `instanceof Error` pattern (`:1550`).

### P0-12. Release is unsigned and release pipeline is not production-hardened

- **Unsigned binaries [PE inspection, re-verified pure Node]:** Both `setup.exe` (PE32 stub) and extracted `nexus-agent.exe` (PE32+ x64) have Authenticode Certificate Table `certTableRva: 0, certTableSize: 0` -> no embedded Authenticode signature. Windows SmartScreen will flag/block unknown publisher. `build-windows.yml` has no signing step; `tauri.conf.json` has no publisher metadata.
- **Checksum & updater status [GitHub API re-verified]:**
  - Release has **one asset only** (`NexusAgent_0.2.1_x64-setup.exe`, 5,485,156 bytes). GitHub API `digest` metadata is `sha256:f55b...` and matches local file SHA-256 — so hash metadata is available via API, but there is **no standalone `.sha256` checksum file or detached `.sig` signature asset** in the release, and no signed auto-update channel.
  - `Cargo.toml` does not include `tauri-plugin-updater`. Settings update check (`src/lib/updateCheck.ts`) only queries GitHub `/releases/latest` and opens release page via `shell.open` (`SettingsModal.tsx:138-162`) — manual download/install.
- **Release not gated on tests, Windows code untested in CI:**
  - `build-windows.yml` triggers on `workflow_dispatch` or tag push `v*`, runs `npm ci` and `npm run tauri build -- --bundles nsis` — **no `npm test`, no `cargo test`** — separate workflow from `CI` (no `needs:` gate).
  - `ci.yml` runs `Frontend (build & test)` and `Rust / Tauri (check & test)` only on `ubuntu-latest`. Windows-specific Rust (`win_cred` advapi32 FFI, `.cmd` wrappers, `taskkill`, `CREATE_NO_WINDOW`) is never unit-tested in CI.

---

## 4. Filesystem Security, Permissions, and Sandbox Issues

1. **Unrestricted plugin-fs scope + symlink escape (`src-tauri/capabilities/default.json:20-27`, `tauriBridge.ts:137-155`):**
   - `fs:scope` allows `"path": "**"` for enabled fs permissions (`default.json:20-27` object).
   - `writeWorkspaceFile` and `readWorkspaceFileByRelative` use `plugin-fs` directly without canonicalizing paths. A symlink/junction inside the workspace pointing outside it is followed for writes. By contrast, `revertWorkspaceFile` calls Rust `resolve_contained_path` (`lib.rs:135-180`) which canonicalizes — two inconsistent security models.
2. **`resolveWorkspacePath` mangles absolute paths instead of rejecting them [Executed test, re-run fresh]:**
   - `tauriBridge.ts:73` `.replace(/^\/+/, '')` before checking only `'..'` segments:
     - `resolveWorkspacePath('D:/repo', '/etc/passwd')` -> `'D:/repo/etc/passwd'` (`pathSlash` verified fresh).
     - `resolveWorkspacePath('D:/repo', 'C:\\Windows\\win.ini')` -> `'D:/repo/C:/Windows/win.ini'`.
3. **Read-only shell classifier bypass (`permissions.ts:26-39,58-71`):**
   - `READ_ONLY_PREFIXES` includes `'git diff'` (range lines 26-39 contains `git diff` at `:27`).
   - Re-verified fresh: `isReadOnlyShellCommand('git diff --ext-diff') === true` -> `getToolRisk` `'read'` -> `evaluatePermission('plan', 'read', false) === 'auto'`. `git diff --ext-diff` invokes external diff drivers configured in Git config.
   - Operator regex at `:61` also omits `%` and `^` on Windows (fact verified from regex `/[;|&<>`$()\r\n\0]/`; no specific exploit with `%` was demonstrated here, flagged as hardening item).
4. **Session grant scope is very broad (`agentTools.ts:150-159`):**
   - One `"Always allow (this session)"` on a non-read shell command adds `'workspace:run_command'`, auto-approving all subsequent shell commands for that session. `workspace:write` covers all file writes; `mcp:${serverId}` covers all tools on that server. Modal button text `"Always allow (this session)"` doesn't state the grant covers an entire category.
5. **CSP console errors on every load [Native `Log` capture — re-verified exact counts]:**
   - Tauri response CSP `connect-src` includes **19 sources** rejected by WebView2 as invalid (`It will be ignored`):
     - `http://[::1]:*`, `http://192.168.*:*`, `http://10.*:*`, and `http://172.16.*:*`..`http://172.31.*:*` (16 entries) = 1 + 1 + 1 + 16 = **19**.
   - Verified exact counts in saved logs: **19** on main page (`url` = `http://tauri.localhost/assets/index-DgQZpObq.js`) and **19** invalid-source errors inside `about:srcdoc` iframe.
   - *(Accuracy note: Nexus API calls use `tauriFetch` -> Rust reqwest, which is not subject to page CSP, so these invalid entries do not block provider API calls in Tauri. They pollute DevTools console and affect browser-context fetch inside iframes.)*
6. **Broad HTTP and `shell` permissions:** `http:default` allows `https://*` and `https://*/*` plus private ranges; `shell:allow-open` enabled.

---

## 5. Additional High / Medium Findings by Subsystem

### 5.1 CLI runner & cancellation

- **Stop button declares stopped before process tree is verified dead:**
  - `stopStreaming` (`useAppStore.ts:1447-1458`) calls `cancelAgentCli` without awaiting and immediately `set({ isStreaming: false })` (`:1457`).
  - Native E2E (`hang` fake CLI via `fake-claude.cmd` -> child `node.exe`, re-verified saved log): Stop button disappeared after `stopSettledInMs: 608`ms; `childProcessStillAliveAfterStop: true` for fake Node PID 2008 at ~2.1s check. Later PID 2008 exited via its script's own 60s timer (confirmed via `GetExitCodeProcess` later returning closed handle). `kill_process_tree` on Windows ignores `taskkill` status (`cli_runner.rs:282` `let _ = tk.status().await`) and runs `child.kill()` on outer `cmd.exe` — killing outer cmd can orphan inner Node.
  - MCP `disconnect_all` and `mcp_test_server` shutdown **did** kill their direct `node.exe` child processes cleanly in native tests (`tempServerStillRunningAfterTestReturns.running: false`, `persistentPidRunningAfterDisconnectAll: false`). MCP spawns direct resolved binary, unlike `.cmd` wrapper chain.
- **`agent_run_command` cannot be cancelled:** `agentTools.ts:381-390` invokes `agent_run_command` without abort/cancel handle; `agent_tools.rs:158-233` supports timeout only (up to 600s). Clicking Stop in UI does not kill running shell commands from Direct API tools.
- **Cancelled CLI runs hide partial file changes:** `cli_runner.rs:1200` `Some(dir) if !was_cancelled` skips diff collection on cancel — edits made before Stop never appear in diff cards.
- **Canceller map race (`cli_runner.rs:911-920,1194`):** Starting second run with same `session_id` replaces map entry; first run's cleanup `remove(&session_id)` at `:1194` removes **second run's** canceller.
- **Temp MCP config secrets & cleanup (`cli_runner.rs:830-883,1195`):** MCP `env` values (tokens) written to predictable temp path `nexus-agent-mcp-<session>.json` — `0o600` on Unix, default permissions on Windows — removed after loop or spawn error, not on crash/exit. Key sanitization collisions possible (`foo bar` and `foo_bar` both -> `foo_bar`).
- **Probe version flakiness (`cli_runner.rs:295`):** `probe_version` timeout is 2.5s; real `detect_cli_tools` returned Codex `version: null` on two probes and `"codex-cli 0.172.0"` on another. `installed` unaffected.

### 5.2 Agent loop, tools, and edit tracking

- **Built-in toolset is minimal:** Exactly 6 tools in `agentTools.ts:44-120`: `read_file`, `list_files`, `search_files`, `apply_patch`, `write_file`, `run_command`. Missing: `delete_file`, rename/move file, git diff/status helper, web fetch/search, todo/task tracking, subagents, LSP/diagnostics, PTY terminal (only external OS terminal window for login), image/vision attachments.
- **No image/vision input anywhere:** `AttachedFile` (`src/types/index.ts:93-99`) has only string `content` (`content: string` at `:97`). Anthropic `formatAnthropicMessages`, OpenAI chat/Responses formatters, Gemini `formatGeminiContents` emit text strings only.
- **`read_file` reads whole file before slicing:** `readWorkspaceFileByRelative` -> `readTextFile(fullPath)` (`tauriBridge.ts:134`) loads entire file before slicing lines in `agentTools.ts:231-235`.
- **`list_files` / workspace tree depth and count caps:** `loadWorkspaceTree` `maxDepth: 5` (`tauriBridge.ts:95`); `list_files` flattens max 400 (`agentTools.ts:242`).
- **`search_files` primitive and main-thread sync:** Literal substring only (no regex/glob/path filter), skips dot-dirs except `.github` (`agent_tools.rs:99`), `pub fn agent_search_files` synchronous `std::fs` walk (`agent_tools.rs:117`) runs on main thread in Tauri v2 (non-async commands run on main thread).
- **Workspace path split-brain across threads:**
  - `sendMessage` uses global `state.workspacePath` (`useAppStore.ts:859`), while `rollbackTurn` and `acceptFileEdit` use `ownerThread?.workspacePath ?? get().workspacePath` (`:1567,1663`).
  - `clearWorkspace` clears global workspace only (`:598-602`) — leaves `thread.workspacePath` on threads.
  - `selectThread` (`:780-790`) only changes global workspace when `thread.workspacePath` is truthy — thread with `workspacePath: null` leaves previous thread's workspace active.
- **Global streaming and approval state across threads:** Module-level `activeAbortController`, `activeCliSessionId`, `approvalResolver`, `sessionGrants`, store-wide `isStreaming` (`useAppStore.ts:117-120`), while `selectThread` is unrestricted. Approval modal for thread A overlays thread B. Thread A finishing with artifact auto-opens drawer over thread B (`:1406-1418`). `sessionGrants` survives thread switches across different workspaces.

### 5.3 Model selection, context meter, compaction, skills

- **Settings `customModel` override is dead once thread has model [Executed store test, re-run fresh]:**
  - Fresh run set `customModel: 'MODEL_FROM_SETTINGS_777'` via `updateProviderSettings`; `sentModel` was `'claude-sonnet-4-5'` (`customModelIgnored`).
  - Code: `activeThread.model.trim() || apiCfg?.customModel.trim()` (`useAppStore.ts:957-959`).
  - Label/placeholder disagree: `"Default Custom Model Override"` (`SettingsModal.tsx:942`) vs `"Optional fallback model ID"` (`:966`).
- **`setThreadModel` wipes `openAiApiStyle` on custom IDs:** `useAppStore.ts:842` sets `openAiApiStyle: resolvedApiStyle` (`undefined` for non-preset IDs) -> `sendMessage` falls back to `apiCfg.openAiApiStyle` (default `'chat_completions'` for OpenAI). Composer `applyCustomModel` (`ComposerBar.tsx:160-167`) calls `setThreadModel(targetProvider, clean)` with no `apiStyle`.
- **Context meter is not real token usage:**
  - Zero `usage` parsing in providers (source review of all provider files). Meter estimates via `estimateTextTokens` (`slashCommands.ts:58-66`) in `ComposerBar.tsx:142-158`.
  - In Claude CLI `--resume`, Claude's internal file reads aren't in Nexus messages -> meter can understate context greatly.
  - Ollama/custom models without preset `contextWindow` default to `200,000` (`ComposerBar.tsx:155`). Meter turns red at 85% (`ComposerBar.tsx:546`) with **no auto-compaction**.
- **Compaction issues:**
  - `partitionForCompaction` (`compaction.ts:10-20`) slices last 4 messages without turn boundaries; `/help` and `/plan` append standalone assistant messages (`useAppStore.ts:880-925`, planMsg at `:880`).
  - Compaction slices `m.content.slice(0, 6000)` and `transcript.slice(0, 90_000)` (`compaction.ts:28,34`), `maxTokens: 1600` (`useAppStore.ts:1518`).
  - CLI compaction ignores `chunk.type === 'error'` (`:1526-1528`) -> generic `'Compaction returned an empty summary.'`.
- **Skills integration bugs:**
  - `buildSkillsCatalogBlock` (`projectContext.ts:31-35`) for user-global skills prints `User skill at ${s.path}` (`:31`) while header (`:35`) says read with `read_file` — `read_file` resolves relative to workspace root, so absolute Windows path fails.
  - `skills.rs:172-176` scans user-global `.agents/skills` and `.claude/skills` but omits `~/.codex/skills` (workspace `.codex/skills` included at `:164`).
  - Hand-rolled YAML frontmatter parser (`skills.rs:14-100`), symlinked dirs followed (`p.is_dir()` at `:113`).

### 5.4 Persistence

- **Store bloat:** `persistThreads` (`useAppStore.ts:307-319`) saves `attachments` full contents and `detectedFiles` with full `originalContent`/`currentContent` into one `threads_v1` JSON.
- **Unsequenced fire-and-forget writes:** `writePersistedValue` (`storage.ts:35-50`) called via `void` with no write queue — concurrent `store.save()` can persist stale state last.
- **localStorage fallback on missing key:** `readPersistedValue` (`storage.ts:20-25`) returns `value ?? null` in `try` when store present -> falls through to `localStorage` only on thrown error, not missing key.

### 5.5 Markdown / tag parser and editor bugs

- **Unclosed tag swallows remainder of answer [Executed test, re-run fresh]:**
  - `parser.ts:174-179` (`closeRegex` at `:174`): `closeMatch` null -> `innerEnd = raw.length`, `cursor = raw.length`.
  - Fresh input `'Intro\n<thinking>think\nFINAL_VISIBLE_TEXT'` -> segment `{ type: 'thinking', content: 'think\nFINAL_VISIBLE_TEXT' }` (`unclosedThinkingContent`) — visible text swallowed into collapsed thinking block.
- **Embedded closing tag inside file content terminates early [Executed test, re-run fresh]:**
  - `closeRegex` (`parser.ts:174`) ignores strings/fences inside `<file_edit>`. Fresh input `const t = "</file_edit>";\nexport const keep = 1;` produced `file_edit` body `'const t = "'` and leaked rest into markdown (`embeddedCloseContent`).
- **Single-line language-less fenced block renders as inline pill [Native DOM + SSR]:**
  - `MessageItem.tsx:46-55` strips trailing newline before `raw.includes('\n')`. Native DOM verified `<code class="nexus-inline-code">const one = 1;\n</code>` with `parentTag: "DIV"`.
- **`InlineDiffCard` has no inline diff:** `InlineDiffCard.tsx:49-150` renders header, stats, badges, buttons only — no changed lines inline.
- **Monaco model reuse and review state:**
  - `<Editor>` (`CodeDiffInspector.tsx:131-136`) has no `path` prop -> shared default Monaco model across files (undo/view history cross files). `<DiffEditor>` (`:109`) also lacks model paths.
  - Inspector Apply stays active after Reject (`rejectFileEdit` doesn't update `inspector`); `originalContent` not updated on Apply.
  - Only Monarch basic grammars loaded (`monacoSetup.ts:2` imports `monaco.contribution`) — no LSP/IntelliSense/diagnostics.
- **XML code blocks get Preview button:** `CodeBlock.tsx:16-17` includes `'xml'` in `isPreviewable` and opens non-SVG XML as HTML.

### 5.6 Thread and workspace UX friction

- **Delete thread no confirmation/undo:** `LeftSidebar.tsx:183` calls `deleteThread` directly; `useAppStore.ts:808-829` permanently removes and persists.
- **Workspace files hidden behind second tab:** `LeftSidebar.tsx:36` initial `'threads'`; `selectWorkspaceFolder` (`useAppStore.ts:557-577`) doesn't switch it. Measured after reload: `leftSidebarShowsFileButtons: false`, `Threads` selected.
- **Transient `Not Found` on startup:** `cliStatuses` initial `installed: false` (`useAppStore.ts:333-341`); `CliStatusPanel.tsx:61` `{item.installed ? 'Installed' : 'Not Found'}` ignores `isDetectingClis` -> flash of `Not Found` observed before `detectClis` resolves.
- **Deep file tree dead-ends [Native E2E]:**
  - `src/main/java/com/example/deep/DeepFile.java` exists on disk. Clicking through to `deep` -> `expandedChevronShown: true`, `wrapperChildCount: 1`, `deepFileVisible: false`.
  - Rust returns `children: Some(Vec::new())` at depth limit (`lib.rs:82-86`, `maxDepth: 5` at `tauriBridge.ts:95`), `FileTree.tsx:73` only renders non-empty `node.children` (no lazy load).

### 5.7 Navigation, scroll, accessibility, performance

- **Markdown external links navigate main Tauri window away [Native E2E]:**
  - Clicking `<a href="https://example.com">` -> `location.href` became `https://example.com/` (`a4-after-external-link-click.png`). Navigated back via CDP.
  - `MarkdownView` (`MessageItem.tsx:38-68`) doesn't override `<a>` (`markdownLinkMarkup: '<a href="https://example.com">'`). Tauri allows main-window navigation away; `tauri.conf.json` has no `navigate-to` CSP or custom `on_navigation` callback.
- **Auto-scroll hijack every 40ms [Code]:** `CenterPane.tsx:41-48` calls `scrollIntoView` on `lastContentLen` change with no near-bottom check.
- **Invisible keyboard focus:** `LeftSidebar.tsx:167` (`opacity-0 ... group-hover:opacity-100`) and `FileTree.tsx:108-112` (`opacity-0 ... group-hover:opacity-100` at `:111`) lack `focus:opacity-100`/`focus-within:opacity-100`.
- **Popovers & modals lack focus semantics:** Menus close on outside `mousedown` (`ComposerBar.tsx:95-107`); triggers at `:254-263` and `:356-369` lack `aria-expanded`/`role="menu"`/Escape handling. Modals handle Escape (`SettingsModal.tsx:100-109`, `ApprovalModal.tsx:9-19`) without focus trap or initial focus.
- **No global shortcuts:** Only textarea Enter/Shift+Enter/ArrowUp and modal Escape.
- **Settings modal fixed height:** `SettingsModal.tsx:241` `h-[600px]` (measured DOM `height: 600` re-verified); Tauri `minHeight: 620` (`tauri.conf.json:19` — within range `:18` minWidth 960) leaves 10px top/bottom vs `p-4` 16px backdrop.
- **Bundle size warning suppressed:** Vite emitted `CodeDiffInspector` chunk **2,887.89 kB** (752.42 kB gzip) plus ~90 language chunks from `monacoSetup.ts:2`; `vite.config.ts:34` `chunkSizeWarningLimit: 4000` suppresses warning. Lazy load works (`RightDrawer.tsx:6`); initial JS ~798 kB.

---

## 6. What Actually Works (Verified Positives — Fair Credit)

1. **Real build & type pipeline:** Strict `tsc -b` 0 errors; isolated production Vite build passes (3005 modules); CI on `a55e1be` green; CI on report commit `6e00aeb` also completed `success` (verified via API on 2026-12-26); real Windows `nexus-agent.exe` runs and serves IPC.
2. **Offline Monaco works in desktop release:** Loaded from `http://tauri.localhost` — resource origins only `tauri.localhost` and Google Fonts (no CDN scripts). Control diff rendered `line-delete` lines and syntax tokens.
3. **Streaming dedup & session capture work on structured Claude JSON:** Real E2E produced single `"Hello from real IPC!"` (`hasSingleHello: 1` re-verified), saved `cliSessionIds: { "claude-cli": "sess-native-e2e-001" }`, and turn 2 passed `--resume sess-native-e2e-001`.
4. **Direct API native tool loop works on happy path [Executed real modules]:** OpenAI Chat Completions SSE `tool_calls` split across fragments -> accumulator -> `executeAgentTool('write_file')` -> `role: 'tool'` with `tool_call_id: 'call_1'` -> round 2 text `'Final summary after tool.'`, mock disk updated to `v1\n`.
5. **Permission pure functions & parse-error guard work as coded for tested cases:** 47/47 unit tests pass (re-run fresh); Plan excludes write/shell tool definitions from Direct API tool list; `call.parseError` returns `isError` tool result without executing tool (`useAppStore.ts:1352-1364`).
6. **API keys stripped from persisted settings and stored via OS keychain APIs:** Windows advapi32 `CredWriteW`/`CredReadW`/`CredDeleteW` (`keyring_store.rs`); `sanitizeSettingsForPersistence` zeroes `apiKey`; real persisted `nexus-agent-state.json` verified all four `"apiKey": ""`. Backends exist for macOS/Linux too.
7. **Rust `revert` path canonicalization is careful:** `resolve_contained_path` (`lib.rs:135-180`) rejects traversal and escapes; MCP direct child processes cleanly killed on test/disconnect on Windows (`tempServerStillRunning: false`, `disconnectAllKilled: false` meaning not running — variable name `persistentPidRunningAfterDisconnectAll` value `false`).
8. **UI visual design at tested width is clean:** Cohesive tokens, spacing, typography, custom scrollbars, 40ms stream batching, memoized messages, auto-growing textarea, outside-click menus.

---

## 7. AI Slop Assessment (Specific, Evidence-Backed)

| Slop type | Evidence |
|---|---|
| **Dead feature covered by its own tests** | `parseMcpToolCalls`, `buildMcpToolsPrompt` in `src/lib/mcpBridge.ts` only imported in tests (Grep matched only `src/__tests__/mcp.test.ts` lines 3, 5, 33, 56, 81, 86 before directory search timeout; single-file source review confirms zero app callers). All 4 `mcp.test.ts` tests exercise those XML helpers. Settings copy says `"MCP tool bridge"` (`SettingsModal.tsx:488`). |
| **Dead variable silencing lint** | `inCodexBlock` at `agentPatch.ts:77` (`= true`) and `:82` (`= false`), only `void inCodexBlock` at `:158`. |
| **Fake or unbacked capability flags** | `nativeThinking: true` for Anthropic (`anthropic.ts:26`) with no `thinking` field in request; `supportsThinking: true` for Codex/Antigravity (`registry.ts:95,102`); `mcpTransportSupported: true` hardcoded (`lib.rs:131`) for stdio-only client. |
| **Prompt XML hacks instead of native features** | `prompts.ts:26` asks model for `<thinking>` XML tags instead of configuring/replaying native thinking blocks -> fake collapsible thinking and tag-swallowing. |
| **Contradictory prompt layers** | `AGENTIC_SYSTEM_PROMPT` (`prompts.ts:6-14`) instructs `<file_edit>` blocks; `NATIVE_TOOLS_SYSTEM_NOTE` (`useAppStore.ts:122-127`) says already on disk, appended together (`:1280`). |
| **Safety theater wording** | Orange shield + `"Plan"` in composer while CLI ignores it; `"Atomic preflight"` comment (`agentTools.ts:272`) above non-atomic write loop (`:333`); generic `"If you are not signed in yet"` for all nonzero exits (`cliBridge.ts:210`). |
| **Mislabeled provenance** | Direct API native edits under `"Files Modified by CLI"` (`MessageItem.tsx:258`) with `isCliModified` true (`:273`). `InlineDiffCard` has no inline diff. |
| **Suppressing signals instead of fixing root cause** | `chunkSizeWarningLimit: 4000` (`vite.config.ts:34`); `.npmrc` `legacy-peer-deps=true`; Vitest 10s close timeout warning; `'unsafe-inline'` in `tauri.conf.json:26` defeated by Tauri hashes. |
| **Hardcoded version drift** | Version `0.2.1` in manifests, but `version: '0.1.0'` (`tauriBridge.ts:185`) and `'0.2.0'` fallbacks in `vite.config.ts:9`, `vitest.config.ts:5`, `updateCheck.ts:39`. |
| **Borrowed brand design + wrong monogram + off-theme fallback** | Accent `#d97757`, warm neutrals, `Newsreader` serif (`index.css:5,11-12,27,48`) are Claude's signature brand look. SVG path `M36 92V36L64 68L92 36V92` (`public/nexus-icon.svg:4`) draws **M** with dot for **NexusAgent**. `ErrorBoundary.tsx:25,33` uses hardcoded `#171715` and blue `bg-indigo-500` button. |
| **Product-name conflation** | OpenAI HTTP API `displayName: 'Codex / OpenAI'` (`openai.ts:305`); Gemini HTTP API `displayName: 'Antigravity / Gemini'` (`gemini.ts:25`). |
| **Outdated static presets, partial discovery** | `MODEL_PRESETS` (`registry.ts:82-163`) uses 2025 IDs (`claude-sonnet-4-5`, `claude-opus-4-1`, `gpt-4.1`, `o4-mini`, `gemini-2.5-pro/flash`). Current official Anthropic Thinking doc example uses `claude-opus-5-6` (`https://platform.claude.com/docs/en/build-with-claude/thinking`) and discusses Claude 4.7+ / 5.x models. `listModels` only on OpenAI-compatible provider (`openai.ts:299`); `Fetch Models` button only rendered for `openai` or `custom` tabs (`SettingsModal.tsx:944-956`), never Anthropic or Gemini. |

**Balance on code hygiene:** Source review and grep found **0** `TODO`/`FIXME`/`@ts-ignore`/`eslint-disable` markers in `src` (note: one repo-wide directory grep timed out on host FS; targeted checks on read files showed none). Slop is **architectural drift and missing end-to-end wiring**, not messy formatting.

---

## 8. Interface Cleanliness & Responsiveness Verdict

### Clean visually — with caveats
- Screenshots (1700×1055 px physical at 125% DPI, corresponding to **1360×844 CSS px** DOM viewport) show coherent, modern dark/light UI: warm neutrals, consistent spacing, serif display heading, monospace code chips, uniform Lucide icons, working theme tokens.
- Default opens **both** side panels (`isSidebarOpen: true` at `useAppStore.ts:344`, `isDrawerOpen: true` at `:345`): right drawer (defaultSize 34%, `App.tsx:52`) shows empty placeholder, squeezing center panel (default remainder ~46%, `App.tsx:32` sidebar defaultSize 20, `App.tsx:52` drawer defaultSize 34) to roughly ~625 CSS px (`46% × 1360` — computed from default panel percentages; handles add 2×1px). Native window title `NexusAgent` above WebView plus `NexusAgent` header inside WebView (`TitleBar.tsx:50`) doubles branding.

### Responsiveness — engineering strengths vs UX friction
- **Strengths:** 40ms batching (`useAppStore.ts:1052-1074`), memoized `MessageItem`/`MarkdownView`, persisted resizable panels (`autoSaveId` `App.tsx:26`), lazy Monaco (`RightDrawer.tsx:6`), non-blocking CLI `invoke`, smooth panel collapse.
- **Friction & bugs:**
  1. Empty new-file diffs, `+2` on 1-line files, no inline diff lines, pre-existing files marked `NEW`.
  2. Chat links navigate whole app window away.
  3. Deep folders expand to nothing; files hidden behind Workspace tab after opening.
  4. Auto-scroll yanks user down every 40ms (`CenterPane.tsx:41-48`).
  5. Misleading readiness states (`Not Found` flash; `Plan` shield for unenforced CLI).
  6. Keyboard gaps: invisible focus buttons, no Escape in popovers, no modal focus trap, no global shortcuts.
  7. Fixed 600px Settings modal height vs 620px minimum height (10px margins).
  8. **960px minimum-width projection (analytical CSS math only — NOT screenshot-measured):** At `minWidth: 960` (`tauri.conf.json:18`) with default panel percentages (20% sidebar / 34% drawer -> ~46% center = ~442 CSS px, ~402 CSS px after `px-5`), starter grid `sm:grid-cols-3` (`CenterPane.tsx:69`, viewport media query still active at 960px viewport width) yields ~127 CSS px cards (~99 CSS px after `p-3.5`), wrapping labels into towers; model button label truncates. Explicitly derived from CSS classes and panel percentages, not a screenshot.

---

## 9. Comparison Against World-Class Peers (Codex / Claude Code / Antigravity)

| Dimension | World-class bar | NexusAgent v0.2.1 (verified state) |
|---|---|---|
| **Sandbox & permission model** | OS-backed sandbox policies (Codex `read-only`/`workspace-write`; Claude `--permission-mode` and permission rules; Antigravity `--mode`/`--sandbox`). | TS prefix classifier for 6 API tools only; `git diff --ext-diff` bypass; Plan ignored by CLI wrappers; `plugin-fs` scope `**` writes without symlink canonicalization. |
| **Edit application & review** | Complete patch grammar, atomic writes, per-turn baselines, inline diffs, safe rollback. | Non-atomic writes, duplicate same-file sections overwrite, Delete/Move unsupported, insertion off-by-one, Keep rewrites stale content, Reject clobbers later edits, empty new-file diff, cards show no lines. |
| **Streaming & tool observability** | Partial token streaming (`--include-partial-messages` / native SSE) and structured tool events. | Claude CLI omits `--include-partial-messages`; Codex/Antigravity raw stdout/stderr; JSON answers dropped; failed-attempt stderr persists. |
| **Context & cost management** | Real token `usage`, prompt caching, automatic compaction. | No `usage` parsing, no `cache_control`, heuristic char meter, manual compaction only, history truncation for non-resumed CLIs. |
| **Tool ecosystem** | ripgrep/regex/glob, git tools, PTY, LSP, web fetch, vision input, subagents. | Literal search, depth-5 list, 6 basic tools, text-only attachments, no LSP/PTP/web/vision/subagents. |
| **MCP & extensibility** | Stdio + remote HTTP/OAuth, secrets UX, elicitation/roots, image blocks, workspace-scoped sessions. | Stdio only, cross-workspace CWD cache, images omitted, no env/Edit UI, MCP ignored by Codex/Antigravity wrappers, dead XML bridge tested. |
| **Model integration correctness** | Thinking config & signatures round-tripped, reasoning params respected, truncation surfaced, retries. | Anthropic `thinking`/summary not configured and thinking blocks not replayed, Gemini `thoughtSignature` dropped, OpenAI `temperature`/`max_tokens` on reasoning models, `incomplete`/`length` treated as `done`, no retries. |
| **Release & security engineering** | Signed binaries, checksum artifacts/updater, target-OS CI, release gated on tests, E2E on built CSP. | Unsigned PE binaries, no separate checksum/sig asset or updater plugin, Linux-only Rust CI, release workflow runs zero tests, tests only pure helpers + dead XML code. |

---

## 10. Release Readiness and Prioritized Remediation Plan

### Release decision
- **Public release as a Codex / Claude / Antigravity-class tool:** **Do not release.**
- **Daily unsupervised coding on important repositories:** **Do not trust it unsupervised.**
- **Supervised personal experimentation:** Acceptable with caveats (chunked CLI output, no Plan enforcement on CLI, manually verify diffs, avoid relying on HTML artifact JS or Keep-after-formatting, run `claude auth login` manually instead of the Login button, set Antigravity binary path to `agy.exe`).

### Ordered P0 remediation plan (required before release candidate)

1. **Artifact preview isolation:** Serve HTML/SVG artifacts from a separate origin/custom protocol route with its **own** `Content-Security-Policy` response header in iframe `src` (meta CSP cannot relax inherited header CSP). Keep `sandbox="allow-scripts"` without `allow-same-origin`. Add E2E asserting sample Increment reaches `1 click` under built Tauri CSP headers.
2. **Enforce permission modes across all providers:**
   - Pass `permissionMode` to `run_agent_cli` and map flags: Claude `--permission-mode plan` / `acceptEdits` + `--include-partial-messages`; Codex `codex exec -s read-only` / `-s workspace-write` (with explicit `--skip-git-repo-check` policy), `--json` parsing, `codex exec resume <id>` (remove `--quiet`); Antigravity `agy` binary detection (`%LOCALAPPDATA%\agy\bin`), `--print --output-format stream-json --mode ...` and `--conversation` resume.
   - Fix Claude login args to `["auth", "login"]` and `loginCommand` string (`claude auth login`).
   - Make composer permission control visibly show when policy doesn't govern CLI subprocess (not just tooltip).
3. **Fix Windows shell execution and cancellation:**
   - Pass command via `raw_arg` (`/S /C` raw verbatim string) on Windows so `cmd.exe` parses quotes correctly; add Windows CI tests for `node -e "console.log(1+1)"` and `git log --pretty=format:"%h %s"`.
   - Keep head + tail of stdout/stderr within cap so error tails survive.
   - Add cancellation registry for `agent_run_command` wired to `ctx.signal`; make Stop await verified process-tree termination; fix canceller map race with per-run unique keys/generation tokens; collect partial diffs on cancel.
4. **Rebuild diff/turn model around per-turn baselines:**
   - One baseline per normalized path per turn (`TurnFileSnapshot`), not flat per-edit list.
   - Fix `openDiffInInspector` to check `fallbackOriginal === undefined` (not falsy `''`); fix `computeDiffStats` trailing newline count.
   - `Accept`/`Keep` on already-on-disk files updates status only (never writes stale bytes).
   - `Revert`/`Rollback` check expected disk content before restore; mark only successfully reverted files `'rejected'`; keep Rollback retryable when any revert fails; never attribute pre-existing dirty files when before-snapshot is missing (`None`) — log warning and skip instead of `unwrap_or_default()`.
   - Surface 12-file overflow explicitly; render inline diff lines; label API vs CLI provenance accurately.
5. **Replace `apply_patch` with transactional complete engine:**
   - Compose all hunks/sections per canonical path sequentially in an in-memory `Map<path, content>` before writing.
   - Handle or cleanly report Delete/Move; fix `-0,0` insertion offset; write via temp-file + rename or roll back partial writes and return accurate `modifiedFiles`.
6. **Fix provider protocols and error propagation:**
   - Anthropic: use current thinking API for supported models (`thinking: { "type": "adaptive", "display": "summarized" }` where adaptive thinking is supported, per `https://platform.claude.com/docs/en/build-with-claude/thinking` — do not use legacy `budget_tokens` on Claude 4.7+); capture full `thinking` blocks **and `signature`** and replay them **unchanged** on tool-result turns ("Send the blocks unchanged, even the empty ones"); add `cache_control` prompt caching breakpoints. Remove `<thinking>` XML prompt hack.
   - Gemini: capture and return `thoughtSignature` on functionCall parts; handle `finishReason`/`promptFeedback`; use `x-goog-api-key` header.
   - OpenAI: use `max_completion_tokens` and omit unsupported `temperature` for reasoning models (or default Responses API); surface `finish_reason: 'length'` and Responses `incomplete` as visible warnings; don't emit `done` after `signal.aborted`.
   - Add exponential backoff with jitter for 429/503/529/network resets; model-appropriate `maxTokens` defaults accounting for reasoning tokens.
   - Add `toErrorMessage(err: unknown)` handling strings/objects/`Error` for `sendMessage` and compaction; show stderr tail on CLI nonzero exit.
7. **Fix MCP lifecycle and UI:**
   - Key session cache by `(serverId, canonicalWorkspacePath)` (include workspace in signature); parallelize `mcp_list_tools` connections with overall timeout; check `enabled` on `mcp_call_tool`.
   - Preserve image content blocks into multimodal tool results for vision-capable models.
   - Add `env` editor and Edit-server UI backed by OS keychain references; remote HTTP/SSE transport if `mcpTransportSupported` claims it; fix or label Codex/Antigravity CLI MCP support.
   - Delete dead XML MCP code and rewrite tests against native loop.
8. **Lock down filesystem and navigation security:**
   - Narrow/remove `fs:scope "**"`; route agent file reads/writes through canonicalizing Rust commands using `resolve_contained_path`.
   - Reject absolute/drive paths in `resolveWorkspacePath`; exclude `--ext-diff` from read-only shell classifier; label session grant scope in ApprovalModal.
   - Clean CSP `connect-src` invalid entries (19 errors per load + 19 per iframe) — keep valid WebView origins for local fetch and leave provider requests to Tauri HTTP scope; verify 0 CSP console errors in release binary.
   - Override Markdown `<a>` to `shell.open` external URLs (with confirmation policy) and prevent main window leaving `tauri.localhost`.
9. **Release engineering & CI gates:**
   - Code-sign Windows binaries/installer + publisher metadata; attach `.sha256` checksum assets alongside API digest and integrate signed `tauri-plugin-updater` if auto-updating.
   - Add `windows-latest` CI job (`cargo test` + `npm test`); gate release workflow on tests passing.
   - Fix Vitest 10s close timeout, add ESLint/Prettier `lint` script, unify version constants from package metadata, split Monaco language imports and remove `chunkSizeWarningLimit: 4000` suppression.
10. **UI/UX, state & tests:**
    - Default `isDrawerOpen: false` on clean start; switch to files view on folder open (or unified scroll view); single `workspacePath` source per thread.
    - Lazy-load/full-depth `.gitignore`-aware tree; `isNearBottom` guard on auto-scroll; Monaco `path` props and synced inspector status.
    - Per-thread/run streaming & approval scoping; workspace-scoped grants; working single model ID source; real `usage`-based context meter + threshold auto-compaction aligned to turns.
    - Focus traps/initial focus, Escape/arrow menu nav with ARIA attributes, visible focus styles, global shortcuts, delete confirmation/undo.
    - Add store integration tests, React component tests, and E2E tests against **production-built frontend with Tauri CSP headers / real binary**.

---

## 11. Audit Artifacts and Machine Hygiene Notes

### Local evidence files (not committed to repository)
On audit machine under `C:\Users\User\AppData\Local\Temp\nexus-audit\`:
- **`shots\` (17 PNGs, all verified `1700×1055` px via IHDR):**
  - `native-initial-default.png` — first-run 3-panel default, Antigravity `Not Found`, `M`-shaped logo.
  - `a1-reload-workspace-on-threads-tab.png` — workspace open but Threads tab selected; startup `Not Found` flash.
  - `c1-new-file-diff.png` vs `c2-proposal-diff.png` — empty new-file diff vs working control diff.
  - `a4-after-external-link-click.png` — main WebView on `https://example.com/`.
  - `b4-artifact-trusted-click.png` — sample at `0 clicks` after real mouse click.
  - `d1-cli-stream-and-diff-under-plan.png` — `Plan` selected, file changes produced, pre-existing untracked file `NEW`.
  - `d2-json-fallback-dropped.png` — dropped JSON answer, generic completion message.
  - `e1-api-agent-loop-diff-and-mcp.png` / `e2-approval-modal.png` — Custom API generic `"Request failed unexpectedly."` (approval modal not shown because request failed first).
  - `e3-settings-mcp-panel.png` — MCP form (name/command/args only).
- **JSON logs:** `proof-results.json`, `verify-csp-diff-results.json`, `phase-a-results.json`, `phase-d-results.json`, `phase-ef-results.json` (contains failed transport run results — `directApiAgentLoop` fields there are failure state, not passes), plus **second-pass re-verification logs** `reverify-all-results.json` and `citation-check-results.json`.

### Machine hygiene
- No project source files modified by the audit (`AUDIT_REPORT.md` is the only committed file).
- NSIS installer never executed (7-Zip extraction only). No OS keychain entries written/deleted. All persisted test settings had `"apiKey": ""`.
- Running binary created test-only Tauri store files on machine:
  - `C:\Users\User\AppData\Roaming\com.nexusagent.desktop\nexus-agent-state.json` (synthetic test data only, verified empty `apiKey` strings)
  - `C:\Users\User\AppData\Local\com.nexusagent.desktop\.cookies` (0 bytes)
  - User may delete those two `com.nexusagent.desktop` folders and the Temp `nexus-audit` folder after reviewing evidence.

---

## 12. Second-Pass Re-verification & Confidence Ledger (2026-12-26)

### 12.1 What was re-executed fresh in second pass

- **Fresh esbuild bundle of current source (`reverify-entry.mjs`) — all assertions reproduced identically:**
  - `claudeJsonDropped` -> 0 text chunks, 0 fallback (`{"answer":42,...}` swallowed).
  - Unclosed `<thinking>` -> `FINAL_VISIBLE_TEXT` inside `thinking` segment; embedded `</file_edit>` inside string -> body `'const t = "'` + leaked remainder.
  - Pure insert `@@ -2,0 +3,1 @@` -> `"L1\nins\nL2\nL3\n"` (wrong position); `*** Delete File:` threw; `resolveWorkspacePath('/etc/passwd')` -> `'D:/repo/etc/passwd'`; `git diff --ext-diff` read-only `plan: 'auto'`.
  - Gemini `thoughtSignature` dropped (`geminiSigKept: false`); Responses content on toolResult message dropped (`respContentKept: false`); MCP image omitted (`"[Image content omitted: image/png]"`); `computeDiffStats` 1 line = `additions: 2`.
  - Anthropic body `'thinking' in body === false`; OpenAI `max_tokens` true / `max_completion_tokens` false / `temp: 0.2` / `length` -> `done` true `err` false; Responses `incomplete` -> `done` true `textCount` 0 `err` false; abort after partial chunk -> `done` true.
  - `apply_patch` partial write -> `aDisk: "new-a\n"` with `modifiedCount: 0` and `isError: true`; duplicate file patch -> `reportedSuccess: true`, `disk: "one\ntwo\nthree\nFOUR\n"` (`ONE` lost).
  - Store: `customModel` set to `'MODEL_FROM_SETTINGS_777'` -> `sentModel: 'claude-sonnet-4-5'`; multi-edit `afterAccept: "V2\n"` (clobbered `V2-FORMATTED-BY-USER`), `afterRejectCard0: "V0\n"`; Plan CLI -> `cliCalled: true`, `hasPermissionKey: false`.
- **Vitest re-run:** `Test Files 9 passed (9)`, `Tests 47 passed (47)` (test body 191ms), `close timed out after 10000ms` on stderr, exit 0.
- **PE & hash re-verification (pure Node Buffer/crypto):** Installer size 5,485,156, SHA-256 `f55b...` matches GitHub API `digest`; both PE Certificate Tables `RVA=0, size=0`; all 17 PNGs `1700×1055` px.
- **CLI argument probes via `--help` only (zero model runs / zero OAuth launches):**
  - `codex exec --quiet --help` -> **exit 2**, `error: unexpected argument '--quiet' found` — 100% proves fallback `--quiet` invalid.
  - `claude auth login --help` -> exit 0, `Usage: claude auth login [options]`; `claude auth --help` -> exit 0 lists `login`, `logout`, `status`; `claude login --help` -> exit 0 **root** `Usage: claude [options] [command] [prompt]`.
  - `claude --help` `--include-partial-messages` verbatim text confirmed.
- **Line-citation audit script:** Checked **147 backticked citations + plain citations** against actual source lines via direct `fs.readFileSync` (no directory-walk scans).

### 12.2 Corrections made to first report (`6e00aeb`) during re-verification

Transparency: first pass was **not** 100% exact in every detail. Here is exactly what was corrected:

1. **Three line-number / path-citation typos fixed:**
   - `anthropic.ts:27` for `nativeThinking: true` -> **line 26** (line 27 is `supportsCustomBaseUrl`). Fixed in P0-11 and Section 7.
   - `registry.ts:101` and `registry.ts:95,101` for Antigravity `supportsThinking: true` -> **line 102** (Codex `supportsThinking` remains line 95). Fixed in P0-4 and Section 7.
   - Ambiguous basename `types.ts:93-99` -> **`src/types/index.ts:93-99`** (`src/providers/types.ts` also exists). Also narrowed `cliBridge.ts:41,50` -> `:41` for the `claude` login string.
2. **P0-5 Claude login mechanism made exact:** Replaced loose word "fails" with proven Commander parsing: `claude login --help` returns root usage, proving `login` is treated as positional prompt text, so `claude login` launches interactive session with prompt `"login"` rather than `auth login` flow (interactive run itself deliberately not spawned).
3. **Anthropic thinking claim corrected for current Dec 2026 API:** Replaced "extended thinking is never enabled" with exact verified behavior: `thinking` field and `display: "summarized"` are never sent, and `thinking` blocks/`signature` are never replayed on tool rounds. Current official docs state thinking can be **on by default** on newer models with summary text omitted unless requested, and `thinking.type: "enabled"`/`budget_tokens` is legacy. Remediation plan updated to adaptive thinking + unchanged block replay instead of prescribing legacy `budget_tokens`.
4. **Screenshot pixel dimensions clarified:** All 17 PNGs are `1700×1055` physical pixels (125% DPI), corresponding to `1360×844` CSS px DOM viewport measured via `innerWidth`/`innerHeight`. Earlier wording could be misread as 1360px-wide PNGs.
5. **Release checksum nuance corrected:** GitHub API provides asset `digest` (`sha256:f55b...`, verified equal to local file hash); what is absent is a **separate** `.sha256` file or `.sig` release asset and signed updater.

### 12.3 Confidence Ledger — what is 100% proven vs bounded

| Tier | Meaning | Claims in this tier |
|---|---|---|
| **A. Directly machine-executed & observed (100% reproducible here)** | Observed on the real release binary IPC/UI or by executing real bundled source functions twice with identical results, plus byte-level hash/PE/PNG checks. | Artifact CSP script block & 19 invalid CSP sources per context; Plan ignored by CLI & files modified; Antigravity `Not Found` while `agy.exe` present; `agent_run_command` empty `node -e` stdout & git `%s"` failure + libuv/verbatim mechanism control; `apply_patch` duplicate-file overwrite & partial write & off-by-one & Delete throw; `computeDiffStats` +2 & new-file original overwrite logic; multi-round Accept/Revert clobbering & `customModel` ignored (store code); JSON answer drop & 3-attempt fallback & `--resume` context duplication; MCP cross-workspace CWD leak & image omission & `mcp_test_server`/`disconnect_all` cleanup; unsigned PE tables; Anthropic request body lacks `thinking`, Gemini `thoughtSignature` dropped, OpenAI `max_tokens`/`length`/`incomplete`/abort behavior (against mocked fetch bodies/streams); dead XML MCP test targets; version-string drift. |
| **B. Verified code fact + official upstream docs (server call not made without keys)** | Nexus's outgoing payload or flag list verified in code/tests; upstream acceptance rule cited from official primary docs. | Codex default read-only sandbox / git repo requirement & `--permission-mode` support (official docs; no live model run); Claude `--include-partial-messages` requirement (local `--help` text verbatim); Anthropic requirement to replay `thinking` blocks unchanged on tool rounds (official quote; live 400 not called); Gemini thought signatures required for multi-turn continuity (official quote; live 400 not called); OpenAI reasoning-model parameter restrictions (not live-called). |
| **C. Explicitly bounded inference, simulated fault, or projection (not claimed as direct observation)** | Precisely stated condition under which behavior occurs, with assumption labeled. | `claude login` without `--help` starts interactive prompt `"login"` (arg parsing proven via `--help` root usage; interactive TUI run itself not executed); partial write failure triggered by simulated `EPERM` in memory FS (exercises real catch/report code path, not real NTFS ACL lock); Stop child survival observed once at ~2.1s (not repeated); exact cause of empty pre-run git statuses (`git status` timeout vs non-zero exit) not logged by Rust; 960px layout widths are CSS math projection, not screenshot-measured; approval modal Allow/Deny E2E not executed. |

**Bottom line on reliability:** The release verdict (not 100% complete, not release-ready, not world-class peer) does not depend on any Tier C item — every P0 blocker (P0-1, P0-2, P0-3 `--quiet`+sandbox flags, P0-4, P0-5 broken login routing, P0-6, P0-7, P0-8 core Keep/Reject/new-diff bugs, P0-9, P0-10, P0-11 payload/formatting defects, P0-12 unsigned build) stands on Tier A direct execution evidence alone.
