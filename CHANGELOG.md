# Changelog

All notable changes to NexusAgent are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Release notes for `latest.json` and
the GitHub Release body are extracted from the matching section below.

## [0.26.0] - 2027-01-02

### Added

- **CI checks on a pull request.** The GitHub panel's new *Details* view lists the check runs on the pull request's head commit, with a run that has not finished reporting its status instead of an invented conclusion.
- **Inline review comments.** The same view lists the pull request's review comments with their file, line and author, and a comment can be anchored to a file and line (posted as a diff comment) or left as a conversation comment when no anchor is given. Lines that are no longer part of the diff fall back to their original line so the anchor survives.
- **Conversation comments.** Comments on a pull request's conversation timeline are listed separately from inline diff comments, so a comment posted without an anchor is visible where it was posted.
- **Issues.** A new *Issues* view lists the repository's open issues (pull requests are filtered out of the issues endpoint), with labels and comment counts, and can open an issue or comment on one.

### Fixed

- **An image attached through the native file picker keeps its real type.** `read_external_file` returned `mime_type` while the renderer types the payload as `mimeType`, so every JPEG, WebP or GIF chosen in the OS dialog fell back to `image/png` and the "PNG, JPEG, WebP, GIF only" guard was bypassed. The payload is now camelCase, with a contract test pinning the key.

### Verified

