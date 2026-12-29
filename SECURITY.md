# Security Policy

## Supported versions

Security fixes are released for the latest minor line. As of this writing that
is the latest tagged release line (Windows, macOS, and Linux installers). Older versions may still
work but will not receive fixes.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private vulnerability reporting:
[Report a vulnerability](https://github.com/Fullclip634/NexusAgent/security/advisories/new)
(repository **Security** tab → **Advisories** → **Report a vulnerability**).

Include:

- the affected version and operating system,
- a description of the issue and its impact,
- reproduction steps or a proof of concept,
- any suggested fix or mitigation.

You can expect an initial acknowledgement within a few days. Please give the
maintainer a reasonable window to ship a fix before public disclosure.

## Security model

NexusAgent runs local tools and local CLI processes on your machine. It is a
convenience layer, **not a security boundary** between you and the code you
ask it to run.

- **API keys** are stored in the OS keychain (Windows Credential Manager, macOS
  Keychain, Linux libsecret). They are not written to the app's JSON state or
  `localStorage`. On Linux the keyring needs `secret-tool` and an unlocked
  Secret Service keyring; without it, saving keys fails instead of falling back
  to plaintext. The browser preview used for UI development is the exception:
  it has no keychain bridge and stores keys in `localStorage` only.
- **Local CLIs** (`claude`, `codex`, `codebuddy`, `copilot`, `opencode`,
  `cline`, `agy`) are executed as subprocesses with the permissions of your
  user account. NexusAgent passes flags for the selected permission mode, but
  the CLI's own sandboxing and approval rules still apply.
- **Approval bridge**: in Ask and Auto-edit modes, Claude Code, CodeBuddy, and
  Codex can ask NexusAgent before running a tool. The bridge listens only on
  `127.0.0.1` on an ephemeral port and requires a random per-run bearer token.
  Hook URLs and tokens are passed through the process environment, not argv.
  When the bridge is off, or a CLI does not support prompts, unapproved actions
  are denied by the CLI.
- **Permission modes** (`Plan`, `Ask`, `Auto-edit`, `Full auto`) control what
  NexusAgent's own tools and CLI flags allow. They are not an OS sandbox.
  `run_command` uses a bubblewrap sandbox only on Linux when `bwrap` is
  installed; elsewhere it relies on working-directory and path checks.
- **Secret-file protection** is best-effort: NexusAgent asks before most
  accesses to `.env`, key files, `.npmrc`, and shell commands that reference
  them, but this is not a guarantee for every route.
- **MCP servers** run local processes or connect to remote endpoints you
  configure. Only add servers you trust; they can execute code and receive
  tool arguments from the model.
- **Updates** are verified with a minisign public key embedded in the app, and
  the updater requires a signed version. Release assets include `.sha256`
  checksums and a combined `SHA256SUMS.txt`; verify them if you install
  manually.
- **Installer signing**: Windows Authenticode signing is used only when the
  release secrets are configured. macOS builds are not Developer ID signed or
  notarized. Expect SmartScreen or Gatekeeper warnings on unsigned builds and
  verify the checksums before running them.

## Out of scope

- Vulnerabilities that require the attacker to already control your user
  account, your terminal, or a local CLI/MCP server you configured.
- Prompt-injection attacks that only cause the model to take actions the
  configured permission mode already allows.
- Issues in third-party CLIs, models, or API providers.

## Known dependency advisories

- **`xlsx` 0.18.5 (high)** — GHSA-4r6h-8v6p-xvw6 (prototype pollution) and GHSA-5pgg-2g8v-p4x9
  (ReDoS). The npm package has no fixed release; it is used only to extract text from
  user-attached `.xlsx` files in the renderer. The weekly `Dependency audits` workflow
  allowlists exactly these two advisories (`.github/scripts/audit-deps.mjs`) and fails on
  any other high/critical production advisory. Replacing the library removes this exception.
