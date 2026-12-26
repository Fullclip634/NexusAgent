use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

pub const TERMINAL_OUTPUT_EVENT: &str = "terminal-output";
pub const TERMINAL_EXIT_EVENT: &str = "terminal-exit";

static TERMINAL_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Live interactive terminal sessions, keyed by a per-session id. Each session
/// owns a PTY master, the input writer, and a handle that can kill the shell.
#[derive(Clone, Default)]
pub struct TerminalState {
    sessions: Arc<Mutex<HashMap<String, TerminalSession>>>,
}

struct TerminalSession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

impl TerminalState {
    fn insert(&self, id: String, session: TerminalSession) {
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(id, session);
        }
    }

    fn remove(&self, id: &str) -> Option<TerminalSession> {
        self.sessions.lock().ok().and_then(|mut map| map.remove(id))
    }

    /// Kills every live shell. Called when the app exits so no child process
    /// outlives the window.
    pub fn shutdown_all(&self) {
        let sessions: Vec<TerminalSession> = match self.sessions.lock() {
            Ok(mut map) => map.drain().map(|(_, session)| session).collect(),
            Err(_) => return,
        };
        for mut session in sessions {
            let _ = session.killer.kill();
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub shell: String,
    pub cwd: String,
}

#[derive(Debug, Clone, Serialize)]
struct TerminalOutputPayload {
    id: String,
    data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExitPayload {
    id: String,
    code: Option<i32>,
    error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ShellSpec {
    pub program: String,
    pub args: Vec<String>,
}

impl ShellSpec {
    fn display_name(&self) -> String {
        shell_display_name(&self.program)
    }
}

/// Friendly label shown in the terminal tab bar.
fn shell_display_name(program: &str) -> String {
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let lower = base.to_lowercase();
    match lower.as_str() {
        "powershell.exe" | "powershell" | "pwsh.exe" | "pwsh" => "PowerShell".to_string(),
        "cmd.exe" | "cmd" => "Command Prompt".to_string(),
        _ => base.trim_end_matches(".exe").to_string(),
    }
}

/// Picks the shell to launch. Windows uses PowerShell; macOS/Linux use the
/// login shell from `$SHELL`, falling back to `/bin/bash` when it is unset or
/// points at something that is not a file.
fn shell_spec_from_env(shell_env: Option<String>) -> ShellSpec {
    if cfg!(windows) {
        ShellSpec {
            program: "powershell.exe".to_string(),
            args: Vec::new(),
        }
    } else {
        let program = shell_env
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty() && std::path::Path::new(value).is_file())
            .unwrap_or_else(|| "/bin/bash".to_string());
        ShellSpec {
            program,
            args: Vec::new(),
        }
    }
}

fn shell_spec() -> ShellSpec {
    shell_spec_from_env(std::env::var("SHELL").ok())
}

fn validate_terminal_cwd(cwd: &str) -> Result<PathBuf, String> {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return Err("Open a project folder before starting a terminal.".to_string());
    }
    let path = std::fs::canonicalize(trimmed)
        .map_err(|e| format!("Terminal folder is not available: {e}"))?;
    if !path.is_dir() {
        return Err("Terminal folder is not a directory.".to_string());
    }
    Ok(path)
}

fn clamp_pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(2, 200),
        cols: cols.clamp(2, 500),
        pixel_width: 0,
        pixel_height: 0,
    }
}

