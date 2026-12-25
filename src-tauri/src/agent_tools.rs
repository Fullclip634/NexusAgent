use crate::cli_runner::kill_process_tree;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MAX_SEARCH_FILE_BYTES: u64 = 512_000;
const MAX_SEARCH_MATCHES: usize = 200;
const MAX_COMMAND_OUTPUT_CHARS: usize = 20_000;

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

fn walk_search(root: &Path, dir: &Path, needle_lower: &str, out: &mut Vec<SearchMatch>, max: usize) {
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
            if TOOL_IGNORED_DIRS.contains(&name.as_str()) || name.starts_with('.') && name != ".github" {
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

async fn read_stream_capped<R>(mut reader: R) -> String
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut out: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.len() < MAX_COMMAND_OUTPUT_CHARS {
                    let remaining = MAX_COMMAND_OUTPUT_CHARS - out.len();
                    out.extend_from_slice(&buf[..n.min(remaining)]);
                }
                // Keep draining beyond the cap so the child never blocks on a full pipe.
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
pub async fn agent_run_command(
    command: String,
    workspace_path: String,
    timeout_ms: Option<u64>,
) -> Result<CommandRunResult, String> {
    if command.trim().is_empty() {
        return Err("Command cannot be empty.".to_string());
    }
    let cwd = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    if !cwd.is_dir() {
        return Err("Workspace path is not a directory.".to_string());
    }
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(120_000).clamp(1_000, 600_000));
    let started = Instant::now();

    let mut cmd = {
        #[cfg(windows)]
        {
            let mut c = Command::new("cmd");
            c.args(["/C", command.as_str()]);
            c.creation_flags(CREATE_NO_WINDOW);
            c
        }
        #[cfg(not(windows))]
        {
            let mut c = Command::new("sh");
            c.args(["-c", command.as_str()]);
            c.process_group(0);
            c
        }
    };

    cmd.current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn shell command: {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture stdout pipe.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture stderr pipe.".to_string())?;
    let stdout_task = tokio::spawn(read_stream_capped(stdout));
    let stderr_task = tokio::spawn(read_stream_capped(stderr));

    let mut timed_out = false;
    let status = tokio::select! {
        res = child.wait() => res.ok(),
        _ = tokio::time::sleep(timeout) => {
            timed_out = true;
            kill_process_tree(&mut child).await;
            None
        }
    };

    let exit_code = status.and_then(|s| s.code());
    let stdout_text = stdout_task.await.unwrap_or_default();
    let stderr_text = stderr_task.await.unwrap_or_default();

    Ok(CommandRunResult {
        exit_code,
        stdout: stdout_text,
        stderr: stderr_text,
        timed_out,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_content_finds_case_insensitive_matches_and_skips_binary() {
        let mut out = Vec::new();
        search_content_lines("src/a.ts", "export const Foo = 1;\nconst bar = 2;\n", "foo", &mut out, 10);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].line_number, 1);

        let mut binary_out = Vec::new();
        search_content_lines("bin.dat", "foo\0foo", "foo", &mut binary_out, 10);
        assert!(binary_out.is_empty());
    }
}
