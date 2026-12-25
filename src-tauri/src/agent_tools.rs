use crate::cli_runner::kill_process_tree;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{watch, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MAX_SEARCH_FILE_BYTES: u64 = 512_000;
const MAX_SEARCH_MATCHES: usize = 200;
const OUTPUT_HEAD_KEEP_BYTES: usize = 8_000;
const OUTPUT_TAIL_KEEP_BYTES: usize = 24_000;

const TOOL_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
    ".turbo",
    ".cache",
    "coverage",
];

pub type ShellCancellers = Arc<Mutex<HashMap<String, watch::Sender<bool>>>>;

#[derive(Clone, Default)]
pub struct ShellRunnerState {
    pub(crate) cancellers: ShellCancellers,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub relative_path: String,
    pub line_number: usize,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandRunResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub duration_ms: u64,
}

pub(crate) fn search_content_lines(
    relative_path: &str,
    content: &str,
    needle_lower: &str,
    out: &mut Vec<SearchMatch>,
    max: usize,
) {
    if out.len() >= max || content.contains('\0') {
        return;
    }
    for (idx, line) in content.lines().enumerate() {
        if line.to_lowercase().contains(needle_lower) {
            let trimmed: String = line.trim().chars().take(300).collect();
            out.push(SearchMatch {
                relative_path: relative_path.to_string(),
                line_number: idx + 1,
                line_text: trimmed,
            });
            if out.len() >= max {
                return;
            }
        }
    }
}

fn walk_search(
    root: &Path,
    dir: &Path,
    needle_lower: &str,
    out: &mut Vec<SearchMatch>,
    max: usize,
) {
    if out.len() >= max {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|x| x.path())).collect();
    paths.sort();
    for path in paths {
        if out.len() >= max {
            break;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if meta.is_dir() {
            if TOOL_IGNORED_DIRS.contains(&name.as_str())
                || name.starts_with('.') && name != ".github"
            {
                continue;
            }
            walk_search(root, &path, needle_lower, out, max);
        } else if meta.is_file() && meta.len() <= MAX_SEARCH_FILE_BYTES {
            if let Ok(content) = std::fs::read_to_string(&path) {
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                search_content_lines(&rel, &content, needle_lower, out, max);
            }
        }
    }
}

#[tauri::command]
pub fn agent_search_files(
    root: String,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<SearchMatch>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("Workspace directory does not exist: {root}"));
    }
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Err("Search query cannot be empty.".to_string());
    }
    let max = max_results.unwrap_or(60).min(MAX_SEARCH_MATCHES);
    let mut results = Vec::new();
    walk_search(&root_path, &root_path, &needle, &mut results, max);
    Ok(results)
}

fn keep_tail_ring(buf: &mut Vec<u8>, max_keep: usize) {
    if buf.len() > max_keep * 2 {
        let drop_n = buf.len() - max_keep;
        buf.drain(..drop_n);
    }
}

async fn read_stream_capped<R>(mut reader: R) -> (String, bool)
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut head: Vec<u8> = Vec::new();
    let mut tail: Vec<u8> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let chunk = &buf[..n];
                total_bytes += n;
                if head.len() < OUTPUT_HEAD_KEEP_BYTES {
                    let take = (OUTPUT_HEAD_KEEP_BYTES - head.len()).min(n);
                    head.extend_from_slice(&chunk[..take]);
                    if take < n {
                        tail.extend_from_slice(&chunk[take..]);
                    }
                } else {
                    tail.extend_from_slice(chunk);
                }
                keep_tail_ring(&mut tail, OUTPUT_TAIL_KEEP_BYTES);
            }
        }
    }

    if tail.len() > OUTPUT_TAIL_KEEP_BYTES {
        let drop_n = tail.len() - OUTPUT_TAIL_KEEP_BYTES;
        tail.drain(..drop_n);
    }

    if total_bytes <= OUTPUT_HEAD_KEEP_BYTES + tail.len() {
        let mut all = head;
        all.extend_from_slice(&tail);
        return (String::from_utf8_lossy(&all).into_owned(), false);
    }

    let skipped = total_bytes.saturating_sub(head.len() + tail.len());
    let head_s = String::from_utf8_lossy(&head);
    let tail_s = String::from_utf8_lossy(&tail);
    (
        format!("{head_s}\n...[truncated {skipped} bytes in middle]...\n{tail_s}"),
        true,
    )
}

