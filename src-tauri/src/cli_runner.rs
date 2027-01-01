use crate::approval_bridge::{
    ApprovalBridge, ApprovalDecision, HookKind, APPROVAL_REQUEST_EVENT, APPROVAL_SERVER_NAME,
    APPROVAL_TOOL_REF, HOOK_WAIT_SECONDS,
};
use crate::workspace_diff::{
    collect_modified_files, take_workspace_snapshot, ModifiedFileInfo, MAX_MODIFIED_RESULTS,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{watch, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Threshold above which prompts are piped over stdin to avoid OS arg-length limits.
const STDIN_PROMPT_THRESHOLD_BYTES: usize = 8_000;

/// Short positional prompt used by Cline when the full prompt is piped over stdin.
/// Cline's JSON mode rejects an empty positional prompt even with piped stdin, then
/// concatenates `${prompt}\n\n${pipedStdin}` — so this header satisfies the check
/// while keeping the full prompt off `cmd.exe` argv.
const CLINE_STDIN_HEADER: &str =
    "Follow the complete user task instructions provided below via standard input.";

#[derive(Clone, Default)]
pub struct CliRunnerState {
    cancellers: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    /// Cancellation channels for one-click CLI installs, keyed by install id.
    install_cancellers: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    active_pids: Arc<std::sync::Mutex<HashSet<u32>>>,
    mcp_temp_files: Arc<std::sync::Mutex<HashSet<PathBuf>>>,
    approval_bridges: Arc<std::sync::Mutex<HashMap<String, Arc<ApprovalBridge>>>>,
}

impl CliRunnerState {
    /// Cancels active runs and terminates remaining CLI process trees on app exit.
    pub(crate) async fn shutdown_all(&self) {
        let senders: Vec<watch::Sender<bool>> = {
            let mut map = self.cancellers.lock().await;
            let v: Vec<_> = map.values().cloned().collect();
            map.clear();
            v
        };
        for tx in senders {
            let _ = tx.send(true);
        }

        let install_senders: Vec<watch::Sender<bool>> = {
            let mut map = self.install_cancellers.lock().await;
            map.drain().map(|(_, tx)| tx).collect()
        };
        for tx in install_senders {
            let _ = tx.send(true);
        }

        let pids: Vec<u32> = {
            let mut set = self.active_pids.lock().unwrap_or_else(|e| e.into_inner());
            set.drain().collect()
        };
        for pid in pids {
            kill_pid_group_blocking(pid);
        }

        let files: Vec<PathBuf> = {
            let mut set = self
                .mcp_temp_files
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            set.drain().collect()
        };
        for f in files {
            let _ = std::fs::remove_file(f);
        }

        let bridges: Vec<Arc<ApprovalBridge>> = {
            let mut map = self
                .approval_bridges
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, bridge)| bridge).collect()
        };
        for bridge in bridges {
            bridge.cancel_all();
        }
    }
}

fn kill_pid_group_blocking(pid: u32) {
    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        if pid == 0 {
            return;
        }
        let pgid = -(pid as i32);
        // SAFETY: signals sent to the child's dedicated process group (process_group(0)).
        unsafe {
            kill(pgid, 15);
        }
        std::thread::sleep(Duration::from_millis(150));
        // SAFETY: final SIGKILL cleanup for any grandchildren still in the group.
        unsafe {
            kill(pgid, 9);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliCapabilities {
    pub model_flag: Option<String>,
    pub effort_flag: Option<String>,
    #[serde(default)]
    pub effort_values: Vec<String>,
    pub supports_stream_json: bool,
    pub supports_model_listing: bool,
    pub raw_help_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliModelInfo {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub effort_levels: Vec<String>,
    #[serde(default)]
    pub default_effort: Option<String>,
    /// Context window advertised by the installed CLI's model catalog, if any.
    #[serde(default)]
    pub context_window: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub provider: String,
    pub binary_name: String,
    pub resolved_path: Option<String>,
    pub installed: bool,
    pub version: Option<String>,
    pub login_command: String,
    pub auth_hint: String,
    /// One of: "signed_in" | "signed_out" | "unknown" | "error".
    #[serde(default)]
    pub auth: String,
    #[serde(default)]
    pub auth_detail: Option<String>,
    #[serde(default)]
    pub auth_method: Option<String>,
    #[serde(default)]
    pub login_expires_at: Option<String>,
    #[serde(default)]
    pub models: Vec<CliModelInfo>,
    #[serde(default)]
    pub models_error: Option<String>,
    #[serde(default)]
    pub capabilities: CliCapabilities,
    #[serde(default)]
    pub checked_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStreamPayload {
    pub session_id: String,
    pub provider: String,
    /// One of: "stdout" | "stderr" | "info" | "error" | "exit"
    pub stream: String,
    pub chunk: String,
    pub exit_code: Option<i32>,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliInvocationPreview {
    pub binary: String,
    pub args: Vec<String>,
    pub stdin_prompt: Option<String>,
    pub prompt_transport: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliRunResult {
    pub session_id: String,
    pub provider: String,
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub timed_out: bool,
    pub used_fallback: bool,
    pub started_new_session: bool,
    pub modified_files: Vec<ModifiedFileInfo>,
    pub modified_files_truncated: bool,
}

struct ProviderSpec {
    id: &'static str,
    default_bin: &'static str,
    login_args: &'static [&'static str],
    /// Sign-out command. When `logout_interactive` is true this command needs a
    /// terminal (provider picker / prompt) and the credential files are only
    /// cleared if no terminal can be opened. Empty means the CLI has no logout
    /// command and its credential files are cleared instead.
    logout_args: &'static [&'static str],
    logout_interactive: bool,
    auth_hint: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CliInvocation {
    args: Vec<String>,
    stdin_prompt: Option<String>,
}

fn provider_spec(provider: &str) -> Result<ProviderSpec, String> {
    match provider {
        "claude" => Ok(ProviderSpec {
            id: "claude",
            default_bin: "claude",
            login_args: &["auth", "login"],
            logout_args: &["auth", "logout"],
            logout_interactive: false,
            auth_hint: "Run `claude auth login` to sign in with your Claude subscription.",
        }),
        "codex" => Ok(ProviderSpec {
            id: "codex",
            default_bin: "codex",
            login_args: &["login"],
            logout_args: &["logout"],
            logout_interactive: false,
            auth_hint: "Run `codex login` to sign in with your ChatGPT / Codex subscription.",
        }),
        "antigravity" => Ok(ProviderSpec {
            id: "antigravity",
            default_bin: "agy",
            login_args: &["login"],
            logout_args: &["logout"],
            logout_interactive: false,
            auth_hint: "Run `agy login` (or configure custom CLI path in Settings).",
        }),
        "opencode" => Ok(ProviderSpec {
            id: "opencode",
            default_bin: "opencode",
            login_args: &["auth", "login"],
            logout_args: &["auth", "logout"],
            logout_interactive: true,
            auth_hint: "Run `opencode auth login` to connect your OpenCode provider account.",
        }),
        "copilot" => Ok(ProviderSpec {
            id: "copilot",
            default_bin: "copilot",
            login_args: &["login"],
            logout_args: &[],
            logout_interactive: false,
            auth_hint: "Run `copilot login` to sign in with your GitHub Copilot subscription.",
        }),
        "codebuddy" => Ok(ProviderSpec {
            id: "codebuddy",
            default_bin: "codebuddy",
            login_args: &[],
            logout_args: &[],
            logout_interactive: false,
            auth_hint: "Run `codebuddy`, then use `/login` (or set CODEBUDDY_API_KEY / CODEBUDDY_AUTH_TOKEN).",
        }),
        "cline" => Ok(ProviderSpec {
            id: "cline",
            default_bin: "cline",
            login_args: &["auth"],
            logout_args: &[],
            logout_interactive: false,
            auth_hint: "Run `cline auth` to sign in with your Cline provider account.",
        }),
        "gemini" => Ok(ProviderSpec {
            id: "gemini",
            default_bin: "gemini",
            login_args: &[],
            logout_args: &[],
            logout_interactive: false,
            auth_hint: "Run `gemini` and choose a Google account, or set GEMINI_API_KEY.",
        }),
        "kilo" => Ok(ProviderSpec {
            id: "kilo",
            default_bin: "kilo",
            login_args: &["auth", "login"],
            logout_args: &["auth", "logout"],
            logout_interactive: true,
            auth_hint: "Run `kilo auth login` to connect your Kilo Code provider account.",
        }),
        "pi" => Ok(ProviderSpec {
            id: "pi",
            default_bin: "pi",
            login_args: &[],
            logout_args: &["auth", "logout"],
            logout_interactive: true,
            auth_hint: "Run `pi` and use `/login`, or `pi auth login <provider>` to connect a provider.",
        }),
        "hermes" => Ok(ProviderSpec {
            id: "hermes",
            default_bin: "hermes",
            login_args: &["auth"],
            logout_args: &["logout"],
            logout_interactive: false,
            auth_hint: "Run `hermes setup` or `hermes model` to connect a provider and choose a model.",
        }),
        "cursor" => Ok(ProviderSpec {
            id: "cursor",
            default_bin: "cursor-agent",
            login_args: &["login"],
            logout_args: &["logout"],
            logout_interactive: false,
            auth_hint: "Run `cursor-agent login` to sign in with your Cursor account, or set CURSOR_API_KEY.",
        }),
        "grok" => Ok(ProviderSpec {
            id: "grok",
            default_bin: "grok",
            login_args: &["login"],
            // Grok Build has no non-interactive logout command documented;
            // sign-out clears ~/.grok/auth.json (see clear_cli_credentials).
            logout_args: &[],
            logout_interactive: false,
            auth_hint: "Run `grok login` to sign in with your Grok Build account, or set XAI_API_KEY.",
        }),
        other => Err(format!("Unsupported CLI provider: {other}")),
    }
}

fn candidate_filenames(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        let lower = name.to_lowercase();
        if lower.ends_with(".exe") || lower.ends_with(".cmd") || lower.ends_with(".bat") {
            return vec![name.to_string()];
        }
        let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".to_string());
        let mut names: Vec<String> = exts
            .split(';')
            .filter(|e| !e.trim().is_empty())
            .map(|e| format!("{name}{}", e.trim()))
            .collect();
        names.push(name.to_string());
        names
    }
    #[cfg(not(windows))]
    {
        vec![name.to_string()]
    }
}

/// Directories learned at runtime (for example npm's global bin folder after a
/// one-click install) that `resolve_binary` also searches. This lets a freshly
/// installed CLI be found even when the desktop app's PATH does not include it.
static EXTRA_SEARCH_DIRS: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

pub(crate) fn register_search_dir(dir: PathBuf) {
    if !dir.is_dir() {
        return;
    }
    let mut guard = match EXTRA_SEARCH_DIRS.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if !guard.iter().any(|existing| existing == &dir) {
        guard.push(dir);
    }
}

fn extra_search_dirs() -> Vec<PathBuf> {
    match EXTRA_SEARCH_DIRS.lock() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

fn common_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }

    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let h = PathBuf::from(home);
        dirs.push(h.join(".local").join("bin"));
        dirs.push(h.join(".npm-global").join("bin"));
        dirs.push(h.join(".cargo").join("bin"));
        dirs.push(h.join(".bun").join("bin"));
        dirs.push(h.join(".nvm").join("current").join("bin"));
        #[cfg(windows)]
        {
            dirs.push(h.join("AppData").join("Roaming").join("npm"));
            dirs.push(h.join("AppData").join("Local").join("Programs"));
            dirs.push(h.join("AppData").join("Local").join("agy").join("bin"));
        }
    }

    #[cfg(unix)]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }

    // Learned directories come last so an explicit PATH entry still wins.
    dirs.extend(extra_search_dirs());
    dirs
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    meta.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file())
}

pub(crate) fn resolve_binary(binary_name: &str, custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        if is_executable_file(&p) {
            return Some(p);
        }
        // Also allow a bare command name entered in custom path settings
        if !custom.contains('/') && !custom.contains('\\') {
            for dir in common_search_dirs() {
                for candidate in candidate_filenames(custom) {
                    let full = dir.join(candidate);
                    if is_executable_file(&full) {
                        return Some(full);
                    }
                }
            }
        }
        return None;
    }

    for dir in common_search_dirs() {
        for candidate in candidate_filenames(binary_name) {
            let full = dir.join(candidate);
            if is_executable_file(&full) {
                return Some(full);
            }
        }
    }
    None
}

pub(crate) fn resolve_provider_binary(
    provider: &str,
    default_bin: &str,
    custom: Option<&str>,
) -> Option<PathBuf> {
    let aliases: &[&str] = match provider {
        "antigravity" => &["antigravity"],
        "codebuddy" => &["cbc"],
        // The Cursor installer publishes the same program as `cursor-agent`
        // and the legacy `agent` name.
        "cursor" => &["agent"],
        _ => &[],
    };
    resolve_binary(default_bin, custom).or_else(|| {
        if custom.map(str::trim).unwrap_or("").is_empty() {
            aliases.iter().find_map(|name| resolve_binary(name, None))
        } else {
            None
        }
    })
}

pub(crate) fn configure_command(binary: &Path, args: &[String]) -> Command {
    #[cfg(windows)]
    let mut cmd = {
        // Invoke `.cmd`/`.bat` shims directly so Rust std's audited batch argument
        // escaping applies (manual `cmd /C` bypasses it and misparses `&`, `|`, `%`).
        let mut c = Command::new(binary);
        c.args(args);
        c
    };

    #[cfg(not(windows))]
    let cmd = {
        let mut c = Command::new(binary);
        c.args(args);
        c
    };

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd
}

pub(crate) async fn kill_process_tree(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        let pgid = -(pid as i32);
        // SAFETY: the child is spawned with process_group(0), so its pid is
        // the process-group id and a negative pid signals the whole tree.
        unsafe {
            kill(pgid, 15);
        }

        let exited = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
        if exited.is_err() {
            unsafe {
                kill(pgid, 9);
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
        } else {
            // The group leader exited, but grandchildren that ignored SIGTERM
            // may still be running in the same process group.
            unsafe {
                kill(pgid, 9);
            }
        }
        return;
    }

    #[cfg(windows)]
    if let Some(pid) = child.id() {
        let mut tk = Command::new("taskkill");
        tk.args(["/T", "/F", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = tk.status().await;
    }

    let _ = child.kill().await;
    let _ = child.wait().await;
}

async fn probe_version(binary: &Path) -> Option<String> {
    probe_version_with_timeout(binary, 2500).await
}

async fn probe_version_with_timeout(binary: &Path, timeout_ms: u64) -> Option<String> {
    let mut cmd = configure_command(binary, &["--version".to_string()]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let output = tokio::time::timeout(Duration::from_millis(timeout_ms), cmd.output())
        .await
        .ok()?
        .ok()?;

    let raw = if !output.stdout.is_empty() {
        String::from_utf8_lossy(&output.stdout).to_string()
    } else {
        String::from_utf8_lossy(&output.stderr).to_string()
    };

    raw.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|s| s.chars().take(80).collect())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn env_non_empty(name: &str) -> bool {
    std::env::var(name)
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
}

/// First non-empty environment variable from a list, for provider credentials
/// supplied through the shell or a proxy configuration instead of a login file.
fn first_env_auth(names: &[&'static str]) -> Option<&'static str> {
    for name in names {
        if env_non_empty(name) {
            return Some(*name);
        }
    }
    None
}

struct ProbeOutput {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl ProbeOutput {
    fn success(&self) -> bool {
        self.code == Some(0)
    }

    fn combined(&self) -> String {
        if self.stdout.trim().is_empty() {
            self.stderr.clone()
        } else if self.stderr.trim().is_empty() {
            self.stdout.clone()
        } else {
            format!("{}\n{}", self.stdout, self.stderr)
        }
    }
}

async fn run_command_probe(mut cmd: Command, timeout_ms: u64) -> Option<ProbeOutput> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_millis(timeout_ms), cmd.output())
        .await
        .ok()?
        .ok()?;
    Some(ProbeOutput {
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
    })
}

/// Runs a short, non-interactive probe command (never prompts, never blocks).
async fn run_probe(binary: &Path, args: &[&str], timeout_ms: u64) -> Option<ProbeOutput> {
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_string()).collect();
    let cmd = configure_command(binary, &args);
    run_command_probe(cmd, timeout_ms).await
}

/// Builds a command for npm with its own directory prepended to PATH. npm's
/// shims start with `#!/usr/bin/env node`, so node has to be findable even when
/// npm itself was located outside the app's PATH (nvm, asdf, fnm, volta).
fn npm_command(npm_path: &Path, args: &[String]) -> Command {
    let mut cmd = configure_command(npm_path, args);
    if let Some(bin_dir) = npm_path.parent() {
        let current = std::env::var_os("PATH").unwrap_or_default();
        let mut dirs = vec![bin_dir.to_path_buf()];
        dirs.extend(std::env::split_paths(&current));
        if let Ok(joined) = std::env::join_paths(dirs) {
            cmd.env("PATH", joined);
        }
    }
    cmd
}

async fn run_npm_probe(npm: &Path, args: &[&str], timeout_ms: u64) -> Option<ProbeOutput> {
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_string()).collect();
    run_command_probe(npm_command(npm, &args), timeout_ms).await
}

fn first_meaningful_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .rfind(|line| {
            !line.is_empty()
                && !line.starts_with("WARNING")
                && !line.starts_with("warning:")
                && !line.starts_with("Fetching")
        })
        .map(|line| line.chars().take(180).collect())
}

fn is_json_secret_key(key: &str) -> bool {
    let lower = key.to_lowercase();
    lower.contains("token")
        || lower.contains("apikey")
        || lower.contains("api_key")
        || lower.contains("oauth")
        || lower.contains("credential")
        || lower.contains("secret")
        || lower.contains("password")
        || lower == "key"
        || lower.ends_with("key")
}

fn json_has_secret(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => map.iter().any(|(key, val)| {
            let non_empty = val.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false);
            (is_json_secret_key(key) && non_empty) || json_has_secret(val)
        }),
        serde_json::Value::Array(items) => items.iter().any(json_has_secret),
        _ => false,
    }
}

/// Removes secret-looking string fields from a JSON document in place.
/// Returns true when anything was removed. Used to sign out of Cline without
/// deleting its model/provider configuration.
fn scrub_json_secrets(value: &mut serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => {
            let mut changed = false;
            let keys: Vec<String> = map.keys().cloned().collect();
            for key in keys {
                let is_secret_value = matches!(
                    map.get(&key),
                    Some(serde_json::Value::String(text)) if !text.trim().is_empty()
                );
                if is_secret_value && is_json_secret_key(&key) {
                    map.remove(&key);
                    changed = true;
                } else if let Some(child) = map.get_mut(&key) {
                    if scrub_json_secrets(child) {
                        changed = true;
                    }
                }
            }
            changed
        }
        serde_json::Value::Array(items) => {
            let mut changed = false;
            for item in items.iter_mut() {
                if scrub_json_secrets(item) {
                    changed = true;
                }
            }
            changed
        }
        _ => false,
    }
}

fn scrub_cline_providers_file(path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    if !scrub_json_secrets(&mut value) {
        return false;
    }
    let Ok(rendered) = serde_json::to_string_pretty(&value) else {
        return false;
    };
    std::fs::write(path, rendered).is_ok()
}

fn json_file_has_secret(path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed == "{}" || trimmed == "[]" {
        return false;
    }
    match serde_json::from_str::<serde_json::Value>(trimmed) {
        Ok(value) => json_has_secret(&value),
        Err(_) => true,
    }
}

fn is_effort_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 16
        && token
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

fn section_end(rest: &str) -> usize {
    let bytes = rest.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'-' && j > i + 1 {
                return i;
            }
        }
        i += 1;
    }
    rest.len()
}

/// Returns the help block that starts at the line documenting `flag`.
fn flag_section<'a>(help: &'a str, flag: &str) -> &'a str {
    let mut offset = 0usize;
    for line in help.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let at_start = trimmed.starts_with(flag)
            && trimmed[flag.len()..]
                .chars()
                .next()
                .map(|c| c.is_whitespace() || c == '<' || c == '[')
                .unwrap_or(true);
        let inline = trimmed.starts_with('-')
            && (trimmed.contains(&format!("{flag} "))
                || trimmed.contains(&format!("{flag}<"))
                || trimmed.contains(&format!("{flag}=")));
        if at_start || inline {
            let rest = &help[offset..];
            let after = rest.get(flag.len()..).unwrap_or("");
            let end = section_end(after).min(900);
            return rest.get(..flag.len() + end).unwrap_or(rest);
        }
        offset += line.len();
    }
    ""
}

fn extract_effort_values(help: &str, flag: &str) -> Vec<String> {
    let section = flag_section(help, flag);
    if section.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<String> = Vec::new();
    if let Some(pos) = section.find("[possible values:") {
        let rest = &section[pos + "[possible values:".len()..];
        if let Some(end) = rest.find(']') {
            for part in rest[..end].split(',') {
                let value = part
                    .trim()
                    .trim_matches(|c| c == '`' || c == '"' || c == '\'')
                    .to_lowercase();
                if is_effort_token(&value) {
                    out.push(value);
                }
            }
        }
    }
    if out.is_empty() {
        let mut search_from = 0usize;
        while let Some(rel_start) = section[search_from..].find('(') {
            let start = search_from + rel_start;
            let rest = &section[start + 1..];
            let Some(rel_end) = rest.find(')') else {
                break;
            };
            let inner = &rest[..rel_end];
            let separator = if inner.contains('|') { '|' } else { ',' };
            let tokens: Vec<String> = inner
                .split(separator)
                .map(|part| {
                    part.trim()
                        .trim_matches(|c| c == '`' || c == '"' || c == '\'')
                        .to_lowercase()
                })
                .filter(|part| !part.is_empty())
                .collect();
            if tokens.len() >= 2 && tokens.iter().all(|token| is_effort_token(token)) {
                out = tokens;
                break;
            }
            search_from = start + 1;
        }
    }
    if out.is_empty() {
        let lower = section.to_lowercase();
        for word in lower.split(|c: char| {
            c.is_whitespace() || matches!(c, '(' | ')' | ',' | '.' | '[' | ']' | '`' | '"' | '\'')
        }) {
            if word.contains('|') {
                let tokens: Vec<String> = word
                    .split('|')
                    .filter(|part| !part.is_empty())
                    .map(String::from)
                    .collect();
                if tokens.len() >= 2 && tokens.iter().all(|token| is_effort_token(token)) {
                    out = tokens;
                    break;
                }
            }
        }
    }
    // "Set thinking level: off, minimal, low, ..." style descriptions (Pi).
    if out.is_empty() {
        for line in section.lines() {
            let Some(pos) = line.find(':') else {
                continue;
            };
            let tokens: Vec<String> = line[pos + 1..]
                .split(',')
                .map(|part| {
                    part.trim()
                        .trim_matches(|c| c == '`' || c == '"' || c == '\'')
                        .trim_end_matches('.')
                        .to_lowercase()
                })
                .filter(|part| !part.is_empty())
                .collect();
            if tokens.len() >= 2 && tokens.iter().all(|token| is_effort_token(token)) {
                out = tokens;
                break;
            }
        }
    }
    let mut deduped: Vec<String> = Vec::new();
    for value in out {
        if !deduped.contains(&value) {
            deduped.push(value);
        }
    }
    deduped
}

fn parse_quoted_model_aliases(help: &str) -> Vec<CliModelInfo> {
    let section = flag_section(help, "--model");
    if section.is_empty() {
        return Vec::new();
    }
    let mut models: Vec<CliModelInfo> = Vec::new();
    let mut chars = section.char_indices().peekable();
    while let Some((_, ch)) = chars.next() {
        if ch != '\'' {
            continue;
        }
        let mut token = String::new();
        let mut closed = false;
        for (_, next) in chars.by_ref() {
            if next == '\'' {
                closed = true;
                break;
            }
            if token.len() > 48 {
                break;
            }
            token.push(next);
        }
        let token = token.trim().to_string();
        let valid = closed
            && token.len() >= 2
            && token
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '[' | ']'));
        if valid && !models.iter().any(|m| m.id == token) {
            models.push(CliModelInfo {
                id: token.clone(),
                label: Some(token),
                effort_levels: Vec::new(),
                default_effort: None,
                context_window: None,
            });
        }
    }
    models
}

fn parse_codebuddy_models(help: &str) -> Vec<CliModelInfo> {
    let section = flag_section(help, "--model");
    let Some(pos) = section.find("Currently supported:") else {
        return Vec::new();
    };
    let rest = &section[pos + "Currently supported:".len()..];
    let Some(open) = rest.find('(') else {
        return Vec::new();
    };
    let after = &rest[open + 1..];
    let Some(close) = after.find(')') else {
        return Vec::new();
    };
    let mut models: Vec<CliModelInfo> = Vec::new();
    for part in after[..close].split(',') {
        let id = part.trim().to_string();
        let valid = !id.is_empty()
            && id.len() <= 80
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':'));
        if valid && !models.iter().any(|m| m.id == id) {
            models.push(CliModelInfo {
                id: id.clone(),
                label: Some(id),
                effort_levels: Vec::new(),
                default_effort: None,
                context_window: None,
            });
        }
    }
    models
}

fn parse_copilot_models(help: &str) -> Vec<CliModelInfo> {
    let mut models = vec![CliModelInfo {
        id: "auto".to_string(),
        label: Some("Auto (Copilot chooses)".to_string()),
        effort_levels: Vec::new(),
        default_effort: None,
        context_window: None,
    }];
    let mut rest = help;
    while let Some(pos) = rest.find("--model ") {
        let after = &rest[pos + "--model ".len()..];
        let token = after.split_whitespace().next().unwrap_or("");
        let clean = token.trim_matches(|c| c == '\'' || c == '"' || c == '`');
        let valid = !clean.is_empty()
            && !clean.starts_with('<')
            && clean.len() <= 80
            && clean
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'));
        if valid && !models.iter().any(|m| m.id == clean) {
            models.push(CliModelInfo {
                id: clean.to_string(),
                label: Some(clean.to_string()),
                effort_levels: Vec::new(),
                default_effort: None,
                context_window: None,
            });
        }
        rest = &after[token.len()..];
    }
    models
}

fn parse_codex_models(raw: &str) -> Vec<CliModelInfo> {
    let Some(start) = raw.find('{') else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw[start..]) else {
        return Vec::new();
    };
    let Some(list) = value.get("models").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut models: Vec<CliModelInfo> = Vec::new();
    for entry in list {
        let Some(id) = entry
            .get("slug")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        if models.iter().any(|m| m.id == id) {
            continue;
        }
        let effort_levels = entry
            .get("supported_reasoning_levels")
            .and_then(|v| v.as_array())
            .map(|levels| {
                levels
                    .iter()
                    .filter_map(|level| {
                        level
                            .get("effort")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                    })
                    .collect::<Vec<String>>()
            })
            .unwrap_or_default();
        let default_effort = entry
            .get("default_reasoning_level")
            .and_then(|v| v.as_str())
            .map(String::from);
        let label = entry
            .get("display_name")
            .and_then(|v| v.as_str())
            .map(String::from);
        let context_window = entry
            .get("context_window")
            .and_then(|v| v.as_u64())
            .map(|n| n.to_string());
        models.push(CliModelInfo {
            id: id.to_string(),
            label,
            effort_levels,
            default_effort,
            context_window,
        });
    }
    models
}

