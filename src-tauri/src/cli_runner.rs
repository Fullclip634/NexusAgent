use crate::approval_bridge::{
    ApprovalBridge, ApprovalDecision, HookKind, APPROVAL_REQUEST_EVENT, APPROVAL_SERVER_NAME,
    APPROVAL_TOOL_REF, HOOK_WAIT_SECONDS,
};
use crate::workspace_diff::{
    collect_modified_files, take_workspace_snapshot, ModifiedFileInfo, MAX_MODIFIED_RESULTS,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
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
            auth_hint: "Run `claude auth login` to sign in with your Claude subscription.",
        }),
        "codex" => Ok(ProviderSpec {
            id: "codex",
            default_bin: "codex",
            login_args: &["login"],
            auth_hint: "Run `codex login` to sign in with your ChatGPT / Codex subscription.",
        }),
        "antigravity" => Ok(ProviderSpec {
            id: "antigravity",
            default_bin: "agy",
            login_args: &["login"],
            auth_hint: "Run `agy login` (or configure custom CLI path in Settings).",
        }),
        "opencode" => Ok(ProviderSpec {
            id: "opencode",
            default_bin: "opencode",
            login_args: &["auth", "login"],
            auth_hint: "Run `opencode auth login` to connect your OpenCode provider account.",
        }),
        "copilot" => Ok(ProviderSpec {
            id: "copilot",
            default_bin: "copilot",
            login_args: &["login"],
            auth_hint: "Run `copilot login` to sign in with your GitHub Copilot subscription.",
        }),
        "codebuddy" => Ok(ProviderSpec {
            id: "codebuddy",
            default_bin: "codebuddy",
            login_args: &[],
            auth_hint: "Run `codebuddy`, then use `/login` (or set CODEBUDDY_API_KEY / CODEBUDDY_AUTH_TOKEN).",
        }),
        "cline" => Ok(ProviderSpec {
            id: "cline",
            default_bin: "cline",
            login_args: &["auth"],
            auth_hint: "Run `cline auth` to sign in with your Cline provider account.",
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
        let mut kill_cmd = Command::new("kill");
        kill_cmd
            .args(["-TERM", &format!("-{pid}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _ = kill_cmd.status().await;

        let exited = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
        if exited.is_err() {
            let mut force_cmd = Command::new("kill");
            force_cmd
                .args(["-KILL", &format!("-{pid}")])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let _ = force_cmd.status().await;
            let _ = child.kill().await;
            let _ = child.wait().await;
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
    let mut cmd = configure_command(binary, &["--version".to_string()]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let output = tokio::time::timeout(Duration::from_millis(2500), cmd.output())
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

    if let Some(path) = resolved {
        let version = probe_version(&path).await;
        CliStatus {
            provider: spec.id.to_string(),
            binary_name: spec.default_bin.to_string(),
            resolved_path: Some(path.to_string_lossy().to_string()),
            installed: true,
            version,
            login_command,
            auth_hint: spec.auth_hint.to_string(),
        }
    } else {
        CliStatus {
            provider: spec.id.to_string(),
            binary_name: spec.default_bin.to_string(),
            resolved_path: None,
            installed: false,
            version: None,
            login_command,
            auth_hint: spec.auth_hint.to_string(),
        }
    }
}

/// Detects local installation status and version for all supported local CLIs.
#[tauri::command]
pub async fn detect_cli_tools(
    custom_paths: Option<HashMap<String, String>>,
) -> Result<Vec<CliStatus>, String> {
    let map = custom_paths.unwrap_or_default();
    let providers = [
        "claude",
        "codex",
        "antigravity",
        "opencode",
        "copilot",
        "codebuddy",
        "cline",
    ];
    let (a, b, c, d, e, f, g) = tokio::join!(
        detect_one(providers[0], map.get(providers[0]).map(String::as_str)),
        detect_one(providers[1], map.get(providers[1]).map(String::as_str)),
        detect_one(providers[2], map.get(providers[2]).map(String::as_str)),
        detect_one(providers[3], map.get(providers[3]).map(String::as_str)),
        detect_one(providers[4], map.get(providers[4]).map(String::as_str)),
        detect_one(providers[5], map.get(providers[5]).map(String::as_str)),
        detect_one(providers[6], map.get(providers[6]).map(String::as_str)),
    );
    Ok(vec![a, b, c, d, e, f, g])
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
    let bin = bin_path.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let script_path = write_windows_login_script(&bin, spec.login_args)?;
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
        let quoted_args: Vec<String> = spec
            .login_args
            .iter()
            .map(|a| quote_posix_shell(a))
            .collect();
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

fn provider_permission_args(provider: &str, mode: &str) -> Vec<String> {
    match provider {
        "claude" => claude_permission_args(mode),
        "codex" => codex_permission_args(mode),
        "antigravity" => agy_permission_args(mode),
        "opencode" => opencode_permission_args(mode),
        "copilot" => copilot_permission_args(mode),
        "codebuddy" => codebuddy_permission_args(mode),
        "cline" => cline_permission_args(mode),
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
        "copilot" => &[
            "--allow-tool",
            "--deny-tool",
            "--allow-url",
            "--deny-url",
            "-p",
            "--prompt",
        ],
        "opencode" => &[],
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
        "copilot" => &[
            "--plan",
            "--yolo",
            "--allow-all",
            "--allow-all-tools",
            "--yes",
            "--no-ask-user",
        ],
        "opencode" => &["--auto"],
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
        _ => {}
    }
    args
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
        "claude" | "codex" | "opencode" | "copilot" | "codebuddy" | "antigravity"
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

    // Cancel any existing run sharing this session_id
    if let Some(prev) = state.cancellers.lock().await.remove(&session_id) {
        let _ = prev.send(true);
    }

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    state
        .cancellers
        .lock()
        .await
        .insert(session_id.clone(), cancel_tx.clone());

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
    if enabled_mcp_count > 0 && matches!(provider.as_str(), "antigravity" | "cline") {
        let own_cmd = if provider == "antigravity" {
            "`agy mcp add`"
        } else {
            "`cline mcp`"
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
    let run_timeout = Duration::from_millis(timeout_ms.unwrap_or(600_000).clamp(5_000, 3_600_000));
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
                    cmd.env("MCP_TOOL_TIMEOUT", "600000");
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

        let status = tokio::select! {
            res = child.wait() => res.ok(),
            _ = &mut cancel_wait => {
                was_cancelled = true;
                kill_process_tree(&mut child).await;
                None
            }
            _ = tokio::time::sleep(run_timeout) => {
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
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("nexus_agent_cli_{label}_{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {:?} failed", args);
    }

    #[test]
    fn quote_posix_shell_escapes_special_chars() {
        assert_eq!(quote_posix_shell("claude"), "claude");
        assert_eq!(
            quote_posix_shell("/usr/local/bin/my cli"),
            "'/usr/local/bin/my cli'"
        );
        assert_eq!(quote_posix_shell("a'b$(whoami)"), "'a'\\''b$(whoami)'");
        assert_eq!(quote_posix_shell(""), "''");
    }

    #[test]
    fn build_cli_arg_variants_handles_claude_verbose_and_stdin() {
        let small = build_cli_arg_variants("claude", "hello", None);
        assert_eq!(
            small[0],
            CliInvocation {
                args: vec![
                    "-p".to_string(),
                    "hello".to_string(),
                    "--output-format".to_string(),
                    "stream-json".to_string(),
                    "--verbose".to_string(),
                    "--include-partial-messages".to_string(),
                    "--permission-mode".to_string(),
                    "acceptEdits".to_string(),
                ],
                stdin_prompt: None,
            }
        );

        let large_prompt = "x".repeat(STDIN_PROMPT_THRESHOLD_BYTES + 10);
        let large = build_cli_arg_variants("claude", &large_prompt, None);
        assert_eq!(
            large[0].stdin_prompt.as_deref(),
            Some(large_prompt.as_str())
        );
        assert!(!large[0].args.contains(&large_prompt));
    }

    #[test]
    fn build_cli_arg_variants_preserves_prompt_when_override_omits_placeholder() {
        let custom = vec!["--model".to_string(), "fast".to_string()];
        let variants = build_cli_arg_variants("codex", "fix bug", Some(&custom));
        let mut expected_primary = vec!["exec".to_string()];
        expected_primary.extend(custom.clone());
        expected_primary.push("--json".to_string());
        expected_primary.extend(codex_permission_args("auto_edit"));
        expected_primary.push("-".to_string());
        assert_eq!(variants[0].args, expected_primary);
        assert_eq!(variants[0].stdin_prompt.as_deref(), Some("fix bug"));
        assert_eq!(variants[0].args.last().map(String::as_str), Some("-"));
        // Fallback must be a full normal invocation with permission flags, not a bare prompt.
        assert!(variants.len() >= 3);
        for fallback in variants.iter().skip(1) {
            assert!(fallback
                .args
                .windows(2)
                .any(|w| w == ["-s", "workspace-write"]));
            assert!(fallback
                .args
                .windows(2)
                .any(|w| w == ["-c", "approval_policy=\"never\""]));
            assert!(!fallback.args.contains(&"-a".to_string()));
        }

        let with_ph = vec!["exec".to_string(), "{{prompt}}".to_string()];
        let variants_ph = build_cli_arg_variants("codex", "fix bug", Some(&with_ph));
        assert_eq!(
            variants_ph[0].args.first().map(String::as_str),
            Some("exec")
        );
        assert!(variants_ph[0].args.contains(&"fix bug".to_string()));
        assert!(variants_ph[0].args.contains(&"--json".to_string()));
        assert!(variants_ph[0]
            .args
            .windows(2)
            .any(|w| w == ["-s", "workspace-write"]));
        assert!(variants_ph[0]
            .args
            .windows(2)
            .any(|w| w == ["-c", "approval_policy=\"never\""]));
        assert_eq!(variants_ph[0].stdin_prompt, None);
    }

    #[test]
    fn custom_args_strip_conflicting_permission_flags_and_prevent_positional_prompt_leak() {
        let copilot_custom = vec![
            "-p".to_string(),
            "old inline prompt".to_string(),
            "--yes".to_string(),
            "--allow-tool".to_string(),
            "shell".to_string(),
        ];
        let v = build_cli_arg_variants_with_mode(
            "copilot",
            "real prompt",
            Some(&copilot_custom),
            false,
            Some("auto_edit"),
        );
        assert!(!v[0].args.contains(&"old".to_string()));
        assert!(!v[0].args.contains(&"prompt".to_string()));
        assert!(!v[0].args.contains(&"--yes".to_string()));
        assert!(v[0].args.windows(2).any(|w| w == ["--allow-tool", "write"]));
        assert!(v[0].args.windows(2).any(|w| w == ["--deny-tool", "shell"]));
        assert_eq!(v[0].stdin_prompt.as_deref(), Some("real prompt"));

        let cline_custom = vec!["-y".to_string(), "--model".to_string(), "gpt".to_string()];
        let cv = build_cli_arg_variants_with_mode(
            "cline",
            "cline prompt",
            Some(&cline_custom),
            false,
            Some("ask"),
        );
        assert_eq!(
            cv[0].args,
            vec![
                "--json",
                "--model",
                "gpt",
                "--auto-approve",
                "false",
                "cline prompt"
            ]
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>()
        );
        assert_eq!(cv[0].stdin_prompt, None);

        // `preview_cli_invocations` must reflect the exact builder output.
        let preview =
            preview_cli_invocations("cline".to_string(), Some("ask".to_string()), None, None)
                .unwrap();
        let defaults =
            build_cli_arg_variants_with_mode("cline", "{{prompt}}", None, false, Some("ask"));
        assert_eq!(preview[0].args, defaults[0].args);
        assert_eq!(preview[0].prompt_transport, "argv-positional");
    }

    #[test]
    fn validates_claude_session_ids() {
        assert!(is_valid_session_id("abc-123_DEF"));
        assert!(!is_valid_session_id(""));
        assert!(!is_valid_session_id("-evil-flag"));
        assert!(!is_valid_session_id("a b"));
        assert!(looks_like_stale_session_error(
            "Error: No conversation found with session ID"
        ));
        assert!(!looks_like_stale_session_error("Rate limit exceeded"));
    }

    #[test]
    fn build_cli_arg_variants_force_stdin_for_cmd_wrappers() {
        let variants =
            build_cli_arg_variants_with_mode("claude", "echo & calc", None, true, Some("plan"));
        assert_eq!(
            variants[0].args,
            vec![
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--permission-mode",
                "plan"
            ]
        );
        assert_eq!(variants[0].stdin_prompt.as_deref(), Some("echo & calc"));

        let codex =
            build_cli_arg_variants_with_mode("codex", "echo & calc", None, true, Some("plan"));
        assert_eq!(
            codex[0].args,
            vec![
                "exec",
                "-s",
                "read-only",
                "-c",
                "approval_policy=\"never\"",
                "--json",
                "--skip-git-repo-check",
                "-"
            ]
        );
        assert_eq!(codex[0].stdin_prompt.as_deref(), Some("echo & calc"));
        for variant in &codex {
            assert!(variant.args.windows(2).any(|w| w == ["-s", "read-only"]));
            assert!(variant
                .args
                .windows(2)
                .any(|w| w == ["-c", "approval_policy=\"never\""]));
            assert!(!variant.args.contains(&"-a".to_string()));
        }

        let agy = build_cli_arg_variants_with_mode(
            "antigravity",
            "echo & calc",
            None,
            true,
            Some("auto_edit"),
        );
        assert_eq!(
            agy[0].args,
            vec![
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--mode",
                "accept-edits"
            ]
        );
        let payload: serde_json::Value =
            serde_json::from_str(agy[0].stdin_prompt.as_deref().unwrap()).unwrap();
        assert_eq!(payload["event"], "user");
        assert_eq!(payload["message"]["content"], "echo & calc");
        assert!(!agy[0].args.iter().any(|a| a.contains("calc")));
        for variant in &agy {
            assert!(variant
                .args
                .windows(2)
                .any(|w| w == ["--mode", "accept-edits"]));
        }
    }

    #[test]
    fn cli_permission_flags_present_on_every_variant_for_all_providers() {
        let providers = [
            "claude",
            "codex",
            "antigravity",
            "opencode",
            "copilot",
            "codebuddy",
            "cline",
        ];
        for provider in providers {
            for mode in ["plan", "ask", "auto_edit", "full_auto"] {
                let variants = build_cli_arg_variants_with_mode(
                    provider,
                    "do the thing",
                    None,
                    true,
                    Some(mode),
                );
                assert!(!variants.is_empty(), "no variants for {provider} in {mode}");
                for variant in &variants {
                    if provider == "opencode" {
                        continue; // OpenCode permissions are enforced via env config (plus --auto for full_auto)
                    }
                    if provider == "antigravity" && mode == "ask" {
                        // agy 1.6.4 has no "default" --mode value; Ask omits --mode and
                        // relies on the CLI's standard headless review behavior.
                        continue;
                    }
                    assert!(
                        variant
                            .args
                            .iter()
                            .any(|a| a.starts_with("--permission-mode")
                                || a == "-s"
                                || a.starts_with("--mode")
                                || a == "--auto"
                                || a == "--no-ask-user"
                                || a.starts_with("--allow")
                                || a.starts_with("--deny")
                                || a.starts_with("--auto-approve")
                                || a == "-y"
                                || a == "--plan"
                                || a == "--dangerously-skip-permissions"),
                        "missing permission flag for {provider}/{mode}: {:?}",
                        variant.args
                    );
                }
            }
        }
        assert!(opencode_config_env("plan", None).0.contains("\"deny\""));
        assert!(
            opencode_config_env("auto_edit", None)
                .0
                .contains("\"accept\"")
                || opencode_config_env("auto_edit", None)
                    .0
                    .contains("\"allow\"")
        );
        assert!(opencode_config_env("full_auto", None)
            .0
            .contains("\"allow\""));
        let claude_plan = build_cli_arg_variants_with_mode("claude", "x", None, true, Some("plan"));
        assert_eq!(claude_plan.len(), 3);
        for variant in &claude_plan {
            assert!(variant
                .args
                .windows(2)
                .any(|w| w == ["--permission-mode", "plan"]));
        }
    }

    #[test]
    fn codex_modes_map_explicitly() {
        assert_eq!(codex_sandbox_for_mode("plan"), "read-only");
        assert_eq!(codex_sandbox_for_mode("ask"), "read-only");
        assert_eq!(codex_sandbox_for_mode("auto_edit"), "workspace-write");
        assert_eq!(codex_sandbox_for_mode("full_auto"), "danger-full-access");
        let full = build_cli_arg_variants_with_mode("codex", "x", None, true, Some("full_auto"));
        assert!(full[0]
            .args
            .windows(2)
            .any(|w| w == ["-s", "danger-full-access"]));
        assert!(full[0]
            .args
            .windows(2)
            .any(|w| w == ["-c", "approval_policy=\"never\""]));
        let ask = build_cli_arg_variants_with_mode("codex", "x", None, true, Some("ask"));
        assert!(ask[0].args.windows(2).any(|w| w == ["-s", "read-only"]));
        assert!(ask[0]
            .args
            .windows(2)
            .any(|w| w == ["-c", "approval_policy=\"never\""]));
        assert!(!ask[0].args.contains(&"-a".to_string()));
    }

    #[test]
    fn resume_invocation_places_codex_sandbox_before_resume_subcommand() {
        let base =
            build_cli_arg_variants_with_mode("codex", "next turn", None, false, Some("auto_edit"));
        let r =
            build_resume_invocation("codex", &base[0], "auto_edit", "019d-test_123", "next turn");
        assert_eq!(
            r.args,
            vec![
                "exec",
                "-s",
                "workspace-write",
                "--json",
                "resume",
                "019d-test_123",
                "--skip-git-repo-check",
                "-c",
                "approval_policy=\"never\"",
                "-"
            ]
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>()
        );
        assert_eq!(r.stdin_prompt.as_deref(), Some("next turn"));

        let copilot_base =
            build_cli_arg_variants_with_mode("copilot", "next", None, false, Some("auto_edit"));
        let cr =
            build_resume_invocation("copilot", &copilot_base[0], "auto_edit", "sess-123", "next");
        assert!(cr.args.contains(&"--resume=sess-123".to_string()));
        assert_eq!(cr.stdin_prompt.as_deref(), Some("next"));
    }

    #[test]
    fn new_cli_providers_build_expected_invocations() {
        let opencode =
            build_cli_arg_variants_with_mode("opencode", "hello", None, true, Some("plan"));
        assert_eq!(opencode[0].args, vec!["run", "--format", "json"]);
        assert_eq!(opencode[0].stdin_prompt.as_deref(), Some("hello"));
        let opencode_full =
            build_cli_arg_variants_with_mode("opencode", "hello", None, true, Some("full_auto"));
        assert!(opencode_full[0].args.contains(&"--auto".to_string()));

        let copilot =
            build_cli_arg_variants_with_mode("copilot", "hello", None, true, Some("plan"));
        assert_eq!(copilot[0].args[0], "--output-format");
        assert!(!copilot[0].args.contains(&"-p".to_string()));
        assert!(copilot[0].args.contains(&"--output-format".to_string()));
        assert!(copilot[0].args.contains(&"--no-ask-user".to_string()));
        assert!(copilot[0].args.contains(&"--plan".to_string()));
        assert_eq!(copilot[0].stdin_prompt.as_deref(), Some("hello"));
        let copilot_full =
            build_cli_arg_variants_with_mode("copilot", "hello", None, true, Some("full_auto"));
        assert!(copilot_full[0]
            .args
            .contains(&"--allow-all-tools".to_string()));
        assert!(!copilot_full[0].args.contains(&"--yes".to_string()));

        let codebuddy =
            build_cli_arg_variants_with_mode("codebuddy", "hello", None, true, Some("plan"));
        assert_eq!(codebuddy[0].args[0], "-p");
        assert!(codebuddy[0]
            .args
            .windows(2)
            .any(|w| w == ["--permission-mode", "plan"]));
        let stdin_payload = codebuddy[0].stdin_prompt.as_deref().unwrap();
        assert!(stdin_payload.contains("\"type\":\"user\""));

        let cline = build_cli_arg_variants_with_mode("cline", "hello", None, true, Some("plan"));
        assert_eq!(cline[0].args, vec!["--json", "--plan", CLINE_STDIN_HEADER]);
        assert_eq!(cline[0].stdin_prompt.as_deref(), Some("hello"));
        let cline_default =
            build_cli_arg_variants_with_mode("cline", "hello", None, false, Some("plan"));
        assert_eq!(cline_default[0].args, vec!["--json", "--plan", "hello"]);
        assert_eq!(cline_default[0].stdin_prompt, None);
        let cline_full =
            build_cli_arg_variants_with_mode("cline", "hello", None, true, Some("full_auto"));
        assert_eq!(
            cline_full[0].args,
            vec!["--json", "--auto-approve", "true", CLINE_STDIN_HEADER]
        );
        assert_eq!(cline_full[0].stdin_prompt.as_deref(), Some("hello"));
    }

    #[test]
    fn looks_like_flag_error_matches_verbose_and_unknown_flags() {
        assert!(looks_like_flag_error("error: unknown option '--foo'"));
        assert!(looks_like_flag_error(
            "Error: --print with stream-json requires --verbose"
        ));
        assert!(!looks_like_flag_error(
            "Authentication failed: please login"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_binary_requires_executable_permission() {
        use std::os::unix::fs::PermissionsExt;

        let dir = make_temp_dir("exec");
        let bin = dir.join("fake-cli");
        std::fs::write(&bin, "#!/bin/sh\necho ok\n").unwrap();

        let mut perms = std::fs::metadata(&bin).unwrap().permissions();
        perms.set_mode(0o644);
        std::fs::set_permissions(&bin, perms).unwrap();
        assert_eq!(
            resolve_binary("fake-cli", Some(bin.to_str().unwrap())),
            None
        );

        let mut perms = std::fs::metadata(&bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&bin, perms).unwrap();
        assert_eq!(
            resolve_binary("fake-cli", Some(bin.to_str().unwrap())),
            Some(bin.clone())
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn collects_new_deleted_and_already_dirty_modified_files() {
        let dir = make_temp_dir("gitdiff");
        git(&dir, &["init"]);
        git(&dir, &["config", "user.email", "test@example.com"]);
        git(&dir, &["config", "user.name", "Test"]);

        std::fs::write(dir.join("dirty.txt"), "v1\n").unwrap();
        std::fs::write(dir.join("remove_me.txt"), "bye\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-m", "init"]);

        // Make dirty.txt already modified BEFORE taking snapshot.
        std::fs::write(dir.join("dirty.txt"), "v2\n").unwrap();
        let snap = take_workspace_snapshot(&dir).await;

        // Simulate CLI edits: update dirty.txt again, create new.txt, delete remove_me.txt.
        std::fs::write(dir.join("dirty.txt"), "v3\n").unwrap();
        std::fs::write(dir.join("new.txt"), "hello\n").unwrap();
        std::fs::remove_file(dir.join("remove_me.txt")).unwrap();

        let (diffs, truncated) = collect_modified_files(&dir, snap).await;
        assert_eq!(diffs.len(), 3);
        assert!(!truncated);

        let dirty = diffs
            .iter()
            .find(|d| d.relative_path == "dirty.txt")
            .unwrap();
        assert_eq!(dirty.original_content, "v2\n");
        assert_eq!(dirty.current_content, "v3\n");
        assert!(!dirty.is_new);
        assert!(!dirty.is_deleted);

        let created = diffs.iter().find(|d| d.relative_path == "new.txt").unwrap();
        assert_eq!(created.original_content, "");
        assert_eq!(created.current_content, "hello\n");
        assert!(created.is_new);

        let deleted = diffs
            .iter()
            .find(|d| d.relative_path == "remove_me.txt")
            .unwrap();
        assert_eq!(deleted.original_content, "bye\n");
        assert_eq!(deleted.current_content, "");
        assert!(deleted.is_deleted);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decode_utf8_streaming_reassembles_split_multibyte_chars() {
        let emoji = "hi 🚀!".as_bytes();
        let mut pending = Vec::new();
        // Split right through the 4-byte rocket emoji (bytes 3..7).
        let part1 = decode_utf8_streaming(&mut pending, &emoji[..5], false);
        let part2 = decode_utf8_streaming(&mut pending, &emoji[5..], true);
        assert_eq!(format!("{part1}{part2}"), "hi 🚀!");
        assert!(pending.is_empty());

        // Trailing truncated bytes flush as replacement char at EOF.
        let mut trunc = Vec::new();
        assert_eq!(decode_utf8_streaming(&mut trunc, &[0xF0, 0x9F], false), "");
        assert_eq!(decode_utf8_streaming(&mut trunc, &[], true), "\u{FFFD}");
    }

    #[test]
    fn should_retry_without_resume_only_once_on_stale_session() {
        assert!(should_retry_without_resume(
            "claude",
            true,
            false,
            Some(1),
            "Error: No conversation found with session ID abc",
            "{\"type\":\"result\",\"is_error\":true}",
        ));
        assert!(!should_retry_without_resume(
            "claude",
            true,
            true,
            Some(1),
            "Error: No conversation found",
            "",
        ));
        // Codex stale rollout errors go to stderr after resume fails.
        assert!(should_retry_without_resume(
            "codex",
            true,
            false,
            Some(1),
            "Error: thread/resume: thread/resume failed: no rollout found for thread id 123 (code -32600)",
            "{\"type\":\"thread.started\"}\n",
        ));
        // Resume ids can come from variant 1+ and stdout carries the stale error JSON.
        assert!(should_retry_without_resume(
            "copilot",
            true,
            false,
            Some(1),
            "",
            "{\"type\":\"error\",\"message\":\"session not found\"}",
        ));
        assert!(!should_retry_without_resume(
            "cline",
            true,
            false,
            Some(1),
            "No conversation found",
            "",
        ));
        assert!(!should_retry_without_resume(
            "claude",
            false,
            false,
            Some(1),
            "No conversation found",
            "",
        ));
    }

    #[test]
    fn antigravity_mode_is_stripped_and_enforced_once_per_mode() {
        // Verified against agy 1.6.4: --mode accepts only accept-edits, auto, plan.
        // Ask omits --mode (standard "request review" behavior in headless mode).
        for (mode, expected_mode_flag) in [
            ("plan", Some("plan")),
            ("ask", None),
            ("auto_edit", Some("accept-edits")),
            ("full_auto", None),
        ] {
            let custom = vec![
                "--mode".to_string(),
                "plan".to_string(),
                "--mode=accept-edits".to_string(),
            ];
            let v = build_cli_arg_variants_with_mode(
                "antigravity",
                "prompt",
                Some(&custom),
                false,
                Some(mode),
            );
            let args = &v[0].args;
            let mode_count = args.iter().filter(|a| a.as_str() == "--mode").count();
            match expected_mode_flag {
                Some(m) => {
                    assert_eq!(mode_count, 1, "mode={mode} args={args:?}");
                    assert!(args.windows(2).any(|w| w == ["--mode", m]));
                    assert!(!args.contains(&"--dangerously-skip-permissions".to_string()));
                }
                None => {
                    assert_eq!(mode_count, 0, "mode={mode} must not pass --mode: {args:?}");
                    assert_eq!(
                        args.contains(&"--dangerously-skip-permissions".to_string()),
                        mode == "full_auto",
                        "unexpected skip-permissions for {mode}: {args:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn antigravity_stdin_fallback_uses_print_flag_not_ndjson_text() {
        let variants =
            build_cli_arg_variants_with_mode("antigravity", "hello agy", None, true, Some("ask"));
        assert!(
            variants.len() >= 2,
            "expected primary + fallback: {variants:?}"
        );
        assert!(variants[0].stdin_prompt.is_some());
        let fallback = &variants[1];
        assert!(fallback.stdin_prompt.is_none());
        assert!(fallback.args.windows(2).any(|w| w == ["-p", "hello agy"]));
        assert!(!fallback.args.iter().any(|a| a == "--input-format"));
    }

    #[test]
    fn mcp_config_json_supports_stdio_http_and_sse() {
        let servers = vec![
            crate::mcp_client::McpServerSpec {
                id: "a".into(),
                name: "local fs".into(),
                transport: None,
                command: "npx".into(),
                args: vec![
                    "-y".into(),
                    "@modelcontextprotocol/server-filesystem".into(),
                ],
                env: Some(HashMap::from([("ROOT".into(), "/work".into())])),
                url: None,
                headers: None,
                enabled: true,
            },
            crate::mcp_client::McpServerSpec {
                id: "b".into(),
                name: "remote http".into(),
                transport: Some("http".into()),
                command: String::new(),
                args: vec![],
                env: None,
                url: Some("https://mcp.example.com/mcp".into()),
                headers: Some(HashMap::from([(
                    "Authorization".into(),
                    "Bearer secret".into(),
                )])),
                enabled: true,
            },
            crate::mcp_client::McpServerSpec {
                id: "c".into(),
                name: "legacy sse".into(),
                transport: Some("sse".into()),
                command: String::new(),
                args: vec![],
                env: None,
                url: Some("https://sse.example.com/sse".into()),
                headers: None,
                enabled: true,
            },
        ];
        let json: serde_json::Value =
            serde_json::from_str(&build_mcp_servers_config_json(&servers, None).unwrap()).unwrap();
        let map = json["mcpServers"].as_object().unwrap();
        assert_eq!(map["local_fs"]["command"], "npx");
        assert_eq!(map["local_fs"]["env"]["ROOT"], "/work");
        assert_eq!(map["remote_http"]["type"], "http");
        assert_eq!(map["remote_http"]["url"], "https://mcp.example.com/mcp");
        assert_eq!(
            map["remote_http"]["headers"]["Authorization"],
            "Bearer secret"
        );
        assert_eq!(map["legacy_sse"]["type"], "sse");
        assert_eq!(map["legacy_sse"]["url"], "https://sse.example.com/sse");
    }

    #[test]
    fn codex_mcp_args_emit_toml_overrides_and_skip_sse() {
        let servers = vec![
            crate::mcp_client::McpServerSpec {
                id: "a".into(),
                name: "fs".into(),
                transport: None,
                command: "npx".into(),
                args: vec!["-y".into(), "server".into()],
                env: Some(HashMap::from([("TOKEN".into(), "s3cret".into())])),
                url: None,
                headers: None,
                enabled: true,
            },
            crate::mcp_client::McpServerSpec {
                id: "b".into(),
                name: "web".into(),
                transport: Some("http".into()),
                command: String::new(),
                args: vec![],
                env: None,
                url: Some("http://127.0.0.1:9000/mcp".into()),
                headers: Some(HashMap::from([("X-Key".into(), "abc".into())])),
                enabled: true,
            },
            crate::mcp_client::McpServerSpec {
                id: "c".into(),
                name: "old".into(),
                transport: Some("sse".into()),
                command: String::new(),
                args: vec![],
                env: None,
                url: Some("http://127.0.0.1:9001/sse".into()),
                headers: None,
                enabled: true,
            },
        ];
        let args = codex_mcp_config_args(&servers);
        let joined = args.join(" ");
        assert!(joined.contains("mcp_servers.fs.command=\"npx\""));
        assert!(joined.contains("mcp_servers.fs.args=[\"-y\", \"server\"]"));
        assert!(joined.contains("mcp_servers.fs.env={TOKEN=\"s3cret\"}"));
        assert!(joined.contains("mcp_servers.web.url=\"http://127.0.0.1:9000/mcp\""));
        assert!(joined.contains("mcp_servers.web.http_headers={X-Key=\"abc\"}"));
        assert!(!joined.contains("mcp_servers.old"));
        assert_eq!(args.iter().filter(|a| *a == "-c").count(), 5);
    }

    #[test]
    fn opencode_config_merges_mcp_servers() {
        let servers = vec![
            crate::mcp_client::McpServerSpec {
                id: "a".into(),
                name: "fs".into(),
                transport: None,
                command: "npx".into(),
                args: vec!["-y".into(), "server".into()],
                env: Some(HashMap::from([("TOKEN".into(), "s3cret".into())])),
                url: None,
                headers: None,
                enabled: true,
            },
            crate::mcp_client::McpServerSpec {
                id: "b".into(),
                name: "web".into(),
                transport: Some("http".into()),
                command: String::new(),
                args: vec![],
                env: None,
                url: Some("http://127.0.0.1:9000/mcp".into()),
                headers: Some(HashMap::from([("X-Key".into(), "abc".into())])),
                enabled: true,
            },
        ];
        let (content, _) = opencode_config_env("plan", Some(&servers));
        let json: serde_json::Value = serde_json::from_str(&content).unwrap();
        assert_eq!(json["permission"]["edit"], "deny");
        assert_eq!(json["mcp"]["fs"]["type"], "local");
        assert_eq!(json["mcp"]["fs"]["command"][0], "npx");
        assert_eq!(json["mcp"]["fs"]["environment"]["TOKEN"], "s3cret");
        assert_eq!(json["mcp"]["web"]["type"], "remote");
        assert_eq!(json["mcp"]["web"]["url"], "http://127.0.0.1:9000/mcp");
        assert_eq!(json["mcp"]["web"]["headers"]["X-Key"], "abc");
    }

    #[test]
    fn posix_login_wait_script_is_posix_sh_syntax_clean() {
        let script = posix_login_wait_script("'/bin/echo' 'hello'");
        #[cfg(unix)]
        {
            let status = std::process::Command::new("sh")
                .args(["-n", "-c", &script])
                .status()
                .expect("sh -n runs");
            assert!(status.success(), "sh rejected script: {script}");
        }
        assert!(!script.contains("read -r -p"));
    }

    #[test]
    fn mcp_temp_config_files_are_restricted_and_cleaned_on_drop() {
        let tracked = Arc::new(std::sync::Mutex::new(HashSet::new()));
        let servers = vec![crate::mcp_client::McpServerSpec {
            id: "m1".into(),
            name: "srv".into(),
            transport: None,
            command: "node".into(),
            args: vec![],
            env: Some(HashMap::from([("TOKEN".into(), "SECRET_VALUE".into())])),
            url: None,
            headers: None,
            enabled: true,
        }];
        let guard = write_mcp_config_file(&servers, "sess-1", &tracked, None)
            .unwrap()
            .expect("config written");
        let p = guard.path.clone();
        assert!(p.exists());
        assert!(tracked.lock().unwrap().contains(&p));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "MCP temp config must be 0600");
        }
        // File content holds the env secret on disk only (never argv), removed on drop.
        assert!(std::fs::read_to_string(&p)
            .unwrap()
            .contains("SECRET_VALUE"));
        drop(guard);
        assert!(!p.exists(), "guard drop removes temp config file");
        assert!(tracked.lock().unwrap().is_empty());
    }

    #[test]
    fn approval_bridge_adapter_covers_claude_codebuddy_codex_only_in_prompt_modes() {
        use super::{approval_bridge_adapter, ApprovalBridgeAdapter};
        let enabled = Some(true);
        for mode in ["ask", "auto_edit"] {
            assert_eq!(
                approval_bridge_adapter("claude", mode, enabled, None),
                Some(ApprovalBridgeAdapter::Claude)
            );
            assert_eq!(
                approval_bridge_adapter("codebuddy", mode, enabled, None),
                Some(ApprovalBridgeAdapter::CodeBuddy)
            );
            assert_eq!(
                approval_bridge_adapter("codex", mode, enabled, None),
                Some(ApprovalBridgeAdapter::Codex)
            );
        }
        for mode in ["plan", "full_auto"] {
            for provider in ["claude", "codebuddy", "codex"] {
                assert_eq!(
                    approval_bridge_adapter(provider, mode, enabled, None),
                    None,
                    "{provider} {mode}"
                );
            }
        }
        for provider in [
            "copilot",
            "opencode",
            "cline",
            "antigravity",
            "codebuddy-cli",
        ] {
            assert_eq!(
                approval_bridge_adapter(provider, "ask", enabled, None),
                None,
                "{provider}"
            );
        }
        for provider in ["claude", "codebuddy", "codex"] {
            assert_eq!(
                approval_bridge_adapter(provider, "ask", Some(false), None),
                None,
                "{provider} disabled"
            );
        }

        let mcp_custom = vec!["--mcp-config".to_string(), "mine.json".to_string()];
        let mcp_eq = vec!["--mcp-config=other.json".to_string()];
        assert_eq!(
            approval_bridge_adapter("claude", "ask", enabled, Some(&mcp_custom)),
            None
        );
        assert_eq!(
            approval_bridge_adapter("claude", "ask", enabled, Some(&mcp_eq)),
            None
        );
        // A custom MCP config is Claude-specific and must not disable other CLIs.
        assert_eq!(
            approval_bridge_adapter("codebuddy", "ask", enabled, Some(&mcp_custom)),
            Some(ApprovalBridgeAdapter::CodeBuddy)
        );
        assert_eq!(
            approval_bridge_adapter("codex", "ask", enabled, Some(&mcp_custom)),
            Some(ApprovalBridgeAdapter::Codex)
        );

        let settings_custom = vec!["--settings".to_string(), "mine.json".to_string()];
        let settings_eq = vec!["--settings={\"model\":\"x\"}".to_string()];
        assert_eq!(
            approval_bridge_adapter("codebuddy", "ask", enabled, Some(&settings_custom)),
            None
        );
        assert_eq!(
            approval_bridge_adapter("codebuddy", "ask", enabled, Some(&settings_eq)),
            None
        );
        assert_eq!(
            approval_bridge_adapter("claude", "ask", enabled, Some(&settings_custom)),
            Some(ApprovalBridgeAdapter::Claude)
        );
        // Codex hooks are injected through `-c`, which user args cannot replace.
        assert_eq!(
            approval_bridge_adapter("codex", "ask", enabled, Some(&settings_custom)),
            Some(ApprovalBridgeAdapter::Codex)
        );
    }

    #[test]
    fn codebuddy_hook_settings_route_pretooluse_to_the_bridge() {
        let settings: serde_json::Value =
            serde_json::from_str(&super::codebuddy_hook_settings_json()).expect("valid settings");
        let hook = &settings["hooks"]["PreToolUse"][0];
        assert_eq!(hook["matcher"], "*");
        let command = hook["hooks"][0]["command"].as_str().expect("command");
        assert_eq!(hook["hooks"][0]["type"], "command");
        assert!(command.contains("curl -sS --max-time"));
        assert!(command.contains("$NEXUS_APPROVAL_URL"));
        assert!(command.contains("$NEXUS_APPROVAL_TOKEN"));
        assert!(command.contains("--data-binary @-"));
        assert_eq!(
            hook["hooks"][0]["timeout"],
            serde_json::json!(crate::approval_bridge::HOOK_WAIT_SECONDS)
        );
        // The bearer token itself is never written into the file; the command
        // reads it from the environment at hook time.
        assert!(command.contains("$NEXUS_APPROVAL_TOKEN"));
        assert!(!super::codebuddy_hook_settings_json().contains("nexus_"));
    }

    #[test]
    fn codex_hook_config_is_valid_toml_and_pins_the_bridge_wait() {
        let args = super::codex_hook_config_args();
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], "-c");
        let value = &args[1];
        assert!(value.contains("hooks.PermissionRequest=["));
        assert!(value.contains("command='curl -sS --max-time"));
        assert!(value.contains("$NEXUS_APPROVAL_URL"));
        assert!(value.contains("$NEXUS_APPROVAL_TOKEN"));
        assert!(value.contains("commandWindows='curl.exe -sS --max-time"));
        assert!(value.contains("%NEXUS_APPROVAL_URL%"));
        assert!(value.contains("timeout=605"));
        // Single-quoted TOML literals keep double quotes and $/% intact; the
        // generated command must not contain a single quote that would break them.
        assert!(!value.contains("'\''"));
        let parsed: toml::Value = toml::from_str(value).expect("valid TOML override");
        let handler = &parsed["hooks"]["PermissionRequest"][0]["hooks"][0];
        assert_eq!(handler["type"].as_str(), Some("command"));
        assert_eq!(handler["timeout"].as_integer(), Some(605));
        assert!(handler["command"].as_str().unwrap().contains("curl"));
        assert!(handler["commandWindows"]
            .as_str()
            .unwrap()
            .contains("curl.exe"));
    }

    #[test]
    fn codex_options_are_inserted_before_the_stdin_marker() {
        let mut args: Vec<String> = ["exec", "-s", "read-only", "--json", "-"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let extra: Vec<String> = [
            "--dangerously-bypass-hook-trust",
            "-c",
            "hooks.PermissionRequest=[]",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        super::insert_before_codex_stdin(&mut args, &extra);
        assert_eq!(args.last().map(String::as_str), Some("-"));
        let flag_pos = args
            .iter()
            .position(|a| a == "--dangerously-bypass-hook-trust")
            .expect("flag present");
        assert!(
            flag_pos < args.len() - 1,
            "flag must precede the stdin marker"
        );
        assert_eq!(args[flag_pos + 1], "-c");

        let mut no_marker = vec!["exec".to_string()];
        super::insert_before_codex_stdin(&mut no_marker, &["-c".to_string()]);
        assert_eq!(no_marker, vec!["exec", "-c"]);
    }

    #[test]
    fn claude_custom_args_cannot_override_approval_prompt_tool() {
        let custom = vec![
            "--permission-prompt-tool".to_string(),
            "mcp__other__approve".to_string(),
            "--model".to_string(),
            "opus".to_string(),
        ];
        let variants = build_cli_arg_variants_with_mode(
            "claude",
            "do the thing",
            Some(&custom),
            false,
            Some("ask"),
        );
        assert!(!variants[0].args.iter().any(|a| a == "mcp__other__approve"));
        assert!(variants[0].args.iter().any(|a| a == "--model"));
        assert!(variants[0]
            .args
            .windows(2)
            .any(|w| w == ["--permission-mode", "default"]));
    }

    #[test]
    fn approval_bridge_entry_is_merged_into_claude_mcp_config() {
        let entry = serde_json::json!({
            "type": "http",
            "url": "http://127.0.0.1:43210/mcp",
            "headers": { "Authorization": "Bearer tok" }
        });
        // Bridge-only config (user has no MCP servers) still produces a file.
        let json: serde_json::Value =
            serde_json::from_str(&build_mcp_servers_config_json(&[], Some(entry.clone())).unwrap())
                .unwrap();
        assert_eq!(json["mcpServers"]["nexus_approvals"], entry);

        // User servers and the bridge coexist; a user server cannot shadow the bridge key.
        let servers = vec![crate::mcp_client::McpServerSpec {
            id: "a".into(),
            name: "nexus approvals".into(),
            transport: None,
            command: "node".into(),
            args: vec![],
            env: None,
            url: None,
            headers: None,
            enabled: true,
        }];
        let merged: serde_json::Value =
            serde_json::from_str(&build_mcp_servers_config_json(&servers, Some(entry)).unwrap())
                .unwrap();
        assert_eq!(
            merged["mcpServers"]["nexus_approvals"]["url"],
            "http://127.0.0.1:43210/mcp"
        );
        assert_eq!(merged["mcpServers"].as_object().unwrap().len(), 1);
        assert!(build_mcp_servers_config_json(&[], None).is_none());
    }
}
