use serde::{Deserialize, Serialize};
use std::collections::HashMap;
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
const MAX_TRACKED_FILE_BYTES: u64 = 250_000;
const MAX_DIRTY_SNAPSHOT_FILES: usize = 30;
const MAX_MODIFIED_RESULTS: usize = 12;

#[derive(Clone, Default)]
pub struct CliRunnerState {
    cancellers: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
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
pub struct ModifiedFileInfo {
    pub relative_path: String,
    pub status: String,
    pub original_content: String,
    pub current_content: String,
    pub is_new: bool,
    pub is_deleted: bool,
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

#[derive(Debug, Default)]
struct WorkspaceSnapshot {
    statuses: HashMap<String, String>,
    contents: HashMap<String, String>,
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

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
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
        let ext = binary
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if ext == "cmd" || ext == "bat" {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(binary).args(args);
            c
        } else {
            let mut c = Command::new(binary);
            c.args(args);
            c
        }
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
    let login_command = format!("{} {}", bin_label, spec.login_args.join(" "));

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
fn quote_windows_cmd(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\"").replace('%', "%%"))
}

/// Launches the provider CLI login flow in an external terminal window so the
/// user can complete interactive subscription / OAuth sign-in.
#[tauri::command]
pub async fn launch_cli_login(
    provider: String,
    custom_path: Option<String>,
) -> Result<String, String> {
    let spec = provider_spec(&provider)?;
    let bin = resolve_provider_binary(&provider, spec.default_bin, custom_path.as_deref())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| spec.default_bin.to_string());

    #[cfg(target_os = "windows")]
    {
        let login_args = spec.login_args.join(" ");
        let quoted_bin = quote_windows_cmd(&bin);
        let full_cmd = format!("{quoted_bin} {login_args}");
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "start", "", "cmd", "/K", &full_cmd]);
        cmd.spawn()
            .map_err(|e| format!("Failed to open terminal. Run manually: {full_cmd} ({e})"))?;
        return Ok(format!("Opened terminal for `{full_cmd}`"));
    }

    #[cfg(not(target_os = "windows"))]
    {
        let quoted_args: Vec<String> = spec
            .login_args
            .iter()
            .map(|a| quote_posix_shell(a))
            .collect();
        let full_cmd = format!("{} {}", quote_posix_shell(&bin), quoted_args.join(" "));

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
            let sh_cmd = format!("{full_cmd}; echo; read -r -p 'Press Enter to close...'");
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
        "plan" => "read-only",
        "full_auto" => "danger-full-access",
        _ => "workspace-write",
    }
}

fn codex_approval_for_mode(mode: &str) -> &'static str {
    match mode {
        "ask" => "on-request",
        _ => "never",
    }
}

fn codex_permission_args(mode: &str) -> Vec<String> {
    vec![
        "-s".into(),
        codex_sandbox_for_mode(mode).into(),
        "-a".into(),
        codex_approval_for_mode(mode).into(),
    ]
}