fn is_valid_opencode_model_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 120
        && token.contains('/')
        && !token.contains(char::is_whitespace)
        && !token.starts_with("Error")
        && !token.starts_with("Fetching")
        && token.chars().all(|c| {
            // Kilo prefixes alias ids with `~` (e.g. `kilo/~anthropic/claude-sonnet-latest`).
            c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '@' | '~')
        })
}

fn opencode_model_from_json(id: String, obj: &serde_json::Value) -> CliModelInfo {
    let label = obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let mut effort_levels = obj
        .get("variants")
        .and_then(|v| v.as_object())
        .map(|map| map.keys().cloned().collect::<Vec<String>>())
        .unwrap_or_default();
    sort_effort_levels(&mut effort_levels);
    let context_window = obj
        .get("limit")
        .and_then(|v| v.get("context"))
        .and_then(|v| v.as_u64())
        .map(|n| n.to_string());
    CliModelInfo {
        id,
        label,
        effort_levels,
        default_effort: None,
        context_window,
    }
}

/// Canonical effort ordering so catalogs built from JSON objects (Kilo/OpenCode
/// variants) display low → high regardless of key order.
fn sort_effort_levels(levels: &mut [String]) {
    let rank = |level: &str| -> usize {
        match level.to_lowercase().as_str() {
            "off" | "none" => 0,
            "minimal" => 1,
            "low" => 2,
            "medium" => 3,
            "high" => 4,
            "xhigh" | "extra-high" => 5,
            "max" => 6,
            "ultra" => 7,
            _ => 100,
        }
    };
    levels.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.cmp(b)));
}

/// Formats a token count like the frontend's `formatContextWindowSize` ("1M", "200k").
fn format_context_tokens(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        let millions = (tokens as f64 / 1_000_000.0 * 100.0).round() / 100.0;
        let text = if (millions.fract()).abs() < f64::EPSILON {
            format!("{}", millions as u64)
        } else {
            let raw = format!("{millions:.2}");
            raw.trim_end_matches('0').trim_end_matches('.').to_string()
        };
        format!("{text}M")
    } else if tokens >= 1_000 {
        format!("{}k", (tokens as f64 / 1_000.0).round() as u64)
    } else {
        tokens.to_string()
    }
}

fn gemini_model_from_json(obj: &serde_json::Value) -> Option<CliModelInfo> {
    let id = obj
        .get("modelId")
        .and_then(|v| v.as_str())
        .or_else(|| obj.get("id").and_then(|v| v.as_str()))
        .or_else(|| obj.get("name").and_then(|v| v.as_str()))?
        .trim();
    if id.is_empty() {
        return None;
    }
    let label = obj
        .get("displayName")
        .and_then(|v| v.as_str())
        .or_else(|| obj.get("name").and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != id)
        .map(String::from);
    let context_window = obj
        .get("contextLimits")
        .and_then(|v| v.get("inputTokens"))
        .and_then(|v| v.as_u64())
        .filter(|n| *n > 0)
        .map(format_context_tokens);
    Some(CliModelInfo {
        id: id.to_string(),
        label,
        effort_levels: Vec::new(),
        default_effort: None,
        context_window,
    })
}

/// Parses `gemini --list-models -o json` (an array of model objects, or an
/// object with a `models` array). Returns empty when the output is not JSON.
fn parse_gemini_models(output: &str) -> Vec<CliModelInfo> {
    let trimmed = output.trim();
    let Some(start) = trimmed.find(['[', '{']) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&trimmed[start..]) else {
        return Vec::new();
    };
    let items: Vec<&serde_json::Value> = match &value {
        serde_json::Value::Array(arr) => arr.iter().collect(),
        serde_json::Value::Object(map) => map
            .get("models")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut models: Vec<CliModelInfo> = Vec::new();
    for item in items {
        if let Some(model) = gemini_model_from_json(item) {
            if !models.iter().any(|m| m.id == model.id) {
                models.push(model);
            }
        }
        if models.len() >= 300 {
            break;
        }
    }
    models
}

/// Fallback for older Gemini builds without `-o json`: parses the plain
/// `Available Gemini Models:` table (`id (label)` + `Context limit: N input tokens`).
fn parse_gemini_text_models(output: &str) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();
    let mut current: Option<CliModelInfo> = None;
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if let Some(model) = current.take() {
                models.push(model);
            }
            continue;
        }
        if line.starts_with(' ') || line.starts_with('\t') {
            if let (Some(model), Some(rest)) =
                (current.as_mut(), trimmed.strip_prefix("Context limit:"))
            {
                if model.context_window.is_none() {
                    if let Some(number) = rest.split_whitespace().next() {
                        let digits: String =
                            number.chars().filter(|c| c.is_ascii_digit()).collect();
                        if let Ok(tokens) = digits.parse::<u64>() {
                            if tokens > 0 {
                                model.context_window = Some(format_context_tokens(tokens));
                            }
                        }
                    }
                }
            }
            continue;
        }
        if let Some(model) = current.take() {
            models.push(model);
        }
        if let Some(open) = trimmed.find('(') {
            if trimmed.ends_with(')') {
                let id = trimmed[..open].trim();
                let label = trimmed[open + 1..trimmed.len() - 1].trim();
                if !id.is_empty() && !id.contains(char::is_whitespace) {
                    current = Some(CliModelInfo {
                        id: id.to_string(),
                        label: if label.is_empty() || label == id {
                            None
                        } else {
                            Some(label.to_string())
                        },
                        effort_levels: Vec::new(),
                        default_effort: None,
                        context_window: None,
                    });
                    continue;
                }
            }
        }
        current = None;
    }
    if let Some(model) = current.take() {
        models.push(model);
    }
    models.truncate(300);
    models
}

/// Normalizes Pi's context column ("1.0M", "200K", "128K") to the UI's format.
fn normalize_context_text(raw: &str) -> Option<String> {
    let value = raw.trim();
    if value.is_empty() || value == "-" || value.eq_ignore_ascii_case("n/a") {
        return None;
    }
    let lower = value.to_lowercase();
    let trim_number = |n: f64, decimals: f64| -> Option<String> {
        if !n.is_finite() || n <= 0.0 {
            return None;
        }
        let rounded = (n * decimals).round() / decimals;
        if (rounded.fract()).abs() < f64::EPSILON {
            Some(format!("{}", rounded as u64))
        } else {
            Some(format!("{rounded}"))
        }
    };
    if let Some(num) = lower.strip_suffix('m') {
        return trim_number(num.parse().ok()?, 100.0).map(|n| format!("{n}M"));
    }
    if let Some(num) = lower.strip_suffix('k') {
        return trim_number(num.parse().ok()?, 10.0).map(|n| format!("{n}k"));
    }
    if lower.chars().all(|c| c.is_ascii_digit()) {
        return lower.parse::<u64>().ok().map(format_context_tokens);
    }
    None
}

/// Splits a fixed-width CLI table row on runs of two or more spaces.
fn split_table_columns(line: &str) -> Vec<String> {
    let mut cols: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut spaces = 0usize;
    for ch in line.chars() {
        if ch == ' ' || ch == '\t' {
            spaces += 1;
            continue;
        }
        if spaces >= 2 && !current.is_empty() {
            cols.push(current.trim().to_string());
            current.clear();
        } else if spaces == 1 && !current.is_empty() {
            current.push(' ');
        }
        spaces = 0;
        current.push(ch);
    }
    if !current.trim().is_empty() {
        cols.push(current.trim().to_string());
    }
    cols
}

/// Parses the table printed by `pi --list-models`:
/// `provider  model  context  max-out  thinking  images`.
fn parse_pi_models(output: &str) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();
    let mut saw_header = false;
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols = split_table_columns(line.trim_end());
        if cols.len() >= 4
            && cols[0].eq_ignore_ascii_case("provider")
            && cols[1].eq_ignore_ascii_case("model")
        {
            saw_header = true;
            continue;
        }
        if !saw_header || cols.len() < 4 {
            continue;
        }
        let provider = cols[0].trim();
        let model = cols[1].trim();
        if provider.is_empty()
            || model.is_empty()
            || provider.contains(char::is_whitespace)
            || model.contains(char::is_whitespace)
        {
            continue;
        }
        let id = format!("{provider}/{model}");
        if models.iter().any(|m| m.id == id) {
            continue;
        }
        models.push(CliModelInfo {
            id,
            label: None,
            effort_levels: Vec::new(),
            default_effort: None,
            context_window: normalize_context_text(&cols[2]),
        });
        if models.len() >= 500 {
            break;
        }
    }
    models
}

/// Parses both `opencode models` (plain `provider/model` lines) and
/// `opencode models --verbose` (a header line followed by a pretty JSON object
/// with the display name, reasoning variants, and context limit). Kilo Code's
/// `kilo models --verbose` emits the same shape.
fn push_unique_opencode_model(models: &mut Vec<CliModelInfo>, model: CliModelInfo) {
    if models.len() < 500 && !models.iter().any(|m| m.id == model.id) {
        models.push(model);
    }
}

fn parse_opencode_models(output: &str) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();
    let mut pending_id: Option<String> = None;
    let mut block = String::new();
    let mut in_block = false;

    let flush_pending_plain = |models: &mut Vec<CliModelInfo>, pending: &mut Option<String>| {
        if let Some(id) = pending.take() {
            if models.len() < 500 && !models.iter().any(|m| m.id == id) {
                models.push(CliModelInfo {
                    id,
                    label: None,
                    effort_levels: Vec::new(),
                    default_effort: None,
                    context_window: None,
                });
            }
        }
    };

    for line in output.lines() {
        if in_block {
            block.push('\n');
            block.push_str(line);
            let root_closed =
                line.trim_end() == "}" && !line.starts_with(' ') && !line.starts_with('\t');
            if root_closed {
                if let (Some(id), Ok(obj)) = (
                    pending_id.clone(),
                    serde_json::from_str::<serde_json::Value>(&block),
                ) {
                    pending_id = None;
                    push_unique_opencode_model(&mut models, opencode_model_from_json(id, &obj));
                }
                block.clear();
                in_block = false;
            }
            continue;
        }
        let trimmed = line.trim();
        if trimmed.starts_with('{') {
            if let (Some(id), Ok(obj)) = (
                pending_id.clone(),
                serde_json::from_str::<serde_json::Value>(trimmed),
            ) {
                pending_id = None;
                push_unique_opencode_model(&mut models, opencode_model_from_json(id, &obj));
            } else {
                in_block = true;
                block.clear();
                block.push_str(line);
            }
            continue;
        }
        if is_valid_opencode_model_token(trimmed) {
            flush_pending_plain(&mut models, &mut pending_id);
            pending_id = Some(trimmed.to_string());
        }
    }
    flush_pending_plain(&mut models, &mut pending_id);
    models
}

/// Effort tiers Antigravity CLI appends to model slugs (`<model>-<effort>`).
const AGY_EFFORT_LEVELS: &[&str] = &["none", "low", "medium", "high", "xhigh", "max"];

/// Splits an Antigravity model slug such as `gemini-4-neon-high` into its base
/// model (`gemini-4-neon`) and effort tier (`high`). Returns the slug unchanged
/// when it carries no effort suffix (e.g. fixed models like `gemini-pro-orchestrator`).
fn split_agy_effort_slug(id: &str) -> (&str, Option<&str>) {
    if let Some((base, suffix)) = id.rsplit_once('-') {
        let lower = suffix.to_ascii_lowercase();
        if !base.is_empty() && AGY_EFFORT_LEVELS.contains(&lower.as_str()) {
            return (base, Some(suffix));
        }
    }
    (id, None)
}

/// `Gemini 4 Neon (High)` → `Gemini 4 Neon`. Labels without an effort suffix are
/// kept as-is.
fn agy_variant_base_label(label: &str) -> String {
    let trimmed = label.trim();
    if let Some(open) = trimmed.rfind('(') {
        if trimmed.ends_with(')') && open + 1 < trimmed.len() - 1 {
            let inner = trimmed[open + 1..trimmed.len() - 1]
                .trim()
                .to_ascii_lowercase();
            let normalized = inner.replace(['-', '_'], " ");
            if AGY_EFFORT_LEVELS.contains(&normalized.as_str()) || normalized == "extra high" {
                let base = trimmed[..open].trim();
                if !base.is_empty() {
                    return base.to_string();
                }
            }
        }
    }
    trimmed.to_string()
}

/// Parses `agy models`, which lists `<model>-<effort>` slugs with a human label
/// on each line (e.g. `gemini-4-neon-high   Gemini 4 Neon (High)`). Effort
/// variants of the same model are grouped into one base model with its effort
/// tiers, so the UI offers one model entry plus the effort dropdown instead of
/// dozens of suffixed slugs (passing a suffixed slug and `--effort` together
/// makes agy reject the run).
fn parse_agy_models(output: &str) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("Error")
            || trimmed.starts_with("Fetching")
            || trimmed.starts_with("Please")
            || trimmed.ends_with(':')
        {
            continue;
        }
        let clean_line = trimmed.trim_start_matches(['●', '•', '-', ' ', '\t']);
        let mut parts = clean_line.splitn(2, char::is_whitespace);
        let token = parts.next().unwrap_or("");
        let clean = token.trim_matches(|c| c == '●' || c == '•' || c == '-');
        let label = parts
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let valid = !clean.is_empty()
            && clean.len() <= 80
            && clean.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '@')
            });
        if !valid {
            continue;
        }
        let (base, effort) = split_agy_effort_slug(clean);
        if let Some(tier) = effort {
            let tier = tier.to_ascii_lowercase();
            let display = label.as_deref().map(agy_variant_base_label);
            if let Some(existing) = models.iter_mut().find(|m| m.id == base) {
                if !existing.effort_levels.contains(&tier) {
                    existing.effort_levels.push(tier);
                }
                if existing.label.is_none() {
                    existing.label = display;
                }
            } else {
                models.push(CliModelInfo {
                    id: base.to_string(),
                    label: display,
                    effort_levels: vec![tier],
                    default_effort: None,
                    context_window: None,
                });
            }
        } else if !models.iter().any(|m| m.id == clean) {
            models.push(CliModelInfo {
                id: clean.to_string(),
                label,
                effort_levels: Vec::new(),
                default_effort: None,
                context_window: None,
            });
        }
        if models.len() >= 200 {
            break;
        }
    }
    for model in &mut models {
        sort_effort_levels(&mut model.effort_levels);
        if model.default_effort.is_none() && !model.effort_levels.is_empty() {
            // `agy models` does not flag the default tier; Antigravity documents
            // High as the family default, with the highest available tier as a
            // fallback when a model has no High variant.
            model.default_effort = if model.effort_levels.iter().any(|l| l == "high") {
                Some("high".to_string())
            } else {
                model
                    .effort_levels
                    .iter()
                    .rev()
                    .find(|l| l.as_str() != "none")
                    .cloned()
            };
        }
    }
    models
}

fn push_cline_model(models: &mut Vec<CliModelInfo>, model: CliModelInfo) {
    if !model.id.is_empty() && models.len() < 500 && !models.iter().any(|m| m.id == model.id) {
        models.push(model);
    }
}

fn read_cline_models() -> Vec<CliModelInfo> {
    let Some(home) = home_dir() else {
        return Vec::new();
    };
    let dir = home.join(".cline").join("data").join("settings");
    let models_json = std::fs::read_to_string(dir.join("models.json")).ok();
    let providers_json = std::fs::read_to_string(dir.join("providers.json")).ok();
    parse_cline_models(models_json.as_deref(), providers_json.as_deref())
}

/// Parses Cline's `models.json` (custom model registry, Cline CLI 3.x) and
/// `providers.json` (active model per provider) into one model list.
fn parse_cline_models(
    models_json: Option<&str>,
    providers_json: Option<&str>,
) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();

    // Cline CLI 3.x custom model registry:
    // { "version": 1, "providers": { "<provider>": { "provider": {...},
    //   "models": { "<id>": { "id", "name", "contextWindow", ... } } } } }
    if let Some(text) = models_json {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
            if let Some(providers) = value.get("providers").and_then(|v| v.as_object()) {
                for entry in providers.values() {
                    let entries: Vec<(Option<String>, &serde_json::Value)> =
                        match entry.get("models") {
                            Some(serde_json::Value::Object(map)) => map
                                .iter()
                                .map(|(id, model)| (Some(id.clone()), model))
                                .collect(),
                            Some(serde_json::Value::Array(items)) => {
                                items.iter().map(|model| (None, model)).collect()
                            }
                            _ => Vec::new(),
                        };
                    for (key_id, model) in entries {
                        let id = model
                            .get("id")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                            .or(key_id)
                            .unwrap_or_default();
                        if id.is_empty() {
                            continue;
                        }
                        let label = model
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                            .or_else(|| Some(id.clone()));
                        let context_window = model
                            .get("contextWindow")
                            .or_else(|| model.get("context_window"))
                            .and_then(|v| v.as_u64())
                            .filter(|n| *n > 0)
                            .map(|n| n.to_string());
                        push_cline_model(
                            &mut models,
                            CliModelInfo {
                                id,
                                label,
                                effort_levels: Vec::new(),
                                default_effort: None,
                                context_window,
                            },
                        );
                    }
                }
            }
        }
    }

    // Active model per provider from providers.json (what `cline auth` selected).
    if let Some(text) = providers_json {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
            if let Some(providers) = value.get("providers").and_then(|v| v.as_object()) {
                for (provider, entry) in providers {
                    let settings = entry.get("settings").unwrap_or(entry);
                    let Some(model) = settings
                        .get("model")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    else {
                        continue;
                    };
                    push_cline_model(
                        &mut models,
                        CliModelInfo {
                            id: model.to_string(),
                            label: Some(format!("{model} ({provider})")),
                            effort_levels: Vec::new(),
                            default_effort: None,
                            context_window: None,
                        },
                    );
                }
            }
        }
    }
    models
}

struct AuthInfo {
    state: &'static str,
    detail: Option<String>,
    method: Option<String>,
    expires_at: Option<String>,
}

impl AuthInfo {
    fn new(state: &'static str) -> Self {
        Self {
            state,
            detail: None,
            method: None,
            expires_at: None,
        }
    }

    fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    fn method(mut self, method: impl Into<String>) -> Self {
        self.method = Some(method.into());
        self
    }
}

/// True when a CLI rejected the probe command itself (old version, renamed
/// subcommand) rather than reporting a real signed-out state.
fn looks_like_unsupported_probe(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("unknown command")
        || lower.contains("unknown option")
        || lower.contains("unknown flag")
        || lower.contains("unrecognized")
        || lower.contains("unexpected argument")
        || lower.contains("invalid subcommand")
        || lower.contains("not a recognized")
        || lower.contains("usage:")
}

async fn probe_claude_auth(bin: &Path) -> AuthInfo {
    if let Some(out) = run_probe(bin, &["auth", "status"], 6000).await {
        if let Some(start) = out.stdout.find('{') {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&out.stdout[start..]) {
                match value.get("loggedIn").and_then(|v| v.as_bool()) {
                    Some(true) => {
                        let raw_method = value
                            .get("authMethod")
                            .and_then(|v| v.as_str())
                            .unwrap_or("claude.ai");
                        let method = match raw_method {
                            "claude.ai" => "Claude account",
                            "oauth_token" => "Claude subscription",
                            "api_key" => "Anthropic API key",
                            "api_key_helper" => "API key helper",
                            "third_party" => "Third-party provider",
                            other if !other.is_empty() => other,
                            _ => "Claude account",
                        };
                        let mut info = AuthInfo::new("signed_in")
                            .detail(format!("Signed in with {method}"))
                            .method(method);
                        info.expires_at = value
                            .get("loginExpiresAt")
                            .and_then(|v| v.as_str())
                            .map(String::from);
                        return info;
                    }
                    Some(false) => {
                        return AuthInfo::new("signed_out").detail("Not signed in");
                    }
                    None => {}
                }
            }
        }
        if out.success() {
            return AuthInfo::new("unknown")
                .detail("Claude reported success but the status output could not be read.");
        }
    }
    if let Some(var) = first_env_auth(&[
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
    ]) {
        let detail = if env_non_empty("ANTHROPIC_BASE_URL") {
            format!("Using {var} from the environment (custom base URL)")
        } else {
            format!("Using {var} from the environment")
        };
        return AuthInfo::new("signed_in")
            .detail(detail)
            .method("Anthropic API key");
    }
    if let Some(home) = home_dir() {
        if json_file_has_secret(&home.join(".claude").join(".credentials.json")) {
            return AuthInfo::new("signed_in")
                .detail("Stored Claude credentials found")
                .method("Claude account");
        }
    }
    AuthInfo::new("unknown")
        .detail("Could not verify sign-in status. Run `claude auth status` in a terminal.")
}

async fn probe_codex_auth(bin: &Path) -> AuthInfo {
    if let Some(out) = run_probe(bin, &["login", "status"], 6000).await {
        let combined = out.combined();
        if out.success() {
            let detail =
                first_meaningful_line(&combined).unwrap_or_else(|| "Signed in".to_string());
            return AuthInfo::new("signed_in")
                .detail(detail)
                .method("ChatGPT / Codex account");
        }
        if looks_like_unsupported_probe(&combined) {
            return AuthInfo::new("unknown")
                .detail("Could not verify sign-in status with `codex login status`.");
        }
        let detail =
            first_meaningful_line(&combined).unwrap_or_else(|| "Not signed in".to_string());
        return AuthInfo::new("signed_out").detail(detail);
    }
    if let Some(home) = home_dir() {
        if json_file_has_secret(&home.join(".codex").join("auth.json")) {
            return AuthInfo::new("signed_in")
                .detail("Stored Codex credentials found")
                .method("ChatGPT / Codex account");
        }
    }
    if let Some(var) = first_env_auth(&["OPENAI_API_KEY", "CODEX_API_KEY"]) {
        return AuthInfo::new("signed_in")
            .detail(format!("Using {var} from the environment"))
            .method("OpenAI API key");
    }
    AuthInfo::new("unknown").detail("Could not run `codex login status`.")
}

/// Antigravity CLI keeps its OAuth token in the OS keyring, with a file
/// fallback (`~/.gemini/antigravity-cli/antigravity-oauth-token[-unified]`) in
/// keyring-less environments. Used when `agy login --status` cannot answer in
/// time so a slow probe never turns a signed-in CLI into "Sign in needed".
fn agy_stored_credentials_exist() -> bool {
    let Some(home) = home_dir() else {
        return false;
    };
    let dir = home.join(".gemini").join("antigravity-cli");
    ["antigravity-oauth-token-unified", "antigravity-oauth-token"]
        .iter()
        .any(|name| json_file_has_secret(&dir.join(name)))
}

async fn probe_agy_auth(bin: &Path) -> AuthInfo {
    // agy is a large binary; answer through the keyring/network refresh can take
    // several seconds on Windows and under antivirus scanning.
    if let Some(out) = run_probe(bin, &["login", "--status"], 15000).await {
        let combined = out.combined();
        // Trust explicit signed-out wording even if the CLI exits 0: older
        // builds print "Please sign in" / "Not logged in" on stdout.
        let lower = combined.to_lowercase();
        let explicitly_signed_out = lower.contains("please sign in")
            || lower.contains("not signed in")
            || lower.contains("not logged in")
            || lower.contains("no credentials")
            || lower.contains("login required")
            || lower.contains("sign in to continue");
        if explicitly_signed_out {
            let detail =
                first_meaningful_line(&combined).unwrap_or_else(|| "Not signed in".to_string());
            return AuthInfo::new("signed_out").detail(detail);
        }
        if out.success() {
            let detail =
                first_meaningful_line(&combined).unwrap_or_else(|| "Signed in".to_string());
            return AuthInfo::new("signed_in")
                .detail(detail)
                .method("Google Antigravity");
        }
        if !looks_like_unsupported_probe(&combined) {
            let detail =
                first_meaningful_line(&combined).unwrap_or_else(|| "Not signed in".to_string());
            return AuthInfo::new("signed_out").detail(detail);
        }
    }
    if agy_stored_credentials_exist() {
        return AuthInfo::new("signed_in")
            .detail("Stored Antigravity CLI credentials found")
            .method("Google Antigravity");
    }
    AuthInfo::new("unknown")
        .detail("Could not verify sign-in status yet. Run `agy login --status` in a terminal.")
}

fn parse_opencode_auth_output(output: &str) -> (Option<usize>, Vec<String>) {
    let mut count: Option<usize> = None;
    let mut providers: Vec<String> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(pos) = trimmed.find("credential") {
            let before = trimmed[..pos].trim();
            let digits: String = before
                .chars()
                .rev()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            if let Ok(value) = digits.parse::<usize>() {
                count = Some(value);
            }
        }
        if let Some(rest) = trimmed.strip_prefix('●') {
            let provider = rest.trim();
            if !provider.is_empty() {
                providers.push(provider.chars().take(60).collect());
            }
        }
    }
    (count, providers)
}

fn opencode_auth_info(count: Option<usize>, providers: Vec<String>) -> AuthInfo {
    if providers.is_empty() {
        match count {
            Some(0) | None => AuthInfo::new("signed_out")
                .detail("No providers connected. Run `opencode auth login`."),
            Some(n) => AuthInfo::new("signed_in")
                .detail(format!("{n} provider credential(s) configured"))
                .method("OpenCode provider credentials"),
        }
    } else {
        AuthInfo::new("signed_in")
            .detail(format!("Connected providers: {}", providers.join(", ")))
            .method("OpenCode provider credentials")
    }
}

/// Parses `opencode auth list --format json` (OpenCode 2.x), which returns an
/// array of integrations with their `connections`.
fn parse_opencode_auth_json(raw: &str) -> Option<(usize, Vec<String>)> {
    let trimmed = raw.trim();
    let start = trimmed.find('[').or_else(|| trimmed.find('{'))?;
    let value: serde_json::Value = serde_json::from_str(&trimmed[start..]).ok()?;
    let list: Vec<serde_json::Value> = match &value {
        serde_json::Value::Array(items) => items.clone(),
        serde_json::Value::Object(map) => map
            .get("integrations")
            .or_else(|| map.get("providers"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut providers: Vec<String> = Vec::new();
    let mut count = 0usize;
    for item in &list {
        let connections = item
            .get("connections")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        if connections == 0 {
            continue;
        }
        count += connections;
        let name = item
            .get("name")
            .or_else(|| item.get("id"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(60).collect::<String>());
        if let Some(name) = name {
            if !providers.contains(&name) {
                providers.push(name);
            }
        }
    }
    Some((count, providers))
}

/// Parses the `opencode auth list` table (OpenCode 2.x): one row per
/// connection, ending in `stored` or `environment`.
fn parse_opencode_auth_table(raw: &str) -> Option<(usize, Vec<String>)> {
    let lower = raw.to_lowercase();
    if lower.contains("no authenticated") || lower.contains("no providers found") {
        return Some((0, Vec::new()));
    }
    let mut providers: Vec<String> = Vec::new();
    let mut count = 0usize;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower_line = trimmed.to_lowercase();
        let is_row = lower_line.ends_with(" stored")
            || lower_line.ends_with(" environment")
            || lower_line.ends_with("\tstored")
            || lower_line.ends_with("\tenvironment");
        if !is_row {
            continue;
        }
        count += 1;
        let name = trimmed
            .split("  ")
            .next()
            .unwrap_or("")
            .trim()
            .chars()
            .take(60)
            .collect::<String>();
        if !name.is_empty() && !providers.contains(&name) {
            providers.push(name);
        }
    }
    if count > 0 {
        Some((count, providers))
    } else {
        None
    }
}

fn opencode_auth_file_candidates() -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("opencode").join("auth.json"));
        }
    }
    if let Some(home) = home_dir() {
        paths.push(
            home.join(".local")
                .join("share")
                .join("opencode")
                .join("auth.json"),
        );
        paths.push(home.join(".config").join("opencode").join("auth.json"));
        #[cfg(target_os = "macos")]
        paths.push(
            home.join("Library")
                .join("Application Support")
                .join("opencode")
                .join("auth.json"),
        );
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let trimmed = appdata.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("opencode").join("auth.json"));
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let trimmed = local.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("opencode").join("auth.json"));
        }
    }
    paths
}

