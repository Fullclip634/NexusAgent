use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{watch, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModifiedFileInfo {
    pub relative_path: String,
    pub status: String,
    pub original_content: String,
    pub current_content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliRunResult {
    pub session_id: String,
    pub provider: String,
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub used_fallback: bool,
    pub modified_files: Vec<ModifiedFileInfo>,
}

struct ProviderSpec {
    id: &'static str,
    default_bin: &'static str,
    login_args: &'static [&'static str],
    auth_hint: &'static str,
}

fn provider_spec(provider: &str) -> Result<ProviderSpec, String> {
    match provider {
        "claude" => Ok(ProviderSpec {
            id: "claude",
            default_bin: "claude",
            login_args: &["login"],
            auth_hint: "Run `claude login` to sign in with your Claude subscription.",
        }),
        "codex" => Ok(ProviderSpec {
            id: "codex",
            default_bin: "codex",
            login_args: &["login"],
            auth_hint: "Run `codex login` to sign in with your ChatGPT / Codex subscription.",
        }),
        "antigravity" => Ok(ProviderSpec {
            id: "antigravity",
            default_bin: "antigravity",
            login_args: &["login"],
            auth_hint: "Run `antigravity login` (or configure custom CLI path in Settings).",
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

fn resolve_binary(binary_name: &str, custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
        // Also allow a bare command name entered in custom path settings
        if !custom.contains('/') && !custom.contains('\\') {
            for dir in common_search_dirs() {
                for candidate in candidate_filenames(custom) {
                    let full = dir.join(candidate);
                    if full.is_file() {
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
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

fn configure_command(binary: &Path, args: &[String]) -> Command {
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
    let resolved = resolve_binary(spec.default_bin, custom_path);
    let login_command = format!("{} {}", spec.default_bin, spec.login_args.join(" "));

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

/// Detects local installation status and version for `claude`, `codex`, and `antigravity`.
#[tauri::command]
pub async fn detect_cli_tools(
    custom_paths: Option<HashMap<String, String>>,
) -> Result<Vec<CliStatus>, String> {
    let map = custom_paths.unwrap_or_default();
    let (claude, codex, antigravity) = tokio::join!(
        detect_one("claude", map.get("claude").map(String::as_str)),
        detect_one("codex", map.get("codex").map(String::as_str)),
        detect_one("antigravity", map.get("antigravity").map(String::as_str)),
    );
    Ok(vec![claude, codex, antigravity])
}

/// Launches the provider CLI login flow in an external terminal window so the
/// user can complete interactive subscription / OAuth sign-in.
#[tauri::command]
pub async fn launch_cli_login(
    provider: String,
    custom_path: Option<String>,
) -> Result<String, String> {
    let spec = provider_spec(&provider)?;
    let bin = resolve_binary(spec.default_bin, custom_path.as_deref())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| spec.default_bin.to_string());
    let full_cmd = format!("{} {}", quote_shell_if_needed(&bin), spec.login_args.join(" "));

    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("cmd");
        cmd.args([
            "/C",
            "start",
            "",
            "cmd",
            "/K",
            &format!("\"{bin}\" {}", spec.login_args.join(" ")),
        ]);
        cmd.spawn()
            .map_err(|e| format!("Failed to open terminal. Run manually: {full_cmd} ({e})"))?;
        return Ok(format!("Opened terminal for `{full_cmd}`"));
    }

    #[cfg(target_os = "macos")]
    {
        let escaped = full_cmd.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("tell application \"Terminal\" to do script \"{escaped}\"");
        std::process::Command::new("osascript")
            .args(["-e", &script])
            .spawn()
            .map_err(|e| format!("Failed to open Terminal.app. Run manually: {full_cmd} ({e})"))?;
        return Ok(format!("Opened Terminal for `{full_cmd}`"));
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let sh_cmd = format!("{full_cmd}; echo; read -r -p 'Press Enter to close...'");
        let xfce_cmd = format!("sh -c \"{sh_cmd}\"");
        let candidates: Vec<(&str, Vec<&str>)> = vec![
            ("x-terminal-emulator", vec!["-e", "sh", "-c", &sh_cmd]),
            ("gnome-terminal", vec!["--", "sh", "-c", &sh_cmd]),
            ("konsole", vec!["-e", "sh", "-c", &sh_cmd]),
            ("xfce4-terminal", vec!["-e", &xfce_cmd]),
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

fn quote_shell_if_needed(value: &str) -> String {
    if value.contains(' ') {
        format!("\"{value}\"")
    } else {
        value.to_string()
    }
}

fn build_cli_arg_variants(
    provider: &str,
    prompt: &str,
    args_override: Option<&[String]>,
) -> Vec<Vec<String>> {
    if let Some(custom_args) = args_override.filter(|a| !a.is_empty()) {
        let substituted: Vec<String> = custom_args
            .iter()
            .map(|a| a.replace("{{prompt}}", prompt))
            .collect();
        return vec![substituted, vec![prompt.to_string()]];
    }

    match provider {
        "claude" => vec![
            vec![
                "-p".to_string(),
                prompt.to_string(),
                "--output-format".to_string(),
                "stream-json".to_string(),
            ],
            vec!["-p".to_string(), prompt.to_string()],
        ],
        "codex" => vec![
            vec!["exec".to_string(), prompt.to_string()],
            vec!["--quiet".to_string(), prompt.to_string()],
        ],
        _ => vec![
            vec!["-p".to_string(), prompt.to_string()],
            vec![prompt.to_string()],
        ],
    }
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
}

async fn git_status_snapshot(workspace_dir: &Path) -> Option<HashSet<String>> {
    let mut cmd = Command::new("git");
    cmd.args(["status", "--porcelain"])
        .current_dir(workspace_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = tokio::time::timeout(Duration::from_millis(1500), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    Some(
        text.lines()
            .map(str::trim_end)
            .filter(|l| !l.is_empty())
            .map(ToString::to_string)
            .collect(),
    )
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
    before: Option<HashSet<String>>,
) -> Vec<ModifiedFileInfo> {
    let Some(after) = git_status_snapshot(workspace_dir).await else {
        return Vec::new();
    };
    let before_set = before.unwrap_or_default();
    let mut results = Vec::new();

    for line in after {
        if before_set.contains(&line) || line.len() < 4 {
            continue;
        }
        let code = line[..2].trim().to_string();
        let raw_path = line[3..].trim();
        let relative = if let Some((_, rhs)) = raw_path.split_once(" -> ") {
            rhs.trim()
        } else {
            raw_path
        };
        let clean_rel = relative.trim_matches('"').replace('\\', "/");
        let full_path = workspace_dir.join(&clean_rel);
        if !full_path.is_file() {
            continue;
        }
        let Ok(meta) = tokio::fs::metadata(&full_path).await else {
            continue;
        };
        if meta.len() > 250_000 {
            continue;
        }
        let Ok(current_content) = tokio::fs::read_to_string(&full_path).await else {
            continue;
        };
        let original_content = if code == "??" {
            String::new()
        } else {
            git_show_head(workspace_dir, &clean_rel).await
        };
        results.push(ModifiedFileInfo {
            relative_path: clean_rel,
            status: code,
            original_content,
            current_content,
        });
        if results.len() >= 12 {
            break;
        }
    }

    results
}

/// Runs a local subscription CLI (`claude`, `codex`, `antigravity`) inside the
/// selected workspace directory and streams stdout/stderr chunks to the frontend
/// via `"cli-stream"` Tauri events.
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
) -> Result<CliRunResult, String> {
    let spec = provider_spec(&provider)?;
    let binary = resolve_binary(spec.default_bin, custom_binary.as_deref()).ok_or_else(|| {
        format!(
            "`{}` was not found on your PATH. Install it or set a custom binary path in Settings.",
            spec.default_bin
        )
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
        .insert(session_id.clone(), cancel_tx);

    let workspace_dir = workspace_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let before_snapshot = match workspace_dir.as_deref() {
        Some(dir) => git_status_snapshot(dir).await,
        None => None,
    };

    let variants = build_cli_arg_variants(&provider, &prompt, args_override.as_deref());
    let mut final_exit_code: Option<i32> = None;
    let mut was_cancelled = false;
    let mut used_fallback = false;

    for (idx, args) in variants.iter().enumerate() {
        let mut cmd = configure_command(&binary, args);
        if let Some(dir) = &workspace_dir {
            cmd.current_dir(dir);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                state.cancellers.lock().await.remove(&session_id);
                return Err(format!("Failed to launch {}: {err}", binary.display()));
            }
        };

        let mut stdout = child.stdout.take();
        let mut stderr = child.stderr.take();

        let stdout_app = app.clone();
        let stdout_sid = session_id.clone();
        let stdout_prov = provider.clone();
        let stdout_task = tokio::spawn(async move {
            let mut saw_bytes = false;
            if let Some(mut reader) = stdout.take() {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    saw_bytes = true;
                    let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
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
            saw_bytes
        });

        let stderr_app = app.clone();
        let stderr_sid = session_id.clone();
        let stderr_prov = provider.clone();
        let stderr_task = tokio::spawn(async move {
            let mut collected = String::new();
            if let Some(mut reader) = stderr.take() {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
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
            collected
        });

        let status = tokio::select! {
            res = child.wait() => res.ok(),
            _ = cancel_rx.changed() => {
                was_cancelled = true;
                let _ = child.kill().await;
                let _ = child.wait().await;
                None
            }
        };

        let saw_stdout = stdout_task.await.unwrap_or(false);
        let stderr_text = stderr_task.await.unwrap_or_default();
        final_exit_code = status.and_then(|s| s.code());

        if was_cancelled {
            break;
        }

        let can_retry = idx + 1 < variants.len()
            && !saw_stdout
            && final_exit_code.unwrap_or(1) != 0
            && looks_like_flag_error(&stderr_text);

        if can_retry {
            used_fallback = true;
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

    state.cancellers.lock().await.remove(&session_id);

    let modified_files = match workspace_dir.as_deref() {
        Some(dir) if !was_cancelled => collect_modified_files(dir, before_snapshot).await,
        _ => Vec::new(),
    };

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
        used_fallback,
        modified_files,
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