#[tauri::command]
pub fn terminal_spawn(
    app: AppHandle,
    state: State<'_, TerminalState>,
    cwd: String,
    cols: u16,
    rows: u16,
) -> Result<TerminalInfo, String> {
    let cwd_path = validate_terminal_cwd(&cwd)?;
    let shell = shell_spec();
    let size = clamp_pty_size(cols, rows);

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(size)
        .map_err(|e| format!("Unable to open a terminal session: {e}"))?;

    let mut cmd = CommandBuilder::new(&shell.program);
    for arg in &shell.args {
        cmd.arg(arg);
    }
    cmd.cwd(&cwd_path);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "NexusAgent");

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Unable to start {}: {e}", shell.display_name()))?;
    // The slave handle must be dropped after spawning so the PTY reports EOF
    // once the shell exits.
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Unable to read from the terminal: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Unable to write to the terminal: {e}"))?;
    let mut killer = child.clone_killer();

    let id = format!("term-{}", TERMINAL_COUNTER.fetch_add(1, Ordering::Relaxed));

    let reader_id = id.clone();
    let reader_app = app.clone();
    let reader_thread = std::thread::Builder::new()
        .name(format!("nexus-terminal-read-{reader_id}"))
        .spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let data = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                        let _ = reader_app.emit(
                            TERMINAL_OUTPUT_EVENT,
                            TerminalOutputPayload {
                                id: reader_id.clone(),
                                data,
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
        });
    if let Err(e) = reader_thread {
        let _ = killer.kill();
        return Err(format!("Unable to start the terminal reader: {e}"));
    }

    let wait_id = id.clone();
    let wait_app = app.clone();
    let wait_thread = std::thread::Builder::new()
        .name(format!("nexus-terminal-wait-{wait_id}"))
        .spawn(move || {
            let mut child = child;
            let payload = match child.wait() {
                Ok(status) => TerminalExitPayload {
                    id: wait_id,
                    code: Some(status.exit_code() as i32),
                    error: None,
                },
                Err(e) => TerminalExitPayload {
                    id: wait_id,
                    code: None,
                    error: Some(format!("Terminal process ended: {e}")),
                },
            };
            let _ = wait_app.emit(TERMINAL_EXIT_EVENT, payload);
        });
    if let Err(e) = wait_thread {
        let _ = killer.kill();
        return Err(format!("Unable to watch the terminal process: {e}"));
    }

    state.insert(
        id.clone(),
        TerminalSession {
            master: pair.master,
            writer,
            killer,
        },
    );

    Ok(TerminalInfo {
        id,
        shell: shell.display_name(),
        cwd: cwd_path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn terminal_write(
    state: State<'_, TerminalState>,
    id: String,
    data: String,
) -> Result<(), String> {
    let mut map = state
        .sessions
        .lock()
        .map_err(|_| "Terminal state is unavailable.".to_string())?;
    let session = map
        .get_mut(&id)
        .ok_or_else(|| "Terminal session is no longer running.".to_string())?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Unable to write to the terminal: {e}"))?;
    session
        .writer
        .flush()
        .map_err(|e| format!("Unable to flush terminal input: {e}"))
}

#[tauri::command]
pub fn terminal_resize(
    state: State<'_, TerminalState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let size = clamp_pty_size(cols, rows);
    let map = state
        .sessions
        .lock()
        .map_err(|_| "Terminal state is unavailable.".to_string())?;
    let session = map
        .get(&id)
        .ok_or_else(|| "Terminal session is no longer running.".to_string())?;
    session
        .master
        .resize(size)
        .map_err(|e| format!("Unable to resize the terminal: {e}"))
}

#[tauri::command]
pub fn terminal_kill(state: State<'_, TerminalState>, id: String) -> Result<(), String> {
    if let Some(mut session) = state.remove(&id) {
        let _ = session.killer.kill();
        // Dropping the session closes the PTY master and input writer.
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_labels_are_human_readable() {
        assert_eq!(shell_display_name("powershell.exe"), "PowerShell");
        assert_eq!(
            shell_display_name("C:\\Windows\\System32\\cmd.exe"),
            "Command Prompt"
        );
        assert_eq!(shell_display_name("/bin/zsh"), "zsh");
        assert_eq!(shell_display_name("/usr/bin/bash"), "bash");
        assert_eq!(shell_display_name("pwsh"), "PowerShell");
    }

    #[test]
    fn cwd_must_exist_and_be_a_directory() {
        let unique = format!(
            "nexus-terminal-test-{}-{}",
            std::process::id(),
            TERMINAL_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let file = dir.join("not-a-dir.txt");
        std::fs::write(&file, "x").expect("write temp file");

        assert!(validate_terminal_cwd("").is_err());
        assert!(validate_terminal_cwd("   ").is_err());
        assert!(validate_terminal_cwd(&file.to_string_lossy()).is_err());
        assert!(validate_terminal_cwd(&dir.join("missing").to_string_lossy()).is_err());
        let resolved = validate_terminal_cwd(&dir.to_string_lossy()).expect("directory is valid");
        assert!(resolved.is_dir());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pty_size_is_clamped_to_sane_bounds() {
        let tiny = clamp_pty_size(0, 0);
        assert_eq!((tiny.cols, tiny.rows), (2, 2));
        let huge = clamp_pty_size(10_000, 10_000);
        assert_eq!((huge.cols, huge.rows), (500, 200));
        let normal = clamp_pty_size(120, 40);
        assert_eq!((normal.cols, normal.rows), (120, 40));
    }

    #[cfg(unix)]
    #[test]
    fn shell_spec_uses_a_valid_shell_or_falls_back() {
        assert_eq!(
            shell_spec_from_env(Some("/definitely/not/a/shell".to_string())).program,
            "/bin/bash"
        );
        assert_eq!(
            shell_spec_from_env(Some("  ".to_string())).program,
            "/bin/bash"
        );
        if std::path::Path::new("/bin/sh").is_file() {
            assert_eq!(
                shell_spec_from_env(Some("/bin/sh".to_string())).program,
                "/bin/sh"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn pty_session_streams_output_and_exit_status() {
        use std::sync::mpsc;
        use std::time::Duration;

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(clamp_pty_size(80, 24))
            .expect("open pty");
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.arg("-c");
        cmd.arg("printf nexus-pty-ok");
        let mut child = pair.slave.spawn_command(cmd).expect("spawn shell");
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().expect("clone reader");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = [0u8; 1024];
            let mut collected = Vec::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => collected.extend_from_slice(&buf[..n]),
                    Err(_) => break,
                }
            }
            let _ = tx.send(collected);
        });

        let status = child.wait().expect("wait for shell");
        assert_eq!(status.exit_code(), 0);
        let output = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("reader output");
        let text = String::from_utf8_lossy(&output);
        assert!(
            text.contains("nexus-pty-ok"),
            "unexpected pty output: {text:?}"
        );
    }
}