/// Reads `auth.json` (`{ "<provider>": { "type": "...", "key"/"access": "..." } }`)
/// directly, so a terminal login is recognized even when the CLI listing
/// command changed or fails.
fn opencode_auth_file_providers() -> Option<Vec<String>> {
    for path in opencode_auth_file_candidates() {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        let Some(map) = value.as_object() else {
            continue;
        };
        let providers: Vec<String> = map
            .iter()
            .filter(|(_, entry)| match entry {
                serde_json::Value::String(s) => !s.trim().is_empty(),
                serde_json::Value::Object(fields) => fields.iter().any(|(key, value)| {
                    !key.eq_ignore_ascii_case("type")
                        && value
                            .as_str()
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false)
                }),
                _ => false,
            })
            .map(|(name, _)| name.clone())
            .collect();
        return Some(providers);
    }
    None
}

async fn probe_opencode_auth(bin: &Path) -> AuthInfo {
    // 1) OpenCode 2.x structured list.
    if let Some(out) = run_probe(bin, &["auth", "list", "--format", "json"], 8000).await {
        if let Some((count, providers)) = parse_opencode_auth_json(&out.stdout) {
            return opencode_auth_info(Some(count), providers);
        }
    }
    // 2) OpenCode 2.x text table (also covers older builds that ignore --format).
    if let Some(out) = run_probe(bin, &["auth", "list"], 8000).await {
        let combined = out.combined();
        if let Some((count, providers)) = parse_opencode_auth_table(&combined) {
            return opencode_auth_info(Some(count), providers);
        }
        let (count, providers) = parse_opencode_auth_output(&combined);
        if let Some(n) = count {
            return opencode_auth_info(Some(n), providers);
        }
        if !providers.is_empty() {
            return opencode_auth_info(None, providers);
        }
    }
    // 3) Legacy `opencode providers list`.
    if let Some(out) = run_probe(bin, &["providers", "list"], 6000).await {
        let combined = out.combined();
        if let Some((count, providers)) = parse_opencode_auth_table(&combined) {
            return opencode_auth_info(Some(count), providers);
        }
        let (count, providers) = parse_opencode_auth_output(&combined);
        if let Some(n) = count {
            return opencode_auth_info(Some(n), providers);
        }
        if !providers.is_empty() {
            return opencode_auth_info(None, providers);
        }
    }
    // 4) Credentials file written by `opencode auth login`.
    if let Some(providers) = opencode_auth_file_providers() {
        return opencode_auth_info(Some(providers.len()), providers);
    }
    if let Some(var) = first_env_auth(&[
        "OPENCODE_API_KEY",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
    ]) {
        return AuthInfo::new("signed_in")
            .detail(format!("Using {var} from the environment"))
            .method(var);
    }
    AuthInfo::new("unknown")
        .detail("Could not verify OpenCode sign-in. Run `opencode auth list` to check.")
}

async fn probe_copilot_auth() -> AuthInfo {
    for var in ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] {
        if let Ok(raw) = std::env::var(var) {
            let token = raw.trim();
            if token.is_empty() {
                continue;
            }
            if token.starts_with("ghp_") {
                return AuthInfo::new("error")
                    .detail(format!(
                        "{var} is a classic personal access token (ghp_), which Copilot CLI does not support. Use a fine-grained PAT with the Copilot Requests permission, or run `copilot login`."
                    ))
                    .method(var);
            }
            return AuthInfo::new("signed_in")
                .detail(format!("Using {var} from the environment"))
                .method(var);
        }
    }

    #[cfg(target_os = "linux")]
    if let Some(out) = run_probe(Path::new("secret-tool"), &["search", "copilot-cli"], 3000).await {
        if out.success() && !out.stdout.trim().is_empty() {
            return AuthInfo::new("signed_in")
                .detail("Token stored in the system keyring")
                .method("System keyring");
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(out) = run_probe(
        Path::new("security"),
        &["find-generic-password", "-s", "copilot-cli"],
        3000,
    )
    .await
    {
        if out.success() {
            return AuthInfo::new("signed_in")
                .detail("Token stored in the macOS keychain")
                .method("System keyring");
        }
    }
    #[cfg(target_os = "windows")]
    if let Some(out) = run_probe(Path::new("cmdkey"), &["/list"], 4000).await {
        if out.success() && out.stdout.to_lowercase().contains("copilot") {
            return AuthInfo::new("signed_in")
                .detail("Token stored in Windows Credential Manager")
                .method("System keyring");
        }
    }

    let copilot_dir = std::env::var_os("COPILOT_HOME")
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".copilot")));
    if let Some(dir) = copilot_dir {
        if json_file_has_secret(&dir.join("config.json")) {
            return AuthInfo::new("signed_in")
                .detail("Token stored in ~/.copilot/config.json")
                .method("Copilot config");
        }
    }
    if let Some(out) = run_probe(Path::new("gh"), &["auth", "status"], 4000).await {
        if out.success() {
            return AuthInfo::new("unknown").detail(
                "GitHub CLI is signed in, but no Copilot CLI token was found. Run `copilot login` if Copilot asks you to sign in.",
            );
        }
    }
    AuthInfo::new("signed_out").detail("Not signed in")
}

async fn probe_codebuddy_auth() -> AuthInfo {
    for var in ["CODEBUDDY_AUTH_TOKEN", "CODEBUDDY_API_KEY"] {
        if env_non_empty(var) {
            return AuthInfo::new("signed_in")
                .detail(format!("Using {var} from the environment"))
                .method(var);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(raw) = std::env::var("CODEBUDDY_AUTH_FILE_PATH") {
        let trimmed = raw.trim().trim_matches('"');
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Some(home) = home_dir() {
        if let Ok(text) = std::fs::read_to_string(home.join(".codebuddy").join("settings.json")) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                if value
                    .get("apiKeyHelper")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .map(|s| !s.is_empty())
                    .unwrap_or(false)
                {
                    return AuthInfo::new("signed_in")
                        .detail("Using the configured apiKeyHelper")
                        .method("API key helper");
                }
            }
        }
        candidates.push(home.join(".codebuddy").join(".credentials.json"));
        candidates.push(home.join(".codebuddy").join("credentials.json"));
        candidates.push(home.join(".credentials.json"));
        candidates.push(home.join(".codebuddy.json"));
    }
    for path in candidates {
        if json_file_has_secret(&path) {
            return AuthInfo::new("signed_in")
                .detail(format!("Credentials found at {}", path.display()))
                .method("CodeBuddy account");
        }
    }
    // CodeBuddy also runs against standard provider env vars (often through a
    // proxy or gateway), so a working environment counts as signed in.
    if let Some(var) = first_env_auth(&[
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "OPENROUTER_API_KEY",
    ]) {
        let detail = if env_non_empty("HTTPS_PROXY") || env_non_empty("HTTP_PROXY") {
            format!("Using {var} from the environment (via proxy)")
        } else {
            format!("Using {var} from the environment")
        };
        return AuthInfo::new("signed_in").detail(detail).method(var);
    }
    AuthInfo::new("signed_out").detail("Not signed in")
}

async fn probe_cline_auth() -> AuthInfo {
    let Some(home) = home_dir() else {
        return AuthInfo::new("signed_out").detail("Not signed in");
    };
    let path = home
        .join(".cline")
        .join("data")
        .join("settings")
        .join("providers.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return AuthInfo::new("signed_out").detail("No provider credentials configured");
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return AuthInfo::new("unknown").detail("Could not read Cline provider settings.");
    };
    let Some(providers) = value.get("providers").and_then(|v| v.as_object()) else {
        return AuthInfo::new("signed_out").detail("No provider credentials configured");
    };
    let mut names: Vec<String> = Vec::new();
    for (name, entry) in providers {
        let settings = entry.get("settings").unwrap_or(entry);
        if json_has_secret(settings) {
            names.push(name.clone());
        }
    }
    if names.is_empty() {
        if let Some(var) = first_env_auth(&[
            "OPENROUTER_API_KEY",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "GEMINI_API_KEY",
            "GOOGLE_API_KEY",
        ]) {
            return AuthInfo::new("signed_in")
                .detail(format!("Using {var} from the environment"))
                .method(var);
        }
        AuthInfo::new("signed_out").detail("No provider credentials configured")
    } else {
        let method = names.join(", ");
        AuthInfo::new("signed_in")
            .detail(format!("Configured provider(s): {method}"))
            .method(method)
    }
}

async fn probe_gemini_auth() -> AuthInfo {
    for var in ["GEMINI_API_KEY", "GOOGLE_API_KEY"] {
        if env_non_empty(var) {
            return AuthInfo::new("signed_in")
                .detail(format!("Using {var} from the environment"))
                .method(var);
        }
    }
    if let Some(home) = home_dir() {
        let creds = home.join(".gemini").join("oauth_creds.json");
        if json_file_has_secret(&creds) {
            return AuthInfo::new("signed_in")
                .detail("Google account credentials found in ~/.gemini/oauth_creds.json")
                .method("Google account");
        }
        if let Ok(text) = std::fs::read_to_string(home.join(".gemini").join("settings.json")) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                let has_api_key = value
                    .get("apiKey")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
                if has_api_key {
                    return AuthInfo::new("signed_in")
                        .detail("API key configured in ~/.gemini/settings.json")
                        .method("Gemini API key");
                }
            }
        }
    }
    AuthInfo::new("signed_out")
        .detail("Sign in with `gemini` (Google account) or set GEMINI_API_KEY.")
}

/// True when a dotenv-style file defines at least one non-empty API key/token.
fn env_file_has_secret(path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key
            .trim()
            .trim_start_matches("export ")
            .trim()
            .to_uppercase();
        let value = value.trim().trim_matches(|c| c == '"' || c == '\'').trim();
        if value.len() < 4 {
            continue;
        }
        let looks_secret = key.contains("API_KEY")
            || key.contains("TOKEN")
            || key.contains("SECRET")
            || key.ends_with("_KEY");
        if looks_secret {
            return true;
        }
    }
    false
}

async fn probe_kilo_auth(bin: &Path) -> AuthInfo {
    if let Some(out) = run_probe(bin, &["auth", "list"], 6000).await {
        let (count, providers) = parse_opencode_auth_output(&out.combined());
        match count {
            Some(0) => {
                if let Some(var) = first_env_auth(&[
                    "OPENROUTER_API_KEY",
                    "ANTHROPIC_API_KEY",
                    "OPENAI_API_KEY",
                    "GEMINI_API_KEY",
                    "GOOGLE_API_KEY",
                    "KILO_API_KEY",
                ]) {
                    return AuthInfo::new("signed_in")
                        .detail(format!("Using {var} from the environment"))
                        .method(var);
                }
                return AuthInfo::new("signed_out").detail("No Kilo credentials configured");
            }
            Some(n) => {
                let detail = if providers.is_empty() {
                    format!("{n} provider credential(s) configured")
                } else {
                    format!("Connected providers: {}", providers.join(", "))
                };
                return AuthInfo::new("signed_in")
                    .detail(detail)
                    .method("Kilo provider credentials");
            }
            None => {
                return AuthInfo::new("unknown").detail("Could not read `kilo auth list` output.");
            }
        }
    }
    AuthInfo::new("unknown").detail("Could not run `kilo auth list`.")
}

fn pi_agent_dir() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("PI_CODING_AGENT_DIR") {
        let trimmed = raw.trim().trim_matches('"');
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    home_dir().map(|home| home.join(".pi").join("agent"))
}

async fn probe_pi_auth(_bin: &Path) -> AuthInfo {
    if let Some(dir) = pi_agent_dir() {
        let auth = dir.join("auth.json");
        if json_file_has_secret(&auth) {
            return AuthInfo::new("signed_in")
                .detail(format!("Stored Pi credentials found at {}", auth.display()))
                .method("Pi provider credentials");
        }
    }
    if let Some(var) = first_env_auth(&[
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "OPENROUTER_API_KEY",
        "GROQ_API_KEY",
        "MISTRAL_API_KEY",
        "XAI_API_KEY",
        "DEEPSEEK_API_KEY",
    ]) {
        return AuthInfo::new("signed_in")
            .detail(format!("Using {var} from the environment"))
            .method(var);
    }
    AuthInfo::new("signed_out")
        .detail("No Pi provider credentials configured. Run `pi auth login <provider>`.")
}

fn hermes_home_dir() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("HERMES_HOME") {
        let trimmed = raw.trim().trim_matches('"');
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    home_dir().map(|home| home.join(".hermes"))
}

async fn probe_hermes_auth() -> AuthInfo {
    if let Some(dir) = hermes_home_dir() {
        let auth = dir.join("auth.json");
        if json_file_has_secret(&auth) {
            return AuthInfo::new("signed_in")
                .detail(format!("Credentials found at {}", auth.display()))
                .method("Hermes credentials");
        }
        if env_file_has_secret(&dir.join(".env")) {
            return AuthInfo::new("signed_in")
                .detail("API keys configured in the Hermes .env file")
                .method("Hermes .env");
        }
    }
    if let Some(var) = first_env_auth(&[
        "OPENROUTER_API_KEY",
        "NOUS_API_KEY",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "DEEPSEEK_API_KEY",
        "XAI_API_KEY",
    ]) {
        return AuthInfo::new("signed_in")
            .detail(format!("Using {var} from the environment"))
            .method(var);
    }
    AuthInfo::new("signed_out").detail("No Hermes credentials configured. Run `hermes setup`.")
}

fn cursor_auth_file() -> Option<PathBuf> {
    home_dir().map(|home| home.join(".cursor").join("auth.json"))
}

/// Cursor CLI login state. `cursor-agent status --format json` reports
/// `isAuthenticated` plus the account email; when the command is unavailable
/// (older builds) the stored credential file and CURSOR_API_KEY are used.
async fn probe_cursor_auth(bin: &Path) -> AuthInfo {
    if let Some(out) = run_probe(bin, &["status", "--format", "json"], 8000).await {
        let combined = out.combined();
        if let Some(start) = combined.find('{') {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&combined[start..]) {
                let authenticated = value
                    .get("isAuthenticated")
                    .and_then(serde_json::Value::as_bool)
                    .or_else(|| {
                        value
                            .get("status")
                            .and_then(serde_json::Value::as_str)
                            .map(|s| s.eq_ignore_ascii_case("authenticated"))
                    });
                if authenticated == Some(true) {
                    let email = value
                        .get("userInfo")
                        .and_then(|info| info.get("email"))
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let detail = if email.is_empty() {
                        "Signed in with Cursor".to_string()
                    } else {
                        format!("Signed in as {email}")
                    };
                    return AuthInfo::new("signed_in")
                        .detail(detail)
                        .method("Cursor account");
                }
                if authenticated == Some(false) {
                    if let Some(var) = first_env_auth(&["CURSOR_API_KEY"]) {
                        return AuthInfo::new("signed_in")
                            .detail(format!("Using {var} from the environment"))
                            .method(var);
                    }
                    return AuthInfo::new("signed_out")
                        .detail("Not signed in. Run `cursor-agent login` or set CURSOR_API_KEY.");
                }
            }
        }
    }
    if let Some(path) = cursor_auth_file() {
        if json_file_has_secret(&path) {
            return AuthInfo::new("signed_in")
                .detail(format!("Credentials found at {}", path.display()))
                .method("Cursor credentials");
        }
    }
    if let Some(var) = first_env_auth(&["CURSOR_API_KEY"]) {
        return AuthInfo::new("signed_in")
            .detail(format!("Using {var} from the environment"))
            .method(var);
    }
    AuthInfo::new("unknown").detail("Could not read `cursor-agent status` output.")
}

fn grok_home_dir() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("GROK_HOME") {
        let trimmed = raw.trim().trim_matches('"');
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    home_dir().map(|home| home.join(".grok"))
}

/// Grok Build login state: the CLI keeps its session in `~/.grok/auth.json`
/// (the file Grok's own README documents) and also accepts XAI_API_KEY.
async fn probe_grok_auth() -> AuthInfo {
    if let Some(dir) = grok_home_dir() {
        let auth = dir.join("auth.json");
        if json_file_has_secret(&auth) {
            return AuthInfo::new("signed_in")
                .detail(format!("Credentials found at {}", auth.display()))
                .method("Grok Build credentials");
        }
    }
    if let Some(var) = first_env_auth(&["XAI_API_KEY", "GROK_API_KEY"]) {
        return AuthInfo::new("signed_in")
            .detail(format!("Using {var} from the environment"))
            .method(var);
    }
    AuthInfo::new("signed_out")
        .detail("No Grok Build credentials configured. Run `grok login` or set XAI_API_KEY.")
}

async fn probe_auth(bin: &Path, provider: &str) -> AuthInfo {
    match provider {
        "claude" => probe_claude_auth(bin).await,
        "codex" => probe_codex_auth(bin).await,
        "antigravity" => probe_agy_auth(bin).await,
        "opencode" => probe_opencode_auth(bin).await,
        "copilot" => probe_copilot_auth().await,
        "codebuddy" => probe_codebuddy_auth().await,
        "cline" => probe_cline_auth().await,
        "gemini" => probe_gemini_auth().await,
        "kilo" => probe_kilo_auth(bin).await,
        "pi" => probe_pi_auth(bin).await,
        "hermes" => probe_hermes_auth().await,
        "cursor" => probe_cursor_auth(bin).await,
        "grok" => probe_grok_auth().await,
        _ => AuthInfo::new("unknown"),
    }
}

async fn probe_capabilities(bin: &Path, provider: &str) -> (CliCapabilities, String) {
    let args: &[&str] = match provider {
        "codex" => &["exec", "--help"],
        "opencode" | "kilo" => &["run", "--help"],
        "hermes" => &["chat", "--help"],
        _ => &["--help"],
    };
    let help_timeout_ms = if provider == "antigravity" {
        10000
    } else {
        5000
    };
    let help = match run_probe(bin, args, help_timeout_ms).await {
        Some(out) => format!("{}{}", out.stdout, out.stderr),
        None => String::new(),
    };
    let raw_help_available = !help.trim().is_empty();
    if !raw_help_available {
        return (
            CliCapabilities {
                model_flag: None,
                effort_flag: None,
                effort_values: Vec::new(),
                supports_stream_json: true,
                supports_model_listing: false,
                raw_help_available: false,
            },
            help,
        );
    }
    let model_flag = if help.contains("--model") {
        Some("--model".to_string())
    } else if help.contains("-m") {
        Some("-m".to_string())
    } else {
        None
    };
    let effort_flag = match provider {
        "claude" | "antigravity" | "codebuddy" => {
            if help.contains("--effort") {
                Some("--effort".to_string())
            } else {
                None
            }
        }
        "codex" => {
            if help.contains("--effort") {
                Some("--effort".to_string())
            } else {
                // Codex releases before 0.180 have no `--effort` flag; reasoning
                // effort is a config override (`codex exec -c model_reasoning_effort=high`).
                Some(CODEX_EFFORT_FLAG.to_string())
            }
        }
        "opencode" | "kilo" => {
            if help.contains("--variant") {
                Some("--variant".to_string())
            } else {
                None
            }
        }
        "pi" => {
            if help.contains("--thinking") {
                Some("--thinking".to_string())
            } else {
                None
            }
        }
        "copilot" => {
            if help.contains("--reasoning-effort") {
                Some("--reasoning-effort".to_string())
            } else {
                None
            }
        }
        "cline" => {
            if help.contains("--thinking") {
                Some("--thinking".to_string())
            } else {
                None
            }
        }
        // Grok Build and Cursor CLI advertise their reasoning-effort flag in
        // `--help`; whichever name the installed build uses is picked up here,
        // so a future rename needs no code change.
        "grok" | "cursor" => {
            if help.contains("--reasoning-effort") {
                Some("--reasoning-effort".to_string())
            } else if help.contains("--effort") {
                Some("--effort".to_string())
            } else {
                None
            }
        }
        _ => None,
    };
    let effort_values = effort_flag
        .as_deref()
        .map(|flag| extract_effort_values(&help, flag))
        .unwrap_or_default();
    let supports_stream_json = help.contains("stream-json") || help.contains("--json");
    let supports_model_listing = matches!(
        provider,
        "codex"
            | "opencode"
            | "antigravity"
            | "cline"
            | "gemini"
            | "kilo"
            | "pi"
            | "cursor"
            | "grok"
    );
    (
        CliCapabilities {
            model_flag,
            effort_flag,
            effort_values,
            supports_stream_json,
            supports_model_listing,
            raw_help_available,
        },
        help,
    )
}

/// The model aliases documented by Gemini CLI (`gemini --help` also lists
/// these). Concrete model names can still be typed as custom models.
fn gemini_model_aliases() -> Vec<CliModelInfo> {
    [
        ("auto", "Auto (best available)"),
        ("pro", "Gemini Pro"),
        ("flash", "Gemini Flash"),
        ("flash-lite", "Gemini Flash Lite"),
    ]
    .into_iter()
    .map(|(id, label)| CliModelInfo {
        id: id.to_string(),
        label: Some(label.to_string()),
        effort_levels: Vec::new(),
        default_effort: None,
        context_window: None,
    })
    .collect()
}

/// Parses `cursor-agent models`: one `<id> - <display name>` per line, with an
/// "Available models" header and a trailing "Tip: …" line.
fn parse_cursor_models(output: &str) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();
    // Forward compatibility: a future build may emit JSON instead of the plain
    // `<id> - <name>` listing — accept an array of ids/objects when present.
    let trimmed_output = output.trim();
    if trimmed_output.starts_with('[') || trimmed_output.starts_with('{') {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed_output) {
            let items = value
                .get("models")
                .or_else(|| value.get("data"))
                .and_then(serde_json::Value::as_array)
                .or_else(|| value.as_array());
            if let Some(items) = items {
                for item in items {
                    let (id, label) = match item {
                        serde_json::Value::String(id) => (id.trim().to_string(), None),
                        serde_json::Value::Object(map) => {
                            let id = map
                                .get("id")
                                .or_else(|| map.get("model"))
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            let label = map
                                .get("label")
                                .or_else(|| map.get("name"))
                                .or_else(|| map.get("displayName"))
                                .and_then(serde_json::Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string);
                            (id, label)
                        }
                        _ => (String::new(), None),
                    };
                    if id.is_empty()
                        || id.len() > 120
                        || id.contains(char::is_whitespace)
                        || models.iter().any(|m| m.id == id)
                    {
                        continue;
                    }
                    models.push(CliModelInfo {
                        id,
                        label,
                        effort_levels: Vec::new(),
                        default_effort: None,
                        context_window: None,
                    });
                    if models.len() >= 500 {
                        break;
                    }
                }
            }
        }
        if !models.is_empty() {
            return models;
        }
    }
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("available models")
            || trimmed.to_lowercase().starts_with("tip:")
        {
            continue;
        }
        let Some((raw_id, raw_label)) = trimmed.split_once(" - ") else {
            continue;
        };
        let id = raw_id.trim();
        let label = raw_label.trim();
        let valid_id = !id.is_empty()
            && id.len() <= 120
            && !id.contains(char::is_whitespace)
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.:/@+".contains(c));
        if !valid_id || models.iter().any(|m| m.id == id) {
            continue;
        }
        models.push(CliModelInfo {
            id: id.to_string(),
            label: if label.is_empty() {
                None
            } else {
                Some(label.to_string())
            },
            effort_levels: Vec::new(),
            default_effort: None,
            context_window: None,
        });
        if models.len() >= 500 {
            break;
        }
    }
    models
}

/// Parses `grok models`: an auth line, `Default model: <id>`, then
/// `Available models:` with `  * <id> (default)` / `  - <id>` entries.
fn parse_grok_models(output: &str) -> Vec<CliModelInfo> {
    let mut models: Vec<CliModelInfo> = Vec::new();
    let has_header = output
        .lines()
        .any(|line| line.trim().eq_ignore_ascii_case("available models:"));
    let mut in_list = !has_header;
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("available models:") {
            in_list = true;
            continue;
        }
        if !in_list {
            continue;
        }
        // Bullet prefixes (`* id (default)`, `- id`, `• id`) plus a tolerant
        // fallback for builds that print plain ids once the list has started.
        let entry = trimmed
            .strip_prefix("* ")
            .or_else(|| trimmed.strip_prefix("- "))
            .or_else(|| trimmed.strip_prefix("• "))
            .or_else(|| trimmed.strip_prefix("+ "))
            .or_else(|| {
                if has_header && !trimmed.contains(char::is_whitespace) {
                    Some(trimmed)
                } else {
                    None
                }
            });
        let Some(entry) = entry else {
            continue;
        };
        let is_default = entry.trim_end().ends_with("(default)");
        let entry = entry.trim_end().trim_end_matches("(default)").trim();
        let id = entry.split_whitespace().next().unwrap_or("");
        if id.is_empty()
            || id.len() > 120
            || !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.:/@+".contains(c))
            || models.iter().any(|m| m.id == id)
        {
            continue;
        }
        models.push(CliModelInfo {
            id: id.to_string(),
            label: if is_default {
                Some("Default".to_string())
            } else {
                None
            },
            effort_levels: Vec::new(),
            default_effort: None,
            context_window: None,
        });
        if models.len() >= 500 {
            break;
        }
    }
    models
}