pub(crate) async fn cancel_shell_run(cancellers: &ShellCancellers, run_id: &str) -> bool {
    let tx = {
        let mut map = cancellers.lock().await;
        map.remove(run_id)
    };
    if let Some(tx) = tx {
        let _ = tx.send(true);
        return true;
    }
    false
}

async fn remove_canceller_if_owner(
    cancellers: &ShellCancellers,
    run_id: &str,
    owner_tx: &watch::Sender<bool>,
) {
    let mut map = cancellers.lock().await;
    let is_owner = map
        .get(run_id)
        .map(|cur| cur.same_channel(owner_tx))
        .unwrap_or(false);
    if is_owner {
        map.remove(run_id);
    }
}

pub(crate) async fn run_shell_inner(
    command: String,
    workspace_path: String,
    timeout: Duration,
    run_id: Option<String>,
    cancellers: ShellCancellers,
) -> Result<CommandRunResult, String> {
    if command.trim().is_empty() {
        return Err("Command cannot be empty.".to_string());
    }
    let cwd = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    if !cwd.is_dir() {
        return Err("Workspace path is not a directory.".to_string());
    }

    // Keep the fallback sender alive for the entire run; if a watch sender is
    // dropped, `changed()` resolves immediately with Err and would false-cancel.
    let (fallback_cancel_tx, mut cancel_rx) = watch::channel(false);
    let cancel_tx_keep_guard = fallback_cancel_tx.clone();
    let mut cancel_tx_keep: Option<watch::Sender<bool>> = None;
    let mut owned_run_id: Option<String> = None;

    if let Some(ref rid) = run_id {
        if !rid.trim().is_empty() {
            let (tx, rx) = watch::channel(false);
            {
                let mut map = cancellers.lock().await;
                if let Some(prev) = map.insert(rid.clone(), tx.clone()) {
                    let _ = prev.send(true);
                }
            }
            cancel_rx = rx;
            cancel_tx_keep = Some(tx);
            owned_run_id = Some(rid.clone());
        }
    }

    let mut cmd = {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut std_cmd = std::process::Command::new("cmd");
            std_cmd.arg("/d").arg("/s");
            std_cmd.raw_arg(format!("/c \"{}\"", command));
            std_cmd.creation_flags(CREATE_NO_WINDOW);
            Command::from(std_cmd)
        }
        #[cfg(not(windows))]
        {
            let mut c = Command::new("sh");
            c.args(["-c", command.as_str()]);
            c
        }
    };

    #[cfg(unix)]
    cmd.process_group(0);

    cmd.current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let spawn_res = cmd.spawn();
    let mut child = match spawn_res {
        Ok(c) => c,
        Err(e) => {
            if let (Some(rid), Some(tx)) = (owned_run_id.as_deref(), cancel_tx_keep.as_ref()) {
                remove_canceller_if_owner(&cancellers, rid, tx).await;
            }
            return Err(format!("Failed to spawn shell command: {e}"));
        }
    };

    let started = Instant::now();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_task = tokio::spawn(async move {
        match stdout {
            Some(s) => read_stream_capped(s).await,
            None => (String::new(), false),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr {
            Some(s) => read_stream_capped(s).await,
            None => (String::new(), false),
        }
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

    let mut timed_out = false;
    let mut cancelled = false;
    let status = tokio::select! {
        res = child.wait() => res.ok(),
        _ = &mut cancel_wait => {
            cancelled = true;
            kill_process_tree(&mut child).await;
            None
        }
        _ = tokio::time::sleep(timeout) => {
            timed_out = true;
            kill_process_tree(&mut child).await;
            None
        }
    };
    // Keep cancel_tx alive until after select loop so watch channel never closes early.
    let _ = (&cancel_tx_keep, &cancel_tx_keep_guard);

    let exit_code = status.and_then(|s| s.code());
    let (stdout_text, stdout_truncated) =
        tokio::time::timeout(Duration::from_secs(10), stdout_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_else(|| {
                (
                    "(stdout reader timed out after process exit)".to_string(),
                    false,
                )
            });
    let (stderr_text, stderr_truncated) =
        tokio::time::timeout(Duration::from_secs(10), stderr_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_else(|| {
                (
                    "(stderr reader timed out after process exit)".to_string(),
                    false,
                )
            });

    if let (Some(rid), Some(tx)) = (owned_run_id.as_deref(), cancel_tx_keep.as_ref()) {
        remove_canceller_if_owner(&cancellers, rid, tx).await;
    }

    Ok(CommandRunResult {
        exit_code,
        stdout: stdout_text,
        stderr: stderr_text,
        timed_out,
        cancelled,
        stdout_truncated,
        stderr_truncated,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn agent_run_command(
    command: String,
    workspace_path: String,
    timeout_ms: Option<u64>,
    run_id: Option<String>,
    state: State<'_, ShellRunnerState>,
) -> Result<CommandRunResult, String> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(120_000).clamp(1_000, 600_000));
    run_shell_inner(
        command,
        workspace_path,
        timeout,
        run_id,
        state.cancellers.clone(),
    )
    .await
}

#[tauri::command]
pub async fn cancel_agent_shell(
    run_id: String,
    state: State<'_, ShellRunnerState>,
) -> Result<bool, String> {
    Ok(cancel_shell_run(&state.cancellers, &run_id).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[test]
    fn search_content_finds_case_insensitive_matches_and_skips_binary() {
        let mut out = Vec::new();
        search_content_lines(
            "src/a.ts",
            "export const Foo = 1;\nconst bar = 2;\n",
            "foo",
            &mut out,
            10,
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].line_number, 1);

        let mut binary_out = Vec::new();
        search_content_lines("bin.dat", "foo\0foo", "foo", &mut binary_out, 10);
        assert!(binary_out.is_empty());
    }

    #[tokio::test]
    async fn read_stream_capped_keeps_both_head_and_tail_markers() {
        let (mut writer, reader) = tokio::io::duplex(80_000);
        let mut payload = vec![b'a'; OUTPUT_HEAD_KEEP_BYTES + 5_000];
        payload.extend(vec![b'b'; OUTPUT_TAIL_KEEP_BYTES + 1_000]);
        writer.write_all(&payload).await.unwrap();
        drop(writer);

        let (text, truncated) = read_stream_capped(reader).await;
        assert!(truncated);
        assert!(text.contains("truncated"));
        assert!(text.contains(&"a".repeat(500)));
        assert!(text.ends_with(&"b".repeat(500)));
    }

    #[tokio::test]
    async fn read_stream_capped_leaves_small_output_untouched() {
        let (mut writer, reader) = tokio::io::duplex(1_024);
        writer.write_all(b"short output\n").await.unwrap();
        drop(writer);
        let (text, truncated) = read_stream_capped(reader).await;
        assert!(!truncated);
        assert_eq!(text, "short output\n");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_shell_preserves_quoted_arguments_and_supports_cancel() {
        use std::process::Command as StdCommand;
        let dir = std::env::temp_dir().join(format!(
            "nexus_shell_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for args in [
            vec!["init"],
            vec!["config", "user.email", "t@t.com"],
            vec!["config", "user.name", "T"],
            vec!["commit", "--allow-empty", "-m", "initial quoted subject"],
        ] {
            let st = StdCommand::new("git")
                .args(&args)
                .current_dir(&dir)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(st.success(), "git {:?} failed", args);
        }

        let map: ShellCancellers = Arc::new(Mutex::new(HashMap::new()));
        let log_res = run_shell_inner(
            "git log -1 --pretty=format:\"%h %s\"".to_string(),
            dir.to_string_lossy().to_string(),
            Duration::from_secs(15),
            None,
            map.clone(),
        )
        .await
        .unwrap();
        assert_eq!(log_res.exit_code, Some(0), "stderr: {}", log_res.stderr);
        assert!(
            log_res.stdout.trim().ends_with("initial quoted subject"),
            "stdout was: {:?}",
            log_res.stdout
        );

        let echo_res = run_shell_inner(
            "echo \"hello world\"".to_string(),
            dir.to_string_lossy().to_string(),
            Duration::from_secs(10),
            None,
            map.clone(),
        )
        .await
        .unwrap();
        assert_eq!(echo_res.stdout.trim(), "\"hello world\"");

        let dir_for_task = dir.to_string_lossy().to_string();
        let map_for_task = map.clone();
        let handle = tokio::spawn(async move {
            run_shell_inner(
                "ping -n 20 127.0.0.1 > NUL".to_string(),
                dir_for_task,
                Duration::from_secs(30),
                Some("cancel-unit-1".to_string()),
                map_for_task,
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(1_000)).await;
        assert!(cancel_shell_run(&map, "cancel-unit-1").await);
        let cancelled_out = tokio::time::timeout(Duration::from_secs(10), handle)
            .await
            .expect("cancelled command should finish quickly")
            .unwrap()
            .unwrap();
        assert!(cancelled_out.cancelled);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