fn agy_permission_args(mode: &str) -> Vec<String> {
    match mode {
        "plan" => vec!["--mode".into(), "plan".into()],
        "ask" => vec!["--mode".into(), "default".into()],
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
fn opencode_permission_env(mode: &str) -> (String, String) {
    let permission = match mode {
        "plan" => serde_json::json!({"edit": "deny", "bash": "deny", "webfetch": "deny"}),
        "ask" => serde_json::json!({"edit": "ask", "bash": "ask"}),
        "auto_edit" => serde_json::json!({"edit": "allow", "bash": "ask"}),
        _ => serde_json::json!({"edit": "allow", "bash": "allow"}),
    };
    let config = serde_json::json!({ "permission": permission });
    (config.to_string(), permission.to_string())
}

fn copilot_permission_args(mode: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["--no-ask-user".into()];
    match mode {
        "plan" | "ask" => {
            for tool in ["write", "edit", "shell"] {
                args.push("--deny-tool".into());
                args.push(tool.into());
            }
        }
        "auto_edit" => {
            for tool in ["write", "edit"] {
                args.push("--allow-tool".into());
                args.push(tool.into());
            }
            args.push("--deny-tool".into());
            args.push("shell".into());
        }
        _ => {
            args.push("--allow-all-tools".into());
            args.push("--yes".into());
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
        "plan" => vec!["--plan".into(), "--auto-approve".into(), "false".into()],
        "full_auto" => vec!["--auto-approve".into(), "true".into()],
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
        "cline" => true,
        "copilot" => false,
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
            let build = |json: bool, prompt_arg: &str| -> Vec<String> {
                let mut args: Vec<String> = vec!["exec".into()];
                if json {
                    args.push("--json".into());
                }
                args.extend(perm.clone());
                args.push("--skip-git-repo-check".into());
                args.push(prompt_arg.to_string());
                args
            };
            if use_stdin {
                vec![
                    make_invocation(build(true, "-"), Some(prompt.to_string())),
                    make_invocation(build(false, "-"), Some(prompt.to_string())),
                ]
            } else {
                vec![
                    make_invocation(build(true, prompt), None),
                    make_invocation(build(false, prompt), None),
                ]
            }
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
                let a2 = with_perm(vec!["--output-format".into(), "stream-json".into()]);
                vec![
                    make_invocation(a1, Some(payload.clone())),
                    make_invocation(a2, Some(payload)),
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
            let a1 = with_perm(vec![
                "-p".into(),
                prompt.into(),
                "--output-format".into(),
                "json".into(),
                "-s".into(),
            ]);
            let a2 = with_perm(vec!["-p".into(), prompt.into(), "-s".into()]);
            vec![make_invocation(a1, None), make_invocation(a2, None)]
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
            let a1 = with_perm(vec!["--json".into()]);
            let a2 = with_perm(Vec::new());
            vec![
                make_invocation(a1, Some(prompt.to_string())),
                make_invocation(a2, Some(prompt.to_string())),
            ]
        }
        _ => Vec::new(),
    }
}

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
        let mut substituted: Vec<String> = custom_args
            .iter()
            .map(|a| a.replace("{{prompt}}", prompt))
            .collect();
        // Always enforce the active permission mode on custom args too.
        substituted.extend(provider_permission_args(provider, mode));
        let primary = CliInvocation {
            args: substituted,
            stdin_prompt: if has_placeholder {
                None
            } else {
                Some(prompt.to_string())
            },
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

fn parse_porcelain_line(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim_end();
    if trimmed.len() < 4 {
        return None;
    }
    let code = trimmed[..2].trim().to_string();
    let raw_path = trimmed[3..].trim();
    let relative = if let Some((_, rhs)) = raw_path.split_once(" -> ") {
        rhs.trim()
    } else {
        raw_path
    };
    let clean_rel = relative.trim_matches('"').replace('\\', "/");
    if clean_rel.is_empty() {
        return None;
    }
    Some((code, clean_rel))
}

async fn git_status_entries(workspace_dir: &Path) -> Option<HashMap<String, String>> {
    let mut cmd = Command::new("git");
    cmd.args(["status", "--porcelain", "-uall"])
        .current_dir(workspace_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = tokio::time::timeout(Duration::from_millis(2000), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut map = HashMap::new();
    for line in text.lines() {
        if let Some((code, rel)) = parse_porcelain_line(line) {
            map.insert(rel, code);
        }
    }
    Some(map)
}

async fn read_text_if_small(path: &Path) -> Option<String> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    if !meta.is_file() || meta.len() > MAX_TRACKED_FILE_BYTES {
        return None;
    }
    tokio::fs::read_to_string(path).await.ok()
}

async fn take_workspace_snapshot(workspace_dir: &Path) -> Option<WorkspaceSnapshot> {
    let statuses = git_status_entries(workspace_dir).await?;
    let mut contents = HashMap::new();

    for rel in statuses.keys().take(MAX_DIRTY_SNAPSHOT_FILES) {
        let full = workspace_dir.join(rel);
        if let Some(text) = read_text_if_small(&full).await {
            contents.insert(rel.clone(), text);
        }
    }

    Some(WorkspaceSnapshot { statuses, contents })
}

async fn git_show_head(workspace_dir: &Path, relative_path: &str) -> String {
    let mut cmd = Command::new("git");
    cmd.args(["show", &format!("HEAD:{relative_path}")])
        .current_dir(workspace_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_millis(1500), cmd.output()).await else {
        return String::new();
    };
    if !out.status.success() {
        return String::new();
    }
    String::from_utf8_lossy(&out.stdout).to_string()
}

async fn collect_modified_files(
    workspace_dir: &Path,
    before: Option<WorkspaceSnapshot>,
) -> (Vec<ModifiedFileInfo>, bool) {
    if before.is_none() {
        return (Vec::new(), false);
    }
    let Some(after_statuses) = git_status_entries(workspace_dir).await else {
        return (Vec::new(), false);
    };
    let before_snap = before.unwrap_or_default();
    let mut results = Vec::new();
    let mut truncated = false;
    let total_entries = after_statuses.len();

    for (idx, (clean_rel, code)) in after_statuses.into_iter().enumerate() {
        let full_path = workspace_dir.join(&clean_rel);
        let is_deleted = code == "D" || !full_path.exists();
        let current_content = if is_deleted {
            String::new()
        } else {
            let Some(text) = read_text_if_small(&full_path).await else {
                continue;
            };
            text
        };

        let was_dirty_before = before_snap.statuses.contains_key(&clean_rel);
        let original_content = if was_dirty_before {
            if let Some(prev) = before_snap.contents.get(&clean_rel) {
                if *prev == current_content {
                    // File was already dirty and unchanged by this CLI run.
                    continue;
                }
                prev.clone()
            } else {
                // Already dirty prior to run and too large / unreadable before; skip false diff.
                continue;
            }
        } else if code == "??" {
            String::new()
        } else {
            git_show_head(workspace_dir, &clean_rel).await
        };

        if original_content == current_content {
            continue;
        }

        let is_new = !was_dirty_before && code == "??";
        results.push(ModifiedFileInfo {
            relative_path: clean_rel,
            status: code,
            original_content,
            current_content,
            is_new,
            is_deleted,
        });
        if results.len() >= MAX_MODIFIED_RESULTS {
            // Only flag truncation if there are still untracked entries left
            // to inspect; otherwise the cap was hit exactly at the last entry.
            if idx + 1 < total_entries {
                truncated = true;
            }
            break;
        }
    }

    results.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    (results, truncated)
}

fn looks_like_stale_session_error(stderr: &str) -> bool {
    let s = stderr.to_lowercase();
    s.contains("no conversation found")
        || s.contains("session not found")
        || s.contains("session does not exist")
        || s.contains("could not find session")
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
    idx: usize,
    has_resume_id: bool,
    already_retried_no_resume: bool,
    saw_stdout: bool,
    exit_code: Option<i32>,
    stderr: &str,
) -> bool {
    provider == "claude"
        && idx == 0
        && has_resume_id
        && !already_retried_no_resume
        && !saw_stdout
        && exit_code.unwrap_or(1) != 0
        && looks_like_stale_session_error(stderr)
}

fn write_claude_mcp_config(
    servers: &[crate::mcp_client::McpServerSpec],
    session_id: &str,
) -> Option<PathBuf> {
    let mut map = serde_json::Map::new();
    for s in servers.iter().filter(|s| s.enabled) {
        let key: String = s
            .name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        if key.is_empty() {
            continue;
        }
        let mut entry = serde_json::json!({
            "command": s.command,
            "args": s.args,
        });
        if let Some(env) = &s.env {
            if !env.is_empty() {
                entry["env"] = serde_json::json!(env);
            }
        }
        map.insert(key, entry);
    }
    if map.is_empty() {
        return None;
    }
    let root = serde_json::json!({ "mcpServers": map });
    let safe_session: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let path = std::env::temp_dir().join(format!("nexus-agent-mcp-{safe_session}.json"));
    let bytes = serde_json::to_vec_pretty(&root).ok()?;
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&path)
            .ok()?;
        file.write_all(&bytes).ok()?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&path, bytes).ok()?;
    }
    Some(path)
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

    let workspace_dir = workspace_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let before_snapshot = match workspace_dir.as_deref() {
        Some(dir) => take_workspace_snapshot(dir).await,
        None => None,
    };

    // Windows `.cmd` / `.bat` shims go through cmd.exe, so deliver prompts via
    // stdin to avoid cmd.exe metacharacter parsing on user input.
    let is_cmd_wrapper = binary
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
        .unwrap_or(false);

    if is_cmd_wrapper
        && args_override
            .as_ref()
            .map(|a| a.iter().any(|s| s.contains("{{prompt}}")))
            .unwrap_or(false)
    {
        return Err(
            "Custom args containing {{prompt}} are blocked on Windows .cmd/.bat wrappers to prevent shell metacharacter injection. Omit {{prompt}} so the prompt is piped via stdin."
                .to_string(),
        );
    }

    let force_stdin = args_override.is_none()
        && (is_cmd_wrapper
            || prompt.len() > STDIN_PROMPT_THRESHOLD_BYTES
            || !matches!(provider.as_str(), "claude" | "copilot"));

    let effective_mode = permission_mode.as_deref().unwrap_or("auto_edit");

    let variants = build_cli_arg_variants_with_mode(
        &provider,
        &prompt,
        args_override.as_deref(),
        force_stdin,
        permission_mode.as_deref(),
    );

    // Claude Code natively consumes MCP servers via `--mcp-config <file>`.
    let mcp_config_file = if provider == "claude" {
        mcp_servers
            .as_deref()
            .and_then(|servers| write_claude_mcp_config(servers, &session_id))
    } else {
        None
    };

    let mut final_exit_code: Option<i32> = None;
    let mut was_cancelled = false;
    let mut timed_out = false;
    let run_timeout = Duration::from_millis(timeout_ms.unwrap_or(600_000).clamp(5_000, 3_600_000));
    let mut used_fallback = false;
    let mut retried_without_resume = false;
    let mut idx = 0;

    while idx < variants.len() {
        let invocation = &variants[idx];
        let mut full_args = invocation.args.clone();
        if let Some(cfg_path) = mcp_config_file.as_ref() {
            if !full_args.iter().any(|a| a == "--mcp-config") {
                full_args.push("--mcp-config".to_string());
                full_args.push(cfg_path.to_string_lossy().to_string());
            }
        }
        // Resume persistent CLI sessions on the primary variant only.
        let resume_sid = cli_resume_id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_valid_session_id(s));
        let using_resume =
            idx == 0 && !retried_without_resume && resume_sid.is_some() && provider != "cline";
        if using_resume {
            if let Some(sid) = resume_sid {
                match provider.as_str() {
                    "claude" => {
                        if !full_args.iter().any(|a| a == "--resume") {
                            full_args.push("--resume".to_string());
                            full_args.push(sid.to_string());
                        }
                    }
                    "antigravity" => {
                        if !full_args.iter().any(|a| a == "--conversation") {
                            full_args.push("--conversation".to_string());
                            full_args.push(sid.to_string());
                        }
                    }
                    "codex" => {
                        let had_stdin_marker = full_args.iter().any(|a| a == "-");
                        let after_exec: Vec<String> = full_args.into_iter().skip(1).collect();
                        let mut clean_rest: Vec<String> = Vec::new();
                        let mut it = after_exec.into_iter();
                        while let Some(a) = it.next() {
                            if a == "-s" || a == "-a" {
                                let _ = it.next();
                                continue;
                            }
                            if a == "-" {
                                continue;
                            }
                            clean_rest.push(a);
                        }
                        full_args = vec!["exec".to_string(), "resume".to_string(), sid.to_string()];
                        full_args.extend(clean_rest);
                        full_args.push("-c".to_string());
                        full_args.push(format!(
                            "sandbox_mode=\"{}\"",
                            codex_sandbox_for_mode(effective_mode)
                        ));
                        full_args.push("-c".to_string());
                        full_args.push(format!(
                            "approval_policy=\"{}\"",
                            codex_approval_for_mode(effective_mode)
                        ));
                        if had_stdin_marker {
                            full_args.push("-".to_string());
                        }
                    }
                    "opencode" => {
                        if !full_args.iter().any(|a| a == "-s" || a == "--session") {
                            full_args.push("-s".to_string());
                            full_args.push(sid.to_string());
                        }
                    }
                    "copilot" => {
                        if !full_args.iter().any(|a| a == "--resume") {
                            full_args.push("--resume".to_string());
                            full_args.push(sid.to_string());
                        }
                    }
                    "codebuddy" => {
                        if !full_args.iter().any(|a| a == "--resume") {
                            full_args.push("--resume".to_string());
                            full_args.push(sid.to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
        let mut cmd = configure_command(&binary, &full_args);
        if let Some(dir) = &workspace_dir {
            cmd.current_dir(dir);
        }
        if provider == "cline" {
            cmd.env("CLINE_TRUST_WORKSPACE", "1");
        } else if provider == "opencode" {
            let (config_content, permission) = opencode_permission_env(effective_mode);
            cmd.env("OPENCODE_CONFIG_CONTENT", config_content);
            cmd.env("OPENCODE_PERMISSION", permission);
        }
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }
        cmd.stdin(if invocation.stdin_prompt.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                remove_owned_canceller(&state.cancellers, &session_id, &cancel_tx).await;
                if let Some(cfg_path) = mcp_config_file.as_ref() {
                    let _ = std::fs::remove_file(cfg_path);
                }
                return Err(format!("Failed to launch {}: {err}", binary.display()));
            }
        };

        if let Some(prompt_text) = &invocation.stdin_prompt {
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
            if let Some(mut reader) = stdout.take() {
                let mut buf = [0u8; 4096];
                let mut pending = Vec::new();
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    saw_bytes = true;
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
            saw_bytes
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
                        if collected.len() < 4096 {
                            collected.push_str(&chunk);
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
                    if collected.len() < 4096 {
                        collected.push_str(&tail);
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

        let saw_stdout = tokio::time::timeout(Duration::from_secs(10), stdout_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or(false);
        let stderr_text = tokio::time::timeout(Duration::from_secs(10), stderr_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_default();
        final_exit_code = status.and_then(|s| s.code());

        if was_cancelled || timed_out {
            break;
        }

        if should_retry_without_resume(
            &provider,
            idx,
            using_resume,
            retried_without_resume,
            saw_stdout,
            final_exit_code,
            &stderr_text,
        ) {
            retried_without_resume = true;
            used_fallback = true;
            let _ = app.emit(
                "cli-stream",
                CliStreamPayload {
                    session_id: session_id.clone(),
                    provider: provider.clone(),
                    stream: "info".to_string(),
                    chunk: "Previous Claude session expired — starting a fresh session…\n"
                        .to_string(),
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
            let _ = app.emit(
                "cli-stream",
                CliStreamPayload {
                    session_id: session_id.clone(),
                    provider: provider.clone(),
                    stream: "info".to_string(),
                    chunk: "Retrying CLI with compatible fallback flags…\n".to_string(),
                    exit_code: None,
                    cancelled: false,
                },
            );
            continue;
        }

        break;
    }

    remove_owned_canceller(&state.cancellers, &session_id, &cancel_tx).await;
    if let Some(cfg_path) = mcp_config_file.as_ref() {
        let _ = std::fs::remove_file(cfg_path);
    }

    if workspace_dir.is_some() && before_snapshot.is_none() && !was_cancelled && !timed_out {
        let _ = app.emit(
            "cli-stream",
            CliStreamPayload {
                session_id: session_id.clone(),
                provider: provider.clone(),
                stream: "info".to_string(),
                chunk: "Pre-run Git baseline snapshot was unavailable (non-git workspace or git timeout). Skipping automatic diff attribution so pre-existing files are never misattributed.\n".to_string(),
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
                    "Showing the first {MAX_MODIFIED_RESULTS} modified files; additional changes are listed in the workspace tree.\n"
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
        let mut expected_primary = custom.clone();
        expected_primary.extend(codex_permission_args("auto_edit"));
        assert_eq!(variants[0].args, expected_primary);
        assert_eq!(variants[0].stdin_prompt.as_deref(), Some("fix bug"));
        // Fallback must be a full normal invocation with permission flags, not a bare prompt.
        assert!(variants.len() > 2);
        for fallback in variants.iter().skip(1) {
            assert!(fallback
                .args
                .windows(2)
                .any(|w| w == ["-s", "workspace-write"]));
            assert!(fallback.args.windows(2).any(|w| w == ["-a", "never"]));
        }

        let with_ph = vec!["exec".to_string(), "{{prompt}}".to_string()];
        let variants_ph = build_cli_arg_variants("codex", "fix bug", Some(&with_ph));
        let mut expected_ph = vec!["exec".to_string(), "fix bug".to_string()];
        expected_ph.extend(codex_permission_args("auto_edit"));
        assert_eq!(variants_ph[0].args, expected_ph);
        assert_eq!(variants_ph[0].stdin_prompt, None);
    }

    #[test]
    fn parse_porcelain_line_handles_mod_untracked_and_rename() {
        assert_eq!(
            parse_porcelain_line(" M src/app.ts"),
            Some(("M".to_string(), "src/app.ts".to_string()))
        );
        assert_eq!(
            parse_porcelain_line("?? \"new file.ts\""),
            Some(("??".to_string(), "new file.ts".to_string()))
        );
        assert_eq!(
            parse_porcelain_line("R  old.ts -> new.ts"),
            Some(("R".to_string(), "new.ts".to_string()))
        );
        assert_eq!(parse_porcelain_line("??"), None);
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
                "--json",
                "-s",
                "read-only",
                "-a",
                "never",
                "--skip-git-repo-check",
                "-"
            ]
        );
        assert_eq!(codex[0].stdin_prompt.as_deref(), Some("echo & calc"));
        for variant in &codex {
            assert!(variant.args.windows(2).any(|w| w == ["-s", "read-only"]));
            assert!(variant.args.windows(2).any(|w| w == ["-a", "never"]));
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
                                || a == "--plan"
                                || a == "--dangerously-skip-permissions"),
                        "missing permission flag for {provider}/{mode}: {:?}",
                        variant.args
                    );
                }
            }
        }
        assert!(opencode_permission_env("plan").0.contains("\"deny\""));
        assert!(
            opencode_permission_env("auto_edit")
                .0
                .contains("\"accept\"")
                || opencode_permission_env("auto_edit").0.contains("\"allow\"")
        );
        assert!(opencode_permission_env("full_auto").0.contains("\"allow\""));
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
        assert_eq!(codex_sandbox_for_mode("ask"), "workspace-write");
        assert_eq!(codex_sandbox_for_mode("auto_edit"), "workspace-write");
        assert_eq!(codex_sandbox_for_mode("full_auto"), "danger-full-access");
        let full = build_cli_arg_variants_with_mode("codex", "x", None, true, Some("full_auto"));
        assert!(full[0]
            .args
            .windows(2)
            .any(|w| w == ["-s", "danger-full-access"]));
        assert!(full[0].args.windows(2).any(|w| w == ["-a", "never"]));
        let ask = build_cli_arg_variants_with_mode("codex", "x", None, true, Some("ask"));
        assert!(ask[0]
            .args
            .windows(2)
            .any(|w| w == ["-s", "workspace-write"]));
        assert!(ask[0].args.windows(2).any(|w| w == ["-a", "on-request"]));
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
        assert_eq!(copilot[0].args[0], "-p");
        assert_eq!(copilot[0].args[1], "hello");
        assert!(copilot[0].args.contains(&"--output-format".to_string()));
        assert!(copilot[0].args.contains(&"--no-ask-user".to_string()));
        assert!(copilot[0].stdin_prompt.is_none());
        let copilot_full =
            build_cli_arg_variants_with_mode("copilot", "hello", None, true, Some("full_auto"));
        assert!(copilot_full[0]
            .args
            .contains(&"--allow-all-tools".to_string()));
        assert!(copilot_full[0].args.contains(&"--yes".to_string()));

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
        assert_eq!(
            cline[0].args,
            vec!["--json", "--plan", "--auto-approve", "false"]
        );
        assert_eq!(cline[0].stdin_prompt.as_deref(), Some("hello"));
        let cline_full =
            build_cli_arg_variants_with_mode("cline", "hello", None, true, Some("full_auto"));
        assert_eq!(cline_full[0].args, vec!["--json", "--auto-approve", "true"]);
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
    fn should_retry_without_resume_only_once_on_stale_claude_session() {
        assert!(should_retry_without_resume(
            "claude",
            0,
            true,
            false,
            false,
            Some(1),
            "Error: No conversation found with session ID abc",
        ));
        assert!(!should_retry_without_resume(
            "claude",
            0,
            true,
            true,
            false,
            Some(1),
            "Error: No conversation found",
        ));
        assert!(!should_retry_without_resume(
            "claude",
            1,
            true,
            false,
            false,
            Some(1),
            "Error: No conversation found",
        ));
        assert!(!should_retry_without_resume(
            "codex",
            0,
            true,
            false,
            false,
            Some(1),
            "Error: No conversation found",
        ));
    }
}