async fn probe_models(
    bin: &Path,
    provider: &str,
    help: &str,
    auth_state: &str,
) -> (Vec<CliModelInfo>, Option<String>) {
    match provider {
        "claude" => (parse_quoted_model_aliases(help), None),
        "codebuddy" => (parse_codebuddy_models(help), None),
        "copilot" => (parse_copilot_models(help), None),
        "cline" => (read_cline_models(), None),
        "gemini" => match run_probe(bin, &["--list-models", "-o", "json"], 8000).await {
            Some(out) => {
                let mut models = parse_gemini_models(&out.stdout);
                if models.is_empty() {
                    models = parse_gemini_text_models(&out.stdout);
                }
                if models.is_empty() {
                    (
                        gemini_model_aliases(),
                        Some(
                            "`gemini --list-models` returned no models; showing built-in aliases."
                                .to_string(),
                        ),
                    )
                } else {
                    (models, None)
                }
            }
            None => (
                gemini_model_aliases(),
                Some("Could not run `gemini --list-models`; showing built-in aliases.".to_string()),
            ),
        },
        "codex" => match run_probe(bin, &["debug", "models"], 8000).await {
            Some(out) => {
                let models = parse_codex_models(&out.stdout);
                if models.is_empty() {
                    (
                        models,
                        Some("`codex debug models` did not return a model catalog.".to_string()),
                    )
                } else {
                    (models, None)
                }
            }
            None => (
                Vec::new(),
                Some("Could not run `codex debug models`.".to_string()),
            ),
        },
        "opencode" => match run_probe(bin, &["models", "--verbose"], 15000).await {
            Some(out) => {
                let models = parse_opencode_models(&out.stdout);
                if models.is_empty() {
                    (
                        models,
                        Some("`opencode models` returned no models.".to_string()),
                    )
                } else {
                    (models, None)
                }
            }
            None => (
                Vec::new(),
                Some("Could not run `opencode models --verbose`.".to_string()),
            ),
        },
        "kilo" => match run_probe(bin, &["models", "--verbose"], 15000).await {
            Some(out) => {
                let models = parse_opencode_models(&out.stdout);
                if models.is_empty() {
                    (
                        models,
                        Some("`kilo models` returned no models.".to_string()),
                    )
                } else {
                    (models, None)
                }
            }
            None => (
                Vec::new(),
                Some("Could not run `kilo models --verbose`.".to_string()),
            ),
        },
        "pi" => match run_probe(bin, &["--list-models"], 12000).await {
            Some(out) => {
                let models = parse_pi_models(&out.stdout);
                if models.is_empty() {
                    (
                        models,
                        Some(
                            "`pi --list-models` returned no models. Run `pi auth login <provider>` or set a provider API key."
                                .to_string(),
                        ),
                    )
                } else {
                    (models, None)
                }
            }
            None => (
                Vec::new(),
                Some("Could not run `pi --list-models`.".to_string()),
            ),
        },
        // Hermes has no model-list command: it uses the model configured with
        // `hermes model`, and `--model` overrides it per run.
        "hermes" => (Vec::new(), None),
        "cursor" => match run_probe(bin, &["models"], 12000).await {
            Some(out) => {
                let models = parse_cursor_models(&out.stdout);
                if models.is_empty() {
                    (
                        models,
                        Some("`cursor-agent models` returned no models.".to_string()),
                    )
                } else {
                    (models, None)
                }
            }
            None => (
                Vec::new(),
                Some("Could not run `cursor-agent models`.".to_string()),
            ),
        },
        "grok" => match run_probe(bin, &["models"], 12000).await {
            Some(out) => {
                let models = parse_grok_models(&out.stdout);
                if models.is_empty() {
                    (
                        models,
                        Some("`grok models` returned no models.".to_string()),
                    )
                } else {
                    (models, None)
                }
            }
            None => (Vec::new(), Some("Could not run `grok models`.".to_string())),
        },
        "antigravity" => {
            if auth_state != "signed_in" {
                return (
                    Vec::new(),
                    Some("Sign in to list available Antigravity models.".to_string()),
                );
            }
            match run_probe(bin, &["models"], 15000).await {
                Some(out) => {
                    let models = parse_agy_models(&out.stdout);
                    if models.is_empty() {
                        (models, Some("`agy models` returned no models.".to_string()))
                    } else {
                        (models, None)
                    }
                }
                None => (Vec::new(), Some("Could not run `agy models`.".to_string())),
            }
        }
        _ => (Vec::new(), None),
    }
}

async fn detect_one(provider: &str, custom_path: Option<&str>) -> CliStatus {
    let spec = provider_spec(provider).expect("valid static provider");
    let resolved = resolve_provider_binary(provider, spec.default_bin, custom_path);
    let bin_label = resolved
        .as_ref()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
        .unwrap_or_else(|| spec.default_bin.to_string());
    let login_command = if spec.login_args.is_empty() {
        bin_label.clone()
    } else {
        format!("{} {}", bin_label, spec.login_args.join(" "))
    };

    let Some(path) = resolved else {
        return CliStatus {
            provider: spec.id.to_string(),
            binary_name: spec.default_bin.to_string(),
            resolved_path: None,
            installed: false,
            version: None,
            login_command,
            auth_hint: spec.auth_hint.to_string(),
            auth: "unknown".to_string(),
            auth_detail: Some("Not installed".to_string()),
            auth_method: None,
            login_expires_at: None,
            models: Vec::new(),
            models_error: None,
            capabilities: CliCapabilities::default(),
            checked_at: now_ms(),
        };
    };

    let version = if provider == "antigravity" {
        probe_version_with_timeout(&path, 8000).await
    } else {
        probe_version(&path).await
    };
    let (capabilities, help) = probe_capabilities(&path, provider).await;
    let auth = probe_auth(&path, provider).await;
    let (models, models_error) = probe_models(&path, provider, &help, auth.state).await;

    CliStatus {
        provider: spec.id.to_string(),
        binary_name: spec.default_bin.to_string(),
        resolved_path: Some(path.to_string_lossy().to_string()),
        installed: true,
        version,
        login_command,
        auth_hint: spec.auth_hint.to_string(),
        auth: auth.state.to_string(),
        auth_detail: auth.detail,
        auth_method: auth.method,
        login_expires_at: auth.expires_at,
        models,
        models_error,
        capabilities,
        checked_at: now_ms(),
    }
}

/// Detects local installation status and version for all supported local CLIs.
#[tauri::command]
pub async fn detect_cli_tools(
    custom_paths: Option<HashMap<String, String>>,
) -> Result<Vec<CliStatus>, String> {
    let map = Arc::new(custom_paths.unwrap_or_default());
    let providers = [
        "claude",
        "codex",
        "antigravity",
        "opencode",
        "copilot",
        "codebuddy",
        "cline",
        "gemini",
        "kilo",
        "pi",
        "hermes",
        "cursor",
        "grok",
    ];
    // Probing every CLI at once spawns dozens of short-lived processes (some are
    // 200 MB binaries that take seconds to start); cap concurrency so probes do
    // not slow each other into timeouts, while preserving the provider order.
    let semaphore = Arc::new(tokio::sync::Semaphore::new(4));
    let mut tasks = Vec::with_capacity(providers.len());
    for provider in providers {
        let map = Arc::clone(&map);
        let semaphore = Arc::clone(&semaphore);
        tasks.push(tokio::spawn(async move {
            let _permit = semaphore.acquire_owned().await.ok()?;
            let custom = map.get(provider).map(String::as_str);
            Some(detect_one(provider, custom).await)
        }));
    }
    let mut statuses = Vec::with_capacity(tasks.len());
    for task in tasks {
        if let Ok(Some(status)) = task.await {
            statuses.push(status);
        }
    }
    Ok(statuses)
}

/// Detects one local CLI. Used to poll a sign-in flow without re-probing every
/// other CLI on each attempt.
#[tauri::command]
pub async fn detect_cli_status(
    provider: String,
    custom_path: Option<String>,
) -> Result<CliStatus, String> {
    provider_spec(&provider)?;
    Ok(detect_one(&provider, custom_path.as_deref()).await)
}

pub const CLI_INSTALL_PROGRESS_EVENT: &str = "cli-install-progress";

/// How NexusAgent can install a CLI: `npm` runs `npm install -g <package>`
/// itself, `manual` leaves the vendor's install script to the user.
#[derive(Debug, Clone, PartialEq, Eq)]
struct InstallSpec {
    method: &'static str,
    package: Option<&'static str>,
    command: &'static str,
}

fn install_spec(provider: &str) -> Result<InstallSpec, String> {
    let npm = |package: &'static str, command: &'static str| InstallSpec {
        method: "npm",
        package: Some(package),
        command,
    };
    match provider {
        "claude" => Ok(npm(
            "@anthropic-ai/claude-code",
            "npm install -g @anthropic-ai/claude-code",
        )),
        "codex" => Ok(npm("@openai/codex", "npm install -g @openai/codex")),
        "opencode" => Ok(npm("opencode-ai", "npm install -g opencode-ai")),
        "copilot" => Ok(npm("@github/copilot", "npm install -g @github/copilot")),
        "codebuddy" => Ok(npm(
            "@tencent-ai/codebuddy-code",
            "npm install -g @tencent-ai/codebuddy-code",
        )),
        "cline" => Ok(npm("cline", "npm install -g cline")),
        "gemini" => Ok(npm(
            "@google/gemini-cli",
            "npm install -g @google/gemini-cli",
        )),
        "kilo" => Ok(npm("@kilocode/cli", "npm install -g @kilocode/cli")),
        "pi" => Ok(npm(
            "@earendil-works/pi-coding-agent",
            "npm install -g @earendil-works/pi-coding-agent",
        )),
        // Hermes ships a vendor install script that provisions Python/Node and
        // its own toolchain; NexusAgent never pipes a remote script into a shell.
        "hermes" => Ok(InstallSpec {
            method: "manual",
            package: None,
            command: "curl -fsSL https://hermesagent.com/install.sh | bash",
        }),
        // Cursor CLI ships as the vendor's install script (macOS/Linux); NexusAgent
        // never pipes a remote script into a shell on the user's behalf.
        "cursor" => Ok(InstallSpec {
            method: "manual",
            package: None,
            command: "curl https://cursor.com/install -fsS | bash",
        }),
        // Grok Build's TUI is published as a vendor install script (Windows uses
        // PowerShell: irm https://x.ai/cli/unified/install.ps1 | iex).
        "grok" => Ok(InstallSpec {
            method: "manual",
            package: None,
            command: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
        }),
        // Antigravity ships as a remote shell script. NexusAgent never pipes a
        // remote script into a shell on the user's behalf; the command and the
        // official docs stay one click away instead.
        "antigravity" => Ok(InstallSpec {
            method: "manual",
            package: None,
            command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        }),
        other => Err(format!("Unsupported CLI provider: {other}")),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliInstallPlan {
    pub provider: String,
    /// "npm" when NexusAgent can run the install itself, "manual" otherwise.
    pub method: String,
    /// The exact command shown to the user.
    pub command: String,
    pub available: bool,
    pub package_manager: Option<String>,
    pub package_manager_version: Option<String>,
    /// Why automatic installation is unavailable, when it is.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliInstallResult {
    pub provider: String,
    pub install_id: String,
    pub success: bool,
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub timed_out: bool,
    pub command: String,
    pub message: String,
    pub output_tail: Vec<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CliInstallProgressPayload {
    install_id: String,
    provider: String,
    /// "stdout" | "stderr"
    stream: String,
    line: String,
}

const INSTALL_TAIL_LINES: usize = 60;
const INSTALL_MAX_LINE_CHARS: usize = 400;
const INSTALL_TIMEOUT_SECS: u64 = 600;

/// Parses a Node version directory name such as `v22.22.3` or `20.11.0`.
#[cfg(any(unix, test))]
fn parse_node_version(name: &str) -> Option<(u32, u32, u32)> {
    let clean = name.trim().trim_start_matches('v');
    let mut parts = clean.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts
        .next()
        .and_then(|p| p.parse::<u32>().ok())
        .unwrap_or(0);
    let patch = parts
        .next()
        .and_then(|p| p.parse::<u32>().ok())
        .unwrap_or(0);
    Some((major, minor, patch))
}

/// Locates npm, including Node versions managed by nvm/asdf/fnm/volta that a
/// desktop app launched from a dock or menu does not see on PATH.
fn resolve_npm() -> Option<PathBuf> {
    if let Some(path) = resolve_binary("npm", None) {
        return Some(path);
    }
    #[cfg(unix)]
    {
        let home = home_dir()?;
        let version_roots = [
            home.join(".nvm").join("versions").join("node"),
            home.join(".asdf").join("installs").join("nodejs"),
            home.join(".local")
                .join("share")
                .join("fnm")
                .join("node-versions"),
        ];
        for root in version_roots {
            let Ok(entries) = std::fs::read_dir(&root) else {
                continue;
            };
            let mut versions: Vec<((u32, u32, u32), PathBuf)> = entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().to_string();
                    Some((parse_node_version(&name)?, entry.path()))
                })
                .collect();
            versions.sort_by_key(|entry| std::cmp::Reverse(entry.0));
            for (_, dir) in versions {
                for candidate in [
                    dir.join("bin").join("npm"),
                    dir.join("installation").join("bin").join("npm"),
                ] {
                    if is_executable_file(&candidate) {
                        return Some(candidate);
                    }
                }
            }
        }
        for candidate in [
            home.join(".volta").join("bin").join("npm"),
            home.join(".bun").join("bin").join("npm"),
        ] {
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

/// Where `npm install -g` puts shims for a given `npm prefix -g` value.
fn npm_global_bin_dir(prefix: &str) -> Option<PathBuf> {
    let trimmed = prefix.trim();
    if trimmed.is_empty() {
        return None;
    }
    let prefix_path = PathBuf::from(trimmed);
    if cfg!(windows) {
        Some(prefix_path)
    } else {
        Some(prefix_path.join("bin"))
    }
}

async fn probe_npm_version(npm: &Path) -> Option<String> {
    let out = run_npm_probe(npm, &["--version"], 8000).await?;
    if !out.success() {
        return None;
    }
    first_meaningful_line(&out.stdout)
}

async fn register_npm_global_bin_dir(npm: &Path) -> Option<PathBuf> {
    let out = run_npm_probe(npm, &["prefix", "-g"], 10_000).await?;
    if !out.success() {
        return None;
    }
    let prefix = first_meaningful_line(&out.stdout)?;
    let dir = npm_global_bin_dir(&prefix)?;
    if !dir.is_dir() {
        return None;
    }
    register_search_dir(dir.clone());
    Some(dir)
}

/// Reports, per CLI, whether NexusAgent can install it with one click and why
/// not when it cannot. npm is probed once for all providers.
#[tauri::command]
pub async fn plan_cli_installs() -> Result<Vec<CliInstallPlan>, String> {
    let npm = resolve_npm();
    let npm_version = match &npm {
        Some(path) => probe_npm_version(path).await,
        None => None,
    };
    let providers = [
        "claude",
        "codex",
        "antigravity",
        "opencode",
        "copilot",
        "codebuddy",
        "cline",
        "gemini",
        "cursor",
        "grok",
    ];
    let mut plans = Vec::with_capacity(providers.len());
    for provider in providers {
        let spec = install_spec(provider)?;
        let (available, reason) = if spec.method == "npm" {
            if npm.is_some() {
                (true, None)
            } else {
                (
                    false,
                    Some(
                        "npm was not found on this computer. Node.js 18 or newer (which includes npm) is required for automatic installation — install it, then reopen NexusAgent."
                            .to_string(),
                    ),
                )
            }
        } else {
            (
                false,
                Some(
                    "This CLI installs from a vendor script. Copy the command below and run it in a terminal."
                        .to_string(),
                ),
            )
        };
        plans.push(CliInstallPlan {
            provider: provider.to_string(),
            method: spec.method.to_string(),
            command: spec.command.to_string(),
            available,
            package_manager: (spec.method == "npm").then(|| "npm".to_string()),
            package_manager_version: if spec.method == "npm" {
                npm_version.clone()
            } else {
                None
            },
            reason,
        });
    }
    Ok(plans)
}

fn spawn_install_reader<R>(
    reader: R,
    stream: &'static str,
    provider: String,
    install_id: String,
    app: AppHandle,
    tail: Arc<std::sync::Mutex<VecDeque<String>>>,
) -> tokio::task::JoinHandle<()>
where
    R: AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            let line = raw.trim_end();
            if line.trim().is_empty() {
                continue;
            }
            let text: String = line.chars().take(INSTALL_MAX_LINE_CHARS).collect();
            if let Ok(mut guard) = tail.lock() {
                if guard.len() >= INSTALL_TAIL_LINES {
                    guard.pop_front();
                }
                guard.push_back(text.clone());
            }
            let _ = app.emit(
                CLI_INSTALL_PROGRESS_EVENT,
                CliInstallProgressPayload {
                    install_id: install_id.clone(),
                    provider: provider.clone(),
                    stream: stream.to_string(),
                    line: text,
                },
            );
        }
    })
}

fn install_failure_hint(tail: &[String]) -> Option<String> {
    let combined = tail.join("\n").to_lowercase();
    if combined.contains("eacces") || combined.contains("permission denied") {
        return Some(
            "npm cannot write to its global folder. Set a user-writable prefix (npm config set prefix ~/.npm-global) or run the command in a terminal with the right permissions."
                .to_string(),
        );
    }
    if combined.contains("enotfound")
        || combined.contains("etimedout")
        || combined.contains("econnreset")
    {
        return Some(
            "npm could not reach the registry. Check your network or proxy settings, then try again."
                .to_string(),
        );
    }
    None
}