- **The surfaces the audit listed as never tested now have coverage**: the export save dialog (`write_export_file` refusals and atomic write, plus the palette-to-dialog flow), the native folder picker and its switch guards, checkpoint restore and preview from the checkpoints modal, multi-file undo/redo with created, deleted, binary and externally edited files, and attachments through the native picker, paste and drag-and-drop.
- **The redirect test no longer flakes.** The loopback server answers every connection until the test signals completion, puts accepted sockets back into blocking mode (Windows inherits the listener's non-blocking flag, which produced empty responses), asserts that it answered, and the client retries a lost connection — with the served connection count asserted so the retry cannot mask a regression.

## [0.25.1] - 2027-01-02

### Fixed

- **A remote URL with embedded credentials is never returned to the UI.** `github_repo` strips any `user:password@` userinfo before the URL crosses the IPC boundary, so a remote such as `https://user:ghp_…@github.com/owner/repo.git` can no longer reach the renderer verbatim.
- **Background mode can no longer fail silently.** If the tray icon cannot be created (no tray host, unsupported environment) the mode stays off and the app says why, instead of pretending it is on while closing the window still quits.
- **The tray icon always has an image.** A build without a bundled window icon now falls back to the icon shipped in the repository — a tray entry without an icon is not usable.

### Verified

- Live desktop run of the production-mode build on Xvfb: background mode registers its tray item on the session bus, closing the window hides it while the process keeps running, and activating the tray item restores the window.

## [0.25.0] - 2027-01-02

### Added

- **Background mode** (Settings → Automation → *Keep running in the background*): closing the window hides it and leaves a tray icon (*Show NexusAgent* / *Quit NexusAgent*), so scheduled tasks keep firing while the window is closed. Off by default, and the tray icon only exists while the mode is on — an opted-out user never gets a permanent tray entry.

### Changed

- **The title bar no longer duplicates the composer.** The provider · model readout was removed (the composer's model pill owns it), and the native window title stays `NexusAgent` instead of mirroring the thread name into a second bar.
- **The composer hint line fades out** (`@ file or subagent · / for commands`) once a thread has five sends, so the footer stays quiet for real work.
- **The model switcher no longer lists providers you cannot use.** API providers without a key are hidden unless they are the active group or you are searching, and an *Add a provider…* row opens Settings → new connection.
- **Multi-file undo now shows what it will revert.** The confirmation dialog lists the affected files (up to 12, plus a count for the rest) instead of only a number.
- **The panel resize handle is discoverable**: a 4 px grip is drawn on the 1 px divider (the element width is unchanged, so no layout shifts).
- **"Copy details" on an error card says what it copies** (the full provider error message) in its tooltip and accessible name.

### Verified

- **Light-mode parity for the diff viewer and the terminal** — previously unverified — is now covered by a visual test that opens both in the light theme and fails on any visible text below a 3:1 contrast ratio.
- **Secret-file guards** (`.env*`, `.npmrc`, private keys, credential files) remain enforced by the Rust workspace-command guard and its tests.

### Notes

- `app.security.freezePrototype` stays **disabled**: an existing guard test pins it off because Monaco's startup needs a mutable `Object.prototype`, so the audit's optional hardening cannot be enabled without breaking the editor.

## [0.24.0] - 2027-01-02

### Added

- **GitHub control (the audit's P0 gap).** Settings → GitHub stores one personal access token in the OS keychain, and the right panel's new **GitHub** tab can fetch, push the current branch (setting its upstream on first push), list open pull requests, open a pull request (title, description, base branch, draft), approve one, and merge it with squash, merge or rebase.
- The token is verified against `GET /user` before it is saved, so an invalid token can never be stored and later used for a push. It is never returned to the UI and never written to settings, logs or the repository.
- `git` receives the token through environment-injected config (`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0` with an `http.https://github.com/.extraheader` value), never on the command line and never written into `.git/config`. Only `github.com` remotes are authenticated; any other host is refused for push instead of silently sending credentials elsewhere.
- Every GitHub error string is scrubbed of the live token, its base64 forms and any token-shaped substring before it reaches the UI.

### Tests

- Rust unit tests for remote-URL parsing (HTTPS, SSH, scp-style, port form, and rejection of traversal / extra path segments / non-host authorities), the `x-access-token` basic-auth encoding, and secret scrubbing.
- New `github` frontend suite covering the repo slug and pull-request labels plus the browser-preview fallbacks; 643 unit tests across 96 files.

## [0.23.0] - 2027-01-02

### Fixed

- **Quota / spend-limit errors are no longer reported as "access denied".** An exhausted provider budget (for example an OpenRouter key whose limit is `$0.00`) is now described as a spend/credit/quota problem and includes the provider's own `remedy_hint` and `manage_url`; a plain 403 keeps the provider message instead of discarding it.
- **"Test connection" no longer reports success for a key that cannot spend.** The OpenRouter probe reads `GET /key` and fails when the key has a limit with nothing remaining, so verification matches what a send will actually do.
- **Adding a verified API connection loads its model catalog automatically** instead of leaving "0 models available" until "Fetch Models" is pressed, and the verified line reports the real check latency and model count instead of `0 ms` / `0 models`.
- **Local AI app detection failures are surfaced.** A failed detection keeps the last known statuses, shows an error toast and a banner in the Local AI apps panel, and is reported in Diagnostics; Diagnostics also stops printing never-probed placeholder rows as "not installed".
- **The approval dialog now takes focus and honours Escape.** Focus moves into the dialog (re-asserted across frames), Escape is handled at the document level so "Deny (Esc)" works immediately, the re-arm window is announced with `aria-busy`, and the duplicate header Deny control was removed.
- **Global shortcuts no longer act behind an open dialog.** `Ctrl/Cmd` shortcuts are ignored while Settings, Help, Checkpoints, the command palette, an approval or a confirm dialog is open, so a new thread or a toggled panel can no longer change invisible state.
- **The Stop control has an accessible name** (`aria-label`), and the model-filter checkbox meets the 24 px target-size minimum.
- **The worktree branch field starts empty.** The previous `nexus/task` default concatenated with typed text (creating branches such as `nexus/taskqa/worktree-test`) and created that literal branch when submitted untouched.
- **OpenRouter attribution no longer creates a public app listing.** Requests send `X-OpenRouter-App-Visibility: hidden` so a user's first request cannot register a public entry on OpenRouter rankings.
- **Scroll pinning no longer fights the reader.** Programmatic scrolling is suppressed for 150 ms after real user input, wheel/touch scrolling releases the pin, and re-pinning while content grows no longer animates (smooth scrolling during streaming caused visible jitter).

### Changed

- **The built-in terminal is resizable.** A drag handle (also operable with Arrow Up/Down) replaces the fixed 28 % height, and the height is remembered between sessions.
- **The right panel no longer shows an always-on Git status dot** — a dot that is always present carries no information.

### Tests

- New `auditFixes` suite covering the provider error mapping, the OpenRouter attribution header and the exhausted-key verification; 637 unit tests across 95 files.

## [0.22.4] - 2027-01-01

### Fixed

- **Workspace tree scans can no longer spin forever.** `refreshWorkspaceTree` bounds the `scan_workspace` call at 15 s: on timeout `isLoadingTree` is cleared and a toast explains that the scan took too long and that Refresh can be retried — previously a hung scan left the file-tree spinner running with no feedback.
- **"New thread in a Git worktree" can no longer stay on "creating".** `createThreadInWorktree` bounds `git_worktree_add` at 60 s with a clear error toast (check for a git lock or another process), instead of leaving the dialog waiting indefinitely if the command never returns. Combined with the bounded workspace scan, the whole worktree flow now always ends in either a new thread or an explained error.

### Tests

- New `timeouts` suite (the `withTimeout` helper; a never-resolving workspace scan clears `isLoadingTree` and raises an error toast); 628 unit tests across 94 files, 67 Playwright tests.

## [0.22.3] - 2027-01-01

### Fixed

- **Sending can no longer fail silently (the "I press Enter and nothing happens" report).** Two causes are covered:
  - **Blocked send now explains itself.** When the composer refuses to send — no model chosen, a connection without its key, a CLI that is not installed or signed in, or Antigravity without a reasoning effort — Enter and the Send button now show a toast naming the reason and open the model picker, the right Settings tab, or focus the effort picker, keeping the typed text. The Send button stays clickable when there is text (styled as idle until the model is usable) so a mouse click explains too. Previously `handleSubmit` returned without any message and a background CLI re-check could leave the button disabled with no hint.
  - **Turn-start failures are surfaced and recoverable.** `startThreadRun` is now wrapped so any exception in the pre-flight phase (workspace scan, skill/agent reload, provider checks, CLI detection — everything before the run registers) becomes a retryable error bubble in the thread, an error toast, and a released thread state instead of an unhandled rejection that only cleared the draft. Pre-flight awaits are bounded (workspace tree 8 s, skill/agent refresh 5 s, CLI detection 25 s) so a hung IPC/scan can no longer block a turn from starting.
  - `handleSubmit` also catches a rejected `sendMessage` and toasts it rather than dropping it.
- **HTTP stalls are named and bounded earlier.** The Rust HTTP client now bounds the whole request-head phase (90 s, covering DNS/connect/TLS/first byte — `connect_timeout` alone did not) and reports "No response from <host> within 90 s — the request did not complete. Check your internet connection, VPN/proxy or firewall settings, then try again."; the webview's 120 s head timeout message now names the host and gives the same guidance. A stalled API test or turn therefore says which host failed and why instead of a bare "idle timeout".

### Tests

- New `sendRecovery` unit suite (a failure in the pre-flight phase yields a visible, retryable error and the next send works; a hung pre-flight step is bounded and the turn still starts), new `send-feedback` Playwright suite (first-run picker, missing API key opens Settings, Antigravity effort focus), 626 unit tests across 93 files and 67 Playwright tests.

## [0.22.2] - 2027-01-01

### Changed

- **Official marks for Cursor CLI and Grok Build CLI.** Both CLIs now use real vendor artwork like every other provider instead of the temporary geometric stand-ins: Cursor's logomark from Simple Icons (CC0) and the xAI mark used for Grok Build from the Iconify `logos` collection (CC0, sourced from xAI brand assets). Both render through the same `ProviderIcon` path as the other CLIs (inline SVG, `currentColor`, theme-aware); the xAI glyph keeps its 512 × 196 aspect ratio. `THIRD_PARTY_NOTICES.md`, the README icon note and `providerIcons` tests were updated accordingly.
- **Same mock detection shape for the two CLIs** in the visual-test bridge (`tests/visual/mockTauri.ts`): Cursor CLI and Grok Build CLI are generated by the same not-installed list as Copilot, CodeBuddy, Cline, Kilo Code, Pi and Hermes Agent.

### Tests

- 624 unit tests across 92 files (`providerIcons` asserts the official Cursor and xAI paths and view boxes); 64 Playwright tests.

## [0.22.1] - 2027-01-01

### Fixed

- **Cursor CLI tool calls in the generic `function` shape.** `tool_call.function = { name, arguments }` (used for tools without a dedicated payload key) is now read from the function object itself and its JSON-encoded `arguments` string is parsed, so those calls get the real tool name, activity kind and detail instead of "Function tool".
- **Grok Build `tool_call_update` keeps the row's detail.** A completed call's structured output (for example `{ lines: 42 }`) no longer replaces the path or command shown while it was running; only readable text (`text`, `content`, `output`, `error`, `message`) updates the row.

### Tests

- `cursorGrokCli` covers the function-style tool call and the detail-preserving Grok update (623 unit tests across 92 files); 64 Playwright tests.

## [0.22.0] - 2027-01-01

### Added

- **Cursor CLI (`cursor-agent`, alias `agent`) as a local AI app.** Settings → Local AI apps, the sidebar CLI panel, the model switcher, onboarding, Diagnostics and the installer card now treat Cursor exactly like the other CLIs: detection (`cursor-agent` or the legacy `agent` name, plus a custom binary path), version probe, `cursor-agent login` / `cursor-agent logout` (with credential-file and macOS Keychain fallback), sign-in state from `cursor-agent status --format json` (falling back to `~/.cursor/auth.json` and `CURSOR_API_KEY`), and the account model catalog from `cursor-agent models`. Conversations run headless with `cursor-agent -p --output-format stream-json --stream-partial-output --trust -- "<prompt>"` and a new stream-json parser (`src/providers/cursorCli.ts`) that follows Cursor's documented partial-output rules (only timestamped assistant events without `model_call_id` are new text; the duplicate flushes and the final `result.result` are skipped, with `result.result` used when nothing was streamed), reports `tool_call` started/completed pairs as activity rows and surfaces `result` errors. Permission modes map to `--mode plan`, `--mode ask` (read-only Q&A), the default agent mode (auto-edit; headless shell prompts denied) and `--force` (Full auto); `--resume <id>` is inserted before the `--` prompt marker. Install: `curl https://cursor.com/install -fsS | bash` (manual card, never executed by NexusAgent).
- **Grok Build CLI (`grok`) as a local AI app.** Full parity with the other CLIs: detection (`grok`), `grok login` / file-based sign-out (`~/.grok/auth.json`, or `GROK_HOME`), sign-in state from `~/.grok/auth.json` or `XAI_API_KEY` / `GROK_API_KEY`, model catalog from `grok models` (`* <id> (default)` / `- <id>`), and reasoning-effort discovery from `--reasoning-effort` / `--effort`. Headless runs use `grok --output-format streaming-json --no-auto-update --single="<prompt>"` (the prompt is attached with `=` so a leading `-` is never parsed as a flag; `--output-format json` is the fallback), parsed by `src/providers/grokCli.ts`: `thought` → thinking, `text` → streaming text, `tool_call` / `tool_call_update` → activity rows, per-response `usage` lines accumulated across the turn (so multi-model turns are not undercounted), `end` → session id/stop reason, `error` → error. Permission modes map to `--permission-mode plan`, the headless default ask mode, `--allow Edit --allow Write` (auto-edit) and `--always-approve` (Full auto); sessions resume with `--resume <id>`. Install: `curl -fsSL https://x.ai/cli/unified/install.sh | bash` (manual card).
- **Everything that comes with a CLI for free:** both appear in the permission labels/descriptions/summaries (`src/lib/permissions.ts`), Settings metadata (`cliMeta.ts`), install info (`cliStatus.ts`), the setup-preview invocations (`preview_cli_invocations`), the MCP note, provider icons (`ProviderIcon.tsx` with distinct monochrome marks and `THIRD_PARTY_NOTICES.md` provenance), the fallback CLI order outside Tauri, the Help guide and the README. Rust `cli_runner.rs` gained `cursor` / `grok` provider specs, auth probes, model-list parsers, argument builders (including custom-args handling and `--resume`), permission flags, install specs, credential clearing and MCP note text.

### Future-proofing

- Both integrations are driven by what the installed binary reports instead of a fixed snapshot of today's release: the model and reasoning-effort flags are read from each CLI's own `--help` (`--reasoning-effort` or `--effort` for Grok Build, `--model`/`-m` for either), model catalogs come from `cursor-agent models` / `grok models` with tolerant parsers (extra columns, unicode bullets, plain ids after the header, or a future JSON catalogue for Cursor), and unknown JSON event types or new fields in the streams are ignored so newer CLI versions keep working. Multi-step flag fallbacks drop one flag at a time (`--stream-partial-output`, `--trust`, `streaming-json` → `json`, `--no-auto-update`) and resume falls back to a fresh session when a stored session id is rejected, so a renamed or removed flag degrades instead of failing. Anything a future CLI version changes can also be overridden in Settings → Local AI apps (program path, launch flags, model/effort flag names, timeout, context window), and custom model IDs can be typed when a catalog cannot be read.

### Docs & screenshots

- README now documents Cursor CLI and Grok Build CLI wherever the other local AI apps are listed (intro, model switcher, sign-out fallbacks, install scripts, integration details, Limits) and embeds refreshed screenshots that show them: a new **Local AI apps** capture of the Cursor CLI and Grok Build CLI install cards, an updated **model switcher** capture listing both among connected CLIs, an updated **Diagnostics** report naming them, and a rebuilt **overview** montage that includes the new model switcher. `tests/visual/readme-capture.spec.ts` checks they are rendered in Settings and the switcher on every visual run and can regenerate those three screenshots with `UPDATE_README_SCREENSHOTS=1`. `THIRD_PARTY_NOTICES.md` records the provenance of the two geometric stand-in marks.

### Tests

- New `cursorGrokCli` suite (Cursor partial/non-partial streaming, duplicate-flush skipping, result fallback, tool-call activities, errors; Grok streaming-json text/thought/tool/usage accumulation/end, single-object json, error events; registry/labels/install info/fallback invocations for both CLIs) and `providerIcons` expectations updated.
- Rust `cli_runner` tests extended: provider specs, login/logout/install tables, permission-flag coverage for every provider and mode, exact cursor/grok argv variants (including leading-dash prompts), resume placement and the two model-list parsers; `rustfmt --check` clean.

## [0.21.23] - 2027-01-01

### Fixed

- **Provider-id validation ignores inherited object names.** The remote model-change check and the hydrate-time thread repair now use own-property lookups (`Object.hasOwn`), so prototype names such as `toString` or `constructor` can never be accepted as a provider (a follow-up hole in the BUG-02/BUG-06 fix shipped in 0.21.22).
- **MCP Streamable HTTP and legacy SSE servers are no longer filtered out of runs.** The run pipeline required a non-empty `command`, which every remote-transport server lacks (they only have a `url`); enabled `http`/`sse` servers with a URL are now included alongside stdio servers.
- **Stream watchdog lifecycle.** The per-run inactivity timer is created inside the run's `try` block, so no timer can outlive an early setup failure.
- **Session grants are cleared only after a new thread is confirmed** (a cancelled "discard edits?" confirmation no longer revokes them for nothing).

### Tests

- **613 unit tests** across 91 files (remote-action dispatch rejects `toString`/`constructor` as provider ids; MCP runnability helper tests); 61 Playwright tests pass locally.

## [0.21.22] - 2027-01-01

### Fixed — P0

- **`/goal` now actually runs the loop (BUG-01).** The checkpoint hook had been wired into `compactThread`'s `finally` instead of the turn pipeline, so a goal never auto-continued and `GOAL_COMPLETE` / `GOAL_BLOCKED` were ignored. `startThreadRun`'s `finally` now calls the shared `continueGoalAfterRun`, which finishes the goal on a marker, pauses it after a stop/error, or starts the next numbered checkpoint (queued user follow-ups still run first). Covered by `src/__tests__/goalLoop.test.ts`, which drives real turns through a stubbed provider.
- **A malformed LAN-remote `set_model` can no longer corrupt a thread (BUG-02/BUG-06).** `dispatchRemoteAction` now checks the provider id against the registry/CLI list/configured OpenAI-compatible connections and requires a real model for API providers (an empty model stays valid only for local CLI providers, where it means "default"); anything else is refused with a toast that is also relayed to the phone. Hydrate resets a persisted thread whose provider no longer resolves instead of leaving every later turn throwing "Unknown provider".

### Fixed — P1

- **Phone mirror no longer ships file contents (BUG-03).** `trimMessageForRemote` blanks `detectedFiles[].originalContent/currentContent` (and the base64 variants) and keeps only path/status; the phone's diff card shows the file list, while the diff itself stays on the desktop.
- **Phone message actions can no longer run against the phone's local copy (BUG-04).** In remote-client mode Retry and Delete are forwarded as `retry_message` / `delete_message` (Rust validates and canonicalises them; the desktop applies them only to the thread and message that still exist), and edit-and-resend, fork, undo, redo and accept/reject file edits answer with "…is only available in the desktop app" instead of writing the phone's `localStorage` or calling a provider.
- **The approval dialog resolves by request id and is immune to double-clicks (BUG-05).** `resolveApproval` now answers the prompt actually on screen through `resolveApprovalById`; `ApprovalModal` arms a newly-shown prompt after a 450 ms window (`APPROVAL_REARM_MS`), so the trailing click of a double-click (or Esc) can never approve the next unseen request. The desktop double-click re-verification is covered by the existing approval-binding tests plus a new id-less `resolveApproval` case.
- **Missing-workspace tool errors explain themselves (BUG-07/UX-05).** When a thread has no workspace folder, a workspace tool call now answers "needs an open workspace folder, and this thread has none" instead of blaming the permission mode. The 4-tool vs 13-tool advertisement is unchanged by design (no folder, no file tools).
- **Remote prompts are bound to the phone's thread (BUG-08).** `send_message` carries `threadId`; the desktop runs it in that thread via `sendMessageToThread` (no active-thread switch, no attachment consumption, queued if that thread is already running) and ignores it with feedback if the thread is gone. Legacy senders without `threadId` keep the old behaviour.
- **The Linux write sandbox has no network either (BUG-10).** `build_bwrap_shell_command` now passes `--unshare-net` in read-write mode as well, so `run_command` cannot reach the LAN or internet in either sandbox mode; the tool description, README and app guide say so.
- **CLI approval prompts can no longer block the queue (BUG-22).** A prompt the Rust bridge abandons after its 10-minute wait is dropped from the approval queue (610 s JS timer) instead of sitting at the head forever; the run returns to `running` and the user is told the prompt expired.
- **Background-subagent approvals survive the parent turn (BUG-23).** Approvals raised by `run_in_background` subagents (including nested ones) are flagged `detached` and are no longer force-denied by `denyApprovalsForThread` when the parent turn ends.
- **A failed custom-agent scan can no longer swallow a turn (BUG-25).** `refreshCustomAgents` catches scan/list errors and records them in `customAgentErrors` instead of rejecting before the run's `try`.
- **Python-based MCP servers work in the AppImage (NEW-01).** `spawn_stdio_session` strips `PYTHONHOME`, `PYTHONPATH` and `PYTHONDONTWRITEBYTECODE` from the child environment (a server can still set them through its own `env`). An MCP server that fails to connect is now also announced with an error toast naming the server, not only in the collapsed thinking text.
- **A stalled provider stream can no longer wedge a thread (NEW-02).** The head-of-response wait in `scopedTauriFetch` now has the same idle timeout as the body stream (a provider that accepts the connection and never sends headers used to hang the turn forever with the run still registered). Additionally the streaming run gets an inactivity watchdog: after 3 minutes without any chunk — while no tool call or approval is pending — it aborts the turn with a clear "stopped responding" error, so the run finalises and queued messages drain.
- **Session approvals are per thread and revocable (NEW-03).** `sessionGrants` is cleared when a thread is created or switched (and on permission-mode/workspace changes as before), and Settings → Agent & Behavior has a "Revoke session approvals" control.

### Fixed — P2/P3

- **Stale remote actions get phone feedback (BUG-09).** A rejected remote action (stale approval id, wrong thread, unsupported model change, gone message) now also stores a one-shot `remoteNotice` in the next snapshot, which the phone shows as a toast. `postRemoteAction` surfaces the server's error text.
- **Scheduled tasks no longer hijack your chat (BUG-11/19/20/21/UX-06).** Each run creates its own background thread (`startScheduledRun`) instead of reusing the empty active thread and calling `createThread`; staged attachments and the inspector are untouched, "Run now" keeps the next scheduled time, and the "no model connected" check uses the new thread's default target.
- **Remote control offers every non-link-local LAN address (BUG-12).** `local_ipv4s()` probes several destinations, skips loopback/link-local addresses (no more `169.254.x.x` links) and `build_urls` lists each candidate plus loopback.
- **Large assets are no longer truncated on slow links (BUG-13).** The response write budget scales with the body size (3 s base + 1 s per 64 KB) so the ~2.9 MB Monaco chunk arrives intact.
- **Snapshot push failures are visible (BUG-14) and snapshot trimming always converges (BUG-15).** A failed `remote_access_set_state` retries on the next change and shows one error toast; the mirror trimming loop now falls back to other threads (and finally to previews) when the active thread is missing or down to one message.
- **Goal edge cases (BUG-16/17/18/24).** Marker parsing ignores prose mentions and fenced code blocks and accepts only a whole-line marker or a short label ("Status: GOAL_COMPLETE"); `/goal resume` keeps the checkpoint counter; the goal is stored only after the provider guards pass; a failed or aborted compaction no longer starts a goal continuation.
- **Persisted state hardening (BUG-26/27/28/29, NEW-06, NEW-08).** `Thread.goal` is validated on hydrate (corrupt goals are dropped), the embedded-media budget is now one allowance for all threads (previously per thread), `forkThreadFromMessage` keeps the goal, `scheduled_tasks_v1` is part of the migration bundle and the pre-migration backup, the backup is awaited before the schema version is stamped, and a single saved message is capped at 256,000 characters so an 8 MB reply cannot dominate the store file.
- **Remote-control hardening (BUG-30, partial).** `constant_time_eq` no longer returns early on a length mismatch, the request-head cap is enforced exactly (never reads past 16 KB), the Host header is validated before it is used as the origin allow-list, mutex poisoning no longer skips a stop or a status read, and stopping clears the in-memory snapshot.
- **Corrupt PDFs attached from the workspace tree are refused with a clear error (NEW-04)** (the paperclip path already did this); a valid PDF attached from the tree now contributes extracted text instead of raw bytes.
- **Malformed provider streams report a format error instead of "empty reply" (NEW-05).**
- **Accessibility and layout:** the Diagnostics report is keyboard-focusable (`tabIndex`, `role="region"`), model-menu controls are at least 24 px, diff-action buttons are at least 24 px tall, the thread title keeps its width on phones (the folder chip collapses to its icon at ≤600 px), per-message/per-code-block live regions were replaced by one shared `LiveAnnouncer`, two text blocks around a tool round are separated by a blank line (UI-05), the phone strips `?token=` from the address bar after load (UI-06), and the sidebar/onboarding "connected" counts share one definition (`isCliStatusConnected`) (UX-08/UI-10).
- **Zoom (NEW-09):** Ctrl/Cmd + `+`, `-` and `0` scale the whole UI (80 %–150 %, persisted locally) and are listed in the Help shortcuts.
- **Docs:** README, Help and the changelog describe the actual behaviour for goals, scheduled tasks, the sandbox (no network) and what the phone mirror strips.

### Tests

- **611 unit tests** across 91 files: new `goalLoop` suite (GOAL_COMPLETE done, automatic continuation then done, GOAL_BLOCKED), new `auditHardening` suite (single media budget, message size cap, goal validation, "Run now" keeps the schedule), `remoteMirror` (detected-file contents, missing-active-thread trimming), `remoteActionDispatch` (bad provider/empty model, thread-binding, retry/delete), `goals` (prose and fenced markers), `approvalBinding` (id-less resolve), `onboarding` (connected count).
- Rust unit tests updated for the multi-address URLs; `rustfmt --check` clean on the changed files.

## [0.21.21] - 2026-12-31

### Added

- **`/goal` — durable long-running objectives (Codex-style `/goal`).** `/goal <objective>` attaches a goal to the current thread and starts the agent on a goal contract: define a verifiable stopping condition, research before acting, work in verified checkpoints, never claim something is verified without running the check, and end replies with `GOAL_COMPLETE` (done) or `GOAL_BLOCKED: <reason>`. After each reply that does not stop the goal, `src/store/storeRuntime.ts` automatically starts the next checkpoint via `evaluateGoalAfterRun` (`src/lib/goals.ts`) with a numbered continuation prompt, up to a 25-checkpoint safety cap. `/goal` shows the objective, status, checkpoint count and note; `/goal pause`, `/goal resume` (resets the checkpoint counter and continues) and `/goal clear` control it. Goals persist on the thread (`Thread.goal`), survive reloads and are included in the LAN mirror snapshot. The composer shows a `Goal · active · checkpoint n/25` strip above the input, the `/` menu and `/help` list `/goal`, and the loop pauses automatically if the run was stopped or errored. Goal checkpoint messages appear as local “Goal checkpoint n/25” notes so the loop is visible in the transcript.
- **Phone changes to permissions, model, effort and Agent/Chat mode now reach the desktop.** In remote-client mode `setThreadPermissionMode`, `setThreadModel`, `setThreadEffort` and the `promptMode` part of `updateSettings` are forwarded as `set_permission`, `set_model`, `set_effort` and `set_prompt_mode` actions instead of silently mutating the phone's local copy (which the next snapshot discarded). `useRemoteAccessBridge` validates every value and applies thread-scoped changes only when the phone's thread id matches the desktop's active thread (otherwise it tells the user to repeat the change), so a stale phone tap can never change the wrong thread. Matching Codex/Claude remote control, model and effort picks made on the phone now drive the session on the computer; Settings stay desktop-only (like Antigravity remote, where panel settings cannot be toggled remotely).
- **Approvals are bound to a specific request id.** Every approval prompt now gets a unique `id` when it is queued (`requestApproval` in the Direct API pipeline and `receiveCliApproval` for CLI prompts). The phone sends `approvalId` with Allow/Deny/Always; the desktop only resolves when `resolveApprovalById(approvalId, choice)` matches the prompt at the head of the approval queue, and rejects unknown, already-answered or not-yet-shown ids with “Ignored a remote approval that no longer matches the pending request.” Rust validation requires a non-empty `approvalId` and canonicalises the action.
- **Phone Settings are read-only.** Opening Settings on the mirrored phone UI now shows `RemoteSettingsNotice` (“Settings are managed on the desktop”) instead of the editable Settings dialog: no tabs, no connection forms, no API-key fields, no Automation toggles — API keys are never accepted or shown from remote control, matching Antigravity's rule that settings cannot be toggled from the remote interface. The composer's model menu also replaces the “Add a custom model ID” editor with “Custom models and API keys are managed on the desktop app.” on the phone.
- **Remote-link warning now names approvals.** Settings → Automation warns that anyone with the link can send prompts, change the model or permissions, and approve tool actions (Allow/Deny) while remote control is running. This follows the reviewed standards: Codex mobile (approve requested commands/actions and send instructions), Claude Code Remote Control (phone model/effort changes apply to the session on the machine, forwarded permission prompts), and Antigravity Remote Control (live bidirectional sync, cross-device approvals, settings not editable remotely).

### Tests

- **597 unit tests** across 89 files: new `goals` suite (start/continuation prompts, marker parsing incl. markdown formatting, pause/stop/error/blocked/done/checkpoint-cap decisions, goal store actions); `remoteActionDispatch` extended for `set_permission`, `set_model`, `set_effort`, `set_prompt_mode`, active-thread mismatch refusal and approval-id binding/stale rejection; new `approvalBinding` suite proving `resolveApprovalById` only answers the head prompt and rejects unknown/replayed/queued-later ids; `remoteMirror` unchanged count.
- **61 Playwright tests**: mirrored UI now asserts phone permission change posts `set_permission` and syncs back to Plan, Agent→Chat→Agent toggles post `set_prompt_mode` and follow the desktop, the model menu is read-only for custom models/API keys, an approval prompt sends `{approvalId, choice}` and closes once the desktop clears it, `/goal …` typed on the phone renders the mirrored goal strip, and a phone-viewport test proves Settings is read-only (no inputs, no tabs, no password fields, no Add Connection). Slash-menu test now expects ten built-ins including `/goal`; Automation test asserts the new approval warning copy.
- Rust unit tests extended (new action validation for permission/model/effort/prompt-mode and approval ids, id-less/stale approval rejection); `rustfmt --check` clean.

## [0.21.20] - 2026-12-31

### Fixed

- **The mirrored phone UI now behaves like a phone app.** `index.html` opts into `viewport-fit=cover`; `src/index.css` uses the dynamic viewport (`100dvh`, with the old `100%` fallback) so the composer stays above mobile URL bars and the on-screen keyboard, pads the title bar and composer with `env(safe-area-inset-top/bottom)` for notches and home bars (`#nexus-titlebar`, new `#nexus-composer` hook on the composer wrapper), and forces form fields to 16 px at ≤768 px so iOS Safari does not zoom the page when the composer or a dialog input gets focus.
- **No more silently dropped attachments from remote control.** In remote-client mode the composer's send action checks the phone's staged files/images/documents first: if anything is attached it shows “Attachments can only be sent from the desktop app — remove them to send from remote control.” and does not call the desktop, instead of sending the text without the files.
- **Stale views are now obvious when the LAN link drops.** A persistent warning banner (`RemoteConnectionBanner`, `data-testid="remote-disconnected-banner"`, driven by the new `useRemoteLinkState` store) appears under the title bar whenever polling `/api/remote/state` fails after a successful connection, keeps the last mirrored conversation readable, and clears itself (plus the reconnect toast) as soon as the desktop answers again.

### Tests

- **581 unit tests** across 87 files; **60 Playwright tests** (two new phone-viewport cases for the mirror: 390×844 layout has no horizontal overflow, the composer and Send button stay inside the viewport at ≥24 px, composer text is 16 px, the sidebar starts collapsed as an overlay and selecting a thread forwards `select_thread` and follows the desktop to the other thread; and the offline banner appears, keeps the conversation readable, and clears on reconnect). Local run: `tsc -b`, `biome check src tests`, `vitest run`, `npm run build` + `verify-frontend-build`, `playwright test` all pass.

## [0.21.19] - 2026-12-31

### Changed

- **Remote control now shows the real NexusAgent UI on the phone, mirrored from the desktop.** Opening the QR/link no longer lands on a stripped-down text console: the LAN HTTPS server now serves the same embedded frontend shell the desktop runs (via Tauri's asset resolver), injecting a `<meta name="nexus-remote">` marker into `index.html` and exchanging the one-time `?token=` link for an HttpOnly, Secure, SameSite=Strict session cookie so the shell's scripts, fonts and API calls authenticate automatically. The old `PAGE_HTML` console is gone; the strict CSP was adapted for the real app (same-origin scripts, inline styles, blob workers, data images) and a helper test covers the marker injection. Legacy `/api/state`, `/api/send` and `/api/stop` remain for compatibility.
- **Live mirror snapshot.** `src/lib/remoteMirror.ts` packs desktop state into a secret-free, size-bounded JSON snapshot (`buildMirrorSnapshot`): active thread with its recent messages (80 max, 12k chars each, images/attachments/tool transcripts/diff originals stripped), other threads as previews, sanitized settings with API keys removed (connected providers get a non-secret placeholder so the phone UI shows them as ready, MCP env secrets removed), CLI statuses, running thread ids/run states and any pending approval. The snapshot is capped at 400k characters so it always fits Rust's 2 MB UTF-8 limit (older active messages are dropped first). `useRemoteAccessBridge` now throttles pushes to ~4 Hz during streaming instead of debouncing until the stream pauses.
- **The phone runs the actual app.** With the marker present, `useRemoteClient` skips local storage hydration, boots the real React UI in remote-client mode, polls `/api/remote/state` every 700 ms (applying only changed snapshots, merging partial settings with defaults), and forwards user actions to `/api/remote/action`: `send_message`, `stop`, `new_thread`, `select_thread`, `rename_thread`, `delete_thread` and `approval`. The Rust server validates every action into canonical JSON (allowed types, trimmed/capped fields, same-origin POST required) and emits `remote-access-action`; `dispatchRemoteAction` on the desktop runs it against the live store (with a toast for remote prompts). Disconnect/reconnect surfaces as a toast. Desktop-only surfaces (terminal, inspector, settings) remain desktop-only as before, and the Automation settings copy now explains the mirrored UI.

### Tests

- **581 unit tests** across 87 files (new `remoteMirror` suite covering snapshot packing, key/secret stripping, attachment/diff trimming, budget trimming and malformed snapshots; new `remoteActionDispatch` suite covering every forwarded action and rejection of malformed/unsupported payloads); **58 Playwright tests** (new `remote-mirror` flow: real UI renders desktop threads/messages on the mirrored page, composer sends `send_message`, the reply arrives via the next snapshot poll, Stop forwards `stop`, New Thread forwards `new_thread`); Rust tests extended for marker injection, asset-path traversal rejection, cookie auth, static asset serving, `/api/remote/state` and `/api/remote/action` validation/cross-origin rejection; `rustfmt --check` clean.

## [0.21.18] - 2026-12-31

### Security

- **Remote control is now encrypted with HTTPS (TLS).** `src-tauri/src/remote_tls.rs` generates a fresh ephemeral in-memory ECDSA P-256 self-signed X.509 certificate per session using `ring` (zero new crates, no private key saved to disk, works identically on Windows, macOS, and Linux). `src-tauri/src/remote_access.rs` serves exclusively over `rustls` TLS (`https://` URLs only; plain HTTP is rejected). Settings → Automation displays the SHA-256 certificate fingerprint so users can verify it before accepting the browser's one-time self-signed warning. The mobile console immediately strips `?token=` from the URL bar with `history.replaceState`, sends the session token via `X-Remote-Token`, serves a strict `Content-Security-Policy` plus `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`, and rejects cross-origin `POST` requests to `/api/send` and `/api/stop`.
- **Unauthenticated stall / DoS protection on remote control.** Replaced the single-threaded accept loop with concurrent worker threads bounded globally (`MAX_CONCURRENT_CONNS = 64`) and per source IP (`MAX_CONNS_PER_IP = 16`), added strict total `Instant` deadlines on TLS handshakes (3 s) and HTTP requests (5 s) so slowloris or idle sockets cannot hold threads indefinitely, and enforced token/origin authorization before reading request bodies. Stopping or restarting remote control now uses a per-session stop flag and joins the accept thread to release the port cleanly.

### Fixed

- **Automation button and toggle contrast.** Primary buttons (`Add scheduled task`, `Start remote control`) and enabled task toggles in `Settings → Automation` now use `--primary-bg` / `--primary-fg` (and semantic `--warning` / `--danger` tokens) instead of white text on the light monochrome `--accent` surface.
- **QR code, link, and fingerprint persist when reopening Settings.** `remote_access_status` now returns the active session's `token`, `urls`, and `certFingerprint` so closing and reopening Settings → Automation (or reloading the window) restores the QR code, HTTPS link, and fingerprint while the server is running. Stopping remote control rotates the token for the next session.
- **Scheduled task chats keep their task name.** Sending the first message in `src/store/storeRuntime.ts` now only auto-derives a thread title when the thread is still named `New Thread`, so `⏱ <task name>` (and manually renamed empty threads) are preserved instead of being overwritten by the prompt text.

### Tests

- **571 unit tests** across 85 files (new regression test confirming `sendMessage` preserves pre-renamed/scheduled task titles; `remoteAccess` updated for `https://` links); **57 Playwright tests** (Automation test now checks primary button contrast, HTTPS link, SHA-256 fingerprint, and QR/link persistence after closing and reopening Settings); **142 Rust unit tests** (new `remote_tls` certificate/date tests and an end-to-end HTTPS integration test verifying plain HTTP rejection, `rustls-webpki` certificate validation, unauthorized 401s, cross-origin 403s, CSP/token-stripping page output, and prompt responses alongside 10 idle sockets and a slowloris connection); `cargo fmt --check` and `cargo clippy --all-targets --locked -- -D warnings` clean.

## [0.21.17] - 2026-12-30

### Added

- **Scheduled tasks (Settings → Automation).** Create local prompt tasks that run every N minutes/hours or daily at a chosen time (`src/lib/scheduledTasks.ts`: `computeNextRunAt`, `describeSchedule`, `isScheduledTaskDue`, `normalizeScheduledTasks`). Tasks persist under `scheduled_tasks_v1`, appear with name, schedule, next/last run and outcome, and can be paused, resumed, run now, or deleted. `useScheduledTasks` checks every 20 s while the app is open; a due task creates/reuses a thread, renames it `⏱ <name>` and sends the prompt through the normal pipeline (`runScheduledTask`). Runs are skipped with a recorded reason when another scheduled run is active, the inspector has unsaved edits, or no model is connected — nothing runs in the background after the app closes.
- **Remote control over LAN (Settings → Automation, also in the command palette).** Start a local, token-protected HTTP server (`remote_access_start/stop/status/set_state` in `src-tauri/src/remote_access.rs`, port 1024–65535, 128-bit session token, constant-time token check, 64 KB body / 8 KB prompt caps) and connect from a phone on the same Wi-Fi by scanning the in-app QR code (`qrcode-generator`, inline SVG served as a CSP-safe data URL) or copying the LAN link. The bundled mobile page shows the active thread snapshot and can send prompts or press Stop; `useRemoteAccessBridge` forwards those events into the normal chat pipeline. Links are LAN/HTTP only, never leave the machine, and the warning explains that anyone with the link can send prompts until remote control is stopped.

### Tests

- **570 unit tests** across 85 files (new `scheduledTasks` + `remoteAccess` suites); **57 Playwright tests** (new Settings → Automation flow: add/persist/reload, pause, delete, start remote control with QR + link, stop; palette entry); 4 Rust unit tests for port/token validation, request parsing and token authorization; `rustfmt --check` clean.

## [0.21.16] - 2026-12-30

### Added

- **Export conversation to a Markdown file.** Ctrl/Cmd+K → “Export conversation to Markdown file…” opens the OS save dialog (default name `<thread-title>.md` via `suggestMarkdownFilename`), writes the same transcript as “Copy conversation as Markdown” through the new Rust command `write_export_file` (8 MB cap, rejects empty paths/directories, creates the parent folder, atomic write) and confirms with a toast. Browser preview explains it needs the desktop app.

### Changed

- **Readability pass 2:** sidebar thread/workspace metadata and the composer footer (workspace/context chips, hints, Redo/Compact) raised from 11 px to 12 px.

### Tests

- **562 unit tests** across 83 files (new `suggestMarkdownFilename` cases); **56 Playwright tests** (palette now also asserts the export command); `rustfmt --check` clean.

## [0.21.15] - 2026-12-30

### Added

- **Automatic pre-migration backup of saved data.** Before the persisted state (chats, settings, workspace, CLI usage caches) is upgraded from an older schema version, the untouched old data is snapshotted to `backup_pre_migration` in the app data store (`schemaVersion`, `createdAt`, `appVersion`, the raw settings/threads/workspace/usage/context payloads). Provider API keys are blanked from the snapshot — they live in the OS keychain, never in this store. Fresh installs with nothing saved write no backup, already-current data is not re-backed up, and the backup is taken before the `schema_version` stamp so a future format-changing migration can never lose chats.

### Tests

- **561 unit tests** across 83 files (new `persistenceMigrations` tests: backup eligibility — legacy only, not for current/newer/empty data — and snapshot shape).
- **56 Playwright tests** (new: legacy unversioned state is copied into `backup_pre_migration` before `schema_version` becomes 1, the backup carries the old chat with `schemaVersion: 0`, contains no API keys, and the chat still loads after the upgrade).

## [0.21.14] - 2026-12-30

### Changed

- **Store decomposition complete (no behaviour change).** `useAppStore.ts` 6540 → 128 lines: it is now only the Zustand wiring (`create<AppState>` composing runtime + slices + initial state).
  - `store/storeRuntime.ts` (2840 lines): the run-loop runtime moved out of the `create()` callback (`startThreadRun`, `compactThread`, `appendLocalMessage`, `clearThreadMessages`, `denyApprovalsForThread`, `cleanupThreadWorktree`), created once via `createStoreRuntime(set, get)`.
  - `store/slices/*Actions.ts`: the 99 actions split by domain — `settingsActions` (12: hydrate/theme/settings/connections/test), `uiActions` (14: settings/panels/palette/toasts/confirm/approvals), `cliActions` (11: detection/sign-in/install/usage), `workspaceActions` (30: workspace/files/attachments/editor/inspector), `threadsActions` (20: thread lifecycle, send/retry/edit/fork, stop, compact), `tasksActions` (5 background tasks), `checkpointsActions` (7 checkpoints/undo/redo). Each factory takes `(set, get)` + `rt` where needed and returns a strictly typed `Pick<AppState, …>`.
  - `store/storeMutable.ts` (18 lines): the four mutable module cells (`compact*`, `mcpToolsCache`) moved into a shared holder so runtime and slices see the same state through normal imports.
  - `storeSupport.ts` unchanged (886 lines). No API, selector, id, handler or store-shape change.

### Tests

- **559 unit tests** across 83 files; **55 Playwright tests** unchanged and green; `tsc -b` 0 errors; `biome check src tests` clean; build smoke unchanged.

## [0.21.13] - 2026-12-30

### Changed

- **Composer decomposition complete (no behaviour change).** `ComposerBar.tsx` 1208 → 467 lines: `composer/ComposerControls.tsx` (578 lines — the whole bottom controls bar: attach, permissions/subagents, effort, model trigger, compact "More" popover, send/stop) and `composer/ComposerFooter.tsx` (207 lines — workspace chip, context meter, usage panel, hints, Redo/Compact) now read the controller via `ctx`; the shell keeps notices, attachments, textarea and the footer wiring. Empty `import { } from …` leftovers from the earlier automated prune were removed across `composer/` and `settings/`.
- **Store decomposition, phase 1.** `store/storeSupport.ts` (894 lines) now holds the module-level support layer moved out of `useAppStore.ts` (~900 lines): default settings/providers, storage keys, default/retarget thread targets, thread title derivation, token-usage merge/sum, request-history building, conversation normalization, theme/focus helpers, persistence helpers and the shared runtime queues/maps (active runs, subagent controllers, approval/confirm queues, session grants). `useAppStore.ts` 7319 → 6540 lines and re-exports `deriveThreadTitle`. Behaviour unchanged; type-only imports auto-converted (`useImportType`) after the move.

### Tests

- **559 unit tests** across 83 files; **55 Playwright tests** unchanged and green; `tsc -b` and `biome check src tests` clean; build smoke unchanged.

## [0.21.12] - 2026-12-30

### Changed

- **Composer decomposition, phase 1 (no behaviour change).** `ComposerBar.tsx` 2806 → 1208 lines: the logic moved verbatim into `composer/useComposerController.ts` (1226 lines, typed `ComposerController`), the shared constants/helpers into `composer/composerHelpers.ts`, and three JSX blocks into components that read the controller via `ctx`: `composer/ComposerModelMenu.tsx` (627 lines, the portaled model picker, still `createPortal(..., document.body)` with the same guards), `composer/ComposerSlashMenu.tsx` and `composer/ComposerMentionMenu.tsx` (same listbox markup, ids, aria labels and keyboard handlers). All ids (`composer-input`, `model-switcher-btn`, `model-switcher-menu`, …), classes and handlers are unchanged.

### Tests

- **559 unit tests** across 83 files; **55 Playwright tests** — both unchanged and green; `tsc -b` / `biome check src` clean; build smoke unchanged.

## [0.21.11] - 2026-12-30

### Changed

- **Settings decomposition complete (no behaviour change).** `SettingsModal.tsx` is now a 264-line shell (header, primer, footer, tab switch); the logic lives in `settings/useSettingsController.ts` (1176 lines, the existing hooks/handlers moved verbatim, no early return inside the hook) and the five tabs are components in `src/components/settings/`: `McpSection`, `GeneralSection`, `NewConnectionSection`, `ProviderSection`, plus the earlier `LocalAppsSection` / `DiagnosticsSection` / `SettingsNav`. Each section reads the controller through a typed `ctx` prop and narrows nullable provider fields itself. `settingsHelpers.tsx` holds the update/render helpers (`UpdateUiState`, `getUpdateSummary`, `getUpdateButtonLabel`, `renderInlineCode`, `providerEditSignature`).
- `SettingsModal.tsx` 3278 → 264 lines; hook 1176 + sections 393/784/242/758 lines. Every `id`, `aria-*`, label and handler is unchanged.

### Tests

- **559 unit tests** across 83 files; **55 Playwright tests** — both unchanged and green; `tsc -b` and `biome check src` clean; build smoke check unchanged.

## [0.21.10] - 2026-12-30

### Changed

- **Settings decomposition, phase 1 (no behaviour change).** `SettingsModal.tsx` drops from ~3 920 to ~3 280 lines: the left navigation (`settings/SettingsNav.tsx`), the Local AI apps tab (`settings/LocalAppsSection.tsx`, which owns its CLI status/sign-in store wiring), the Diagnostics tab (`settings/DiagnosticsSection.tsx`) and the shared CLI metadata/Preview types (`settings/cliMeta.ts`) now live in `src/components/settings/`. All element ids (`settings-tab-*`, `settings-add-openrouter`, `diagnostics-report`, …), labels, handlers and aria attributes are unchanged; the terminology guard now checks the nav component for the stable tab ids.
- Verified behaviour-identical: the full unit and Playwright suites pass unchanged (no assertions edited except the guard's file path).

### Tests

- **559 unit tests** across 83 files; **55 Playwright tests** — both unchanged and green after the move.

## [0.21.9] - 2026-12-30

### Added

- **CLI contract fixtures and stub CLIs (zero-account end-to-end harness).** Recorded-shape stdout transcripts for Claude Code (stream-json), Codex (`exec --json` JSONL), Gemini (stream-json), OpenCode (JSONL) and Antigravity `agy` live under `tests/contract/cli/`, pinning the exact wire formats the stream parsers accept (session ids, text deltas, tool activity, usage, context window). Five fake CLI executables in `tests/stub-clis/` (`claude`, `codex`, `agy`, `opencode`, `gemini`) answer `--version`, `--help` (capabilities + model aliases) and `auth status` the way detection probes expect, then replay the matching fixture for a run (optional `STUB_STREAM_DELAY_MS` for streaming/cancel tests).
- Unit tests feed every fixture through the real stream parsers and spawn the `claude` stub as a child process, parsing its chunked stdout exactly like the app does.

### Verified live (real v0.21.8 desktop binary + real Rust CLI runner)

- With `tests/stub-clis` on `PATH`: detection reported 5/11 local AI apps (Claude Code / Codex / Antigravity connected, OpenCode installed, Gemini sign-in needed), the model picker offered `sonnet`/`opus` from the stub help, a real Claude CLI turn streamed text + tool activity + 200 in / 40 out / 110 cached tokens + 310/200k context, a missing workspace surfaced the actionable error with Retry, and stopping a slow stream mid-reply left the partial text with “Stopped before finishing” and Retry.

### Tests

- **559 unit tests** across 83 files (new `cliContract.test.ts`: 5 fixture round-trips + 2 stub-executable tests).
- **55 Playwright tests** unchanged.

## [0.21.8] - 2026-12-30

### Added

- **Copy conversation as Markdown.** Ctrl/Cmd+K → “Copy conversation as Markdown” copies the open thread (title, model, created/exported timestamps, each User/Assistant message with code fences intact, `stopped` / `interrupted` / skill / model tags and error notes) to the clipboard via a shared clipboard helper (async Clipboard API with textarea fallback). An empty thread shows a “Nothing to copy” notice, and credentials are never part of the transcript.
- **Ctrl/Cmd+N — new thread.** Standard new-chat shortcut (ignored on key repeat). Like the New Thread button it reuses an already-empty active thread instead of stacking blank ones.
- Built-in Help → Keyboard shortcuts now lists Ctrl/Cmd+N and the Markdown export path.

### Changed

- Diagnostics “Copy diagnostics” now uses the shared `copyTextToClipboard` helper (same clipboard fallback behaviour).

### Tests

- **552 unit tests** across 82 files (new `exportMarkdown.test.ts`: header/roles/code fences/error notes/empty thread).
- **55 Playwright tests** (new: Ctrl+N creates a second thread from a thread with history; the palette copies the open thread as Markdown, clipboard content verified and free of API keys).

## [0.21.7] - 2026-12-30

### Added

- **Saved-data schema version and migration runner.** Persisted state (settings, threads, workspace, CLI usage/context caches) now carries a `schema_version` label in the app data store. On launch, `migratePersistedState` runs ordered N → N+1 migrations before any persisted value is interpreted and stamps the current version; unversioned legacy data is upgraded once, and data written by a newer build is left untouched instead of being rewritten. Version 1 is the baseline (no payload shape change today) — future format changes only need a migration entry.
- **Settings → Diagnostics.** A new Diagnostics tab (also in the Ctrl+K palette) shows a copyable health report: app/runtime version, platform, workspace folder, keychain availability and backend, every API connection with key-present / last-check status (never the key itself), local AI app detection and auth state, the active model, and the last 20 session error messages. “Copy diagnostics” copies the report for bug reports; free text is passed through a secret redactor (`sk-…`, `ghp_…`, `AIza…`, `Bearer …`, `?api_key=…`).

### Tests

- **549 unit tests** across 81 files (new: schema-version normalization, migration runner including the “newer build” guard; diagnostics report builder incl. secret redaction).
- **53 Playwright tests** (new: Settings → Diagnostics renders without any API key, copies the report, and hydrate writes `schema_version = 1`).

## [0.21.6] - 2026-12-30

### Changed

- **Readability floor: no UI text below 11 px.** Every 10 px text style across the app was raised to 11 px (66 occurrences), and a source-guard unit test keeps smaller text from coming back.
- **Consistent connection wording.** The model button now reads “Not connected” (was “Not set up”), matching the composer banner and the built-in Help guide, so a missing key reads the same everywhere.
- **Command palette: skills, MCP and local AI detection.** Ctrl+K now also offers “Skills, subagents & permissions” (opens Settings on Agent & Behavior), “MCP servers” (opens Settings on MCP Servers) and “Detect local AI apps” (re-scans installed AI CLIs).
- **Actionable keychain notice.** When the desktop app cannot reach an OS keychain (Linux without libsecret-tools), the API key field now states the consequence — keys are kept in memory for this session only and are lost when the app closes — and, on Linux, names the fix: install libsecret-tools and restart NexusAgent.

### Tests

- **541 unit tests** across 79 files (new readability-floor guard); the Playwright palette test additionally covers the new commands.

## [0.21.5] - 2026-12-30

### Fixed

- **"Set up in Settings" opens the connection that needs attention.** The composer banner on a thread whose connection is missing its key (or local CLI login) now deep-links Settings to that connection — or the Local AI apps tab for a CLI — instead of the default landing tab; send/retry/resend redirects do the same, and the banner names the connection (e.g. a custom connection name) rather than the generic provider label. Settings ignores unknown deep-link targets instead of rendering an empty pane.
- **A passing "Test connection" is kept when adding the connection.** Adding a new API connection after a successful test carries the verified result onto the saved connection (Verified dot/label instead of "Key saved — not verified yet"). Editing Base URL, Default Model or API protocol after a test clears the result so a changed target can never inherit a stale pass.
- **Slash menu lists every built-in command.** Typing `/` shows all nine built-ins — `/compact`, `/clear`, `/plan`, `/subagent`, `/review`, `/explain`, `/test`, `/fix`, `/help` — in a scrollable list, instead of truncating to six and hiding `/test`, `/fix` and `/help` behind their prefix.
- **File-tree actions are full-size hit targets.** Reveal / Rename / Delete and Attach grew from 19–22 px to 24 px (icons 14 px), and the "Install automatically" button and the setup-guide link now meet the 24 px minimum height.
- **Command palette: folder and Help commands.** Ctrl+K now offers "Open project folder… / Switch project folder…" and "Help & getting started".
- **Window size and position persist across launches.** The main window restores its last logical size/position (clamped to the primary monitor; an off-screen position from an unplugged display falls back to centered; a maximized frame never overwrites the restored size), saved to `window-state.json` in the app data directory on move/resize (throttled) and close. Minimum window width is lowered from 960 px to 760 px so the narrow layout is usable on small or tiled windows.

### Tests

- **540 unit tests** across 78 files (new: Settings deep-link state and `recordConnectionCheck` bookkeeping), plus 3 new Rust `window_state` tests (default bounds, sanitize/off-screen clamping, save/load round trip).
- **52 Playwright tests** (new: the banner deep-link lands on the missing-key connection; the slash menu lists all nine built-ins; the palette has Help and folder commands).

## [0.21.4] - 2026-12-30

### Fixed

- **Model picker is no longer clipped by the right panel.** The model switcher menu is now rendered in a `document.body` portal with fixed viewport coordinates anchored above the model button, instead of an absolutely-positioned child of the composer. `react-resizable-panels` gives the center Panel `overflow: hidden`, so with the right panel open the picker's right side — status labels (`Connected`, `Installed`, `Sign in needed`), the refresh icon and the `Use` button — was cut off at the panel boundary and looked covered by the right panel. The menu now floats above the right panel (still below modals, palette and toasts), keeps the narrow-viewport left/width clamping, focuses the search field when it opens, ignores outside-click dismissal for clicks inside the portaled menu, and returns focus to the model button on `Escape`.

### Tests

- **538 unit tests** across 77 files; visual: 49 Playwright tests (new: opens the right panel, opens the model picker over it, asserts the picker reaches over the panel, hit-tests its right edge to prove it is on top, clicks a model group inside the portaled menu, and checks Escape returns focus to the trigger).

## [0.21.3] - 2026-12-30

### Fixed

- **Read-only subagents can no longer escalate via nested `Agent` calls.** The `Agent` tool is now subject to each subagent's `tools` allow-list (both when building tool definitions and when executing `Agent`/`Task` calls at runtime), nested subagent resolution reuses the parent turn's `@mention`-restricted `availableSubagents` pool instead of re-reading the full registry, and child runs inherit the parent subagent's permission mode so a `plan`-mode subagent cannot escalate its child.
- **Nested subagent depth-limit error is reachable again.** The `depth >= MAX_SUBAGENT_DEPTH` check now runs before the `Agent` allow-list guard in the subagent loop, so an `Agent`/`Task` call at depth 2 reports "Nested subagent depth limit reached (max 2 levels)" instead of the allow-list message.
- **Subagent nesting prompt now matches tool availability.** `buildSubagentSystemPrompt` accepts `canNest` and tells subagents they may delegate one level deeper when `Agent` is actually available, instead of unconditionally forbidding delegation while advertising `Agent`.
- **Sentence-ending `@agent.` mentions now work.** `extractMentionedSubagents` only treats `.` as a file-extension separator when followed by a word character (so `@explore.` and `@general...` match while `@explore.md` and `@README.md` are still skipped).
- **Browser-preview CSP can no longer be bypassed by an artifact's own `<meta>` tag.** `injectArtifactCspMeta` (and Rust's `inject_csp_meta` for parity) now injects `ARTIFACT_CSP` unless that exact strict meta tag is already at the insertion slot, rather than returning early whenever any `http-equiv="content-security-policy"` substring appears. Per W3C CSP3 §8.1, multiple policies are intersected, so weaker or commented meta tags cannot weaken the preview sandbox.
- **Linux keychain availability probe no longer blocks the Tauri main thread.** `get_keychain_status` is now `async` and runs `secret-tool` probing inside `tauri::async_runtime::spawn_blocking`, avoiding up to a 1.5 s UI stall on startup when Secret Service is locked or unresponsive.
- **Docs & test hygiene:** corrected the contradicting comment in `keyring_store.rs`'s `secret_probe_available` test, raised `officeText.test.ts` suite timeout to 20 s to prevent parallel import flakes, and documented the harmless `allow-remote` warning on npm 11.2–11.13 in `README.md`.

### Tests

- **538 unit tests** across 77 files (added `canNest: true` prompt test, `@explore.`/`@general...`/`@explore._tmp` mention cases, permissive/reversed/commented CSP meta tests in TS and Rust).
- Visual: updated subagent end-to-end tests so read-only `explore` receives no `Agent` tool (and the non-nesting prompt), while `general` nests one level deeper into `explore` with consistent prompt instructions.

## [0.21.2] - 2026-12-30

### Fixed

- **Local CLI and shell run timeouts are no longer reported as "Could not reach the provider".** The 0.21.1 unreachable-provider mapping also matched a bare "timed out", so the CLI run-timeout message ("… timed out after 5m and was stopped. Increase or disable the run timeout in Settings → Local AI apps.") and other local command timeouts were replaced with the connectivity message. Only transport-level signatures are matched now (browser `Failed to fetch`, reqwest `error sending request` / `error trying to connect`, DNS lookup failures, `connection refused`/`reset`, unreachable route/host); provider-side `504 Gateway Timeout` still maps to "temporarily unavailable".

## [0.21.1] - 2026-12-30

### Fixed

- **Offline / unreachable providers now say so.** A request that never reaches the provider (no internet, DNS failure, connection timeout, no route, refused connection) now shows "Could not reach the provider. Check your internet connection, base URL, and API key, then try again." instead of the generic "The request could not be completed". The previous mapping only recognised browser `Failed to fetch` text; the flat error chain produced by the desktop HTTP bridge (`error sending request`, `dns error`, `failed to lookup address information`, `operation timed out`, `network is unreachable`) fell through to the generic fallback.
- **The "No model connected yet — choose one way to start" primer is no longer shown above an API key form.** It is the chooser on the landing tab only; once a provider tab is open, the key form is the next step and the primer is hidden.
- **Chat mode on a new chat explains itself once.** The duplicate "Chat mode is on — …tools are off" sentence in the empty state is gone; the persistent notice above the composer (with its Switch to Agent mode button) is the single source.
- **Chat mode composer placeholder no longer promises edits:** it now reads "Ask NexusAgent to explain or discuss…" instead of "Ask NexusAgent to code, explain, or propose edits…".

### Tests

- **536 unit tests** across 77 files (new: desktop-bridge DNS/timeout/send failure mapping, primer hidden on an API tab, Chat mode notice/placeholder expectations in the visual suite).
- Visual: Chat mode test asserts the notice appears once and the placeholder no longer mentions edits.

## [0.21.0] - 2026-12-30

### Fixed

- **Monaco no longer eager-loads on first paint.** Vite's preload helper was landing in the lazy `monaco-languages` chunk, so the entry statically imported Monaco (2.9 MB + CSS). The helper now gets its own `vite-helpers` chunk; `dist/index.html` no longer modulepreloads Monaco/styles. The build smoke check fails if that regression returns.
- **OpenRouter `:batch` models** (93 async Batch API variants) are filtered out of the chat catalog; `isOpenRouterEndpoint` now matches only the URL hostname (`openrouter.ai` / subdomains), rejecting spoofed hosts and query-string tricks.
- **Max Output Tokens HTML5 validation:** input step is 256 (so the default 16384 and 4096 are valid) and the helper text now says the default is 16384 with 4096 a safe lower setting.
- **System prompt slimmed** (no-workspace path): NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT omits file/shell tool instructions, the full native prompt drops the `<thinking>` XML instruction, and `APP_HELP_SUMMARY` is shorter — cutting the 1,080-token no-folder request substantially.
- **Mobile Agent ↔ Chat access:** the title-bar mode button is visible at every width (compact Agent/Chat label on small screens) and **Switch to Agent/Chat mode** is in the command palette. Direct-API Chat mode no longer fires a duplicate toast alongside the composer notice; the composer Permissions controls are disabled with an explanatory tooltip while Chat mode is active.
- **Permissions dropdown leaks CLI internals** before a model is chosen: the placeholder CLI key is ignored for permission labels/tooltips until a real provider is selected, so users see plain Plan/Ask/Auto-edit/Full auto copy.
- **Conversation actions:** user messages now offer **Edit & resend**, **Fork from this message**, **Delete message**; assistant replies offer **Regenerate reply**, **Fork from this reply**, **Delete reply**; stopped replies now show **Retry** (not just interrupted turns). Blank-reply **Choose another model** opens the model picker instead of Settings.
- **Settings verification & fetch:** the Verified / Last check failed / key-saved status now renders under the API Key field (not Default Model); Fetch Models right after a successful Test connection reuses the fresh catalog instead of firing a duplicate `/models` request/toast.
- **Settings copy & browser-mode guards:** browser preview shows a view-only note and disables Add Server / Add Playwright Browser / Add Chrome DevTools; the new-connection form says browser storage instead of OS keychain in preview; the network note explains browser vs desktop proxy/cert behavior; CLI cards are hidden on the browser Preview Local AI apps tab.
- **New connection flow:** Connection Name is prefilled from the preset, API Key has a show/hide toggle, and **Test connection** works before adding (with inline OK/error status).
- **Model pricing & limits:** Settings shows input direction (`$0.30/M in`, title includes output), the model picker shows paid input prices alongside Free, and OpenRouter/free-only views warn about free-tier rate limits (~20 RPM / 50 RPD without credits).
- **Effort selectors:** levels sort ascending (none/minimal/low/medium/high/extra high/max) and `xhigh` displays as **Extra high**; the thinking-parameters Auto option explains it uses catalog metadata or model name; the effort override helper clarifies it is connection-wide.
- **Model picker polish:** static provider group labels match Settings (`Claude`, `OpenAI`, `Gemini`); thread rows use catalog display names (e.g. Free Models Router) consistently in title bar and sidebar; refresh is disabled on unconfigured providers; `@` no longer suggests subagents without a workspace and `/` surfaces `/subagent` in the default list; paid prices and free-tier notes are shown.
- **First-run duplication:** the composer footer no longer repeats the folder chip when no folder is open; onboarding says "N steps done · then send your first message"; Detect local AI apps in browser preview explains it needs the desktop app instead of doing nothing.
- **Layout & readability:** sidebar thread actions are hover/focus-only overlays so long folder/model labels keep their width even on the active row; empty Terminal defaults to 28% height; inline thread delete confirmation cancels on Escape; internal `[Agent] Native tool mode…` log lines are hidden from expanded reasoning; JetBrains Mono ligatures are disabled for code/inputs (`<=` no longer renders as `≤`); Settings model list has a bottom fade; browser terminal explains it runs in the desktop app.
- **Accessibility:** title-bar/composer workspace chips' accessible names now include their visible labels (fixes `label-content-name-mismatch`); every form field has a `name` (and key fields have `id`); the attach menu's Select Folder is a `menuitem`; the background content is `inert` while a modal is open; Help scroll region keeps its gradient cue.
- **Security hardening:** browser-preview artifact `srcDoc` gets the same strict CSP meta as the Rust `artifact:` protocol (no network exfiltration); `web_fetch_url` pins each hop's DNS answer to the validated addresses (prevents rebinding) and blocks `0.0.0.0/8`, documentation/benchmark ranges (`192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`) in addition to loopback/private/link-local/CGNAT.

### Tests

- **533 unit tests** across 77 files (new: effort sorting/labels, artifact CSP injection, conversation message actions, `:batch` filtering, OpenRouter hostname matching, compact native prompts, plus updated usage/workspace/a11y expectations).
- **48 Playwright visual tests** (new: mobile mode + locked Chat permissions; first-run @/slash/detect/terminal/MCP guards + inert modal; edit & resend/regenerate/fork/delete end-to-end; verification placement/fetch dedupe/max-token validity/new-connection test flow).

## [0.20.0] - 2026-12-30

### Fixed

- **Provider presets:** Groq now defaults to `openai/gpt-oss-120b` (Groq shut down `llama-3.3-70b-versatile` for free/developer tiers on 2026-08-16).
- **Toasts above modals:** `--z-toast` moved above modal/confirm/palette/floating layers (90), so connection/model-fetch toasts triggered from Settings are visible and clickable instead of dimmed behind the dialog.
- **@ mention menu:** subagent names (`@explore`, `@plan`, `@general`, custom agents) no longer shrink/truncate next to their descriptions; the name is fixed-width and the description truncates with a tooltip.
- **Browser preview local-AI-app states:** Local AI apps rows in the sidebar and Settings show **Desktop app only** instead of "Not installed", and the model switcher hides the 11 CLI rows / "Show not installed (11)" in favor of a desktop-only note.
- **Desktop-only web tools:** `web_search` / `web_fetch` are no longer advertised to Direct API models in browser preview (new `filterBuiltinToolsForRuntime`), so models do not waste tokens calling tools that can only fail without Tauri.
- **Rust HTTP proxy SSRF check:** blocks IPv4-mapped IPv6 (e.g. `::ffff:169.254.169.254`) and carrier-grade NAT `100.64.0.0/10`, matching `web_tools.rs`; added Rust unit cases.
- **Settings modal & OpenRouter add flow:** wider/taller modal (`max-w-[1120px]`, up to 840px), nav labels stay on one line (`w-60`, no-wrap), API Protocol options shortened with a helper line, taller model list, footer explains that a new connection needs **Add Connection**, browser preview opens on an AI provider form instead of the desktop-only Local AI apps tab, and **Add OpenRouter…** now highlights itself rather than **Add OpenAI-compatible…**.
- **Model switcher:** filters out non-text-output models using `architecture.output_modalities` (e.g. audio/music models such as Lyria), renders long names on their own wrapping line with metadata (Free/Expired/context/efforts) on a second line separated by `·`, shortens the custom-model placeholder so it no longer clips, and shows the OpenRouter mark in the thread list via the connection preset.
- **Token footer:** `in · out · turn total · cost` segments are consistently separated.
- **First-run clarity:** hides the context meter (`≈0 / 200.0k tokens`) and starter prompts until a model and folder are ready, hides the **Subagents** chip when no workspace is open, gives the title-bar **Choose a model** button the same 32px control height as its neighbors, uses "No model selected" in the thread row, and explains in tooltips/Help how title-bar Mode (Agent/Chat) interacts with composer Permissions.
- **Right panel, palette & Help polish:** `Ctrl/Cmd+Shift+B` opens the right panel on **Artifacts** by default (initial drawer tab is Preview); MCP settings copy no longer renders literal backticks and lists every CLI that keeps its own MCP configuration (Antigravity, Cline, Gemini, Kilo, Pi, Hermes); the command palette opens with **`Ctrl/Cmd+K`** (focus composer moved to `Ctrl/Cmd+Shift+K`), shows real shortcut keycaps instead of `→`, and uses a softer focus ring; Help has a bottom scroll fade; the MCP `0/0` counter is hidden when empty.
- **Mobile approval buttons:** on <640px the order is Deny → Allow once → full-width session grant (previously the session grant sat above both).
- **Error & permission copy:** 429 rate-limit text says "switch to another model or provider" (no longer assumes free models), `insufficient_quota` is classified as a quota/rate limit before the generic 403 denial branch, `web_search` / `web_fetch` grant scopes use friendly labels instead of raw tool IDs, and Help troubleshooting no longer tells end users to open the NexusAgent repository as their workspace.
- **Silent failures:** failed external-link opens show an error toast, Linux keychain availability now probes the Secret Service (`secret-tool lookup` with a timeout; locked/missing daemon reports unavailable) instead of only checking `PATH`, and persistence write failures dispatch a toast instead of silently falling back to a different storage backend.
- **Title bar tooltips:** Settings (`Ctrl/Cmd+,`), sidebar (`Ctrl/Cmd+Shift+L`) and right panel (`Ctrl/Cmd+Shift+B`) show their shortcuts.
- **Docs & bundle:** README no longer claims `npm run build` itself runs the bundle smoke check (documents the command and CI, plus macOS CI); legacy Claude 4.x budget-based thinking is retained with a comment for Bedrock/self-hosted compatibility; the center resizable panel declares `defaultSize` (removes the react-resizable-panels warning); the chunk warning threshold is raised above the intentionally lazy-loaded Monaco core and PDF.js chunks.

### Tests

- **524 unit tests** across 75 files (new: Groq preset, non-text modality filtering, runtime web-tool filter, friendly grant scopes, mobile approval ordering, storage persistence-error events; plus existing tests updated for new copy/settings defaults).
- **44 Playwright visual tests** (new: toasts above modals, readable @mention names, Ctrl+K palette/keycaps/Ctrl+Shift+K, first-run hides premature controls, wide Settings/OpenRouter quick-add/footer/model list; browser-preview tests updated for desktop-only CLI rows and web-tool filtering).

## [0.19.0] - 2026-12-30

### Fixed

- **`Test connection` now records a verified state.** After authenticated key verification and model-catalog refresh, the ok check (latency, model count, detail) is always written to `connectionChecks`, so the Settings dot/label switch to **Verified** on the first successful check instead of staying on "Key saved — not verified yet".
- **Clean install on npm 12+.** `.npmrc` now sets `allow-remote=root` for the SheetJS CDN tarball, and `package.json` `allowScripts` approves the three lockfile install scripts (`@biomejs/biome`, `esbuild`, `fsevents`), so `npm ci` / `npm install` no longer hit `EALLOWREMOTE` or silently skip trusted binaries. Verified on npm 10 (CI) and documented in README.
- **`Ctrl/Cmd+Shift+C` is no longer hijacked.** The right-panel shortcut moved to `Ctrl/Cmd+Shift+B` (App handler, RightDrawer tooltip, Help). `Ctrl/Cmd+Shift+C` keeps its terminal/browser Copy meaning.
- **OpenRouter protocol & catalog gaps.**
  - The actual served model from SSE `payload.model` is captured and shown in the message header (e.g. `openrouter/free` routed to `nvidia/nemotron-3-ultra-550b-a55b:free`), instead of only the alias.
  - Streaming `delta.reasoning_details` blocks are accumulated in order (concatenating same-index text/summary/data fragments) and replayed as `reasoning_details` on assistant tool-call turns, alongside DeepSeek `reasoning_content` handling.
  - Catalog parsing now reads `expiration_date`, `reasoning.mandatory` and `reasoning.default_enabled`: expired models show an **Expired** badge in the picker, mandatory reasoning removes `none`/`off` effort choices and cannot be disabled, and `default_enabled=false` stays off unless the user explicitly picks an effort. OpenRouter requests use the unified `reasoning` object (`effort` / `enabled`); other endpoints keep `reasoning_effort`.
  - OpenRouter requests (chat, Responses, model catalog) send optional `HTTP-Referer` / `X-OpenRouter-Title` attribution headers, and `https://openrouter.ai` is in the Rust built-in HTTPS allow-list.
- **~3,600 wasted input tokens per message removed.** The 13.4 KB app guide is no longer injected into every system prompt. Prompts carry a compact orientation line plus a new read-only **`get_app_help`** tool (agentic Direct API chats, allowed in Plan mode) that returns the relevant guide sections on demand; Help copy and the README reflect this.
- **Help & copy accuracy.** Fixed the right-panel tab names (**Artifacts**, **Code**, **Git**, **Tasks** = background shell commands), aligned first-run "Choose a model" / "Not set up" wording, and unified provider group labels to **Local AI apps** / **AI providers** in Settings and the model picker.
- **OpenRouter discoverability & preset safety.** Settings → AI providers now has a top-level **Add OpenRouter…** quick add (prefills base URL, `openrouter/free`, preset and key placeholder). Switching a connection's preset no longer silently changes the active thread's model/style.
- **Settings provider form.** **Test connection** moved next to the API key (before Base URL in the DOM), labels are real `<label htmlFor>` elements, API key/Base URL/Default model inputs use `autoComplete="off"` + `spellCheck={false}`, and keyless local servers (Ollama/LM Studio) show "Local server — no key required. Use Test connection to verify." instead of "Key saved — not verified yet."
- **Browser preview no longer shows false CLI dead-end states.** When not running in Tauri, Local AI apps shows **Desktop app only** (instead of "0 connected"/"0/11"), explains detection runs in the desktop app, and disables Re-detect/refresh.
- **Accessibility/UX:** provider key rows keep accessible names via `aria-label`, now paired with programmatic labels.

### Tests

- **518 unit tests** across 74 files (new/extended: `testConnection` records the verified check, OpenRouter catalog `expiration_date` / `reasoning.mandatory` / `reasoning.default_enabled` parsing and behavior, streaming `payload.model` + `reasoning_details` accumulation/replay, attribution headers + unified reasoning body, `get_app_help` read-only execution and slim prompt).
- **39 Playwright visual tests** (new: `Ctrl+Shift+C` left to copy + `Ctrl+Shift+B` toggles panel, OpenRouter quick-add/labelled form/keyless copy, preset switch keeps thread model, OpenRouter slim prompt + `get_app_help` tool + routed model label, browser-preview desktop-only Local AI apps).

## [0.18.0] - 2026-12-30

### Added

- **Subagents — full standard (T6 phase 2).**
  - **Background subagents:** the Agent tool accepts `run_in_background: true`. The parent gets an immediate result and finishes its answer; the subagent stays in the **Active agents** strip (now visible even after the parent turn — name, model, live elapsed, Stop) and when it finishes its result is posted to the thread as a **Background subagent · name** message (and on the activity row with summary, steps, tokens, state). Failures/Stop post a clear outcome and clear the strip.
  - **Nested subagents:** subagents can delegate one level deeper (max depth 2). Nested calls are recorded in the parent subagent's step list (`↳ Subagent · name`); depth-2 subagents don't get the Agent tool and the depth limit is enforced server-side.
  - **Worktree isolation:** custom agents with `isolation: worktree` run in a fresh Git worktree (branch `nexus-agent/<agent>-…`) with the workspace/context switched to it. When finished, a clean worktree is removed; one with changes is kept and the result reports the branch/path — edits there never touch the main working tree and do not become parent diffs.
  - **Richer custom agents:** `mcpServers` allow-lists the parent's enabled MCP servers; `skills` preloads skill contents into the subagent's system prompt. The Settings agent list shows isolation/mcp/skills.
  - **Visible step transcript:** subagent activity rows now expand to a compact step list (label + detail + status) plus the worktree line, alongside Task, Result, model and tokens.
- **Skills browser + management — full standard (T8).**
  - Settings → Agent & Behavior → **Skills** lists every discovered `SKILL.md`: name, description, **Project/User** badge, source folder (`.claude/skills`, `~/.agents/skills`, …) and path, with **Reveal folder** (project skills), **Copy path**, a per-skill **on/off switch** and a **Reload** button. Empty state explains exactly where to put a skill; works with no workspace open (user-level skills still listed).
  - Disabling a skill persists its `SKILL.md` path in settings and hides it from the **model catalog**, the composer **`/` menu** and `/skill-name` invocation (which now reports "Skill X is turned off"). Re-enabling restores it.
  - The composer `/` menu now lists enabled skills (with "Skill · description"); `/skill-name` runs show a **Skill · name** pill above the user message.
  - New store state/actions (`skills`, `refreshSkills`, `toggleSkillDisabled`) + helpers (`filterEnabledSkills`, `isSkillDisabled`, `skillSourceLabel`).
  - Files only; no in-app installer/marketplace (documented in README Limits).
- **Update-failure UX (T20 audit + fixes).**
  - Update check/install failures now stay on the Settings → Agent & Behavior update card as an inline alert (not just a transient toast) with a **Try again** button.
  - Offline/network failures are detected (online flag + connectivity error classifier) and say "You appear to be offline. Check your internet connection, then try again."; a failed signature reports "The update could not be verified… Your current version is unchanged."; other install failures keep the detail and state the current version is unchanged.
  - New `describeUpdateError(err, phase, online)` helper with unit tests.

### Tests

- New unit tests (subagent frontmatter extensions, run_in_background schema, preloaded skills prompt, skill helpers, update error messages).
- 5 new Playwright tests: background subagent end-to-end (parent answers first, result posted later, strip clears, steps/summary in row), isolated worktree flow (worktree workspace in prompt, preloaded skill, branch kept in result), nested subagents (depth 1 advertises Agent, depth 2 does not, nested steps shown), skills browser (chip, slash menu, Project/User/source/path, toggle, reload, disabled hides from `/` and refuses invocation), update check failure/Retry/offline inline errors.
- All existing dark/light target + overflow sweeps updated for the new Skills card and agent rows.

## [0.17.0] - 2026-12-30

### Changed

- **Neutral monochrome design system — the orange/copper accent is gone.** Following the reference mockups, the whole app now uses a calm neutral palette with colour reserved for meaning:
  - Dark theme: near-black canvas (`#0a0a0b`), charcoal surfaces, subtle 1px neutral borders, off-white text, **white primary buttons with dark ink** (Send, Accept, switches), neutral focus rings/selection tints.
  - Light theme: `#fafafa` canvas, `#f4f4f5` sidebar, white cards, **black primary buttons with white ink**, neutral borders and a neutral user bubble.
  - Semantic colours only: green for connected / added / accepted, red for danger / removed / rejected, muted gold for warnings (new `--warning` / `--warning-soft` tokens replace hardcoded `amber-500` classes so warnings stay legible in both themes). Provider brand logos and diff colours keep their own hues.
  - The NexusAgent **N icon is kept** and recoloured to match (dark tile, white N, neutral border); syntax-highlighting keyword colours moved off orange to violet/blue tones.
- **Polish across screens:**
  - **Welcome / Get started:** the checklist is now a solid elevated card with roomier spacing, underlined action links with icons and dot separators, and a "Focus composer" link with a lightbulb icon. Starter prompts are centred rounded pill buttons instead of three large cards (matching the mockup).
  - **Chat / diff cards:** inline diffs use a subtler border, neutral file icon, `+N` / `-N` stats as green/red pills, an outlined red **Reject** button, inverted monochrome **Apply & write to disk**, and soft green/red row tints behind added/removed lines. The user bubble is neutral (no blue/orange cast).
  - **Uniform restyle everywhere else** via the shared tokens: title bar, sidebar (active thread/tab states), model picker, Settings (selected cards, switches, danger buttons), Approvals, command palette, usage & limits popover, Help, Git panel status badges, right panel, terminal and mobile composer. Compact composer spacing got a little more air (5px gaps at ≤470 px).
- **Contrast tuning:** dark muted text lightened to `#94949e` (passes AA on hover/selected surfaces) and light success green darkened to `#116a34` (passes AA inside green badges and diff-line tints).

### Tests

- 500 unit tests and 29 visual tests pass (dark + light target-size and overflow sweeps, composer layout, subagent flows, copy buttons, welcome clipping, fault injection).
- Canvas-based text-contrast audit of welcome, chat, mention picker, model picker and Settings in dark + light at 1440×900 and 390×844: 0 AA failures, 0 overflow.
- Visual self-review of the final screenshots in dark, light and mobile: no remaining orange UI accents (only provider brand marks), no clipping/overlap.

## [0.16.3] - 2026-12-30

### Changed

- **Cleaner, quieter composer.** The area around the message box was reorganized into one control row plus one subtle status line, following the same pattern as Codex / Claude / ChatGPT:
  - **Inside the composer box** controls now sit on a single row: Attach · divider · **Permissions** pill (shield + current mode + chevron, with the mode summary and explanation in its tooltip) · **Subagents** pill; on the right: Effort pill (only when the model exposes effort tiers) · model selector (content-sized instead of stretched) · **high-contrast Send button** (solid inverted square, like the Stop button).
  - **One footer line below the box:** `folder · context usage + progress bar` (and MCP status when configured) on the left; `@ file or subagent · / for commands · Compact` as plain muted text/links on the right. The second footer row is gone.
  - **Removed composer clutter:** the separate uppercase "PERMISSIONS" caption and "?" help button (help stays in the pill tooltip, the compact-mode Permissions description and Settings), the auto-edit/full-auto warning sentences (now in the Permissions tooltip), the tiny gauge icon next to the token counter, and the composer-level **Agent / Chat mode chip** — mode stays switchable from the title-bar indicator, Settings → Agent & Behavior, and the Chat-mode notice's **Switch to Agent mode** button. Undo/Redo and unresolved-mention notices still appear inline in the footer only when relevant.
  - **Compact mode (≤470 px):** Attach · model · More (sliders) · Send on one row; Permissions, the Subagents switch and Effort live in the **More composer options** popover. No overflow at 320–430 px.

### Tests

- New Playwright test: composer controls share one row inside the box (Attach / Permissions / Subagents / model / Send), one footer row below (folder + context + hints + Compact), only the title-bar Mode control remains, and the 390 px More popover exposes a working Subagents switch.
- Accessibility smoke test updated for the new composer accessible names; 500 unit tests and 29 visual tests pass.

## [0.16.2] - 2026-12-30

### Fixed

- **Wrong-model errors now say what actually happened.** A provider error like `model_not_found`, "The model `x` does not exist", "not a valid model", "no endpoints found" or a 404 mentioning the model used to fall into the generic 400 branch and display "Try a shorter prompt". It now reads **"The selected model isn't available on this connection — pick another model from the model switcher or update it in Settings. Provider said: “…”."** with the real provider message on screen, and the error card gained a **Choose another model** button that opens the model switcher.
- **Generic 400 errors no longer hide the reason.** The "shorter prompt" wording is now used only for genuine context-length / token-limit errors ("The prompt is too long for this model's context window…"). Parameter errors get their own message (reasoning effort / temperature / max tokens), and every other rejected request shows the provider's own message inline.
- **Chat mode now says tools are off and offers a way back.** In direct API chats, switching to Chat mode previously removed file, web, command and subagent tools silently. The composer now shows a notice: "Chat mode: file, web, command and subagent tools are off — NexusAgent answers from the conversation only." with a **Switch to Agent mode** button, and the empty-thread welcome text explains the same thing.
- **Welcome screen no longer clips when it is taller than the window.** The empty-thread container used `h-full` with centered content, so when the no-folder setup checklist made it taller than the viewport (e.g. 1366×660 or 390×667) the logo, heading and checklist top were pushed above the scroll area and could not be scrolled to. It now uses `min-h-full`, so the screen scrolls from the first element down to the starter prompts.

### Security

- **Upgraded `xlsx` to SheetJS CE 0.20.3 from SheetJS's official CDN tarball** (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`; the npm registry build stops at 0.18.5). This fixes GHSA-4r6h-8v6p-xvw6 (prototype pollution, fixed 0.19.3) and GHSA-5pgg-2g8v-p4x9 (ReDoS, fixed 0.20.2). `npm audit --omit=dev` now reports **0 vulnerabilities**; the weekly `Dependency audits` workflow no longer allowlists any advisory, and SECURITY.md/README describe the CDN pin.

### Tests

- Unit tests for wrong-model / context-length / parameter / generic 400 provider errors and `isModelSelectionError`.
- New visual tests: Chat mode notice + Switch to Agent mode; welcome screen not clipped at 1366×660 and 390×667; model-error card exposes "Choose another model".

## [0.16.1] - 2026-12-30

### Added

- **Copy buttons on every prompt and reply.** Each assistant reply has a quiet Copy icon button in its header and each sent user message has one under its bubble — matching the Codex / Claude / ChatGPT pattern where the action row is hidden until you hover the message, then reveals (it also appears on keyboard focus and is always visible on touch devices where hover is unavailable; `@media (hover: none)`). Clicking copies the raw Markdown (user prompts with their original text, replies with fenced code blocks) and briefly shows a check mark plus a "Copied" status for screen readers; a textarea fallback covers environments without the async clipboard API, with an error toast if both fail. The code block Copy button is icon-only as well (aria-label "Copy code"). All copy buttons are 24.5 px targets with a focus-visible ring and pass the light/dark target sweeps.

### Fixed

- **Active agents strip now shows the model and live elapsed time**, matching the T6 spec ("name, model, elapsed, state, Stop"). Each running subagent chip above the composer shows the model (hidden on very narrow windows), a per-second timer (`12s`, `1m 05s`), the spinner as the running state, and the Stop button.
- Added Playwright coverage for the strip while a subagent is running, for **Stop** cancelling one subagent (activity row shows "Stopped by you", parent receives the stopped tool result and finishes normally), for the inline failure path, and for the prompt/reply copy buttons (clipboard content + check-mark feedback).

## [0.16.0] - 2026-12-30

### Added

- **Subagents in direct API chats.** NexusAgent can now delegate a self-contained task to a subagent that works in its own fresh context and returns only a final summary:
  - **Explicit by default.** The `Agent` tool is offered to the model only when the user mentions an `@agent` in the message (`@explore`, `@plan`, `@general` or a custom `@code-auditor`), uses `/subagent <agent> <task>`, or switches on the new **Subagents** chip in the composer meta row (per thread). An `@mention` also restricts delegation to the mentioned agent(s); without one, any registered agent may be chosen. Otherwise the model is told how to enable subagents instead of silently ignoring the request.
  - **Opt-in automatic delegation.** Settings → Agent & Behavior → Subagents has a "Let the model spawn subagents automatically" switch (default off). In that mode the Agent tool is always available for direct API chats.
  - **Built-in agents:** `explore` (read-only: `read_file`, `list_files`, `search_files`, `web_search`, `web_fetch`), `plan` (read-only planner), `general` (all workspace tools the permission mode allows, including MCP tools).
  - **Custom agents:** Markdown files with YAML frontmatter (`name`, `description`, optional `tools`, `model`, `permissionMode`, `maxTurns`, `subagent: false` to opt out) in `.agents/agents/<name>.md` / `<name>/agent.md` (project — the same convention Antigravity uses) and `~/.nexus/agents/` (user). Project agents override user agents and built-ins with the same name. New Rust command `list_custom_agents` reads them; the Settings card lists every agent with source, model, tools and file path, plus validation errors for skipped files.
  - **Execution & safety:** each subagent runs with a fresh context (task brief only), the thread's workspace and inherited permission mode (custom agents can request the stricter `plan` mode), cannot spawn other subagents, caps at 8 turns by default (max 12), runs up to 4 in parallel, and its tokens count toward the thread total. Tool approvals inside a subagent show **"Subagent: <name>"** in the approval dialog. Edits made by a subagent appear as normal pending diffs on the turn.
  - **UI:** activity row `Subagent · <name>` with a Bot icon expands to show the task, result summary, model and tokens; running subagents appear above the composer in an **Active agents** strip with a per-subagent **Stop** button; parent Stop cancels children too. Failed runs show the error inline and return it to the parent model as a tool error.
- **CLI subagent visibility.** Subagent calls made by local AI apps now render with the same Bot icon and wording instead of raw tool ids: Claude Code `Task`/`Agent` → "Subagent · <subagent_type>", Codex `collab_tool_call` → "Subagent · <tool>" with description and completion state, Antigravity `invoke_subagent`/`define_subagent` → "Subagent · <name>" with the task and the CLI's error message (for example a headless approval denial) as an error row.
- **CI: macOS Rust job.** The CI matrix now runs the Rust checks/tests on macOS as well as Ubuntu and Windows (fmt/clippy stay Linux-only).
- **Weekly dependency audits.** New `Dependency audits` workflow (Mondays + manual) runs a production `npm audit` gate (`.github/scripts/audit-deps.mjs`, allowlisting only the two documented `xlsx` advisories) and `cargo audit`. Dependabot already covered npm, cargo and GitHub Actions.

### Fixed

- **Resilience to backend failures.** Git panel now validates the `git_status` payload and shows an inline error ("Git status returned an unexpected response.") instead of crashing the app when the backend rejects or returns an unexpected shape; workspace scan failures already surfaced as a toast. Added a Playwright fault-injection test (throwing and `null` responses) to keep this covered.

### Tests

- New unit suite `subagents.test.ts` (17 tests): frontmatter parsing/validation, builtin + custom registry precedence, Agent tool schema, `@mention` extraction (files vs agents), agent resolution, subagent system prompt, CLI classification and Codex/Antigravity stream events.
- New Playwright coverage: Agent tool gating in request bodies (`@mention` / `/subagent` / auto setting; mention restricts the enum), activity row + expanded task/result, `@` picker with agents, `/subagent` suggestion, composer chip, Settings agent list + auto switch, two end-to-end mocked flows (nested Agent call → tool → summary → parent answer; failing subagent → inline error + parent answer), and backend fault injection. 498 unit tests, 23 visual tests.
- New UI audited in dark and light at 1440×900 and 390×844: 0 overflow, 0 controls under 24 px, 0 missing names, 0 AA contrast failures.

## [0.15.0] - 2026-12-30

### Changed

- **One attach entry.** The separate image button is gone; the paperclip menu's **Upload files from computer…** is the single picker for text, images, PDFs, Office files and other files (drag-and-drop and paste unchanged). Limits are now one documented set enforced everywhere (browser picker, desktop command and state): images up to **1.8 MB** each, PDF/Office up to **10 MB** each, text inlined up to 2 MB, max 4 images / 4 PDFs / 12 attachments per message. Menu copy, toasts, Help and README all state the same numbers.
- **Compact composer on narrow windows.** At a composer width of 470 px or less (≈390 px phone viewport and below) the bottom bar stays on one row: **Attach · Model · More · Send**, with Send pinned to the trailing edge. Permissions and reasoning effort move into the **More** popover (`#composer-more-btn`); at 390 px the composer is 84 px tall instead of 120 px. The 430 px row still overflows nothing and keeps Send right-aligned.
- **One name per concept.** Settings → **Local AI apps** is now used in the sidebar panel, Settings heading, model-picker hint, CLI timeout/auth errors, Help and README (previously "Local CLIs" / "Local CLI assistants" in several of those). README's stale "Settings → General" now reads **Agent & Behavior**, "Settings → Check for updates" reads **Agent & Behavior → Check for updates**, Help's "right drawer" reads **right panel**, and the "Add connection…" nav item is **Add OpenAI-compatible…** with matching aria-label and heading. The Agent & Behavior nav button gained `id="settings-tab-general"`.

### Accessibility

- **Every interactive control now meets the 24×24 px WCAG 2.5.8 AA target minimum** (many were 14–22 px): sidebar Local AI apps header and re-detect, code block Copy/Preview, workspace file rows and New file/folder, Git file rows, Stage/Unstage controls and Stage all/Unstage all, usage panel close, command palette input, Settings add-connection/Show key/Test connection/Fetch Models/Copy install/summaries, both toggle switches, the temperature slider, Help README link, and terminal tab close/New terminal/Restart/Hide.
- New Playwright sweeps assert the target minimum on desktop chat, workspace tree, all four right-panel tabs, usage popover, command palette, every Settings tab, Help, terminal, the mobile More popover and the light theme.
- **Light theme parity verified:** 26 states (19 desktop + 7 mobile) audited — 0 px horizontal overflow, 0 WCAG AA text-contrast failures, 0 controls under 24 px, 0 missing accessible names, 0 duplicate ids (same result as dark).

### Tests

- New `settingsTerminology` unit test (every "Settings → …" string must name a real tab; stale names fail the build).
- New visual tests: single attach entry + unified 1.8 MB limit, desktop 24 px sweep, mobile 320–430 px composer row + 24 px sweep, light-theme parity (17 visual tests total; 481 unit tests).

## [0.14.4] - 2026-12-29

### Changed

- **Web search activities now use a globe icon.** "Searching the web" and "Reading page" steps in the chat activity timeline show a globe instead of a magnifier, matching the convention in Codex, Claude and ChatGPT. This applies to NexusAgent's built-in `web_search` / `web_fetch` tools and to provider-native web search (Claude server-side search, GPT Responses `web_search`, Gemini Google Search grounding, Codex CLI `web_search`). Local file search tools (`search_files`, grep/glob) keep the magnifier, because the timeline now distinguishes a dedicated `web` activity kind from local `search`.

## [0.14.3] - 2026-12-29

### Fixed

- **Thread rows now show their folder on its own line.** In 0.14.2 the folder label was squeezed into the provider/model meta line and truncated to a single letter (`o…`) at sidebar width. Threads in a different folder now show a dedicated second line with the folder icon and full folder name (path in the tooltip), keeping the model/date line intact. The workspace-clarity visual test now asserts the folder name is not truncated.

## [0.14.2] - 2026-12-29

### Changed

- **The active workspace folder is always visible and named** (standard title-bar / composer context, like Codex, Claude and Cursor):
  - The title bar now has an always-visible workspace chip with a folder icon and the folder name (full path in the tooltip, "No folder" when none). Clicking it opens the folder picker to switch folders. It is no longer hidden on narrower windows.
  - The composer status row adds a matching folder chip (folder name, or a highlighted "Open folder" action when none is open).
  - The empty-thread message names the folder: "Working in `<folder>` — describe what you need." When no folder is open it says "No project folder open — chat works, file tools are off…" instead of implying everything is ready.
  - Thread list rows show the folder name for threads that belong to a different folder, so switching threads no longer silently changes the workspace.
  - The brand wordmark in the title bar collapses below 760 px so the folder chip never overlaps the window controls on narrow screens.

### Tests

- Three new Playwright checks (13 total): explicit "no folder" state, folder names in title bar / composer / empty state / thread list, and a 390 px layout check with a long folder name.

## [0.14.1] - 2026-12-29

### Fixed

- **Fetch Models no longer marks an invalid API key as Verified.** `probeProviderModels` now only stores the refreshed catalog (`models` / `modelsFetchedAt`) and leaves the verified/error state to the authenticated **Test connection** probe. OpenRouter's `/models` is public, so a 200 there never proves the key works.
- **Switching a preset renames the connection.** Changing a connection's preset (e.g. DeepSeek → OpenRouter) updates the connection name when it is empty or still the previous preset's default name, so Settings and the model picker no longer label an OpenRouter connection "DeepSeek". Custom names are kept.
- **Built-in web tools work without an open project folder.** `web_search`, `web_fetch` and `update_tasks` are advertised to API models even when no workspace folder is selected; workspace tools (read/write/patch/run_command) still require a workspace. This stops models from emitting raw `<tool_call>` markup in empty threads.
- **Friendly browser-preview error for web tools.** `web_search` / `web_fetch` in the browser preview now return "only available in the NexusAgent desktop app" instead of a raw `invoke` TypeError.
- **Mobile layout fixes.** The model picker is clamped inside the viewport at 360–430 px widths (was clipped 14 px off the right edge); the composer shows a short one-line placeholder at ≤480 px (was clipped at 390 px); touch targets under 24 px were enlarged (getting-started dismiss/action buttons, permission help, context meter, mode chip, Compact, Redo).
- **Accessible Settings navigation names.** Provider tabs expose only the provider name ("Claude", "DeepSeek") with the status sentence moved to `aria-describedby`, instead of a long status string inside the button name.
- **Model chooser icon.** Replaced the generic Sparkles icon in "Choose a model" (composer, title bar, thread list) with a neutral Boxes icon; selected models keep their provider brand glyph.

### Tests

- New Playwright checks (10 visual/regression tests total): preset rename, Fetch Models vs failed 401 verification, tools offered without a workspace, model-picker viewport fit + mobile placeholder, and 24 px minimum touch targets.
- Vitest: workspace-independent tool filtering and the browser-preview web-tool guard.

## [0.14.0] - 2026-12-29

### Added

- **Provider-native web search toggle (Anthropic, OpenAI Responses, Gemini).** Settings → API connection → Advanced settings gains a **Use provider-native web search** checkbox. When enabled, Anthropic requests include the `web_search_20250305` server tool, OpenAI Responses requests include the built-in `web_search` tool, and Gemini requests include Google Search grounding; the built-in `web_search` / `web_fetch` tools are dropped for those runs so the model uses the provider's search. When the toggle is off, or the provider/API style does not support it (Chat Completions, DeepSeek, OpenRouter, custom endpoints), the built-in tools are used as before. Plan mode never uses native search. Native search calls appear as "Searching the web" activity (Anthropic `server_tool_use`, OpenAI `web_search_call`, Gemini grounding queries).
- **Interactive terminal logout for OpenCode, Kilo Code and Pi.** Their real logout commands (`opencode auth logout`, `kilo auth logout`, `pi auth logout`) now open in an external terminal; NexusAgent polls the CLI until it reports signed out, then refreshes models and usage. The credential-file fallback still runs if no terminal can be opened.
### Changed

- **Safer Cline sign-out.** Clearing Cline credentials now removes only secret-looking fields (API keys, tokens, secrets, passwords) from `providers.json` and keeps the model/provider configuration instead of deleting the file.
- **Broader web-tool coverage.** Added more web search/page aliases (`web_search_tool`, `open_page`, `fetch_webpage`, `webpage_fetch`, `read_page`, `browse_url`, `get_url`) and per-provider stream tests for OpenCode/Kilo, Copilot, Pi, Hermes, Cline and Antigravity web-tool activity.
- **CLI QA coverage.** Added fake-CLI tests for the OpenCode `auth list` JSON/"No authenticated integrations" probes, Antigravity `login --status` wording (Please sign in / Not logged in → signed out), and a non-interactive `claude auth logout` run.

## [0.13.1] - 2026-12-29

### Changed

- **Faster CI and release runs.** CI cancels superseded runs on the same branch/PR (`concurrency`), and `cargo fmt`/`clippy` run only on the Ubuntu leg (Windows still builds and tests). In the release workflow, frontend and Rust tests run only in the Linux build job instead of all three platform jobs, so the macOS/Windows build legs skip the duplicate debug test build.

### Fixed

- **Restored the effort picker for native API providers.** Anthropic, OpenAI and Google Gemini now show their documented effort tiers again (matching `output_config.effort`, `reasoning_effort` and `thinkingConfig.thinkingLevel`, which the request builders already send). Their `/models` catalogs do not advertise tiers, so the declared lists live in `NATIVE_API_EFFORT_LEVELS`; unknown OpenAI-compatible/custom endpoints remain catalog-only and show no guessing dropdown. Settings overrides still win.
- **`web_fetch` blocks local and private targets.** `web_fetch_url` now refuses localhost, loopback, private, carrier-grade NAT, link-local, multicast and IPv4-mapped addresses (resolving the host before every request and each redirect hop, with manual redirect handling capped at 5 hops), so a page cannot probe the machine, LAN or cloud metadata endpoints.
- **Claude Code sign-out on macOS.** The file fallback in `clear_cli_credentials` also deletes the `Claude Code-credentials` Keychain item when `claude auth logout` could not complete.

## [0.13.0] - 2026-12-29

### Added

- **Sign out and switch accounts for local CLIs.** Settings → Local AI apps now shows **Sign out** and **Switch account** next to a connected CLI, with a progress indicator while it runs. Providers with a non-interactive logout command run it (`claude auth logout`, `codex logout`, `agy logout`, `hermes logout`). Providers that only expose an interactive logout or none have their credential files cleared instead (documented in README): OpenCode and Kilo Code (`auth.json`), Copilot (`~/.copilot/config.json`), CodeBuddy (`.credentials.json`/`credentials.json`), Cline (`providers.json`), Gemini (`~/.gemini/oauth_creds.json`) and Pi (`~/.pi/agent/auth.json`). Sign-out re-probes auth, models and context windows, and refreshes account usage.
- **Built-in web access for API providers.** Direct API chats now get two built-in tools: `web_search` (keyless DuckDuckGo results: title, URL, snippet) and `web_fetch` (fetches an http(s) page in the desktop backend with a 10s timeout, 2 MB cap, capped redirects, and HTML-to-text). Both are gated by the same approval flow as `run_command` (not available in Plan mode), show the query/URL in the approval dialog, and report "Searching the web" / "Reading page" activity in the timeline.
- **Web tool activity is visible for every CLI provider.** A shared `classifyToolActivity` classifier maps WebSearch / web_search / google_web_search / browser.search and WebFetch / web_fetch / playwright_* tools from Claude Code, CodeBuddy, Gemini, Antigravity, Cline, OpenCode, Kilo Code, Copilot, Pi and Hermes to the same "Searching the web" / "Reading page" activity Codex uses. The composer status line shows `<label> · <detail>` (query or host) and the activity is marked done/error when the tool returns.
- **Cline custom models.** Models registered in `~/.cline/data/settings/models.json` (Cline CLI 3.x) are listed alongside the active model from `providers.json`, with display names and context windows.

### Fixed

- **Antigravity effort handling.** `agy models` effort slugs now also carry a per-model default (High when available), which is used when no explicit or global effort is chosen. In the composer, Antigravity models with effort tiers no longer show a fake "Default": the select is empty ("Choose effort…") and marked required until the user picks a tier. `getEffortOptions` falls back to the CLI's `capabilities.effortValues` when a model reports no per-model tiers.
- **Antigravity auth and usage parsing.** `agy login --status` output that says "please sign in", "not signed in" or "not logged in" is treated as signed out even with a zero exit code. `agy usage --json` is only accepted when it has a usage shape (top-level array or `buckets` / `groups` / `command` keys); resets-at text and remaining percentages are preserved.
- **Codex effort flag placement.** The `-c model_reasoning_effort=<level>` config override is now passed as a global option before `exec` (as Codex expects), never duplicated, and `--model` stays on the `exec` subcommand.
- **DeepSeek API models.** For the official `api.deepseek.com` endpoint, typed aliases are normalized (`deepseek-chat` / `deepseek-v4.1-flash` / `deepseek-v4-flash` → `deepseek-flash`; `deepseek-v4` / `deepseek-v4.1-pro` → `deepseek-v4-pro`). DeepSeek requests use `max_tokens` (not `max_completion_tokens`) and omit `temperature`. `/models` effort data (`effort.supported_levels` / `default_level`) feeds the effort dropdown.
- **API effort options come from real capabilities.** Hardcoded per-provider effort guesses were removed: an API provider only shows effort tiers that its live model catalog (or a Settings override) declares, and the catalog's `default_effort` is applied when neither the thread nor the global default sets one.
- **No square focus outline on borderless inputs.** The composer textarea, command-palette search and model-search inputs opt out of the global `:focus-visible` outline with `data-no-focus-ring`; their rounded containers show a `focus-within` accent ring/border instead (WCAG 2.4.7 kept for every other control).

## [0.12.3] - 2026-12-29

### Fixed

- **Antigravity models and effort no longer conflict.** `agy models` lists effort-suffixed slugs (`gemini-4-neon-high`, `gemini-4-neon-low`, …); they are now grouped into one base model with its effort tiers, and runs pass `--model <base> --effort <level>` (or normalize an old suffixed selection) instead of sending a suffixed slug and `--effort` together, which agy rejected.
- **Antigravity usage limits read the current `agy usage --json` shape.** Quota buckets nested under `command.data.groups[]` with `id`/`name`/`window`/`remaining_fraction`/`reset_time` are parsed (legacy flat buckets still work), so the usage panel no longer reports "unexpected format".
- **Antigravity connection checks survive slow probes.** CLI detection caps concurrent probes, waits longer for large binaries, and falls back to stored Antigravity credentials, so a signed-in CLI is less likely to drop back to "Installed" with a Sign in button when other CLIs are checked or signed in.
- **Codex effort levels are selectable.** When `codex exec --help` has no `--effort` flag, the model catalog's reasoning tiers still appear in the effort dropdown and are passed as `codex exec -c model_reasoning_effort=<level>`. Effort levels a model does not offer are never sent.
- **DeepSeek and OpenAI-compatible catalogs keep display names and effort tiers.** `/models` entries with `name`, `context_window`, and `effort.supported_levels` / `default_level` (DeepSeek) are read alongside OpenRouter's `reasoning.*` fields. Model pickers show "DeepSeek-V4.1-Flash" instead of `deepseek-flash`, the DeepSeek preset defaults to `deepseek-flash`, and typed aliases such as `DeepSeek V4.1 Flash` or `deepseek-v4.1-flash` resolve to the API id instead of being rejected.
- **OpenCode sign-in is detected after a terminal login.** Auth detection reads `opencode auth list --format json`, the text table, the legacy `providers list`, and `auth.json`, so a successful `opencode auth login` no longer shows as signed out in NexusAgent.

### Changed

- The composer's model rows show the effort count with a tooltip listing the levels ("Reasoning effort: low, high, max").
- CLI detection probes at most four CLIs at a time to avoid probe timeouts on slower machines.

## [0.12.2] - 2026-12-29

### Added

- **PDF attachments.** Attach PDFs with the paperclip, drag and drop, or paste (up to 10 MB each, 4 per message). Claude, Gemini, and OpenAI-compatible endpoints using the Responses API receive the original PDF natively; every other API provider gets the extracted text inlined with page markers, capped at 200 pages or 100,000 characters. PDF chips show the page count and open a text preview, and scanned PDFs with no selectable text are called out with a hint to use Claude, Gemini, or a local CLI agent. Local CLI agents receive the PDF saved to a temporary file path.
- **Word, Excel, and PowerPoint attachments.** `.docx`, `.xlsx`, and `.pptx` files (up to 10 MB) are converted to readable text locally — Word paragraphs, each spreadsheet as CSV per sheet, and each slide's text — and inlined into the prompt like text files, with the same 100,000-character cap and a preview on click.
- **Attachment previews and window-wide drop.** Click any attached file, PDF, or image chip to preview its content, and drop files anywhere in the window instead of only on the composer box.
- **Attach-time vision warning.** Adding an image while the selected model has no vision support now warns immediately instead of only at send time.
- **PDFs in the context meter and compaction.** Extracted PDF text counts toward the local context estimate, and conversation compaction includes attached files and PDF excerpts so summaries keep what documents said.

### Changed

- **Clearer attachment guidance.** The attach menu and Help panel now describe exactly which files are sent with the message (text, images, PDFs, Office documents) and which are passed to local CLI agents by path (video and audio).

## [0.12.1] - 2026-12-29

### Fixed

- **Secret-file warning stays visible in approvals.** When a `write_file` request for a secret or credential file opens the diff view, the warning that it bypasses Auto-edit, session grants, and Full auto now appears above the diff instead of being hidden behind it.
- **Interrupted turns are their own state.** A turn that was still running when the app closed is marked **Interrupted** without also being treated as user-stopped, so blank-reply handling and completion notifications stay correct.
- **Post-edit syntax warning grammar.** The patch syntax check now says "the file above" or "the files above" instead of "file(s)".

## [0.12.0] - 2026-12-29

### Added

- **Post-edit syntax checks.** After `write_file` or `apply_patch` changes a JavaScript, TypeScript, JSON, JSONC, or Python file, NexusAgent parses the result and warns in the tool result and activity timeline when the file no longer parses. Files that were already broken before the edit are not blamed on the model.
- **Approval requests show the actual change.** `write_file` approvals now include the old/new diff, a **New** or **Overwrite** badge, and the file size, so you can judge an edit before allowing it.
- **Real connection checks.** **Test connection** now makes an authenticated request instead of trusting a reachable `/models` list. OpenRouter is checked through `GET /key`; Anthropic, Gemini, and OpenAI-compatible endpoints verify the key against their models endpoint or a one-token completion. A rejected key shows `Key rejected (401)` instead of "Verified", and the model catalog is only refreshed after the key passes.
- **Per-thread permission modes.** Agent / Plan / Auto-edit / Full auto is stored on each thread and new threads start from your Settings default. Switching to **Full auto** asks for confirmation once and explains that edits and shell commands will run without approval; the permission menu describes what each mode does.
- **Rate-limit recovery.** Rate-limit errors keep the provider's model-specific detail and add a **Try another free model** action.
- **Interrupted turns survive a restart.** The user prompt and assistant placeholder are saved when a turn starts. If the app closes mid-turn, the thread reopens with the turn marked **Interrupted**, its diff cards and Undo intact, and **Retry** available.
- **Settings model list matches the composer.** The model picker in Settings now shows Free/price/context badges and a **Free only** filter.
- **CI and release hardening.** CI runs an accessibility smoke test and a production-bundle smoke check after the build. Release builds smoke-check each installer before upload (PE header and updater signature on Windows, `hdiutil imageinfo` and updater signature on macOS, `dpkg-deb --info` and AppImage size on Linux). The macOS job signs and notarizes the universal app and dmg when Developer ID secrets are configured, and warns only when they are not.
- **MCP stdio round-trip test.** The Rust suite now starts a real local stdio MCP server and exercises `initialize`, `tools/list`, and `tools/call` end to end.

### Changed

- **Errors keep their meaning.** Local and git failures pass through their first meaningful line instead of a generic 220-character fallback. Common git errors are mapped to a fix — for example "Author identity unknown" tells you to set your Git name and email — and rate-limit messages keep the model detail.
- **Usage wording is precise.** The usage panel separates **Context now (last request)** from **Turn total (N requests)**, attributes numbers to the provider instead of the CLI, and explains `≥` (reported) versus `≈` (estimated) in the token meter.
- **Denied tools are neutral.** A tool you decline is labeled **Denied by you** with a neutral style instead of a red failure; plan-mode refusals are labeled as blocked by the permission mode.
- **Artifacts instead of a dead-end Preview.** The right drawer's Preview tab is now **Artifacts**; when there is no artifact yet it offers to open the Code panel instead of saying "No active artifact".
- **Diff viewer keeps line numbers aligned.** Word wrap is off in the diff viewer, so wrapped lines no longer drift away from their line numbers.
- **Fresh installs start neutral.** NexusAgent no longer preselects an uninstalled Claude CLI; the composer asks you to choose a model or connect a provider, and the title bar follows the same state.
- **Model switch during a running turn.** Changing the model while a reply streams now says the change applies to your next message; the running turn keeps its model.
- **Smaller polish.** Visible mode chip in the composer, touch-friendly "…" menu on thread rows, `:focus-visible` rings on workspace controls, correct singular/plural file counts, shorter session-grant label ("Allow edits for this session"), connection status next to the Test/Save buttons, tool failures surfaced in collapsed activity summaries, a tooltip on **Compact**, consistent effort-label casing, a clearer `@` mention hint, and a state-aware new-thread subtitle.

### Fixed

- **Malformed patches are rejected.** An unprefixed non-empty line inside a patch hunk now fails with `Patch line N is missing a +/- prefix` and is returned to the model for a retry, instead of silently dropping the line. Explanatory prose after a completed patch body is still accepted.
- **Undo all reports the real count.** The confirmation count matches the files actually reverted, and "1 file(s)" is gone.
- **Tool result details are preserved.** Failed tool calls keep their first meaningful error line in the collapsed activity summary.

## [0.11.9] - 2026-12-28

### Fixed

- **Setup banner stays on the CLI setup path.** The setup banner no longer appears on API provider forms, while the start-a-new-thread view drops a duplicate heading.
- **Plain-language help copy.** The getting-started and provider guidance is shorter and easier to understand.

## [0.11.8] - 2026-12-28

### Added

- **Help that works before you connect a model.** A new **Help & getting started** panel opens from the first-run checklist, the composer setup banner ("Not set up"), and the Settings header. It covers setup, API providers vs. local CLIs, permission modes and approvals, workspace panels and diffs, MCP servers, keyboard shortcuts, slash commands, **Settings tab by tab, a plain-language glossary**, and common problems — with no model, account, or network required.
- **The assistant now knows NexusAgent itself.** The same guide is included in every system prompt (agent, chat, native tools, and local CLI runs), so questions like "How do I add an OpenRouter key?", "What does Plan mode do?", or "Why is send disabled?" get accurate, app-specific answers instead of guesses. `/help` also points to the panel.
- **Settings that explain themselves.** Until a model is connected, Settings opens with a two-option starting point — use a local AI app you are already signed in to, or add an API key — instead of assuming you use a CLI. The Agent & Behavior tab has an intro line, and Temperature, Max Output Tokens, Reasoning effort, Max Tool Rounds, and Additional System Instructions each carry a one-line explanation. Provider tabs now describe the connection type instead of "Optional direct API mode."

### Changed

- **Ember: NexusAgent's own visual identity.** A warm copper accent replaces Tailwind's default indigo across buttons, focus rings, links, selections, syntax highlighting, and the app icon (regenerated for desktop, mobile, and store assets). Settings navigation uses a thin accent rule and quiet text rows instead of filled pills; provider and CLI statuses are plain dots with readable labels; the model picker uses flat rows, a native "Free only" checkbox, and a filter field that takes focus on open. Large radii are slightly tighter.
- **Screen-reader and keyboard semantics.** The conversation is a labeled region with a thread heading and a single polite live region that announces when a reply finishes or fails; landmarks, tabs (roving tabindex with arrow keys), dialogs, and icon-only controls carry names; modal backgrounds are `aria-hidden` while open; error toasts use `role="alert"`; focus returns to the trigger when the model picker, Help, Settings, or the command palette closes.
- **Reduced motion.** Animations and smooth scrolling are disabled when the OS requests reduced motion.
- **Dialog focus helper.** `useDialogA11y` now honors `data-autofocus` on the dialog container itself; the Help dialog opens with focus on the dialog (title announced) and Tab moves to Close.

### Fixed

- **Text contrast in both themes.** Filled accent and danger buttons use darker solid tokens so white labels clear 4.5:1, muted text is lighter on dark and darker on light, and the light-theme success green is dark enough for badges and "Free" labels.
- **No stray “Latest” chip when there is nothing below.** Sending a message while scrolled up now pins to the bottom instead of leaving the view behind a “Latest” button; retrying a failed turn clears the badge instead of offering a jump to removed content; the chip is hidden whenever the thread fits on screen or the viewport is already at the bottom (including after resizes).

## [0.11.7] - 2026-12-28

### Fixed

- **A failed keychain save no longer reports success.** Adding a connection now awaits the keychain write before showing the success toast. If the OS keychain is unavailable, the provider stays marked with an error state (red dot in Settings navigation) and offers an inline **Retry save** instead of leaving a blank key behind after restart.
- **Failed turns no longer leak into the next request.** A failed prompt with no reply is dropped from provider history, and a failed turn that produced partial text is kept as an assistant message. The next message now sends only its own prompt, so a 429 no longer poisons the following turn.
- **The composer no longer overlaps the conversation at 1024 px.** Composer controls wrap and condense via container queries at narrow widths, and the title bar hides or truncates chips instead of colliding with the window controls. The documented minimum width with the right drawer open is now usable.
- **The approval footer stays on one row.** Deny, session grant, and Allow once no longer wrap or clip when the grant label is long; the label truncates with a tooltip.
- **Chat stays pinned to the newest step during tool loops.** Tool results and diffs scroll into view as they arrive; only scrolling up unpins the transcript.
- **Narrow layouts no longer clip controls.** Settings navigation stacks above content below 640 px, right-drawer tabs scroll instead of disappearing, and the drawer becomes a full-screen sheet on phones.
- **Toasts fit the window.** Long paths wrap inside the toast, which is constrained to the viewport and sits below the title bar.
- **Slash commands run with one Enter.** An exact command such as `/help` executes immediately, while partial input still completes with Tab.
- **MCP tool activity uses readable names.** The timeline shows `Server/tool` instead of the internal `mcp__mcp_<id>__tool` identifier.
- **Settings no longer flashes "Saved" on open.** The badge appears only after the user edits something.
- **Smaller fixes.** Worktree branch input selects its text on focus, truncated thread titles and workspace names have tooltips, title-bar targets are about 32 px, and thread-row actions are 28 px.

### Changed

- **Searchable model picker.** The model dialog and the Settings model list now have a filter input, grouped results, free-tier badges, and secondary metadata on a consistent 11 px scale.
- **A consistent visual system.** Shared `ModalBackdrop` with a named z-index scale (toasts below modals), a six-step type scale, three corner radii, a 12 px minimum icon size with 14 px body glyphs, tokenized terminal/preview colors, and the decorative `Sparkles` icon removed.
- **Documentation.** `README.md` and `SECURITY.md` now describe the conditional keychain copy and the current test counts.

## [0.11.6] - 2026-12-28

### Added

- **Git worktree threads for parallel work.** The branch button next to **New Thread** opens a dialog for a branch name and creates a linked `git worktree` next to the main repository, then moves or creates the thread inside it. Worktree threads show a branch chip in the sidebar and title bar, run API tools and local CLIs in their own folder, and are cleaned up when deleted: a clean worktree is removed while the branch is kept, and worktrees with uncommitted changes (or still used by another thread) are kept with a notice. The Rust commands validate the repository, require at least one commit, refuse branches already checked out elsewhere, reject nested worktree paths, and only remove paths registered with the repository.
- **One-click browser automation via MCP.** Settings → MCP Servers now has a **Browser automation** card that adds the open-source **Playwright Browser** (`@playwright/mcp`) or **Chrome DevTools** (`chrome-devtools-mcp`) stdio servers through `npx`. Both need no account or API key, start in the active thread's workspace, and their tools go through the existing approval prompt. Duplicate presets are detected and disabled.

### Changed

- **Thinking rows now follow the Claude / Codex / Antigravity disclosure pattern.** The collapsed row reads just **Thinking**, with a spinner while reasoning streams and a brain icon once it settles, plus a rotating chevron. Reasoning, retry notes, and agent notices appear only when expanded, so streamed `[Retry]` lines can no longer reflow the header or be cut off by a preview clamp. Long reasoning scrolls to the newest text while streaming.
- **Thinking rows show how long the model reasoned.** Once a reply settles, the collapsed row shows **Thought for 4s** (or minutes for long runs), measured from the time thinking deltas arrive until the answer or a tool call starts.
- **Agent and retry notices no longer blend into reasoning.** `[Agent]`, `[Retry]`, `[Info]`, `[MCP]`, and `[CLI]` lines plus tool-result lines render in muted monospace inside the expanded thinking body. Pressing **Escape** collapses an open row, and the chevron button is linked to its body with `aria-controls`.
- **Cleaner composer toolbar.** The attach button is icon-only, so its label no longer wraps onto two lines while a reply is streaming, and the model switcher gains the freed width. The switcher label shows the model name alone (the provider icon already identifies the connection), so long model IDs stay readable.
- **New installs ask before editing files.** The default permission mode is now **Ask before edits** instead of auto-applying file writes; existing saved settings keep their chosen mode.
- **Consistent labels and platform-aware shortcuts.** Folder actions all read **Open project folder**, the title-bar chip reads **Mode: Agent / Mode: Chat**, shortcut hints show ⌘ on macOS and Ctrl elsewhere, and the setup checklist lists two numbered steps with the "send your first message" follow-up below the count. The empty state keeps one primary open-folder CTA until the checklist is dismissed. README version now matches `package.json`, which declares Node >=22.

### Fixed

- **Accessibility fixes in the model picker, command palette, and usage panel.** The model picker is now a dialog with valid pressed/current states instead of invalid listbox options, the command palette exposes a proper combobox/listbox relationship with active-descendant tracking, the custom-model input has an accessible label, and the usage popover is a labelled region instead of a dialog.
- **Preview-mode folder picker notice is informational.** Trying to open a folder in browser preview now shows an info toast instead of an error toast.
- **Fresh installs no longer pretend a CLI is ready.** When no API key or local CLI is connected, the composer marks the placeholder target **Not set up**, disables send, and offers **Set up in Settings**. Starter prompts open setup with a guidance toast instead of creating a failed turn, and an untouched thread moves to a provider as soon as one is configured.
- **New Thread reuses an empty thread.** Clicking it while the active thread has no messages focuses the composer instead of stacking more "New Thread" entries.
- **No more console errors in browser preview.** Terminal output/exit and CLI-install progress listeners now no-op outside the desktop app.
- **Command palette returns focus on close.** Closing with Esc or selecting an item restores focus to the control that opened it.
- **Sidebar header and thread rows stay readable at 1024 px.** The connected-count pill and relative timestamp hide below the narrow width instead of wrapping or clipping the provider name.
- **Leaked `<|thinking|>` tags are parsed instead of shown raw.** Some reasoning models (for example Nemotron) emit `<|thinking|>…</|thinking|>` inside the reply text; those blocks now render as a collapsible thinking segment, including while streaming.

## [0.11.5] - 2026-12-28

### Changed

- **Dependency and CI action updates.** Bumped `lucide-react` to 1.96.0, `vitest` to 5.1.2, Rust `base64` to 0.23.1, and GitHub Actions (`checkout@v7`, `setup-node@v7`, `upload-artifact@v7`, `download-artifact@v8`). Verified with lint, 355 frontend tests, production build, Rust tests, and formatting checks.

## [0.11.4] - 2026-12-28

### Fixed

- **Thinking / Tool Execution preview is no longer cut mid-sentence.** The collapsed right-side preview now uses the full available width, wraps cleanly, skips the injected agent metadata line so actual reasoning is shown, and cuts at a word or sentence boundary only when the thought is genuinely long. Hovering shows the full text, and expanding scrolls long thoughts cleanly.

## [0.11.3] - 2026-12-28

### Fixed

- **Accurate "new messages" badge in live threads.** The badge no longer appears for a reply to a message you just sent, for streaming placeholders, or for saved replies loaded from disk; it counts only completed assistant replies that arrive while you are reading earlier messages.
- **Clearer provider and keychain errors.** HTTP status codes are preserved when extracting provider error bodies, so OpenRouter's `401 User not found.` is shown as an API-key problem instead of a generic error. OS keychain failures now give keychain-specific guidance instead of mentioning CLI paths.

## [0.11.2] - 2026-12-28

### Fixed

- **Empty model replies are explained, not blank.** When a provider finishes with no text, tools, or file changes, the reply now shows a clear notice with **Try again** and **Choose another model** actions, and the empty turn is excluded from provider history.

## [0.11.1] - 2026-12-28

### Fixed

- **Retry no longer duplicates the user message.** Each retry previously appended another copy of the preceding user prompt to the thread; retries now replace the failed assistant reply while keeping the original user message intact.
- **Deleted files are labeled "deleted", not "modified".** The Git panel's unstaged status pill now reflects the actual change (deleted, new, renamed, copied, or modified).
- **Plain-language error messages.** Network, authentication, rate-limit, quota, and provider errors now show clear next steps instead of raw HTTP/IPC details; the exact technical text remains available via "Copy details".
- **Honest MCP status indicator.** An enabled MCP server no longer shows a green dot just because it is enabled — broken connections show red and unverified servers show amber until a test succeeds.
- **Accurate "new messages" badge.** The jump-to-latest counter no longer counts retry placeholders, local notices, or stale counts after messages are removed.
- **Notifications no longer cover the Stop button.** Toasts now appear below the title bar instead of over the composer's bottom-right controls.

## [0.11.0] - 2026-12-28

### Added

- **MCP server icons.** Each configured MCP server now gets its own mark, matched from its name (and from its command, args, or URL when the name is generic). 47 well-known brands are included — GitHub, GitLab, Git, Slack, Notion, Linear, Sentry, Playwright, Puppeteer, PostgreSQL, SQLite, Redis, MongoDB, Docker, Kubernetes, AWS, Azure, Google Cloud, Google Drive, Google Calendar, Gmail, Jira, Confluence, Figma, Stripe, Supabase, Cloudflare, Grafana, Datadog, Vercel, Netlify, Neon, Perplexity, Obsidian, npm, Airtable, Asana, Trello, HubSpot, Shopify, Todoist, Discord, Telegram, YouTube, Spotify, Brave Search, Atlassian — plus dedicated glyphs for the common utility servers (filesystem, fetch, memory, sequential thinking, time). Anything unrecognized keeps the generic plug. The icon appears on every server row in Settings, previews live in the Add/Edit form while typing the name, and replaces the generic plug in the activity timeline for MCP tool calls.

## [0.10.0] - 2026-12-28

### Added

- **Kilo Code CLI support.** `kilo run --format json` streams OpenCode-compatible JSONL events, `kilo models --verbose` supplies the catalog (display names, reasoning variants, context limits, `~` alias ids), `kilo auth list` drives connection status, and Kilo's `plan` / `ask` agents plus `--auto` map the permission modes. Session resume (`-s`), `--variant` effort, MCP hand-off and one-click npm install (`@kilocode/cli`) are included.
- **Pi CLI support.** `pi -p --mode json` events (text/thinking deltas, tool execution, usage, retries, compaction), `pi --list-models` catalog, `--thinking` effort levels, `--session-id` resume, auth detection from Pi credentials or provider environment variables, and one-click npm install (`@earendil-works/pi-coding-agent`).
- **Hermes Agent CLI support.** `hermes chat --format stream-json` with a plain `-Q` fallback for builds without `--format`, `--resume` sessions, `--yolo` for Full auto, fail-closed headless approvals (`HERMES_INTERACTIVE=1`), auth detection from Hermes credentials or `.env`, and a copyable manual install command.
- **Gemini CLI model discovery.** The model picker now reads `gemini --list-models -o json` (text-table fallback, then built-in aliases if the probe fails), so live model ids, labels and context windows replace the four stale aliases.
- **Catalog-driven effort levels for API providers.** OpenRouter's `reasoning.supported_efforts` and `reasoning.default_effort` now populate each model's effort choices; precedence is Settings override, then the model catalog, then family defaults.

### Changed

- Settings' effort-level override now explains that it replaces the built-in list and shows the provider's current defaults in the placeholder.

## [0.9.0] - 2026-12-27

### Added

- **One-click CLI install.** Settings → Local AI apps installs Claude Code, Codex, OpenCode, GitHub Copilot, CodeBuddy, Cline, and Gemini CLI with one button: NexusAgent runs the official `npm install -g` command, streams the output live with Cancel, and re-detects the CLI when it finishes. npm is found on `PATH` or in nvm/asdf/fnm/volta installs, and the npm global bin directory is added to the search path so a newly installed binary is detected immediately. Antigravity stays manual because its installer is a remote shell script.
- **Git panel and multi-tab editor.** Stage, unstage, and commit changes, switch branches, and review diffs from the workspace; open several files as editor tabs; jump anywhere with quick open / the command palette; search text across the workspace.
- **Checkpoints and rewind.** Each turn can be rewound from the checkpoints dialog, with a per-file diff preview before files are restored.
- **Background shell tasks.** Long-running commands run as background tasks with a task panel (output, stop, clear) and `task_output` / `task_stop` tools, so the agent can keep working while they run.
- **Cost estimates, budgets, and notifications.** Each turn shows an estimated cost, Settings warns when the monthly budget is close or exceeded, and an optional desktop notification fires when a reply finishes (muted per thread).
- **Model catalog metadata and a searchable picker.** Provider model lists now carry context windows and pricing (OpenRouter, Groq, Gemini), the context gauge uses the catalog before any name-based guess and uses reported prompt tokens, and the model picker has search, a Free-only toggle, context badges, provider groups, and "Show all" folding.
- **Connection testing.** "Test connection" runs an authenticated, token-free model-list call and reports latency, model count, or the real error; provider dots show missing key / unverified / verified / failed with the check time; model-fetch errors render inline with Retry.
- **@file mentions and slash-command titles.** Compose prompts with workspace file completion, threads started with `/plan`, `/help`, `/review`, `/explain`, `/test`, or `/fix` are titled by the task, and threads can be renamed from the sidebar.
- **File previews.** HTML, SVG, and Markdown files open with a Preview/Code toggle in the inspector and from agent diff cards.
- **Gemini CLI support.** Detection, auth via `oauth_creds.json` or `GEMINI_API_KEY`, model aliases, stream-json parsing, permission modes, and session resume.

### Changed

- **Beginner-first settings.** Plain section names (Local AI apps, AI providers, Connected tools, Behavior), one-line help, and technical controls (protocol, reasoning mode, custom models, context window, CLI paths/flags/overrides, permission mapping, bridge details, runtime info) inside a collapsed Advanced/Technical details block. Edits flash a "Saved" badge.
- **Stable composer.** The footer is a fixed single row with fixed chip and effort slots so switching providers never moves the textarea; the model picker is capped to the viewport with its own scroll area.
- **Chat flow polish.** The title-bar chip toggles Prompt: Agent/Chat; the composer labels its separate Permissions select; permission labels and summaries are provider-agnostic (CLI flag mapping lives under Details); compaction summaries render Markdown; activity steps expand on click/keyboard with failure reasons and approval wait time.
- **MCP and CLI status.** MCP tool discovery is cached per workspace/servers, dead sessions reconnect once, and the composer shows connected/total MCP status; MCP approvals use the server's display name and pretty-printed arguments; CLI status keeps its last known state during background refreshes; auth probes accept provider environment credentials for Claude, Codex, CodeBuddy, Cline, and Gemini.
- **TLS and proxies.** `reqwest` uses rustls with native roots so system and private CAs work, request errors flatten the source chain (TLS/proxy causes surface), and Settings documents `HTTPS_PROXY` and `SSL_CERT_FILE`.

### Fixed

- Safe undo/redo in the composer, honest first-run defaults, and actionable error messages instead of dead ends.
- Stripped control tags from streamed text, horizontal scrolling for code blocks, panel state restored after a window resize, a legible terminal header, a file-tree context menu, visible focus rings on every control, and the native window title style.

## [0.8.0] - 2026-12-27

### Added

- **Attach files from your computer.** The attach menu uploads any file from disk (or drag files onto the composer, or paste images). Text and code files are inlined into the prompt; images are sent as vision input (for local CLIs they are saved to a temp folder and their paths passed to the agent); video, audio, PDF, and other binaries are passed to local CLI agents by absolute path, with a clear note when an API connection cannot read them.
- **Independent threads and message queue.** Each thread now owns its run state, CLI session, and approvals. Switching threads or starting another thread no longer stops a running agent. Sending while a turn is running queues the message (shown as removable chips) and runs it automatically when the current turn finishes. **Stop** cancels the active turn and clears its queue.
- **Token usage and CLI account limits.** The composer gauge opens a usage panel with the context-window limit and current usage (plus where that number came from), per-thread input/output/cached token totals, and account limit windows. Codex reads `account/rateLimits/read` through `codex app-server`, Antigravity runs `agy usage --json`, and Claude Code shows the 5-hour and weekly windows it reports live while a reply runs, alongside its `/usage` report. Live updates arrive during replies, snapshots persist across restarts, and each CLI has a refresh action and a context-window override in Settings.
- **Live progress timeline.** Assistant replies show tool, command, file, search, MCP, and task activity with running/done/error states, durations, and expandable history. Local CLI parsers and the Direct API agent loop emit these updates; approval prompts show the thread that triggered them.
- **Clear CLI connection states.** Every CLI reports **Connected**, **Sign in needed**, **Installed** (unverified), **Check failed**, or **Not installed** in the sidebar, Settings, and model switcher. The Sign in button is hidden once the CLI is confirmed signed in, and the onboarding checklist only counts connected CLIs.
- **Dynamic model and effort selection.** Removed the fixed `MODEL_PRESETS` catalog. Direct API connections fetch models from `/models` (cached 24h, refresh button in the switcher and Settings), merge discovered and user-added models, and support per-connection effort-level overrides. Local CLIs report models, effort levels, and model/effort flags from the installed binary, with user overrides for custom models, effort values, flag names, and run timeout.
- **Configurable reasoning and context.** API connections can force reasoning/thinking parameters on or off when a newly released model is not recognized automatically. The context meter uses a per-connection/CLI context-window setting or a model-family estimate, and the reasoning-effort picker is available per thread in the composer.
- **No default CLI timeout.** Local CLI runs wait until the CLI exits unless a timeout is configured (minutes) in Settings → Local CLIs, avoiding spurious Codex/Claude timeouts on long tasks.

### Changed

- The empty-thread welcome no longer shows the decorative "Works with" provider cloud; the setup checklist and composer switcher are the single source for what is available. The checklist's follow-up row is marked as a next step instead of a third numbered setup step.
- CLI names are consistent everywhere (for example "Claude Code CLI" instead of a bare "Claude" that collided with the Claude API entry), and duplicate "Not installed" labels were removed from the sidebar and Settings cards. The title bar shows a connection dot for the active CLI.
- After starting a CLI sign-in, NexusAgent re-checks connection state automatically (and whenever the window regains focus), so a completed login no longer leaves the Sign in button visible.
- Stopped replies are marked "Stopped before finishing" instead of looking like a normal empty answer, and an untouched New Thread moves to a usable provider once CLI detection finishes.
- CLI context windows discovered from the installed CLI's model catalog feed the composer context meter, falling back to the Settings override.
- New threads pick the first configured API connection (or first connected CLI) instead of a fixed DeepSeek/Claude default, and use that connection's configured or discovered model.
- Local CLI session IDs are mapped to their owning thread so CLI approval prompts are routed and denied correctly even with several runs active.
- `hydrate` refreshes stale API model catalogs silently in the background without blocking startup.

### Removed

- The "Try a sample preview" demo artifact button and the `demoWorkspace` module.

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