/// Runs `npm install -g <official package>` for a CLI, streaming output lines to
/// the frontend and returning the final outcome. The command is chosen from a
/// fixed table by provider id — the frontend never supplies a command line.
#[tauri::command]
pub async fn install_cli_tool(
    provider: String,
    install_id: String,
    app: AppHandle,
    state: State<'_, CliRunnerState>,
) -> Result<CliInstallResult, String> {
    let spec = install_spec(&provider)?;
    if spec.method != "npm" {
        return Err(format!(
            "Automatic installation is not available for this CLI. Run `{}` in a terminal instead.",
            spec.command
        ));
    }
    let package = spec
        .package
        .ok_or_else(|| "No npm package is configured for this CLI.".to_string())?;
    let npm_path = resolve_npm().ok_or_else(|| {
        "npm was not found on this computer. Node.js 18 or newer (which includes npm) is required for automatic installation — install it, then reopen NexusAgent."
            .to_string()
    })?;

    let args = vec!["install".to_string(), "-g".to_string(), package.to_string()];
    let mut cmd = npm_command(&npm_path, &args);
    #[cfg(unix)]
    cmd.process_group(0);
    // Run from the home directory, not a workspace: a project-level .npmrc
    // must not be able to redirect a global install to another registry.
    let cwd = home_dir().unwrap_or_else(std::env::temp_dir);
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("npm_config_progress", "false")
        .env("npm_config_fund", "false")
        .env("npm_config_audit", "false")
        .env("npm_config_update_notifier", "false")
        .kill_on_drop(true);

    let started = Instant::now();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start npm: {e}"))?;

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    {
        let mut map = state.install_cancellers.lock().await;
        if let Some(prev) = map.insert(install_id.clone(), cancel_tx.clone()) {
            let _ = prev.send(true);
        }
    }

    let tail: Arc<std::sync::Mutex<VecDeque<String>>> =
        Arc::new(std::sync::Mutex::new(VecDeque::new()));
    let stdout_task = child.stdout.take().map(|out| {
        spawn_install_reader(
            out,
            "stdout",
            provider.clone(),
            install_id.clone(),
            app.clone(),
            tail.clone(),
        )
    });
    let stderr_task = child.stderr.take().map(|err| {
        spawn_install_reader(
            err,
            "stderr",
            provider.clone(),
            install_id.clone(),
            app.clone(),
            tail.clone(),
        )
    });

    let cancel_wait = async {
        loop {
            match cancel_rx.changed().await {
                Ok(()) => {
                    if *cancel_rx.borrow_and_update() {
                        break;
                    }
                }
                Err(_) => std::future::pending::<()>().await,
            }
        }
    };
    tokio::pin!(cancel_wait);

    let mut cancelled = false;
    let mut timed_out = false;
    let status = tokio::select! {
        res = child.wait() => res.ok(),
        _ = &mut cancel_wait => {
            cancelled = true;
            kill_process_tree(&mut child).await;
            None
        }
        _ = tokio::time::sleep(Duration::from_secs(INSTALL_TIMEOUT_SECS)) => {
            timed_out = true;
            kill_process_tree(&mut child).await;
            None
        }
    };

    if let Some(task) = stdout_task {
        let _ = tokio::time::timeout(Duration::from_secs(3), task).await;
    }
    if let Some(task) = stderr_task {
        let _ = tokio::time::timeout(Duration::from_secs(3), task).await;
    }

    {
        let mut map = state.install_cancellers.lock().await;
        if map
            .get(&install_id)
            .is_some_and(|tx| tx.same_channel(&cancel_tx))
        {
            map.remove(&install_id);
        }
    }

    let exit_code = status.and_then(|s| s.code());
    let success = exit_code == Some(0) && !cancelled && !timed_out;
    let output_tail: Vec<String> = match tail.lock() {
        Ok(guard) => guard.iter().cloned().collect(),
        Err(poisoned) => poisoned.into_inner().iter().cloned().collect(),
    };

    if success {
        // Remember where npm put the new binary so detection finds it even when
        // the app's PATH does not include npm's global prefix.
        register_npm_global_bin_dir(&npm_path).await;
    }

    let message = if success {
        format!("Installed {package} with npm.")
    } else if cancelled {
        "Installation cancelled.".to_string()
    } else if timed_out {
        format!(
            "npm did not finish within {} minutes and was stopped.",
            INSTALL_TIMEOUT_SECS / 60
        )
    } else if let Some(hint) = install_failure_hint(&output_tail) {
        match exit_code {
            Some(code) => format!("npm exited with code {code}. {hint}"),
            None => format!("npm failed. {hint}"),
        }
    } else if let Some(code) = exit_code {
        format!("npm exited with code {code}.")
    } else {
        "npm ended unexpectedly.".to_string()
    };

    Ok(CliInstallResult {
        provider,
        install_id,
        success,
        exit_code,
        cancelled,
        timed_out,
        command: spec.command.to_string(),
        message,
        output_tail,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn cancel_cli_install(
    install_id: String,
    state: State<'_, CliRunnerState>,
) -> Result<bool, String> {
    let tx = state.install_cancellers.lock().await.remove(&install_id);
    if let Some(tx) = tx {
        let _ = tx.send(true);
        return Ok(true);
    }
    Ok(false)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliUsageWindow {
    pub id: String,
    pub label: String,
    pub used_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_percent: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliUsageSnapshot {
    pub provider: String,
    pub windows: Vec<CliUsageWindow>,
    pub plan: Option<String>,
    pub summary_text: Option<String>,
    pub error: Option<String>,
    pub source: String,
    pub fetched_at: u64,
}

fn empty_usage_snapshot(provider: &str) -> CliUsageSnapshot {
    CliUsageSnapshot {
        provider: provider.to_string(),
        windows: Vec::new(),
        plan: None,
        summary_text: None,
        error: None,
        source: "cli".to_string(),
        fetched_at: now_ms(),
    }
}

fn usage_error_snapshot(provider: &str, message: impl Into<String>) -> CliUsageSnapshot {
    let mut snapshot = empty_usage_snapshot(provider);
    snapshot.error = Some(message.into());
    snapshot
}

fn json_number(value: Option<&serde_json::Value>) -> Option<f64> {
    match value? {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn json_i64(value: Option<&serde_json::Value>) -> Option<i64> {
    match value? {
        serde_json::Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f.round() as i64)),
        serde_json::Value::String(s) => s
            .trim()
            .parse::<i64>()
            .ok()
            .or_else(|| s.trim().parse::<f64>().ok().map(|f| f.round() as i64)),
        _ => None,
    }
}

fn codex_window_label(minutes: Option<f64>, fallback_id: &str) -> String {
    if let Some(m) = minutes {
        if (m - 300.0).abs() <= 30.0 {
            return "5-hour limit".to_string();
        }
        if (m - 10_080.0).abs() <= 720.0 {
            return "Weekly limit".to_string();
        }
        if (m - 1_440.0).abs() <= 120.0 {
            return "Daily limit".to_string();
        }
        if m >= 60.0 {
            let hours = (m / 60.0 * 10.0).round() / 10.0;
            if (hours.fract()).abs() < f64::EPSILON {
                return format!("{hours:.0}-hour limit");
            }
            return format!("{hours:.1}-hour limit");
        }
        return format!("{m:.0}-minute limit");
    }
    match fallback_id {
        "primary" => "Primary limit".to_string(),
        "secondary" => "Secondary limit".to_string(),
        other => other.to_string(),
    }
}

fn parse_codex_window(id: &str, value: &serde_json::Value, prefix: &str) -> Option<CliUsageWindow> {
    let used = json_number(
        value
            .get("usedPercent")
            .or_else(|| value.get("used_percent")),
    )?;
    let minutes = json_number(
        value
            .get("windowDurationMins")
            .or_else(|| value.get("window_minutes"))
            .or_else(|| value.get("windowDurationMinutes")),
    );
    let resets_at = json_i64(value.get("resetsAt").or_else(|| value.get("resets_at")));
    let label = codex_window_label(minutes, id);
    Some(CliUsageWindow {
        id: id.to_string(),
        label: if prefix.is_empty() {
            label
        } else {
            format!("{prefix} · {label}")
        },
        used_percent: (used * 10.0).round() / 10.0,
        window_minutes: minutes,
        resets_at,
        resets_at_text: None,
        remaining_percent: None,
    })
}

fn push_codex_snapshot_windows(
    out: &mut Vec<CliUsageWindow>,
    snapshot: &serde_json::Value,
    id_prefix: &str,
) {
    let limit_name = snapshot
        .get("limitName")
        .or_else(|| snapshot.get("limit_name"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let prefix = if limit_name.trim().is_empty() {
        String::new()
    } else {
        limit_name.trim().to_string()
    };
    let primary = snapshot
        .get("primary")
        .or_else(|| snapshot.get("primary_limit"));
    if let Some(value) = primary {
        let id = if id_prefix.is_empty() {
            "primary".to_string()
        } else {
            format!("{id_prefix}:primary")
        };
        if let Some(window) = parse_codex_window(&id, value, &prefix) {
            out.push(window);
        }
    }
    let secondary = snapshot
        .get("secondary")
        .or_else(|| snapshot.get("secondary_limit"));
    if let Some(value) = secondary {
        let id = if id_prefix.is_empty() {
            "secondary".to_string()
        } else {
            format!("{id_prefix}:secondary")
        };
        if let Some(window) = parse_codex_window(&id, value, &prefix) {
            out.push(window);
        }
    }
}

/// Parses a Codex `account/rateLimits/read` JSON-RPC response (or snapshot).
fn parse_codex_rate_limits_response(provider: &str, raw: &serde_json::Value) -> CliUsageSnapshot {
    let mut snapshot = empty_usage_snapshot(provider);
    let root = raw.get("result").unwrap_or(raw);

    if let Some(error) = root.get("error").or_else(|| raw.get("error")) {
        let message = error
            .get("message")
            .and_then(|v| v.as_str())
            .or_else(|| error.as_str())
            .unwrap_or("Codex CLI could not read account limits.");
        let lower = message.to_lowercase();
        snapshot.error = Some(
            if lower.contains("authentication")
                || lower.contains("not logged in")
                || lower.contains("login")
            {
                "Sign in to Codex CLI to view account limits.".to_string()
            } else {
                message.to_string()
            },
        );
        return snapshot;
    }

    let limits = root
        .get("rateLimits")
        .or_else(|| root.get("rate_limits"))
        .unwrap_or(root);
    let plan = limits
        .get("planType")
        .or_else(|| limits.get("plan_type"))
        .or_else(|| root.get("planType"))
        .or_else(|| root.get("plan_type"))
        .and_then(|v| v.as_str())
        .map(String::from);
    snapshot.plan = plan;

    let mut windows = Vec::new();
    push_codex_snapshot_windows(&mut windows, limits, "");

    if let Some(map) = root
        .get("rateLimitsByLimitId")
        .or_else(|| root.get("rate_limits_by_limit_id"))
        .and_then(|v| v.as_object())
    {
        let primary_limit_id = limits
            .get("limitId")
            .or_else(|| limits.get("limit_id"))
            .and_then(|v| v.as_str());
        for (limit_id, entry) in map {
            if Some(limit_id.as_str()) == primary_limit_id {
                continue;
            }
            push_codex_snapshot_windows(&mut windows, entry, limit_id);
        }
    }

    snapshot.windows = windows;
    snapshot
}

/// Collects quota buckets from every shape `agy usage --json` has used:
/// a flat `{ "buckets": [...] }` object (pre-1.5.22), a top-level array, and
/// the current `{ "command": { "data": { "groups": [{ "name", "buckets": [...] }] } } }`
/// payload. Each bucket keeps the name of the group that owns it.
fn collect_agy_buckets<'a>(
    value: &'a serde_json::Value,
    group: Option<&'a str>,
    out: &mut Vec<(Option<&'a str>, &'a serde_json::Value)>,
) {
    match value {
        serde_json::Value::Array(items) => {
            for item in items {
                let looks_like_bucket = item.get("remainingFraction").is_some()
                    || item.get("remaining_fraction").is_some()
                    || item.get("usedFraction").is_some()
                    || item.get("used_fraction").is_some();
                if looks_like_bucket {
                    out.push((group, item));
                } else if item.is_object() || item.is_array() {
                    collect_agy_buckets(item, group, out);
                }
            }
        }
        serde_json::Value::Object(map) => {
            if let Some(buckets) = value.get("buckets").and_then(|v| v.as_array()) {
                let group_name = value
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                for bucket in buckets {
                    out.push((group_name.or(group), bucket));
                }
            }
            for (key, child) in map {
                if key == "buckets" {
                    continue;
                }
                if child.is_object() || child.is_array() {
                    collect_agy_buckets(child, group, out);
                }
            }
        }
        _ => {}
    }
}

fn parse_agy_usage_output(provider: &str, raw: &str) -> CliUsageSnapshot {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return usage_error_snapshot(provider, "Antigravity CLI returned no usage data.");
    }
    let lower = trimmed.to_lowercase();
    if lower.contains("please sign in")
        || lower.contains("not signed in")
        || lower.contains("sign in to view")
    {
        return usage_error_snapshot(
            provider,
            "Sign in to Antigravity CLI to view account limits.",
        );
    }
    let json_start = trimmed.find('{').or_else(|| trimmed.find('['));
    let Some(start) = json_start else {
        let snippet: String = trimmed.chars().take(300).collect();
        return usage_error_snapshot(provider, snippet);
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&trimmed[start..]) else {
        let snippet: String = trimmed.chars().take(300).collect();
        return usage_error_snapshot(provider, snippet);
    };
    // Only payloads shaped like usage (top-level array, or an object carrying
    // buckets / groups / command) are treated as quota data. Any other JSON
    // (for example an auth/error document) must not be read as "0% used".
    let known_shape = value.is_array()
        || ["buckets", "groups", "command"]
            .iter()
            .any(|key| value.get(*key).is_some());
    if !known_shape {
        return usage_error_snapshot(
            provider,
            "Antigravity CLI returned usage data in an unexpected format.",
        );
    }
    let mut buckets: Vec<(Option<&str>, &serde_json::Value)> = Vec::new();
    collect_agy_buckets(&value, None, &mut buckets);
    if let Some(err) = value.get("error").and_then(|v| v.as_str()) {
        return usage_error_snapshot(provider, err.to_string());
    }
    if buckets.is_empty() {
        if let Some(message) = value.get("message").and_then(|v| v.as_str()) {
            return usage_error_snapshot(provider, message.to_string());
        }
        return usage_error_snapshot(
            provider,
            "Antigravity CLI returned usage data in an unexpected format.",
        );
    }

    let mut snapshot = empty_usage_snapshot(provider);
    let mut windows = Vec::new();
    for (index, (group, bucket)) in buckets.iter().enumerate() {
        if bucket
            .get("disabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            continue;
        }
        let id = bucket
            .get("bucketId")
            .or_else(|| bucket.get("bucket_id"))
            .or_else(|| bucket.get("id"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("bucket-{index}"));
        let display = bucket
            .get("displayName")
            .or_else(|| bucket.get("display_name"))
            .or_else(|| bucket.get("name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let refresh = bucket
            .get("refreshWindowLabel")
            .or_else(|| bucket.get("refresh_window_label"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let window_key = bucket
            .get("window")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let base_label = match (display, refresh, window_key) {
            (Some(name), Some(window), _) => format!("{name} · {window}"),
            (Some(name), None, _) => name.to_string(),
            (None, Some(window), _) => format!("{} · {window}", id.replace(['_', '-'], " ")),
            (None, None, Some(window)) => format!("{} · {window}", id.replace(['_', '-'], " ")),
            (None, None, None) => id.clone(),
        };
        let label = match group.filter(|g| g.to_lowercase() != base_label.to_lowercase()) {
            Some(g) => format!("{g} · {base_label}"),
            None => base_label,
        };
        let remaining_fraction = json_number(
            bucket
                .get("remainingFraction")
                .or_else(|| bucket.get("remaining_fraction")),
        );
        let used_fraction = json_number(
            bucket
                .get("usedFraction")
                .or_else(|| bucket.get("used_fraction")),
        );
        let (used_percent, remaining_percent) = if let Some(rem) = remaining_fraction {
            let remaining = (rem * 100.0).clamp(0.0, 100.0);
            ((100.0 - remaining).max(0.0), Some(remaining))
        } else if let Some(used) = used_fraction {
            (
                (used * 100.0).max(0.0),
                Some((100.0 - used * 100.0).clamp(0.0, 100.0)),
            )
        } else {
            continue;
        };
        let reset_value = bucket.get("resetTime").or_else(|| bucket.get("reset_time"));
        let mut resets_at = None;
        let mut resets_at_text = None;
        match reset_value {
            Some(serde_json::Value::Number(n)) => {
                resets_at = n.as_i64().or_else(|| n.as_f64().map(|f| f.round() as i64));
            }
            Some(serde_json::Value::String(s)) if !s.trim().is_empty() => {
                if let Ok(epoch) = s.trim().parse::<i64>() {
                    resets_at = Some(epoch);
                } else {
                    resets_at_text = Some(s.trim().to_string());
                }
            }
            Some(serde_json::Value::Object(map)) => {
                if let Some(seconds) = json_i64(map.get("seconds")) {
                    resets_at = Some(seconds);
                }
            }
            _ => {}
        }
        windows.push(CliUsageWindow {
            id,
            label,
            used_percent: (used_percent * 10.0).round() / 10.0,
            window_minutes: None,
            resets_at,
            resets_at_text,
            remaining_percent,
        });
    }
    snapshot.windows = windows;
    snapshot
}

fn parse_claude_usage_output(provider: &str, raw: &str) -> CliUsageSnapshot {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return usage_error_snapshot(provider, "Claude CLI returned no usage data.");
    }
    let json_start = trimmed.find('{');
    let Some(start) = json_start else {
        let lower = trimmed.to_lowercase();
        if lower.contains("not logged in") || lower.contains("sign in") || lower.contains("auth") {
            return usage_error_snapshot(provider, "Sign in to Claude Code CLI to view usage.");
        }
        let mut snapshot = empty_usage_snapshot(provider);
        snapshot.summary_text = Some(trimmed.chars().take(2000).collect());
        return snapshot;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&trimmed[start..]) else {
        let mut snapshot = empty_usage_snapshot(provider);
        snapshot.summary_text = Some(trimmed.chars().take(2000).collect());
        return snapshot;
    };
    let is_error = value
        .get("is_error")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || value
            .get("subtype")
            .and_then(|v| v.as_str())
            .map(|s| s.starts_with("error"))
            .unwrap_or(false);
    let result_text = value
        .get("result")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if is_error {
        let message = if result_text.is_empty() {
            "Claude CLI could not read usage.".to_string()
        } else {
            result_text.chars().take(500).collect()
        };
        return usage_error_snapshot(provider, message);
    }
    let mut snapshot = empty_usage_snapshot(provider);
    if !result_text.is_empty() {
        snapshot.summary_text = Some(result_text.to_string());
    } else if let Some(usage) = value.get("usage") {
        let input = json_i64(usage.get("input_tokens")).unwrap_or(0);
        let output = json_i64(usage.get("output_tokens")).unwrap_or(0);
        let cache_read = json_i64(usage.get("cache_read_input_tokens")).unwrap_or(0);
        let cache_write = json_i64(usage.get("cache_creation_input_tokens")).unwrap_or(0);
        snapshot.summary_text = Some(format!(
            "Usage: {input} input, {output} output, {cache_read} cache read, {cache_write} cache write"
        ));
    }
    snapshot
}

async fn run_claude_usage(bin: &Path, provider: &str) -> CliUsageSnapshot {
    match run_probe(bin, &["-p", "/usage", "--output-format", "json"], 20_000).await {
        Some(out) => {
            let raw = if out.stdout.trim().is_empty() {
                out.stderr
            } else {
                out.stdout
            };
            parse_claude_usage_output(provider, &raw)
        }
        None => usage_error_snapshot(provider, "Could not run `claude -p /usage`."),
    }
}

async fn run_agy_usage(bin: &Path, provider: &str) -> CliUsageSnapshot {
    match run_probe(bin, &["usage", "--json"], 20_000).await {
        Some(out) => {
            let raw = if out.stdout.trim().is_empty() {
                out.stderr
            } else {
                out.stdout
            };
            parse_agy_usage_output(provider, &raw)
        }
        None => usage_error_snapshot(provider, "Could not run `agy usage --json`."),
    }
}

async fn send_rpc_line(
    stdin: &mut tokio::process::ChildStdin,
    value: &serde_json::Value,
) -> Result<(), String> {
    let mut line = serde_json::to_string(value).map_err(|e| format!("JSON encode failed: {e}"))?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("Could not write to `codex app-server`: {e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("Could not flush `codex app-server`: {e}"))?;
    Ok(())
}

async fn read_rpc_response(
    reader: &mut tokio::io::Lines<tokio::io::BufReader<tokio::process::ChildStdout>>,
    id: i64,
    timeout_secs: u64,
) -> Result<serde_json::Value, String> {
    let read = async {
        loop {
            match reader.next_line().await {
                Ok(Some(line)) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
                        if value.get("id").and_then(|v| v.as_i64()) == Some(id) {
                            break Ok(value);
                        }
                    }
                }
                Ok(None) => break Err("`codex app-server` closed before answering.".to_string()),
                Err(err) => break Err(format!("Could not read `codex app-server` output: {err}")),
            }
        }
    };
    match tokio::time::timeout(Duration::from_secs(timeout_secs), read).await {
        Ok(result) => result,
        Err(_) => Err("`codex app-server` timed out while reading account limits.".to_string()),
    }
}

async fn run_codex_rate_limits(bin: &Path) -> Result<serde_json::Value, String> {
    let args: Vec<String> = vec!["app-server".to_string()];
    let mut cmd = configure_command(bin, &args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start `codex app-server`: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "`codex app-server` stdin was unavailable.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "`codex app-server` stdout was unavailable.".to_string())?;
    let mut reader = tokio::io::BufReader::new(stdout).lines();

    let init = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "clientInfo": { "name": "nexusagent", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let result = async {
        send_rpc_line(&mut stdin, &init).await?;
        let _ = read_rpc_response(&mut reader, 1, 8).await?;
        send_rpc_line(
            &mut stdin,
            &serde_json::json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
        )
        .await?;
        send_rpc_line(
            &mut stdin,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "account/rateLimits/read",
                "params": {}
            }),
        )
        .await?;
        read_rpc_response(&mut reader, 2, 12).await
    }
    .await;
    let _ = child.kill().await;
    let _ = child.wait().await;
    result
}

/// Reads account usage / rate-limit windows for a local CLI.
#[tauri::command]
pub async fn fetch_cli_usage(
    provider: String,
    custom_path: Option<String>,
) -> Result<CliUsageSnapshot, String> {
    let spec = provider_spec(&provider)?;
    let Some(bin) = resolve_provider_binary(&provider, spec.default_bin, custom_path.as_deref())
    else {
        return Ok(usage_error_snapshot(
            &provider,
            format!(
                "`{}` was not found. Install it or set a custom binary path in Settings.",
                spec.default_bin
            ),
        ));
    };
    Ok(match provider.as_str() {
        "codex" => match run_codex_rate_limits(&bin).await {
            Ok(value) => parse_codex_rate_limits_response(&provider, &value),
            Err(err) => usage_error_snapshot(&provider, err),
        },
        "antigravity" => run_agy_usage(&bin, &provider).await,
        "claude" => run_claude_usage(&bin, &provider).await,
        _ => usage_error_snapshot(
            &provider,
            "Account limit checks are available for Claude Code, Codex, and Antigravity CLI.",
        ),
    })
}

#[cfg(any(not(target_os = "windows"), test))]
fn quote_posix_shell(value: &str) -> String {
    if value.is_empty() {
        return "''".to_string();
    }
    if value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "-_./:@".contains(c))
    {
        return value.to_string();
    }
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(target_os = "windows")]
fn write_windows_login_script(bin: &str, login_args: &[&str]) -> Result<PathBuf, String> {
    use std::io::Write;
    if bin.contains('"') {
        return Err("CLI binary path cannot contain a double quote.".to_string());
    }
    let safe_bin = bin.replace('%', "%%");
    let args_str = if login_args.is_empty() {
        String::new()
    } else {
        format!(" {}", login_args.join(" "))
    };
    let content = format!(
        "@echo off\r\nchcp 65001 >nul\r\n\"{safe_bin}\"{args_str}\r\necho.\r\necho Press any key to close this window...\r\npause >nul\r\n"
    );
    for attempt in 0..8u32 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "nexus-agent-login-{}-{nanos}-{attempt}.cmd",
            std::process::id()
        ));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                if let Err(e) = f.write_all(content.as_bytes()) {
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("Failed to write login script: {e}"));
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Failed to create login script: {e}")),
        }
    }
    Err("Could not allocate a unique login script path.".to_string())
}

#[cfg(any(unix, test))]
fn posix_login_wait_script(full_cmd: &str) -> String {
    // POSIX-sh compatible (dash has no `read -p`; prompt is printed via printf).
    format!("{full_cmd}; echo; printf 'Press Enter to close...'; read -r _nexus_close")
}

/// Opens an external terminal window running `bin` with `args` (login and
/// interactive logout flows). Returns a human-readable note on success.
fn open_terminal_for_cli(bin: &Path, args: &[&str]) -> Result<String, String> {
    let bin = bin.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let script_path = write_windows_login_script(&bin, args)?;
        let mut cmd = std::process::Command::new("cmd");
        // `raw_arg` hands cmd.exe the exact command line (no Rust CRT double-quote
        // mangling). First quoted string after `start` is the window title.
        cmd.raw_arg(format!(
            "/C start \"NexusAgent Login\" \"{}\"",
            script_path.display()
        ));
        match cmd.spawn() {
            Ok(_) => {
                let cleanup = script_path.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(180));
                    let _ = std::fs::remove_file(cleanup);
                });
                Ok(format!("Opened terminal for `{bin}`"))
            }
            Err(e) => {
                let _ = std::fs::remove_file(&script_path);
                Err(format!(
                    "Failed to open terminal. Run `{bin}` manually ({e})"
                ))
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let quoted_args: Vec<String> = args.iter().map(|a| quote_posix_shell(a)).collect();
        let full_cmd = if quoted_args.is_empty() {
            quote_posix_shell(&bin)
        } else {
            format!("{} {}", quote_posix_shell(&bin), quoted_args.join(" "))
        };

        #[cfg(target_os = "macos")]
        {
            let escaped = full_cmd.replace('\\', "\\\\").replace('"', "\\\"");
            let script = format!("tell application \"Terminal\" to do script \"{escaped}\"");
            std::process::Command::new("osascript")
                .args(["-e", &script])
                .spawn()
                .map_err(|e| {
                    format!("Failed to open Terminal.app. Run manually: {full_cmd} ({e})")
                })?;
            return Ok(format!("Opened Terminal for `{full_cmd}`"));
        }

        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let sh_cmd = posix_login_wait_script(&full_cmd);
            let candidates: Vec<(&str, Vec<&str>)> = vec![
                ("x-terminal-emulator", vec!["-e", "sh", "-c", &sh_cmd]),
                ("gnome-terminal", vec!["--", "sh", "-c", &sh_cmd]),
                ("konsole", vec!["-e", "sh", "-c", &sh_cmd]),
                ("xfce4-terminal", vec!["-x", "sh", "-c", &sh_cmd]),
                ("alacritty", vec!["-e", "sh", "-c", &sh_cmd]),
                ("kitty", vec!["sh", "-c", &sh_cmd]),
                ("xterm", vec!["-e", "sh", "-c", &sh_cmd]),
            ];

            for (term, args) in candidates {
                if resolve_binary(term, None).is_some() {
                    let mut cmd = std::process::Command::new(term);
                    cmd.args(&args);
                    if cmd.spawn().is_ok() {
                        return Ok(format!("Opened {term} for `{full_cmd}`"));
                    }
                }
            }

            Err(format!(
                "No terminal emulator found on this system. Please run `{full_cmd}` in your terminal."
            ))
        }
    }
}

/// Launches the provider CLI login flow in an external terminal window so the
/// user can complete interactive subscription / OAuth sign-in.
#[tauri::command]
pub async fn launch_cli_login(
    provider: String,
    custom_path: Option<String>,
) -> Result<String, String> {
    let spec = provider_spec(&provider)?;
    let bin_path = resolve_provider_binary(&provider, spec.default_bin, custom_path.as_deref())
        .ok_or_else(|| {
            let label = custom_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(spec.default_bin);
            format!(
                "`{label}` was not found as an executable CLI on this system. Install it first or set a valid custom binary path in Settings."
            )
        })?;
    open_terminal_for_cli(&bin_path, spec.login_args)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliLogoutResult {
    pub ok: bool,
    pub message: String,
    /// Credential files that were removed by the file fallback.
    pub removed: Vec<String>,
    pub used_command: bool,
    /// True when the logout opened an external terminal; the frontend polls the
    /// CLI status until it reports signed out.
    pub interactive: bool,
}

fn remove_file_tracked(path: &Path, removed: &mut Vec<String>) {
    if path.is_file() && std::fs::remove_file(path).is_ok() {
        removed.push(path.to_string_lossy().to_string());
    }
}

/// Kept in sync with `probe_kilo_auth`: Kilo Code CLI is an OpenCode fork and
/// stores credentials in `auth.json` under the data directory.
fn kilo_auth_file_candidates() -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("kilo").join("auth.json"));
        }
    }
    if let Some(home) = home_dir() {
        paths.push(
            home.join(".local")
                .join("share")
                .join("kilo")
                .join("auth.json"),
        );
        paths.push(home.join(".config").join("kilo").join("auth.json"));
        #[cfg(target_os = "macos")]
        paths.push(
            home.join("Library")
                .join("Application Support")
                .join("kilo")
                .join("auth.json"),
        );
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let trimmed = appdata.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("kilo").join("auth.json"));
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let trimmed = local.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed).join("kilo").join("auth.json"));
        }
    }
    paths
}

/// Clears a CLI's stored credentials when no non-interactive logout command
/// exists (documented per provider in the changelog/README).
fn clear_cli_credentials(provider: &str) -> Vec<String> {
    let Some(home) = home_dir() else {
        return Vec::new();
    };
    let mut removed: Vec<String> = Vec::new();
    match provider {
        // `claude auth logout` normally handles this. On macOS Claude Code keeps
        // its OAuth token in the Keychain ("Claude Code-credentials"), so the
        // file fallback also deletes that item when the CLI could not.
        "claude" => {
            remove_file_tracked(
                &home.join(".claude").join(".credentials.json"),
                &mut removed,
            );
            #[cfg(target_os = "macos")]
            {
                let status = std::process::Command::new("security")
                    .args(["delete-generic-password", "-s", "Claude Code-credentials"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                if status.map(|s| s.success()).unwrap_or(false) {
                    removed.push("macOS Keychain: Claude Code-credentials".to_string());
                }
            }
        }
        // `codex logout` normally handles this.
        "codex" => remove_file_tracked(&home.join(".codex").join("auth.json"), &mut removed),
        // `agy logout` normally handles this (keyring + fallback files).
        "antigravity" => {
            let dir = home.join(".gemini").join("antigravity-cli");
            for name in [
                "antigravity-oauth-token-unified",
                "antigravity-oauth-token",
                "antigravity-oauth-token-unified-session",
            ] {
                remove_file_tracked(&dir.join(name), &mut removed);
            }
            remove_file_tracked(
                &home.join(".gemini").join("antigravity-unified-session"),
                &mut removed,
            );
        }
        // `opencode auth logout` is an interactive provider picker: there is
        // no non-interactive form, so the credential store is removed.
        "opencode" => {
            for path in opencode_auth_file_candidates() {
                remove_file_tracked(&path, &mut removed);
            }
        }
        // `kilo auth logout [provider]` is the OpenCode-style picker; clear auth.json.
        "kilo" => {
            for path in kilo_auth_file_candidates() {
                remove_file_tracked(&path, &mut removed);
            }
        }
        // Copilot CLI only exposes `/logout` inside the TUI; its token cache
        // lives in `~/.copilot/config.json` (and the OS keyring).
        "copilot" => {
            let dir = std::env::var_os("COPILOT_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".copilot"));
            remove_file_tracked(&dir.join("config.json"), &mut removed);
            #[cfg(target_os = "macos")]
            {
                let _ = std::process::Command::new("security")
                    .args(["delete-generic-password", "-s", "copilot-cli"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
        // CodeBuddy signs out via `/logout` in the TUI; clear its credential files.
        "codebuddy" => {
            for path in [
                home.join(".codebuddy").join(".credentials.json"),
                home.join(".codebuddy").join("credentials.json"),
                home.join(".credentials.json"),
                home.join(".codebuddy.json"),
            ] {
                remove_file_tracked(&path, &mut removed);
            }
        }
        // Cline CLI has no logout subcommand; scrub only the credential fields
        // from providers.json so the user's model/provider configuration stays.
        "cline" => {
            let path = home
                .join(".cline")
                .join("data")
                .join("settings")
                .join("providers.json");
            if scrub_cline_providers_file(&path) {
                removed.push(format!("{} (credentials removed)", path.to_string_lossy()));
            }
        }
        // Gemini CLI only exposes `/auth logout` in the TUI; remove the OAuth files.
        "gemini" => {
            for name in ["oauth_creds.json", "google_accounts.json"] {
                remove_file_tracked(&home.join(".gemini").join(name), &mut removed);
            }
        }
        // `pi auth logout <provider>` needs a provider name; clear the credential store.
        "pi" => {
            if let Some(dir) = pi_agent_dir() {
                remove_file_tracked(&dir.join("auth.json"), &mut removed);
            }
        }
        // `hermes logout` normally handles this.
        "hermes" => {
            if let Some(dir) = hermes_home_dir() {
                remove_file_tracked(&dir.join("auth.json"), &mut removed);
            }
        }
        // `cursor-agent logout` normally handles this. On macOS the CLI keeps
        // its tokens in the Keychain when no file backend is configured; the
        // file backend writes ~/.cursor/auth.json.
        "cursor" => {
            if let Some(path) = cursor_auth_file() {
                remove_file_tracked(&path, &mut removed);
            }
            #[cfg(target_os = "macos")]
            {
                for service in ["cursor-access-token", "cursor-refresh-token"] {
                    let status = std::process::Command::new("security")
                        .args([
                            "delete-generic-password",
                            "-s",
                            service,
                            "-a",
                            "cursor-user",
                        ])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                    if status.map(|s| s.success()).unwrap_or(false) {
                        removed.push(format!("macOS Keychain: {service}"));
                    }
                }
            }
        }
        // Grok Build has no logout subcommand; its session lives in auth.json.
        "grok" => {
            if let Some(dir) = grok_home_dir() {
                remove_file_tracked(&dir.join("auth.json"), &mut removed);
            }
        }
        _ => {}
    }
    removed
}

/// Signs out of a local CLI. Providers with a real non-interactive logout
/// command run it first; everything else clears the credential files listed in
/// `clear_cli_credentials`. Re-probing happens on the frontend afterwards.
#[tauri::command]
pub async fn launch_cli_logout(
    provider: String,
    custom_path: Option<String>,
) -> Result<CliLogoutResult, String> {
    let spec = provider_spec(&provider)?;
    let bin = resolve_provider_binary(&provider, spec.default_bin, custom_path.as_deref());

    // Interactive logout (provider picker / prompt): open a terminal and let the
    // frontend poll the connection state until it reports signed out.
    if spec.logout_interactive && !spec.logout_args.is_empty() {
        if let Some(bin) = bin.as_deref() {
            if let Ok(message) = open_terminal_for_cli(bin, spec.logout_args) {
                return Ok(CliLogoutResult {
                    ok: true,
                    message: format!(
                        "{message} Finish signing out there — NexusAgent re-checks the connection automatically."
                    ),
                    removed: Vec::new(),
                    used_command: true,
                    interactive: true,
                });
            }
        }
    }

    let mut command_error: Option<String> = None;
    if !spec.logout_interactive && !spec.logout_args.is_empty() {
        if let Some(bin) = bin.as_deref() {
            if let Some(out) = run_probe(bin, spec.logout_args, 20_000).await {
                if out.success() {
                    let detail = first_meaningful_line(&out.combined())
                        .unwrap_or_else(|| format!("Signed out of {}.", spec.id));
                    return Ok(CliLogoutResult {
                        ok: true,
                        message: detail,
                        removed: Vec::new(),
                        used_command: true,
                        interactive: false,
                    });
                }
                command_error = first_meaningful_line(&out.combined())
                    .or_else(|| first_meaningful_line(&out.stderr));
            }
        }
    }
    let removed = clear_cli_credentials(&provider);
    if !removed.is_empty() {
        return Ok(CliLogoutResult {
            ok: true,
            message: format!(
                "Cleared {} stored credential file(s) for {}.",
                removed.len(),
                spec.id
            ),
            removed,
            used_command: false,
            interactive: false,
        });
    }
    match command_error {
        Some(note) => Err(format!("Could not sign out of {}: {note}", spec.id)),
        None => Err(format!(
            "Could not sign out of {}: no logout command succeeded and no stored credential file was found.",
            spec.id
        )),
    }
}

fn claude_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--permission-mode".into(), "plan".into()],
        "ask" => vec!["--permission-mode".into(), "default".into()],
        "full_auto" => vec!["--permission-mode".into(), "bypassPermissions".into()],
        _ => vec!["--permission-mode".into(), "acceptEdits".into()],
    }
}

fn codex_sandbox_for_mode(mode: &str) -> &'static str {
    match mode {
        "plan" | "ask" => "read-only",
        "full_auto" => "danger-full-access",
        _ => "workspace-write",
    }
}

/// `codex exec` runs non-interactively and immediately rejects approval prompts;
/// `approval_policy="never"` suppresses prompts cleanly. `-a` is not a `codex exec` flag.
fn codex_approval_policy_config() -> String {
    "approval_policy=\"never\"".to_string()
}

fn codex_permission_args(mode: &str) -> Vec<String> {
    vec![
        "-s".into(),
        codex_sandbox_for_mode(mode).into(),
        "-c".into(),
        codex_approval_policy_config(),
    ]
}

fn agy_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--mode".into(), "plan".into()],
        // `agy` only accepts `accept-edits`, `auto`, and `plan` for --mode (verified
        // on agy 1.6.4). Omitting the flag keeps the standard "request review"
        // behavior; in headless print mode approval requests are denied instead of
        // prompting, which matches the Ask/No-approvals contract.
        "ask" => Vec::new(),
        "full_auto" => vec!["--dangerously-skip-permissions".into()],
        _ => vec!["--mode".into(), "accept-edits".into()],
    }
}

fn opencode_permission_args(mode: &str) -> Vec<String> {
    if mode == "full_auto" {
        vec!["--auto".into()]
    } else {
        Vec::new()
    }
}

/// Returns (OPENCODE_CONFIG_CONTENT, OPENCODE_PERMISSION) values enforcing the
/// selected permission mode even though OpenCode has no plan/ask CLI flag.
/// Enabled MCP servers are merged into `OPENCODE_CONFIG_CONTENT` (`mcp` map,
/// verified against OpenCode's config schema: `type: "local"` with `command`
/// array, or `type: "remote"` with `url` and `headers`).
fn opencode_config_env(
    mode: &str,
    mcp_servers: Option<&[crate::mcp_client::McpServerSpec]>,
) -> (String, String) {
    let permission = match mode {
        "plan" => serde_json::json!({"edit": "deny", "bash": "deny", "webfetch": "deny"}),
        "ask" => serde_json::json!({"edit": "ask", "bash": "ask"}),
        "auto_edit" => serde_json::json!({"edit": "allow", "bash": "ask"}),
        _ => serde_json::json!({"edit": "allow", "bash": "allow"}),
    };
    let mut config = serde_json::json!({ "permission": permission });
    if let Some(servers) = mcp_servers {
        let mut mcp = serde_json::Map::new();
        for s in servers.iter().filter(|s| s.enabled) {
            let key = mcp_config_key(&s.name);
            if key.is_empty() {
                continue;
            }
            let entry = match s.transport.as_deref().unwrap_or("stdio") {
                "http" | "sse" => {
                    let Some(url) = s.url.as_deref().map(str::trim).filter(|u| !u.is_empty())
                    else {
                        continue;
                    };
                    let mut entry = serde_json::json!({
                        "type": "remote",
                        "url": url,
                        "enabled": true,
                    });
                    if let Some(headers) = &s.headers {
                        if !headers.is_empty() {
                            entry["headers"] = serde_json::json!(headers);
                        }
                    }
                    entry
                }
                _ => {
                    let mut command = vec![s.command.clone()];
                    command.extend(s.args.iter().cloned());
                    let mut entry = serde_json::json!({
                        "type": "local",
                        "command": command,
                        "enabled": true,
                    });
                    if let Some(env) = &s.env {
                        if !env.is_empty() {
                            entry["environment"] = serde_json::json!(env);
                        }
                    }
                    entry
                }
            };
            mcp.insert(key, entry);
        }
        if !mcp.is_empty() {
            config["mcp"] = serde_json::Value::Object(mcp);
        }
    }
    (config.to_string(), permission.to_string())
}

fn copilot_permission_args(mode: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["--no-ask-user".into()];
    match mode {
        "plan" => {
            args.push("--plan".into());
            for tool in ["write", "shell"] {
                args.push("--deny-tool".into());
                args.push(tool.into());
            }
        }
        "ask" => {
            for tool in ["write", "shell"] {
                args.push("--deny-tool".into());
                args.push(tool.into());
            }
        }
        "auto_edit" => {
            args.push("--allow-tool".into());
            args.push("write".into());
            args.push("--deny-tool".into());
            args.push("shell".into());
        }
        _ => {
            args.push("--allow-all-tools".into());
        }
    }
    args
}

fn codebuddy_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--permission-mode".into(), "plan".into()],
        "ask" => vec!["--permission-mode".into(), "default".into()],
        "auto_edit" => vec!["--permission-mode".into(), "acceptEdits".into()],
        _ => vec!["--dangerously-skip-permissions".into()],
    }
}

fn cline_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--plan".into()],
        // `-y` auto-approves Cline's limited unsupervised tool set (distinct from full yolo).
        "auto_edit" => vec!["-y".into()],
        "full_auto" => vec!["--auto-approve".into(), "true".into()],
        // Headless Cline cannot display approval prompts; `--auto-approve false` denies them.
        _ => vec!["--auto-approve".into(), "false".into()],
    }
}

fn gemini_permission_args(mode: &str) -> Vec<String> {
    let mode = match mode {
        "plan" => "plan",
        "ask" => "default",
        "auto_edit" => "auto_edit",
        "full_auto" => "yolo",
        _ => "default",
    };
    vec!["--approval-mode".into(), mode.into()]
}

/// Kilo Code ships built-in `plan` / `ask` primary agents whose permission
/// rules block edits and shell writes; the default agent behaves like
/// auto-edit. `--auto` auto-approves everything not explicitly denied.
fn kilo_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--agent".into(), "plan".into()],
        "ask" => vec!["--agent".into(), "ask".into()],
        "full_auto" => vec!["--auto".into()],
        _ => Vec::new(),
    }
}

/// Hermes has no plan/ask flag: non-interactive runs fail closed (dangerous
/// commands are denied without a TTY), so only Full auto passes `--yolo`.
fn hermes_permission_args(mode: &str) -> Vec<String> {
    if mode == "full_auto" {
        vec!["--yolo".into()]
    } else {
        Vec::new()
    }
}

/// Cursor CLI (`cursor-agent -p`): `--mode plan` plans without edits, `--mode
/// ask` is read-only Q&A, the default agent mode applies edits while shell
/// commands that need approval are denied headless, and `--force` auto-runs.
fn cursor_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--mode".into(), "plan".into()],
        "ask" => vec!["--mode".into(), "ask".into()],
        "full_auto" => vec!["--force".into()],
        _ => Vec::new(),
    }
}

/// Grok Build headless runs always start in ask mode. Plan mode uses
/// `--permission-mode plan`, auto-edit allows file edits through rule grants
/// (shell commands still ask and are denied without a TTY), and Full auto uses
/// `--always-approve` (its documented alias of `--yolo`).
fn grok_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--permission-mode".into(), "plan".into()],
        "auto_edit" => vec![
            "--allow".into(),
            "Edit".into(),
            "--allow".into(),
            "Write".into(),
        ],
        "full_auto" => vec!["--always-approve".into()],
        _ => Vec::new(),
    }
}

fn provider_permission_args(provider: &str, mode: &str) -> Vec<String> {
    match provider {
        "claude" => claude_permission_args(mode),
        "codex" => codex_permission_args(mode),
        "antigravity" => agy_permission_args(mode),
        "opencode" => opencode_permission_args(mode),
        "copilot" => copilot_permission_args(mode),
        "codebuddy" => codebuddy_permission_args(mode),
        "cline" => cline_permission_args(mode),
        "gemini" => gemini_permission_args(mode),
        "kilo" => kilo_permission_args(mode),
        "hermes" => hermes_permission_args(mode),
        "cursor" => cursor_permission_args(mode),
        "grok" => grok_permission_args(mode),
        _ => Vec::new(),
    }
}

fn agy_user_ndjson(prompt: &str) -> String {
    let val = serde_json::json!({
        "event": "user",
        "message": { "content": prompt }
    });
    format!("{}\n", val)
}

fn stream_json_user_event(prompt: &str) -> String {
    let val = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": [{ "type": "text", "text": prompt }]
        }
    });
    format!("{}\n", val)
}

fn resolve_use_stdin(provider: &str, requested: bool, prompt_len: usize) -> bool {
    match provider {
        // Cline `--json` rejects an empty positional prompt, so `requested` selects the
        // short-header-on-argv + full-prompt-on-stdin variant (see build_default_variants).
        "cline" => requested || prompt_len > STDIN_PROMPT_THRESHOLD_BYTES,
        // Verified on Copilot 1.0.129: piped stdin without `-p` runs non-interactively with
        // that prompt (avoids `.cmd` argv metacharacters and command-line length limits).
        "copilot" => true,
        // Codex `-` reads instructions from stdin in every variant.
        "codex" => true,
        // Cursor takes the prompt as a positional argument and Grok Build reads
        // it from `--single=`; neither reads the prompt from stdin.
        "cursor" | "grok" => false,
        _ => requested || prompt_len > STDIN_PROMPT_THRESHOLD_BYTES,
    }
}

fn make_invocation(args: Vec<String>, stdin_prompt: Option<String>) -> CliInvocation {
    CliInvocation { args, stdin_prompt }
}

fn build_default_variants(
    provider: &str,
    prompt: &str,
    mode: &str,
    use_stdin: bool,
) -> Vec<CliInvocation> {
    let perm = provider_permission_args(provider, mode);
    let with_perm = |mut args: Vec<String>| -> Vec<String> {
        args.extend(perm.clone());
        args
    };

    match provider {
        "claude" => {
            if use_stdin {
                let a1 = with_perm(vec![
                    "-p".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                    "--verbose".into(),
                    "--include-partial-messages".into(),
                ]);
                let a2 = with_perm(vec![
                    "-p".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                ]);
                let a3 = with_perm(vec!["-p".into()]);
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                    make_invocation(a3, Some(prompt.to_string())),
                ]
            } else {
                let a1 = with_perm(vec![
                    "-p".into(),
                    prompt.into(),
                    "--output-format".into(),
                    "stream-json".into(),
                    "--verbose".into(),
                    "--include-partial-messages".into(),
                ]);
                let a2 = with_perm(vec![
                    "-p".into(),
                    prompt.into(),
                    "--output-format".into(),
                    "stream-json".into(),
                ]);
                let a3 = with_perm(vec!["-p".into(), prompt.into()]);
                vec![
                    make_invocation(a1, None),
                    make_invocation(a2, None),
                    make_invocation(a3, None),
                ]
            }
        }
        "codex" => {
            let perm = codex_permission_args(mode);
            let build = |skip_git_check: bool| -> Vec<String> {
                let mut args: Vec<String> = vec!["exec".into()];
                args.extend(perm.clone());
                // Every variant keeps `--json` because the Codex parser consumes JSONL.
                args.push("--json".into());
                if skip_git_check {
                    args.push("--skip-git-repo-check".into());
                }
                args.push("-".into());
                args
            };
            let _ = use_stdin;
            vec![
                make_invocation(build(true), Some(prompt.to_string())),
                make_invocation(build(false), Some(prompt.to_string())),
            ]
        }
        "antigravity" => {
            let payload = agy_user_ndjson(prompt);
            if use_stdin {
                let a1 = with_perm(vec![
                    "--input-format".into(),
                    "stream-json".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                ]);
                // Fallback for older builds without stream-json stdin: pass the
                // prompt through `-p` instead of sending NDJSON as plain text.
                let mut a2 = with_perm(vec!["--output-format".into(), "stream-json".into()]);
                a2.push("-p".into());
                a2.push(prompt.to_string());
                vec![
                    make_invocation(a1, Some(payload)),
                    make_invocation(a2, None),
                ]
            } else {
                let a1 = with_perm(vec!["--output-format".into(), "stream-json".into()]);
                let mut a1 = a1;
                a1.push("-p".into());
                a1.push(prompt.to_string());
                let mut a2 = perm.clone();
                a2.push("-p".into());
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "opencode" => {
            if use_stdin {
                let a1 = with_perm(vec!["run".into(), "--format".into(), "json".into()]);
                let a2 = with_perm(vec!["run".into()]);
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                ]
            } else {
                let mut a1 = with_perm(vec!["run".into(), "--format".into(), "json".into()]);
                a1.push(prompt.to_string());
                let mut a2 = with_perm(vec!["run".into()]);
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "copilot" => {
            if use_stdin {
                let a1 = with_perm(vec!["--output-format".into(), "json".into()]);
                // Plain-text fallback keeps stdin prompt delivery without `-p`.
                let a2 = with_perm(Vec::new());
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                ]
            } else {
                let a1 = with_perm(vec![
                    "--output-format".into(),
                    "json".into(),
                    "-p".into(),
                    prompt.into(),
                ]);
                vec![make_invocation(a1, None)]
            }
        }
        "codebuddy" => {
            let payload = stream_json_user_event(prompt);
            if use_stdin {
                let a1 = with_perm(vec![
                    "-p".into(),
                    "--input-format".into(),
                    "stream-json".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                    "--include-partial-messages".into(),
                    "--verbose".into(),
                ]);
                let a2 = with_perm(vec![
                    "-p".into(),
                    "--input-format".into(),
                    "stream-json".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                ]);
                vec![
                    make_invocation(a1, Some(payload.clone())),
                    make_invocation(a2, Some(payload)),
                ]
            } else {
                let a1 = with_perm(vec![
                    "-p".into(),
                    prompt.into(),
                    "--output-format".into(),
                    "stream-json".into(),
                    "--include-partial-messages".into(),
                    "--verbose".into(),
                ]);
                let a2 = with_perm(vec![
                    "-p".into(),
                    prompt.into(),
                    "--output-format".into(),
                    "stream-json".into(),
                ]);
                let a3 = with_perm(vec!["-p".into(), prompt.into()]);
                vec![
                    make_invocation(a1, None),
                    make_invocation(a2, None),
                    make_invocation(a3, None),
                ]
            }
        }
        "cline" => {
            if use_stdin {
                // Large prompts / Windows `.cmd` wrappers: short header in argv,
                // full prompt over stdin (Cline concatenates both before running).
                let mut a1 = with_perm(vec!["--json".into()]);
                a1.push(CLINE_STDIN_HEADER.into());
                let mut a2 = with_perm(Vec::new());
                a2.push(CLINE_STDIN_HEADER.into());
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                ]
            } else {
                // Prompt must be a positional argument for Cline `--json` mode.
                let mut a1 = with_perm(vec!["--json".into()]);
                a1.push(prompt.to_string());
                let mut a2 = with_perm(Vec::new());
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "gemini" => {
            if use_stdin {
                let a1 = with_perm(vec![
                    "--output-format".into(),
                    "stream-json".into(),
                    "--skip-trust".into(),
                ]);
                let a2 = with_perm(vec!["--skip-trust".into()]);
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                ]
            } else {
                let mut a1 = with_perm(vec![
                    "--output-format".into(),
                    "stream-json".into(),
                    "--skip-trust".into(),
                    "-p".into(),
                ]);
                a1.push(prompt.to_string());
                let mut a2 = with_perm(vec!["--skip-trust".into(), "-p".into()]);
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "kilo" => {
            if use_stdin {
                let a1 = with_perm(vec!["run".into(), "--format".into(), "json".into()]);
                let a2 = with_perm(vec!["run".into()]);
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                ]
            } else {
                let mut a1 = with_perm(vec!["run".into(), "--format".into(), "json".into()]);
                a1.push(prompt.to_string());
                let mut a2 = with_perm(vec!["run".into()]);
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "pi" => {
            if use_stdin {
                let a1 = with_perm(vec![
                    "-p".into(),
                    "--mode".into(),
                    "json".into(),
                    "--".into(),
                ]);
                let a2 = with_perm(vec!["-p".into(), "--".into()]);
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                ]
            } else {
                let mut a1 = with_perm(vec![
                    "-p".into(),
                    "--mode".into(),
                    "json".into(),
                    "--".into(),
                ]);
                a1.push(prompt.to_string());
                let mut a2 = with_perm(vec!["-p".into(), "--".into()]);
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "hermes" => {
            if use_stdin {
                // Newer builds read the prompt verbatim from stdin; the last
                // variant keeps older builds (0.19) working via `-q <prompt>`.
                let a1 = with_perm(vec![
                    "chat".into(),
                    "--format".into(),
                    "stream-json".into(),
                    "--query-file".into(),
                    "-".into(),
                ]);
                let a2 = with_perm(vec![
                    "chat".into(),
                    "-Q".into(),
                    "--query-file".into(),
                    "-".into(),
                ]);
                let mut a3 = with_perm(vec!["chat".into(), "-Q".into(), "-q".into()]);
                a3.push(prompt.to_string());
                vec![
                    make_invocation(a1, Some(prompt.to_string())),
                    make_invocation(a2, Some(prompt.to_string())),
                    make_invocation(a3, None),
                ]
            } else {
                let mut a1 = with_perm(vec![
                    "chat".into(),
                    "--format".into(),
                    "stream-json".into(),
                    "-q".into(),
                ]);
                a1.push(prompt.to_string());
                let mut a2 = with_perm(vec!["chat".into(), "-Q".into(), "-q".into()]);
                a2.push(prompt.to_string());
                vec![make_invocation(a1, None), make_invocation(a2, None)]
            }
        }
        "cursor" => {
            // `cursor-agent -p` takes the prompt as a positional argument; `--`
            // keeps a prompt that starts with "-" from being read as an option.
            // The second variant drops `--stream-partial-output` for builds
            // that reject it (the parser then uses the terminal result text).
            let build = |partial: bool| -> Vec<String> {
                let mut args = vec!["-p".into(), "--output-format".into(), "stream-json".into()];
                if partial {
                    args.push("--stream-partial-output".into());
                }
                args.push("--trust".into());
                args.extend(perm.clone());
                args.push("--".into());
                args.push(prompt.to_string());
                args
            };
            let build_no_trust = |partial: bool| -> Vec<String> {
                let mut args = vec!["-p".into(), "--output-format".into(), "stream-json".into()];
                if partial {
                    args.push("--stream-partial-output".into());
                }
                args.extend(perm.clone());
                args.push("--".into());
                args.push(prompt.to_string());
                args
            };
            // Variants degrade one flag at a time so builds that reject
            // --stream-partial-output or --trust still run headless.
            vec![
                make_invocation(build(true), None),
                make_invocation(build(false), None),
                make_invocation(build_no_trust(false), None),
            ]
        }
        "grok" => {
            // `--single=<prompt>` keeps the prompt attached to the flag so a
            // leading "-" is never parsed as an option. Later variants degrade
            // streaming-json → json and drop --no-auto-update for older builds.
            let build = |output_format: &str, auto_update_flag: bool| -> Vec<String> {
                let mut args = vec!["--output-format".into(), output_format.into()];
                if auto_update_flag {
                    args.push("--no-auto-update".into());
                }
                args.extend(perm.clone());
                args.push(format!("--single={prompt}"));
                args
            };
            vec![
                make_invocation(build("streaming-json", true), None),
                make_invocation(build("json", true), None),
                make_invocation(build("json", false), None),
            ]
        }
        _ => Vec::new(),
    }
}

#[cfg(test)]
fn build_cli_arg_variants(
    provider: &str,
    prompt: &str,
    args_override: Option<&[String]>,
) -> Vec<CliInvocation> {
    build_cli_arg_variants_with_mode(provider, prompt, args_override, false, None)
}

fn build_cli_arg_variants_with_mode(
    provider: &str,
    prompt: &str,
    args_override: Option<&[String]>,
    force_stdin: bool,
    permission_mode: Option<&str>,
) -> Vec<CliInvocation> {
    let mode = permission_mode.unwrap_or("auto_edit");

    if let Some(custom_args) = args_override.filter(|a| !a.is_empty()) {
        let has_placeholder = custom_args.iter().any(|a| a.contains("{{prompt}}"));
        let substituted: Vec<String> = custom_args
            .iter()
            .map(|a| a.replace("{{prompt}}", prompt))
            .collect();
        let mut cleaned = strip_managed_permission_args(provider, &substituted, has_placeholder);
        cleaned = ensure_noninteractive_shape(provider, cleaned);

        // Always enforce the active permission mode on custom args too (no duplicates).
        // Append permission flags BEFORE positional prompt tokens (`-` for Codex,
        // prompt string for Cline) so positional prompt is always the final argv token.
        cleaned.extend(provider_permission_args(provider, mode));

        let stdin_prompt = match provider {
            "cline" => {
                // Cline requires a non-empty positional prompt in JSON mode.
                if has_placeholder {
                    None
                } else if resolve_use_stdin(provider, force_stdin, prompt.len()) {
                    cleaned.push(CLINE_STDIN_HEADER.to_string());
                    Some(prompt.to_string())
                } else {
                    cleaned.push(prompt.to_string());
                    None
                }
            }
            "codex" => {
                if has_placeholder {
                    None
                } else {
                    if !cleaned.iter().any(|a| a == "-") {
                        cleaned.push("-".to_string());
                    }
                    Some(prompt.to_string())
                }
            }
            "gemini" => {
                if has_placeholder {
                    None
                } else if cleaned
                    .iter()
                    .any(|a| a == "-p" || a == "--prompt" || a.starts_with("--prompt="))
                {
                    // `-p` appends stdin input to the prompt text.
                    Some(prompt.to_string())
                } else {
                    cleaned.push("-p".to_string());
                    cleaned.push(prompt.to_string());
                    None
                }
            }
            "cursor" => {
                if has_placeholder {
                    None
                } else {
                    // Cursor takes the prompt as a positional argument; `--`
                    // keeps a prompt that starts with "-" from being an option.
                    if !cleaned.iter().any(|a| a == "--") {
                        cleaned.push("--".to_string());
                    }
                    cleaned.push(prompt.to_string());
                    None
                }
            }
            "grok" => {
                if has_placeholder {
                    None
                } else if cleaned.iter().any(|a| {
                    a == "-p"
                        || a == "--single"
                        || a.starts_with("--single=")
                        || a == "--prompt-file"
                        || a.starts_with("--prompt-file=")
                        || a == "--prompt-json"
                        || a.starts_with("--prompt-json=")
                }) {
                    // Custom args already carry the prompt (for example `-p`).
                    None
                } else {
                    // Grok Build reads no prompt from stdin; attach it to
                    // --single so a leading "-" is never parsed as a flag.
                    cleaned.push(format!("--single={prompt}"));
                    None
                }
            }
            _ => {
                if has_placeholder {
                    None
                } else if (provider == "codebuddy" || provider == "antigravity")
                    && cleaned
                        .windows(2)
                        .any(|w| w[0] == "--input-format" && w[1] == "stream-json")
                {
                    Some(if provider == "antigravity" {
                        agy_user_ndjson(prompt)
                    } else {
                        stream_json_user_event(prompt)
                    })
                } else {
                    Some(prompt.to_string())
                }
            }
        };
        let primary = CliInvocation {
            args: cleaned,
            stdin_prompt,
        };
        let fallback_requested_stdin = !has_placeholder || force_stdin;
        let fallback_use_stdin =
            resolve_use_stdin(provider, fallback_requested_stdin, prompt.len());
        let mut variants = vec![primary];
        variants.extend(build_default_variants(
            provider,
            prompt,
            mode,
            fallback_use_stdin,
        ));
        return variants;
    }

    let use_stdin = resolve_use_stdin(provider, force_stdin, prompt.len());
    build_default_variants(provider, prompt, mode, use_stdin)
}

/// Removes permission/approval flags from custom args so the selected Nexus
/// permission mode stays authoritative and flags are never duplicated.
fn strip_managed_permission_args(
    provider: &str,
    args: &[String],
    _has_placeholder: bool,
) -> Vec<String> {
    let value_flags: &[&str] = match provider {
        "codex" => &["-s", "--sandbox", "-a", "--ask-for-approval"],
        "claude" | "codebuddy" => &[
            "--permission-mode",
            "--allowedTools",
            "--allowed-tools",
            "--permission-prompt-tool",
        ],
        "antigravity" => &[
            "--permission-mode",
            "--allowedTools",
            "--allowed-tools",
            "--mode",
        ],
        "cline" => &["--auto-approve"],
        "gemini" => &["--approval-mode"],
        "copilot" => &[
            "--allow-tool",
            "--deny-tool",
            "--allow-url",
            "--deny-url",
            "-p",
            "--prompt",
        ],
        "opencode" => &[],
        "kilo" => &["--agent"],
        "cursor" => &["--mode"],
        "grok" => &["--permission-mode", "--allow", "--deny"],
        _ => &[],
    };
    let bool_flags: &[&str] = match provider {
        "codex" => &[
            "--dangerously-bypass-approvals-and-sandbox",
            "--approve-for-me",
            "--full-auto",
        ],
        "claude" | "codebuddy" => &[
            "--dangerously-skip-permissions",
            "--allow-dangerously-skip-permissions",
        ],
        "antigravity" => &["--dangerously-skip-permissions"],
        "cline" => &["--plan", "-p", "--yolo", "-y"],
        "gemini" => &["--yolo", "-y"],
        "copilot" => &[
            "--plan",
            "--yolo",
            "--allow-all",
            "--allow-all-tools",
            "--yes",
            "--no-ask-user",
        ],
        "opencode" => &["--auto"],
        "kilo" => &["--auto"],
        "hermes" => &["--yolo"],
        "cursor" => &["--force", "--yolo", "--plan"],
        "grok" => &["--always-approve", "--yolo"],
        _ => &[],
    };

    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let tok = &args[i];
        let name = tok.split('=').next().unwrap_or(tok.as_str());
        let is_value_flag = value_flags.contains(&name);
        if is_value_flag {
            // Skip `--flag value` (value token) or just `--flag=value`.
            if !tok.contains('=') && i + 1 < args.len() {
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if bool_flags.contains(&tok.as_str()) {
            i += 1;
            continue;
        }
        out.push(tok.clone());
        i += 1;
    }
    out
}

fn ensure_noninteractive_shape(provider: &str, mut args: Vec<String>) -> Vec<String> {
    match provider {
        "codex" => {
            if args.first().map(String::as_str) != Some("exec") {
                args.insert(0, "exec".to_string());
            }
            if !args.iter().any(|a| a == "--json") {
                args.push("--json".to_string());
            }
        }
        "claude" | "codebuddy" => {
            if !args.iter().any(|a| a == "-p" || a == "--print") {
                args.insert(0, "-p".to_string());
            }
            let has_format = args
                .iter()
                .any(|a| a == "--output-format" || a.starts_with("--output-format="));
            if !has_format {
                args.push("--output-format".to_string());
                args.push("stream-json".to_string());
            }
            let uses_stream_json = args
                .windows(2)
                .any(|w| w[0] == "--output-format" && w[1] == "stream-json")
                || args.iter().any(|a| a == "--output-format=stream-json");
            if uses_stream_json && !args.iter().any(|a| a == "--verbose") {
                args.push("--verbose".to_string());
            }
        }
        "opencode" => {
            if args.first().map(String::as_str) != Some("run") {
                args.insert(0, "run".to_string());
            }
            if !args
                .iter()
                .any(|a| a == "--format" || a.starts_with("--format="))
            {
                args.push("--format".to_string());
                args.push("json".to_string());
            }
        }
        "copilot" => {
            if !args
                .iter()
                .any(|a| a == "--output-format" || a.starts_with("--output-format="))
            {
                args.push("--output-format".to_string());
                args.push("json".to_string());
            }
        }
        "cline" if !args.iter().any(|a| a == "--json") => {
            args.insert(0, "--json".to_string());
        }
        "gemini"
            if !args
                .iter()
                .any(|a| a == "--output-format" || a.starts_with("--output-format=")) =>
        {
            args.push("--output-format".to_string());
            args.push("stream-json".to_string());
        }
        "kilo" => {
            if args.first().map(String::as_str) != Some("run") {
                args.insert(0, "run".to_string());
            }
            if !args
                .iter()
                .any(|a| a == "--format" || a.starts_with("--format="))
            {
                args.push("--format".to_string());
                args.push("json".to_string());
            }
        }
        "pi" => {
            if !args.iter().any(|a| a == "-p" || a == "--print") {
                args.insert(0, "-p".to_string());
            }
            if !args
                .iter()
                .any(|a| a == "--mode" || a.starts_with("--mode="))
            {
                args.push("--mode".to_string());
                args.push("json".to_string());
            }
        }
        "hermes" => {
            if args.first().map(String::as_str) != Some("chat") {
                args.insert(0, "chat".to_string());
            }
            if !args
                .iter()
                .any(|a| a == "--format" || a.starts_with("--format="))
            {
                args.push("--format".to_string());
                args.push("stream-json".to_string());
            }
            if !args.iter().any(|a| {
                a == "-q"
                    || a == "--query"
                    || a == "--query-file"
                    || a.starts_with("--query=")
                    || a.starts_with("--query-file=")
            }) {
                args.push("--query-file".to_string());
                args.push("-".to_string());
            }
        }
        "cursor" => {
            if !args.iter().any(|a| a == "-p" || a == "--print") {
                args.insert(0, "-p".to_string());
            }
            let has_format = args
                .iter()
                .any(|a| a == "--output-format" || a.starts_with("--output-format="));
            if !has_format {
                args.push("--output-format".to_string());
                args.push("stream-json".to_string());
                args.push("--stream-partial-output".to_string());
            }
            if !args.iter().any(|a| a == "--trust") {
                args.push("--trust".to_string());
            }
        }
        "grok" => {
            // Print mode and the prompt itself are added by the caller
            // (`--single=<prompt>`), so only the output shape is ensured here.
            let has_format = args
                .iter()
                .any(|a| a == "--output-format" || a.starts_with("--output-format="));
            if !has_format {
                args.push("--output-format".to_string());
                args.push("streaming-json".to_string());
            }
            if !args.iter().any(|a| a == "--no-auto-update") {
                args.push("--no-auto-update".to_string());
            }
        }
        _ => {}
    }
    args
}

/// Codex reasoning-effort override used when `--effort` is not in `codex exec --help`.
/// `{value}` is replaced with the selected level at launch time.
const CODEX_EFFORT_FLAG: &str = "-c model_reasoning_effort={value}";

fn default_model_flag(provider: &str) -> &'static str {
    match provider {
        "codex" | "opencode" | "cline" | "kilo" | "hermes" | "grok" => "-m",
        _ => "--model",
    }
}

fn default_effort_flag(provider: &str) -> &'static str {
    match provider {
        "copilot" => "--reasoning-effort",
        "opencode" | "kilo" => "--variant",
        "cline" => "--thinking",
        "pi" => "--thinking",
        // Hermes has no per-run effort flag (configured in ~/.hermes/config.yaml).
        "hermes" => "",
        // Grok Build: --reasoning-effort / --effort (the help probe picks the flag).
        "grok" => "--reasoning-effort",
        // Cursor CLI has no reasoning-effort flag.
        "cursor" => "",
        _ => "--effort",
    }
}

fn normalize_cli_model(provider: &str, model: Option<&str>) -> Option<String> {
    let trimmed = model?.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Older threads stored the CLI provider id as their "model"; treat that as
    // the CLI's own default instead of passing `--model claude-cli`.
    if trimmed == provider || trimmed == format!("{provider}-cli") {
        return None;
    }
    Some(trimmed.to_string())
}

/// Builds the `--model` / effort argv pairs from the thread's selection. The
/// frontend supplies the flag names it discovered from `--help`, so a future
/// CLI release that renames a flag can be configured without touching Rust.
/// `Some("")` explicitly disables a flag; `None` falls back to the provider default.
/// Antigravity CLI only accepts a base model name (or a suffixed slug), and
/// rejects a suffixed slug combined with `--effort` as conflicting. Normalize
/// any stored `<model>-<effort>` selection into base model + effort tier.
fn normalize_agy_model_effort(
    model: Option<&str>,
    effort: Option<&str>,
) -> (Option<String>, Option<String>) {
    let effort = effort
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let Some(raw) = model.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, effort);
    };
    let (base, suffix) = split_agy_effort_slug(raw);
    if suffix.is_some() {
        let resolved_effort = effort.or_else(|| suffix.map(|s| s.to_ascii_lowercase()));
        return (Some(base.to_string()), resolved_effort);
    }
    (Some(raw.to_string()), effort)
}

fn build_managed_args(
    provider: &str,
    model: Option<&str>,
    effort: Option<&str>,
    model_flag: Option<&str>,
    effort_flag: Option<&str>,
) -> (Vec<String>, Vec<String>) {
    let (agy_model, agy_effort) = if provider == "antigravity" {
        normalize_agy_model_effort(model, effort)
    } else {
        (None, None)
    };
    let effective_model = if provider == "antigravity" {
        agy_model.as_deref()
    } else {
        model
    };
    let effective_effort = if provider == "antigravity" {
        agy_effort.as_deref()
    } else {
        effort
    };
    let mut model_args: Vec<String> = Vec::new();
    if let Some(value) = normalize_cli_model(provider, effective_model) {
        let flag = match model_flag {
            Some("") => None,
            Some(flag) => Some(flag.to_string()),
            None => Some(default_model_flag(provider).to_string()),
        };
        if let Some(flag) = flag {
            model_args.push(flag);
            model_args.push(value);
        }
    }
    let mut effort_args: Vec<String> = Vec::new();
    if let Some(value) = effective_effort.map(str::trim).filter(|s| !s.is_empty()) {
        let flag = match effort_flag {
            Some("") => None,
            Some(flag) => Some(flag.to_string()),
            None => {
                let default = default_effort_flag(provider);
                if default.is_empty() {
                    None
                } else {
                    Some(default.to_string())
                }
            }
        };
        if let Some(flag) = flag {
            if flag.contains("{value}") {
                // Template flags such as `-c model_reasoning_effort={value}` expand
                // to several argv tokens (`-c`, `model_reasoning_effort=high`), which
                // is the form CLIs like Codex parse.
                let rendered = flag.replace("{value}", value);
                effort_args.extend(rendered.split_whitespace().map(String::from));
            } else {
                effort_args.push(flag);
                effort_args.push(value.to_string());
            }
        }
    }
    (model_args, effort_args)
}

fn has_flag(args: &[String], flag: &str) -> bool {
    let prefix = format!("{flag}=");
    args.iter()
        .any(|arg| arg == flag || arg.starts_with(&prefix))
}

/// Inserts managed model/effort flags in a position every CLI accepts. Flags
/// go before trailing positional prompts (`-` for Codex, prompt for Cline) and
/// after leading subcommands (`exec`, `run`).
fn insert_managed_args(provider: &str, args: &mut Vec<String>, managed: &[String]) {
    if managed.is_empty() {
        return;
    }
    // Codex root flags: `-c key=value` is a global option on `codex` itself and
    // must precede the `exec` subcommand; `--model` is an `exec` flag, so it
    // stays after `exec` and before the trailing `-` stdin marker.
    let is_codex_config_override = provider == "codex"
        && managed
            .first()
            .map(|flag| flag == "-c" || flag == "--config")
            .unwrap_or(false);
    let position = match provider {
        "codex" if is_codex_config_override => 0,
        "codex" => args
            .iter()
            .rposition(|arg| arg == "-")
            .or_else(|| {
                if args.first().map(String::as_str) == Some("exec") {
                    Some(1)
                } else {
                    None
                }
            })
            .unwrap_or(0),
        "opencode" => {
            if args.first().map(String::as_str) == Some("run") {
                1
            } else {
                0
            }
        }
        "kilo" => {
            if args.first().map(String::as_str) == Some("run") {
                1
            } else {
                0
            }
        }
        "hermes" => {
            if args.first().map(String::as_str) == Some("chat") {
                1
            } else {
                0
            }
        }
        "cline" if args.len() > 1 => args.len() - 1,
        _ => 0,
    };
    args.splice(position..position, managed.iter().cloned());
}

/// True when the managed flag (or its config key) is already present in
/// `args`, so custom launch options are never duplicated. Recognizes
/// `-c key=value` / `--config key=value` pairs and `--flag=value` tokens in
/// addition to the plain `--flag` / `-f` forms.
fn has_managed_flag(args: &[String], managed: &[String]) -> bool {
    let Some(flag) = managed.first() else {
        return false;
    };
    if flag == "-c" || flag == "--config" {
        let Some(kv) = managed.get(1) else {
            return false;
        };
        let Some((key, _)) = kv.split_once('=') else {
            return false;
        };
        let needle = format!("{key}=");
        if args.iter().any(|a| a.starts_with(&needle)) {
            return true;
        }
        return args.windows(2).any(|w| {
            (w[0] == "-c" || w[0] == "--config") && (w[1].starts_with(&needle) || w[1] == key)
        });
    }
    has_flag(args, flag)
}

fn apply_managed_args(
    provider: &str,
    args: &mut Vec<String>,
    model_args: &[String],
    effort_args: &[String],
) {
    if !model_args.is_empty() && !has_managed_flag(args, model_args) {
        insert_managed_args(provider, args, model_args);
    }
    if !effort_args.is_empty() && !has_managed_flag(args, effort_args) {
        insert_managed_args(provider, args, effort_args);
    }
}

fn build_resume_invocation(
    provider: &str,
    base: &CliInvocation,
    mode: &str,
    sid: &str,
    prompt: &str,
) -> CliInvocation {
    let mut args = base.args.clone();
    match provider {
        "claude" | "codebuddy" => {
            if !args.iter().any(|a| a == "--resume" || a == "-r") {
                args.push("--resume".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "antigravity" => {
            if !args.iter().any(|a| a == "--conversation") {
                args.push("--conversation".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "codex" => {
            // Verified against Codex 0.180: `codex exec -s <mode> --json resume <sid>
            // --skip-git-repo-check -c approval_policy="never" -` resumes cleanly and
            // keeps `-s` on the parent `exec` subcommand where `-s` is accepted.
            let mut model_args: Vec<String> = Vec::new();
            let mut it = args.iter();
            while let Some(a) = it.next() {
                if a == "-m" || a == "--model" {
                    if let Some(val) = it.next() {
                        model_args.push(a.clone());
                        model_args.push(val.clone());
                    }
                } else if a.starts_with("--model=") {
                    model_args.push(a.clone());
                }
            }
            let mut resume_args = vec![
                "exec".to_string(),
                "-s".to_string(),
                codex_sandbox_for_mode(mode).to_string(),
                "--json".to_string(),
                "resume".to_string(),
                sid.to_string(),
                "--skip-git-repo-check".to_string(),
            ];
            resume_args.extend(model_args);
            resume_args.push("-c".to_string());
            resume_args.push(codex_approval_policy_config());
            resume_args.push("-".to_string());
            CliInvocation {
                args: resume_args,
                stdin_prompt: Some(prompt.to_string()),
            }
        }
        "opencode" => {
            if !args.iter().any(|a| a == "-s" || a == "--session") {
                args.push("-s".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "gemini" => {
            if !args.iter().any(|a| a == "--resume" || a == "-r") {
                args.push("--resume".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "kilo" => {
            if !args.iter().any(|a| a == "-s" || a == "--session") {
                args.push("-s".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "pi" => {
            if !args
                .iter()
                .any(|a| a == "--session-id" || a.starts_with("--session-id="))
            {
                args.push("--session-id".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "hermes" => {
            if !args.iter().any(|a| a == "--resume" || a == "-r") {
                args.push("--resume".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "cursor" => {
            if !args
                .iter()
                .any(|a| a == "--resume" || a.starts_with("--resume=") || a == "--continue")
            {
                // The prompt is positional after `--`; resume must be a flag
                // before it so Cursor never treats it as part of the prompt.
                match args.iter().position(|a| a == "--") {
                    Some(pos) => {
                        let mut next: Vec<String> = Vec::with_capacity(args.len() + 2);
                        next.extend(args.iter().take(pos).cloned());
                        next.push("--resume".to_string());
                        next.push(sid.to_string());
                        next.extend(args.iter().skip(pos).cloned());
                        args = next;
                    }
                    None => {
                        args.push("--resume".to_string());
                        args.push(sid.to_string());
                    }
                }
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "grok" => {
            if !args.iter().any(|a| {
                a == "--resume" || a.starts_with("--resume=") || a == "-r" || a == "--continue"
            }) {
                args.push("--resume".to_string());
                args.push(sid.to_string());
            }
            CliInvocation {
                args,
                stdin_prompt: base.stdin_prompt.clone(),
            }
        }
        "copilot" => {
            if !args
                .iter()
                .any(|a| a == "--resume" || a.starts_with("--resume=") || a == "-r")
            {
                args.push(format!("--resume={sid}"));
            }
            let prompt_via_stdin =
                base.stdin_prompt.is_some() || !args.iter().any(|a| a == "-p" || a == "--prompt");
            CliInvocation {
                args,
                stdin_prompt: if prompt_via_stdin {
                    Some(prompt.to_string())
                } else {
                    base.stdin_prompt.clone()
                },
            }
        }
        _ => base.clone(),
    }
}

/// Returns the exact argv + prompt transport Nexus will run for a provider, so
/// Settings shows the real invocation rather than a stale hardcoded string.
#[tauri::command]
pub fn preview_cli_invocations(
    provider: String,
    permission_mode: Option<String>,
    custom_path: Option<String>,
    args_override: Option<Vec<String>>,
) -> Result<Vec<CliInvocationPreview>, String> {
    let spec = provider_spec(&provider)?;
    let custom_bin = custom_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let binary_label = custom_bin.unwrap_or(spec.default_bin).to_string();
    let prompt_marker = "{{prompt}}";
    let variants = build_cli_arg_variants_with_mode(
        &provider,
        prompt_marker,
        args_override.as_deref(),
        false,
        permission_mode.as_deref(),
    );
    Ok(variants
        .into_iter()
        .map(|v| {
            let prompt_transport = if v.stdin_prompt.is_some() {
                "stdin".to_string()
            } else if provider == "cline" {
                "argv-positional".to_string()
            } else {
                "argv".to_string()
            };
            CliInvocationPreview {
                binary: binary_label.clone(),
                args: v.args,
                stdin_prompt: v.stdin_prompt,
                prompt_transport,
            }
        })
        .collect())
}

fn looks_like_flag_error(stderr: &str) -> bool {
    let lowered = stderr.to_lowercase();
    lowered.contains("unknown option")
        || lowered.contains("unrecognized option")
        // Python argparse (Hermes, older builds): "error: unrecognized arguments: --format ..."
        || lowered.contains("unrecognized argument")
        || lowered.contains("unexpected argument")
        || lowered.contains("unknown flag")
        || lowered.contains("invalid option")
        || lowered.contains("no such subcommand")
        || lowered.contains("unknown command")
        || lowered.contains("requires --verbose")
}

fn looks_like_stale_session_error(text: &str) -> bool {
    let s = text.to_lowercase();
    s.contains("no conversation found")
        || s.contains("session not found")
        || s.contains("session does not exist")
        || s.contains("could not find session")
        || s.contains("no rollout found")
        || s.contains("thread/resume failed")
        || s.contains("invalid session id")
        || s.contains("could not resume session")
        || s.contains("unable to resume session")
}

fn is_valid_session_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.chars()
            .next()
            .map(|c| c.is_ascii_alphanumeric())
            .unwrap_or(false)
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn decode_utf8_streaming(pending: &mut Vec<u8>, chunk: &[u8], flush: bool) -> String {
    pending.extend_from_slice(chunk);
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                out.push_str(valid);
                pending.clear();
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    out.push_str(&String::from_utf8_lossy(&pending[..valid_up_to]));
                    pending.drain(..valid_up_to);
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        pending.drain(..invalid_len);
                    }
                    None => {
                        if flush && !pending.is_empty() {
                            out.push('\u{FFFD}');
                            pending.clear();
                        }
                        break;
                    }
                }
            }
        }
    }
    out
}

fn should_retry_without_resume(
    provider: &str,
    has_resume_id: bool,
    already_retried_no_resume: bool,
    exit_code: Option<i32>,
    stderr: &str,
    stdout_text: &str,
) -> bool {
    let supports_resume = matches!(
        provider,
        "claude"
            | "codex"
            | "opencode"
            | "copilot"
            | "codebuddy"
            | "antigravity"
            | "gemini"
            | "cursor"
            | "grok"
    );
    supports_resume
        && has_resume_id
        && !already_retried_no_resume
        && exit_code.unwrap_or(1) != 0
        && (looks_like_stale_session_error(stderr) || looks_like_stale_session_error(stdout_text))
}

fn mcp_config_key(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn build_mcp_servers_config_json(
    servers: &[crate::mcp_client::McpServerSpec],
    approval_entry: Option<serde_json::Value>,
) -> Option<String> {
    let mut map = serde_json::Map::new();
    for s in servers.iter().filter(|s| s.enabled) {
        let key = mcp_config_key(&s.name);
        if key.is_empty() {
            continue;
        }
        let entry = match s.transport.as_deref().unwrap_or("stdio") {
            "http" | "sse" => {
                let Some(url) = s.url.as_deref().map(str::trim).filter(|u| !u.is_empty()) else {
                    continue;
                };
                let mut entry = serde_json::json!({
                    "type": s.transport.as_deref().unwrap_or("stdio"),
                    "url": url,
                });
                if let Some(headers) = &s.headers {
                    if !headers.is_empty() {
                        entry["headers"] = serde_json::json!(headers);
                    }
                }
                entry
            }
            _ => {
                let mut entry = serde_json::json!({
                    "command": s.command,
                    "args": s.args,
                });
                if let Some(env) = &s.env {
                    if !env.is_empty() {
                        entry["env"] = serde_json::json!(env);
                    }
                }
                entry
            }
        };
        map.insert(key, entry);
    }
    if let Some(entry) = approval_entry {
        map.insert(APPROVAL_SERVER_NAME.to_string(), entry);
    }
    if map.is_empty() {
        return None;
    }
    let root = serde_json::json!({ "mcpServers": map });
    serde_json::to_string(&root).ok()
}

fn toml_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

fn toml_inline_table(map: &HashMap<String, String>) -> String {
    let mut entries: Vec<(&String, &String)> =
        map.iter().filter(|(k, _)| !k.trim().is_empty()).collect();
    entries.sort_by(|a, b| a.0.cmp(b.0));
    let body = entries
        .into_iter()
        .map(|(k, v)| {
            let key = if !k.is_empty()
                && k.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            {
                k.clone()
            } else {
                toml_string(k)
            };
            format!("{key}={}", toml_string(v))
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!("{{{body}}}")
}

/// Builds Codex `-c key=value` overrides for enabled MCP servers. Verified
/// against codex-cli 0.180.0: `mcp_servers.<id>.command/args/env` and
/// `.url/.http_headers` are parsed as TOML and accepted after `codex exec ... -`.
/// Legacy SSE servers are skipped because Codex only configures streamable HTTP.
fn codex_mcp_config_args(servers: &[crate::mcp_client::McpServerSpec]) -> Vec<String> {
    let mut out = Vec::new();
    for s in servers.iter().filter(|s| s.enabled) {
        let key = mcp_config_key(&s.name);
        if key.is_empty() {
            continue;
        }
        match s.transport.as_deref().unwrap_or("stdio") {
            "http" => {
                let Some(url) = s.url.as_deref().map(str::trim).filter(|u| !u.is_empty()) else {
                    continue;
                };
                out.push("-c".into());
                out.push(format!("mcp_servers.{key}.url={}", toml_string(url)));
                if let Some(headers) = &s.headers {
                    if !headers.is_empty() {
                        out.push("-c".into());
                        out.push(format!(
                            "mcp_servers.{key}.http_headers={}",
                            toml_inline_table(headers)
                        ));
                    }
                }
            }
            "sse" => continue,
            _ => {
                out.push("-c".into());
                out.push(format!(
                    "mcp_servers.{key}.command={}",
                    toml_string(&s.command)
                ));
                let args = s
                    .args
                    .iter()
                    .map(|a| toml_string(a))
                    .collect::<Vec<_>>()
                    .join(", ");
                out.push("-c".into());
                out.push(format!("mcp_servers.{key}.args=[{args}]"));
                if let Some(env) = &s.env {
                    if !env.is_empty() {
                        out.push("-c".into());
                        out.push(format!("mcp_servers.{key}.env={}", toml_inline_table(env)));
                    }
                }
            }
        }
    }
    out
}

/// Removes MCP config and login helper files older than 1 hour left behind by
/// hard crashes (normal exits remove them via RAII `Drop`).
pub(crate) fn cleanup_stale_mcp_temp_files() {
    let Ok(rd) = std::fs::read_dir(std::env::temp_dir()) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in rd.filter_map(|e| e.ok()) {
        let name = entry.file_name().to_string_lossy().to_string();
        if !((name.starts_with("nexus-agent-mcp-") && name.ends_with(".json"))
            || (name.starts_with("nexus-agent-hooks-") && name.ends_with(".json"))
            || (name.starts_with("nexus-agent-login-") && name.ends_with(".cmd")))
        {
            continue;
        }
        let stale = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d.as_secs() > 3600)
            .unwrap_or(false);
        if stale {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn lock_down_temp_file_permissions(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("Failed to set 0600 permissions on MCP temp file: {e}"))
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let whoami = std::process::Command::new("whoami.exe")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let user = whoami
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty());
        let Some(user) = user else {
            return Err(
                "Could not determine current Windows user for MCP temp file ACL.".to_string(),
            );
        };
        let out = std::process::Command::new("icacls")
            .arg(path)
            .args(["/inheritance:r", "/grant:r", &format!("{user}:F")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        match out {
            Ok(o) if o.status.success() => Ok(()),
            Ok(o) => Err(format!(
                "Failed to restrict MCP temp file ACL: {}",
                String::from_utf8_lossy(&o.stderr).trim()
            )),
            Err(e) => Err(format!("Failed to run icacls for MCP temp file: {e}")),
        }
    }
}

/// Windows 8.3 short path so `@<path>` never contains spaces inside `.cmd` wrappers.
fn mcp_config_arg_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetShortPathNameW(
                long_path: *const u16,
                short_path: *mut u16,
                buffer_length: u32,
            ) -> u32;
        }
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut buf = vec![0u16; 1024];
        // SAFETY: valid wide string input and output buffer of stated size.
        let len = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
        if len > 0 && (len as usize) < buf.len() {
            return PathBuf::from(std::ffi::OsString::from_wide(&buf[..len as usize]));
        }
        path.to_path_buf()
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

struct TempConfigFileGuard {
    path: PathBuf,
    arg_path: PathBuf,
    tracked: Arc<std::sync::Mutex<HashSet<PathBuf>>>,
}

impl TempConfigFileGuard {
    fn arg_path(&self) -> &Path {
        &self.arg_path
    }
}

impl Drop for TempConfigFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        self.tracked
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.path);
    }
}

fn write_temp_config_file(
    label: &str,
    session_id: &str,
    content: &str,
    tracked: &Arc<std::sync::Mutex<HashSet<PathBuf>>>,
) -> Result<TempConfigFileGuard, String> {
    let safe_session: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(32)
        .collect();

    for attempt in 0..10u32 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "nexus-agent-{label}-{safe_session}-{nanos}-{attempt}.json"
        ));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = match opts.open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Failed to create {label} temp config file: {e}")),
        };

        // Restrict permissions BEFORE writing any secret-bearing JSON, and remove
        // the file immediately if ACL hardening fails.
        if let Err(e) = lock_down_temp_file_permissions(&path) {
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
        if let Err(e) = std::io::Write::write_all(&mut file, content.as_bytes()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(format!("Failed to write {label} temp config file: {e}"));
        }
        drop(file);

        let arg_path = mcp_config_arg_path(&path);
        tracked
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(path.clone());
        return Ok(TempConfigFileGuard {
            path,
            arg_path,
            tracked: tracked.clone(),
        });
    }

    Err(format!(
        "Could not allocate a unique {label} temp config file name."
    ))
}

fn write_mcp_config_file(
    servers: &[crate::mcp_client::McpServerSpec],
    session_id: &str,
    tracked: &Arc<std::sync::Mutex<HashSet<PathBuf>>>,
    approval_entry: Option<serde_json::Value>,
) -> Result<Option<TempConfigFileGuard>, String> {
    let Some(content) = build_mcp_servers_config_json(servers, approval_entry) else {
        return Ok(None);
    };
    write_temp_config_file("mcp", session_id, &content, tracked).map(Some)
}

/// CodeBuddy `--settings` payload that routes every PreToolUse hook through the
/// loopback approval bridge. Read-only tools are answered with HTTP 204 by the
/// bridge so CodeBuddy's normal permission rules still apply to them.
fn codebuddy_hook_settings_json() -> String {
    let command = format!(
        "curl -sS --max-time {} -X POST -H \"Authorization: Bearer $NEXUS_APPROVAL_TOKEN\" -H \"Content-Type: application/json\" --data-binary @- \"$NEXUS_APPROVAL_URL\"",
        HOOK_WAIT_SECONDS + 10
    );
    serde_json::json!({
        "hooks": {
            "PreToolUse": [{
                "matcher": "*",
                "hooks": [{
                    "type": "command",
                    "command": command,
                    "timeout": HOOK_WAIT_SECONDS
                }]
            }]
        }
    })
    .to_string()
}

/// Codex `-c` override that installs the PermissionRequest hook. Verified
/// against codex-cli 0.180.0: the hook config is parsed from the inline TOML
/// value and the hook command runs through `$SHELL -lc` (POSIX) or
/// `cmd.exe /C` (Windows, using `commandWindows`).
fn codex_hook_config_args() -> Vec<String> {
    let max_time = HOOK_WAIT_SECONDS + 10;
    let posix = format!(
        "curl -sS --max-time {max_time} -X POST -H \"Authorization: Bearer $NEXUS_APPROVAL_TOKEN\" -H \"Content-Type: application/json\" --data-binary @- \"$NEXUS_APPROVAL_URL\""
    );
    let windows = format!(
        "curl.exe -sS --max-time {max_time} -X POST -H \"Authorization: Bearer %NEXUS_APPROVAL_TOKEN%\" -H \"Content-Type: application/json\" --data-binary @- \"%NEXUS_APPROVAL_URL%\""
    );
    // TOML literal strings (single quotes) keep the double quotes and $/% intact;
    // neither command contains a single quote.
    let value = format!(
        "hooks.PermissionRequest=[{{hooks=[{{type=\"command\",command='{posix}',commandWindows='{windows}',timeout={HOOK_WAIT_SECONDS}}}]}}]"
    );
    vec!["-c".to_string(), value]
}

/// Inserts Codex options before the trailing `-` stdin marker so the prompt
/// stays the final positional argument.
fn insert_before_codex_stdin(args: &mut Vec<String>, extra: &[String]) {
    if extra.is_empty() {
        return;
    }
    if let Some(pos) = args.iter().rposition(|a| a == "-") {
        args.splice(pos..pos, extra.iter().cloned());
    } else {
        args.extend(extra.iter().cloned());
    }
}

/// Keeps the approval bridge registered for one CLI run and denies anything
/// still waiting as soon as the run ends (normally, on error, or on cancel).
struct ApprovalBridgeGuard {
    bridges: Arc<std::sync::Mutex<HashMap<String, Arc<ApprovalBridge>>>>,
    session_id: String,
    bridge: Arc<ApprovalBridge>,
}

impl Drop for ApprovalBridgeGuard {
    fn drop(&mut self) {
        self.bridge.cancel_all();
        let mut map = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        let is_current = map
            .get(&self.session_id)
            .map(|cur| Arc::ptr_eq(cur, &self.bridge))
            .unwrap_or(false);
        if is_current {
            map.remove(&self.session_id);
        }
    }
}

/// Which loopback approval adapter (if any) applies to this CLI run. Only Ask
/// and Auto-edit still prompt; Plan is read-only and Full auto skips prompts.
/// Custom args that replace the injected configuration disable the bridge:
/// Claude Code's `--mcp-config` and CodeBuddy's `--settings`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ApprovalBridgeAdapter {
    Claude,
    CodeBuddy,
    Codex,
}

fn approval_bridge_adapter(
    provider: &str,
    effective_mode: &str,
    enabled: Option<bool>,
    args_override: Option<&[String]>,
) -> Option<ApprovalBridgeAdapter> {
    if !enabled.unwrap_or(true) || !matches!(effective_mode, "ask" | "auto_edit") {
        return None;
    }
    let has_flag = |flag: &str| {
        args_override
            .map(|args| {
                args.iter()
                    .any(|a| a == flag || a.starts_with(&format!("{flag}=")))
            })
            .unwrap_or(false)
    };
    match provider {
        "claude" if !has_flag("--mcp-config") => Some(ApprovalBridgeAdapter::Claude),
        "codebuddy" if !has_flag("--settings") => Some(ApprovalBridgeAdapter::CodeBuddy),
        "codex" => Some(ApprovalBridgeAdapter::Codex),
        _ => None,
    }
}

/// Runs a local subscription CLI (`claude`, `codex`, `antigravity`) inside the
/// selected workspace directory and streams stdout/stderr chunks to the frontend
/// via `"cli-stream"` Tauri events.
async fn remove_owned_canceller(
    cancellers: &Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    session_id: &str,
    owner_tx: &watch::Sender<bool>,
) {
    let mut map = cancellers.lock().await;
    let is_owner = map
        .get(session_id)
        .map(|cur| cur.same_channel(owner_tx))
        .unwrap_or(false);
    if is_owner {
        map.remove(session_id);
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn run_agent_cli(
    app: AppHandle,
    state: State<'_, CliRunnerState>,
    provider: String,
    prompt: String,
    workspace_path: Option<String>,
    session_id: String,
    custom_binary: Option<String>,
    args_override: Option<Vec<String>>,
    mcp_servers: Option<Vec<crate::mcp_client::McpServerSpec>>,
    permission_mode: Option<String>,
    approval_bridge: Option<bool>,
    cli_resume_id: Option<String>,
    timeout_ms: Option<u64>,
    model: Option<String>,
    effort: Option<String>,
    model_flag: Option<String>,
    effort_flag: Option<String>,
) -> Result<CliRunResult, String> {
    let spec = provider_spec(&provider)?;
    let binary = resolve_provider_binary(&provider, spec.default_bin, custom_binary.as_deref())
        .ok_or_else(|| {
            let label = custom_binary
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(spec.default_bin);
            format!("`{label}` was not found on your PATH. Install it or set a valid custom binary path in Settings.")
        })?;

    let workspace_dir = match workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(ws) => {
            let p = PathBuf::from(ws);
            if !p.is_dir() {
                return Err(format!(
                    "Workspace directory does not exist or is not a folder: `{ws}`. Select a valid workspace instead of falling back to the app directory."
                ));
            }
            Some(std::fs::canonicalize(&p).unwrap_or(p))
        }
        None => None,
    };

    // Cancel any existing run sharing this session_id, then register this run
    // before the (potentially slow) snapshot so Stop can interrupt it.
    if let Some(prev) = state.cancellers.lock().await.remove(&session_id) {
        let _ = prev.send(true);
    }

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    state
        .cancellers
        .lock()
        .await
        .insert(session_id.clone(), cancel_tx.clone());

    let before_snapshot = match workspace_dir.as_deref() {
        Some(dir) => take_workspace_snapshot(dir).await,
        None => None,
    };

    // Windows `.cmd` / `.bat` shims are spawned directly via Rust std's audited
    // batch escaping (no manual `cmd /C` string). Prefer stdin prompts anyway to
    // avoid command-line length limits.
    let is_cmd_wrapper = binary
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
        .unwrap_or(false);

    let use_custom_args = args_override
        .as_ref()
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    let custom_has_placeholder = args_override
        .as_ref()
        .map(|a| a.iter().any(|s| s.contains("{{prompt}}")))
        .unwrap_or(false);
    let force_stdin = (!use_custom_args || !custom_has_placeholder)
        && (is_cmd_wrapper || prompt.len() > STDIN_PROMPT_THRESHOLD_BYTES);

    let effective_mode = permission_mode.as_deref().unwrap_or("auto_edit");

    // Claude Code, CodeBuddy, and Codex can ask NexusAgent before running
    // tools that need permission instead of denying them headlessly. Ask and
    // Auto-edit are the modes that still prompt; Plan is read-only and Full
    // auto bypasses prompts entirely.
    let bridge_adapter = approval_bridge_adapter(
        &provider,
        effective_mode,
        approval_bridge,
        args_override.as_deref(),
    );
    if approval_bridge.unwrap_or(true)
        && matches!(effective_mode, "ask" | "auto_edit")
        && bridge_adapter.is_none()
    {
        let message = match provider.as_str() {
            "claude" => Some("Custom --mcp-config keeps NexusAgent's approval bridge off for this Claude Code run; unapproved tool calls will be denied.\n"),
            "codebuddy" => Some("Custom --settings keeps NexusAgent's approval bridge off for this CodeBuddy run; unapproved tool calls will be denied.\n"),
            _ => None,
        };
        if let Some(chunk) = message {
            let _ = app.emit(
                "cli-stream",
                CliStreamPayload {
                    session_id: session_id.clone(),
                    provider: provider.clone(),
                    stream: "info".to_string(),
                    chunk: chunk.to_string(),
                    exit_code: None,
                    cancelled: false,
                },
            );
        }
    }
    let bridge_label = match bridge_adapter {
        Some(ApprovalBridgeAdapter::Claude) => "Claude Code",
        Some(ApprovalBridgeAdapter::CodeBuddy) => "CodeBuddy",
        Some(ApprovalBridgeAdapter::Codex) => "Codex",
        None => "",
    };
    let approval_bridge: Option<Arc<ApprovalBridge>> = if let Some(adapter) = bridge_adapter {
        let emit_app = app.clone();
        let emit = move |event: crate::approval_bridge::ApprovalEvent| {
            let _ = emit_app.emit(APPROVAL_REQUEST_EVENT, event);
        };
        let started = match adapter {
            ApprovalBridgeAdapter::Claude => ApprovalBridge::start(&session_id, emit),
            ApprovalBridgeAdapter::CodeBuddy => {
                ApprovalBridge::start_hook(&session_id, HookKind::CodeBuddy, effective_mode, emit)
            }
            ApprovalBridgeAdapter::Codex => {
                ApprovalBridge::start_hook(&session_id, HookKind::Codex, effective_mode, emit)
            }
        };
        match started {
            Ok(bridge) => {
                let bridge = Arc::new(bridge);
                state
                    .approval_bridges
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(session_id.clone(), Arc::clone(&bridge));
                let verb = if adapter == ApprovalBridgeAdapter::Codex {
                    "Permission requests"
                } else {
                    "Permission prompts"
                };
                let _ = app.emit(
                    "cli-stream",
                    CliStreamPayload {
                        session_id: session_id.clone(),
                        provider: provider.clone(),
                        stream: "info".to_string(),
                        chunk: format!(
                            "{verb} for this {bridge_label} run are routed to NexusAgent's approval dialog.\n"
                        ),
                        exit_code: None,
                        cancelled: false,
                    },
                );
                Some(bridge)
            }
            Err(err) => {
                let _ = app.emit(
                    "cli-stream",
                    CliStreamPayload {
                        session_id: session_id.clone(),
                        provider: provider.clone(),
                        stream: "info".to_string(),
                        chunk: format!(
                            "Approval bridge unavailable ({err}); unapproved {bridge_label} tool calls will be denied as before.\n"
                        ),
                        exit_code: None,
                        cancelled: false,
                    },
                );
                None
            }
        }
    } else {
        None
    };
    let _approval_guard = approval_bridge.as_ref().map(|bridge| ApprovalBridgeGuard {
        bridges: Arc::clone(&state.approval_bridges),
        session_id: session_id.clone(),
        bridge: Arc::clone(bridge),
    });
    // CodeBuddy receives its hook config through a user-only temp settings
    // file; the bridge URL/token travel in the process environment so they
    // never appear in argv or on disk.
    let codebuddy_hook_guard = if bridge_adapter == Some(ApprovalBridgeAdapter::CodeBuddy)
        && approval_bridge.is_some()
    {
        match write_temp_config_file(
            "hooks",
            &session_id,
            &codebuddy_hook_settings_json(),
            &state.mcp_temp_files,
        ) {
            Ok(guard) => Some(guard),
            Err(err) => {
                let _ = app.emit(
                    "cli-stream",
                    CliStreamPayload {
                        session_id: session_id.clone(),
                        provider: provider.clone(),
                        stream: "info".to_string(),
                        chunk: format!(
                            "Could not write CodeBuddy hook settings ({err}); unapproved tool calls will be denied as before.\n"
                        ),
                        exit_code: None,
                        cancelled: false,
                    },
                );
                None
            }
        }
    } else {
        None
    };
    let codex_hook_active =
        bridge_adapter == Some(ApprovalBridgeAdapter::Codex) && approval_bridge.is_some();
    let codex_hook_args = if codex_hook_active {
        codex_hook_config_args()
    } else {
        Vec::new()
    };

    let variants = build_cli_arg_variants_with_mode(
        &provider,
        &prompt,
        args_override.as_deref(),
        force_stdin,
        permission_mode.as_deref(),
    );
    let (managed_model_args, managed_effort_args) = build_managed_args(
        &provider,
        model.as_deref(),
        effort.as_deref(),
        model_flag.as_deref(),
        effort_flag.as_deref(),
    );

    if workspace_dir.is_none() {
        let _ = app.emit(
            "cli-stream",
            CliStreamPayload {
                session_id: session_id.clone(),
                provider: provider.clone(),
                stream: "info".to_string(),
                chunk: "Workspace note: no workspace folder is selected for this CLI run; running in NexusAgent's process directory without file change tracking.\n".to_string(),
                exit_code: None,
                cancelled: false,
            },
        );
    }

    // Claude Code / CodeBuddy consume `--mcp-config <file>`; Copilot consumes
    // `--additional-mcp-config @<file>` (official CLI reference). Writing MCP
    // config to a user-only ACL'd temp file keeps secrets off process `argv` (ps),
    // and the RAII guard removes the file on completion, error, or future drop.
    // Codex receives `-c mcp_servers.*` overrides and OpenCode gets the `mcp` map
    // via OPENCODE_CONFIG_CONTENT (see below); Antigravity and Cline use their own
    // MCP configuration.
    let mcp_config_guard = if matches!(provider.as_str(), "claude" | "codebuddy" | "copilot") {
        let servers = mcp_servers.as_deref().unwrap_or(&[]);
        let bridge_entry = approval_bridge.as_ref().map(|b| b.mcp_server_entry());
        if !servers.is_empty() || bridge_entry.is_some() {
            match write_mcp_config_file(servers, &session_id, &state.mcp_temp_files, bridge_entry) {
                Ok(guard) => guard,
                Err(err) => {
                    remove_owned_canceller(&state.cancellers, &session_id, &cancel_tx).await;
                    return Err(format!(
                        "Failed to prepare MCP config for {provider}: {err}"
                    ));
                }
            }
        } else {
            None
        }
    } else {
        None
    };
    let mcp_flag_value: Option<(String, String)> = mcp_config_guard.as_ref().map(|guard| {
        let p = guard.arg_path().to_string_lossy().to_string();
        if provider == "copilot" {
            ("--additional-mcp-config".to_string(), format!("@{p}"))
        } else {
            ("--mcp-config".to_string(), p)
        }
    });
    let codex_mcp_args: Vec<String> = if provider == "codex" {
        mcp_servers
            .as_deref()
            .map(codex_mcp_config_args)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let enabled_mcp_count = mcp_servers
        .as_ref()
        .map(|list| list.iter().filter(|s| s.enabled).count())
        .unwrap_or(0);
    if enabled_mcp_count > 0
        && matches!(
            provider.as_str(),
            "antigravity" | "cline" | "gemini" | "kilo" | "pi" | "hermes" | "cursor" | "grok"
        )
    {
        let own_cmd = match provider.as_str() {
            "antigravity" => "`agy mcp add`",
            "cline" => "`cline mcp`",
            "kilo" => "`kilo mcp`",
            "pi" => "`pi mcp`",
            "hermes" => "`hermes mcp`",
            "cursor" => "`cursor-agent mcp`",
            "grok" => "`grok mcp`",
            _ => "`gemini mcp add`",
        };
        let _ = app.emit(
            "cli-stream",
            CliStreamPayload {
                session_id: session_id.clone(),
                provider: provider.clone(),
                stream: "info".to_string(),
                chunk: format!(
                    "MCP note: {provider} CLI keeps its own MCP configuration (use {own_cmd}). Nexus MCP servers are bridged automatically to Claude Code, CodeBuddy, Copilot, Codex, and OpenCode.\n"
                ),
                exit_code: None,
                cancelled: false,
            },
        );
    }

    let mut final_exit_code: Option<i32> = None;
    let mut was_cancelled = false;
    let mut timed_out = false;
    // No timeout unless the user configured one (0/None = wait until the CLI exits).
    let run_timeout: Option<Duration> = timeout_ms
        .filter(|ms| *ms > 0)
        .map(|ms| Duration::from_millis(ms.clamp(5_000, 86_400_000)));
    let mut used_fallback = false;
    let mut retried_without_resume = false;
    let mut idx = 0;

    while idx < variants.len() {
        let resume_sid = cli_resume_id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_valid_session_id(s));
        // Resume on every variant (including flag-fallback variants) until we
        // explicitly give up on resume after a stale-session error.
        let using_resume = !retried_without_resume && resume_sid.is_some() && provider != "cline";
        let invocation_owned = match (using_resume, resume_sid) {
            (true, Some(sid)) => {
                build_resume_invocation(&provider, &variants[idx], effective_mode, sid, &prompt)
            }
            _ => variants[idx].clone(),
        };
        let mut full_args = invocation_owned.args.clone();
        apply_managed_args(
            &provider,
            &mut full_args,
            &managed_model_args,
            &managed_effort_args,
        );
        if let Some((flag, val)) = mcp_flag_value.as_ref() {
            let eq_prefix = format!("{flag}=");
            if !full_args
                .iter()
                .any(|a| a == flag || a.starts_with(&eq_prefix))
            {
                full_args.push(flag.clone());
                full_args.push(val.clone());
            }
        }
        if !codex_mcp_args.is_empty() {
            let mut extra = Vec::new();
            for pair in codex_mcp_args.chunks(2) {
                if pair.len() == 2
                    && !full_args
                        .windows(2)
                        .any(|w| w[0] == pair[0] && w[1] == pair[1])
                {
                    extra.push(pair[0].clone());
                    extra.push(pair[1].clone());
                }
            }
            insert_before_codex_stdin(&mut full_args, &extra);
        }
        if let Some(guard) = codebuddy_hook_guard.as_ref() {
            if !full_args
                .iter()
                .any(|a| a == "--settings" || a.starts_with("--settings="))
            {
                full_args.push("--settings".to_string());
                full_args.push(guard.arg_path().to_string_lossy().to_string());
            }
        }
        if codex_hook_active {
            // Let Codex ask instead of silently denying; the PermissionRequest
            // hook answers through NexusAgent. Resume variants also carry
            // `-c approval_policy="never"`, so replace it there too.
            for arg in full_args.iter_mut() {
                if arg == "approval_policy=\"never\"" || arg == "approval_policy=never" {
                    *arg = "approval_policy=\"on-request\"".to_string();
                }
            }
            let mut extra = Vec::new();
            if !full_args
                .iter()
                .any(|a| a == "--dangerously-bypass-hook-trust")
            {
                extra.push("--dangerously-bypass-hook-trust".to_string());
            }
            if !full_args
                .iter()
                .any(|a| a.contains("hooks.PermissionRequest"))
            {
                extra.extend(codex_hook_args.iter().cloned());
            }
            // `-` is Codex's stdin prompt marker; options must precede it.
            insert_before_codex_stdin(&mut full_args, &extra);
        }
        if bridge_adapter == Some(ApprovalBridgeAdapter::Claude)
            && approval_bridge.is_some()
            && !full_args.iter().any(|a| {
                a == "--permission-prompt-tool" || a.starts_with("--permission-prompt-tool=")
            })
        {
            full_args.push("--permission-prompt-tool".to_string());
            full_args.push(APPROVAL_TOOL_REF.to_string());
        }

        let mut cmd = configure_command(&binary, &full_args);
        if let Some(bridge) = approval_bridge.as_ref() {
            match bridge_adapter {
                Some(ApprovalBridgeAdapter::Claude) => {
                    // The default MCP tool-call timeout is far shorter than a human
                    // decision; keep the waiting tools/call alive for the full wait.
                    cmd.env("MCP_TOOL_TIMEOUT", "3600000");
                }
                Some(ApprovalBridgeAdapter::CodeBuddy) => {
                    cmd.env("NEXUS_APPROVAL_URL", bridge.hook_url(HookKind::CodeBuddy));
                    cmd.env("NEXUS_APPROVAL_TOKEN", bridge.token());
                }
                Some(ApprovalBridgeAdapter::Codex) => {
                    cmd.env("NEXUS_APPROVAL_URL", bridge.hook_url(HookKind::Codex));
                    cmd.env("NEXUS_APPROVAL_TOKEN", bridge.token());
                }
                None => {}
            }
        }
        if let Some(dir) = &workspace_dir {
            cmd.current_dir(dir);
        }
        if provider == "cline" && effective_mode == "full_auto" {
            // Workspace trust opt-in is scoped to Full auto only; Plan/Ask/Auto-edit
            // never silently bypass Cline's hook/rules workspace trust gate.
            cmd.env("CLINE_TRUST_WORKSPACE", "1");
        } else if provider == "opencode" {
            let (config_content, permission) =
                opencode_config_env(effective_mode, mcp_servers.as_deref());
            cmd.env("OPENCODE_CONFIG_CONTENT", config_content);
            cmd.env("OPENCODE_PERMISSION", permission);
        } else if provider == "hermes" {
            // Hermes' dangerous-command approval path fails OPEN when it sees no
            // interactive user (it auto-approves with a warning). Marking the run
            // interactive makes headless approval prompts fail closed (deny)
            // instead; Full auto still bypasses them via `--yolo`.
            cmd.env("HERMES_INTERACTIVE", "1");
        }
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }
        cmd.stdin(if invocation_owned.stdin_prompt.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                remove_owned_canceller(&state.cancellers, &session_id, &cancel_tx).await;
                return Err(format!("Failed to launch {}: {err}", binary.display()));
            }
        };

        let child_pid = child.id();
        if let Some(pid) = child_pid {
            state
                .active_pids
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(pid);
        }

        if let Some(prompt_text) = &invocation_owned.stdin_prompt {
            if let Some(mut stdin) = child.stdin.take() {
                let bytes = prompt_text.as_bytes().to_vec();
                tokio::spawn(async move {
                    let _ = stdin.write_all(&bytes).await;
                    let _ = stdin.shutdown().await;
                });
            }
        }

        let mut stdout = child.stdout.take();
        let mut stderr = child.stderr.take();

        let stdout_app = app.clone();
        let stdout_sid = session_id.clone();
        let stdout_prov = provider.clone();
        let stdout_task = tokio::spawn(async move {
            let mut saw_bytes = false;
            let mut tail_bytes: Vec<u8> = Vec::new();
            if let Some(mut reader) = stdout.take() {
                let mut buf = [0u8; 4096];
                let mut pending = Vec::new();
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    saw_bytes = true;
                    tail_bytes.extend_from_slice(&buf[..n]);
                    if tail_bytes.len() > 16_384 {
                        let excess = tail_bytes.len() - 16_384;
                        tail_bytes.drain(..excess);
                    }
                    let chunk = decode_utf8_streaming(&mut pending, &buf[..n], false);
                    if !chunk.is_empty() {
                        let _ = stdout_app.emit(
                            "cli-stream",
                            CliStreamPayload {
                                session_id: stdout_sid.clone(),
                                provider: stdout_prov.clone(),
                                stream: "stdout".to_string(),
                                chunk,
                                exit_code: None,
                                cancelled: false,
                            },
                        );
                    }
                }
                let tail = decode_utf8_streaming(&mut pending, &[], true);
                if !tail.is_empty() {
                    let _ = stdout_app.emit(
                        "cli-stream",
                        CliStreamPayload {
                            session_id: stdout_sid.clone(),
                            provider: stdout_prov.clone(),
                            stream: "stdout".to_string(),
                            chunk: tail,
                            exit_code: None,
                            cancelled: false,
                        },
                    );
                }
            }
            let tail_text = String::from_utf8_lossy(&tail_bytes).to_string();
            (saw_bytes, tail_text)
        });

        let stderr_app = app.clone();
        let stderr_sid = session_id.clone();
        let stderr_prov = provider.clone();
        let stderr_task = tokio::spawn(async move {
            let mut collected = String::new();
            if let Some(mut reader) = stderr.take() {
                let mut buf = [0u8; 4096];
                let mut pending = Vec::new();
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let chunk = decode_utf8_streaming(&mut pending, &buf[..n], false);
                    if !chunk.is_empty() {
                        collected.push_str(&chunk);
                        if collected.len() > 8_192 {
                            let mut start = collected.len() - 4_096;
                            while start < collected.len() && !collected.is_char_boundary(start) {
                                start += 1;
                            }
                            collected.drain(..start);
                        }
                        let _ = stderr_app.emit(
                            "cli-stream",
                            CliStreamPayload {
                                session_id: stderr_sid.clone(),
                                provider: stderr_prov.clone(),
                                stream: "stderr".to_string(),
                                chunk,
                                exit_code: None,
                                cancelled: false,
                            },
                        );
                    }
                }
                let tail = decode_utf8_streaming(&mut pending, &[], true);
                if !tail.is_empty() {
                    collected.push_str(&tail);
                    if collected.len() > 8_192 {
                        let mut start = collected.len() - 4_096;
                        while start < collected.len() && !collected.is_char_boundary(start) {
                            start += 1;
                        }
                        collected.drain(..start);
                    }
                    let _ = stderr_app.emit(
                        "cli-stream",
                        CliStreamPayload {
                            session_id: stderr_sid.clone(),
                            provider: stderr_prov.clone(),
                            stream: "stderr".to_string(),
                            chunk: tail,
                            exit_code: None,
                            cancelled: false,
                        },
                    );
                }
            }
            collected
        });

        let cancel_wait = async {
            loop {
                match cancel_rx.changed().await {
                    Ok(()) => {
                        if *cancel_rx.borrow_and_update() {
                            break;
                        }
                    }
                    Err(_) => std::future::pending::<()>().await,
                }
            }
        };
        tokio::pin!(cancel_wait);
        let timeout_wait = async {
            match run_timeout {
                Some(duration) => tokio::time::sleep(duration).await,
                None => std::future::pending::<()>().await,
            }
        };
        tokio::pin!(timeout_wait);

        let status = tokio::select! {
            res = child.wait() => res.ok(),
            _ = &mut cancel_wait => {
                was_cancelled = true;
                kill_process_tree(&mut child).await;
                None
            }
            _ = &mut timeout_wait => {
                timed_out = true;
                kill_process_tree(&mut child).await;
                None
            }
        };
        if let Some(pid) = child_pid {
            state
                .active_pids
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&pid);
        }

        let (saw_stdout, stdout_tail) = tokio::time::timeout(Duration::from_secs(10), stdout_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or((false, String::new()));
        let stderr_text = tokio::time::timeout(Duration::from_secs(10), stderr_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_default();
        final_exit_code = status.and_then(|s| s.code());

        if provider == "cline" && stderr_text.contains("is not a trusted folder") {
            let ws_label = workspace_dir
                .as_ref()
                .map(|d| d.display().to_string())
                .unwrap_or_else(|| workspace_path.clone().unwrap_or_default());
            let _ = app.emit(
                "cli-stream",
                CliStreamPayload {
                    session_id: session_id.clone(),
                    provider: provider.clone(),
                    stream: "info".to_string(),
                    chunk: format!(
                        "Cline workspace trust needed for `{ws_label}`: Cline refuses untrusted folders in headless runs. Nexus only sets CLINE_TRUST_WORKSPACE=1 in Full auto mode. Run `cline` once in this folder in an interactive terminal and accept trust, or switch Cline to Full auto for this workspace.\n"
                    ),
                    exit_code: None,
                    cancelled: false,
                },
            );
        }

        if was_cancelled || timed_out {
            break;
        }

        if should_retry_without_resume(
            &provider,
            using_resume,
            retried_without_resume,
            final_exit_code,
            &stderr_text,
            &stdout_tail,
        ) {
            retried_without_resume = true;
            used_fallback = true;
            let _ = app.emit(
                "cli-stream",
                CliStreamPayload {
                    session_id: session_id.clone(),
                    provider: provider.clone(),
                    stream: "info".to_string(),
                    chunk: format!(
                        "Previous {provider} session expired or could not be found — starting a fresh session…\n"
                    ),
                    exit_code: None,
                    cancelled: false,
                },
            );
            continue;
        }

        let can_retry = idx + 1 < variants.len()
            && !saw_stdout
            && final_exit_code.unwrap_or(1) != 0
            && looks_like_flag_error(&stderr_text);

        if can_retry {
            used_fallback = true;
            idx += 1;
            let reason_summary: String = stderr_text
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim()
                .chars()
                .take(180)
                .collect();
            let chunk = if use_custom_args {
                format!(
                    "Custom CLI args were rejected by {provider} ({reason_summary}); retrying with default compatible flags for this run (custom args not applied on fallback; session resume is preserved).\n"
                )
            } else {
                "Retrying CLI with compatible fallback flags…\n".to_string()
            };
            let _ = app.emit(
                "cli-stream",
                CliStreamPayload {
                    session_id: session_id.clone(),
                    provider: provider.clone(),
                    stream: "info".to_string(),
                    chunk,
                    exit_code: None,
                    cancelled: false,
                },
            );
            continue;
        }

        break;
    }

    remove_owned_canceller(&state.cancellers, &session_id, &cancel_tx).await;

    if workspace_dir.is_some() && before_snapshot.is_none() && !was_cancelled && !timed_out {
        let _ = app.emit(
            "cli-stream",
            CliStreamPayload {
                session_id: session_id.clone(),
                provider: provider.clone(),
                stream: "info".to_string(),
                chunk: "Pre-run baseline snapshot was unavailable; skipping automatic diff attribution to avoid misattributing pre-existing files.\n".to_string(),
                exit_code: None,
                cancelled: false,
            },
        );
    }

    let (modified_files, modified_files_truncated) = match workspace_dir.as_deref() {
        Some(dir) => collect_modified_files(dir, before_snapshot).await,
        None => (Vec::new(), false),
    };

    if modified_files_truncated {
        let _ = app.emit(
            "cli-stream",
            CliStreamPayload {
                session_id: session_id.clone(),
                provider: provider.clone(),
                stream: "info".to_string(),
                chunk: format!(
                    "Showing the first {MAX_MODIFIED_RESULTS} modified files; additional changes remain in the workspace.\n"
                ),
                exit_code: None,
                cancelled: false,
            },
        );
    }

    let _ = app.emit(
        "cli-stream",
        CliStreamPayload {
            session_id: session_id.clone(),
            provider: provider.clone(),
            stream: "exit".to_string(),
            chunk: String::new(),
            exit_code: final_exit_code,
            cancelled: was_cancelled,
        },
    );

    Ok(CliRunResult {
        session_id,
        provider,
        exit_code: final_exit_code,
        cancelled: was_cancelled,
        timed_out,
        used_fallback,
        started_new_session: retried_without_resume,
        modified_files,
        modified_files_truncated,
    })
}

/// Cancels a running CLI subprocess identified by `session_id`.
#[tauri::command]
pub async fn cancel_agent_cli(
    state: State<'_, CliRunnerState>,
    session_id: String,
) -> Result<bool, String> {
    if let Some(tx) = state.cancellers.lock().await.remove(&session_id) {
        let _ = tx.send(true);
        return Ok(true);
    }
    Ok(false)
}

/// Answers a Claude Code permission prompt with the user's decision.
/// Returns false when the request is no longer waiting (run ended or timed out).
#[tauri::command]
pub fn resolve_cli_approval(
    state: State<'_, CliRunnerState>,
    session_id: String,
    request_id: String,
    decision: ApprovalDecision,
) -> Result<bool, String> {
    let bridge = {
        let map = state
            .approval_bridges
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.get(&session_id).cloned()
    };
    let Some(bridge) = bridge else {
        return Ok(false);
    };
    Ok(bridge.resolve(&request_id, decision))
}

#[cfg(test)]
mod tests;
