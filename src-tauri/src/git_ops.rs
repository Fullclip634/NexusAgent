//! Read/write Git operations for the workspace Git panel.
//!
//! Every command runs `git` directly (never through a shell) inside the
//! workspace directory with terminal prompts disabled, and every path argument
//! is validated as a workspace-relative path so the UI cannot reach `.git`
//! metadata or files outside the folder.

use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const GIT_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub path: String,
    /// Single-letter state used for the badge: M, A, D, R, C, U, ?.
    pub status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFileStatus>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffContent {
    pub original: String,
    pub modified: String,
    pub is_binary: bool,
    pub original_exists: bool,
    pub modified_exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    pub name: String,
    pub current: bool,
}

struct GitOutput {
    success: bool,
    stdout: Vec<u8>,
    stderr: String,
}

async fn run_git(workspace: &Path, args: &[&str]) -> Result<GitOutput, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(workspace).args(args);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("LC_ALL", "C");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd
        .spawn()
        .map_err(|err| format!("Could not run git: {err}"))?;
    let output = tokio::time::timeout(GIT_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "git took too long to respond.".to_string())?
        .map_err(|err| format!("git failed: {err}"))?;
    Ok(GitOutput {
        success: output.status.success(),
        stdout: output.stdout,
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
    })
}

fn workspace_dir(workspace_path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(workspace_path.trim());
    if !path.is_dir() {
        return Err(format!(
            "Workspace directory does not exist or is not a folder: {workspace_path}"
        ));
    }
    Ok(std::fs::canonicalize(&path).unwrap_or(path))
}

/// Rejects absolute paths, `..`, and `.git` segments.
fn safe_relative_path(relative_path: &str) -> Result<PathBuf, String> {
    let trimmed = relative_path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("A file path is required.".to_string());
    }
    let path = Path::new(&trimmed);
    if path.is_absolute() {
        return Err(format!(
            "Path must be relative to the workspace: {relative_path}"
        ));
    }
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                let text = part.to_string_lossy();
                if text.eq_ignore_ascii_case(".git") {
                    return Err(format!(
                        "Access to .git metadata is blocked: {relative_path}"
                    ));
                }
                out.push(part);
            }
            Component::CurDir => {}
            _ => {
                return Err(format!(
                    "Path escapes the workspace folder: {relative_path}"
                ));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err("A file path is required.".to_string());
    }
    Ok(out)
}

fn decode_text(bytes: &[u8]) -> (String, bool) {
    if bytes.contains(&0) {
        return (String::new(), true);
    }
    (String::from_utf8_lossy(bytes).into_owned(), false)
}

fn parse_branch_header(header: &str) -> (Option<String>, Option<String>, u32, u32) {
    let rest = header.trim_start_matches("## ").trim();
    if rest.starts_with("HEAD (no branch)") {
        return (Some("HEAD (detached)".to_string()), None, 0, 0);
    }
    if let Some(rest) = rest.strip_prefix("No commits yet on ") {
        let branch = rest.split_whitespace().next().map(String::from);
        return (branch, None, 0, 0);
    }
    if let Some(rest) = rest.strip_prefix("Initial commit on ") {
        let branch = rest.split_whitespace().next().map(String::from);
        return (branch, None, 0, 0);
    }
    let (branch_part, tracking) = match rest.find("...") {
        Some(index) => (&rest[..index], Some(&rest[index + 3..])),
        None => (rest, None),
    };
    let branch = branch_part
        .split_whitespace()
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let (upstream, ahead, behind) = match tracking {
        Some(track) => {
            let mut upstream_part = track.trim();
            let mut ahead = 0;
            let mut behind = 0;
            if let Some(start) = track.find('[') {
                upstream_part = track[..start].trim();
                let bracket = &track[start + 1..];
                let inner = bracket.trim_end_matches(']');
                for piece in inner.split(',') {
                    let piece = piece.trim();
                    if let Some(value) = piece.strip_prefix("ahead ") {
                        ahead = value.trim().parse().unwrap_or(0);
                    } else if let Some(value) = piece.strip_prefix("behind ") {
                        behind = value.trim().parse().unwrap_or(0);
                    }
                }
            }
            let upstream = upstream_part
                .split_whitespace()
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            (upstream, ahead, behind)
        }
        None => (None, 0, 0),
    };
    (branch, upstream, ahead, behind)
}

fn status_letter(index: char, worktree: char) -> String {
    if index == '?' && worktree == '?' {
        return "?".to_string();
    }
    if index == '!' && worktree == '!' {
        return "!".to_string();
    }
    for ch in [index, worktree] {
        if ch != ' ' && ch != '?' {
            return ch.to_string();
        }
    }
    "M".to_string()
}

#[tauri::command]
pub async fn git_status(workspace_path: String) -> Result<GitStatus, String> {
    let dir = workspace_dir(&workspace_path)?;
    let check = run_git(&dir, &["rev-parse", "--is-inside-work-tree"]).await?;
    if !check.success || String::from_utf8_lossy(&check.stdout).trim() != "true" {
        return Ok(GitStatus {
            is_repo: false,
            branch: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            files: Vec::new(),
            error: Some("This folder is not a Git repository.".to_string()),
        });
    }

    let output = run_git(&dir, &["status", "--porcelain=v1", "-z", "-b", "-uall"]).await?;
    if !output.success {
        return Ok(GitStatus {
            is_repo: true,
            branch: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            files: Vec::new(),
            error: Some(if output.stderr.is_empty() {
                "git status failed.".to_string()
            } else {
                output.stderr
            }),
        });
    }

    let mut branch: Option<String> = None;
    let mut upstream: Option<String> = None;
    let mut ahead = 0;
    let mut behind = 0;
    let mut files: Vec<GitFileStatus> = Vec::new();

    let tokens: Vec<&[u8]> = output.stdout.split(|b| *b == 0).collect();
    let mut i = 0;
    while i < tokens.len() {
        let token = tokens[i];
        i += 1;
        if token.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(token).into_owned();
        if text.starts_with("## ") {
            let (b, u, a, beh) = parse_branch_header(&text);
            branch = b;
            upstream = u;
            ahead = a;
            behind = beh;
            continue;
        }
        if text.len() < 4 {
            continue;
        }
        let chars: Vec<char> = text.chars().collect();
        let index = chars[0];
        let worktree = chars[1];
        let path = text[3..].to_string();
        let mut old_path: Option<String> = None;
        if (matches!(index, 'R' | 'C') || matches!(worktree, 'R' | 'C')) && i < tokens.len() {
            let next = String::from_utf8_lossy(tokens[i]).into_owned();
            if !next.is_empty() {
                old_path = Some(next);
                i += 1;
            }
        }
        let staged = index != ' ' && index != '?' && index != '!';
        let unstaged = worktree != ' ' || index == '?' || index == '!';
        files.push(GitFileStatus {
            path,
            status: status_letter(index, worktree),
            staged,
            unstaged,
            old_path,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(GitStatus {
        is_repo: true,
        branch,
        upstream,
        ahead,
        behind,
        files,
        error: None,
    })
}

#[tauri::command]
pub async fn git_file_diff(
    workspace_path: String,
    relative_path: String,
    staged: Option<bool>,
) -> Result<GitDiffContent, String> {
    let dir = workspace_dir(&workspace_path)?;
    let rel = safe_relative_path(&relative_path)?;
    let rel_string = rel.to_string_lossy().replace('\\', "/");

    let head = run_git(&dir, &["show", &format!("HEAD:{rel_string}")]).await;
    let (original_bytes, original_exists) = match head {
        Ok(out) if out.success => (out.stdout, true),
        _ => (Vec::new(), false),
    };

    let modified_bytes = if staged.unwrap_or(false) {
        match run_git(&dir, &["show", &format!(":{rel_string}")]).await {
            Ok(out) if out.success => out.stdout,
            _ => Vec::new(),
        }
    } else {
        let full = dir.join(&rel);
        std::fs::read(&full).unwrap_or_default()
    };
    let modified_exists = !modified_bytes.is_empty()
        || if staged.unwrap_or(false) {
            matches!(run_git(&dir, &["ls-files", "--error-unmatch", "--", &rel_string]).await, Ok(out) if out.success)
        } else {
            dir.join(&rel).exists()
        };

    let (original, original_binary) = decode_text(&original_bytes);
    let (modified, modified_binary) = decode_text(&modified_bytes);
    Ok(GitDiffContent {
        original,
        modified,
        is_binary: original_binary || modified_binary,
        original_exists,
        modified_exists,
    })
}

#[tauri::command]
pub async fn git_stage(workspace_path: String, paths: Vec<String>) -> Result<(), String> {
    let dir = workspace_dir(&workspace_path)?;
    if paths.is_empty() {
        return Ok(());
    }
    let mut args: Vec<String> = vec!["add".into(), "--".into()];
    for path in &paths {
        let rel = safe_relative_path(path)?;
        args.push(rel.to_string_lossy().replace('\\', "/"));
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_git(&dir, &arg_refs).await?;
    if !out.success {
        return Err(if out.stderr.is_empty() {
            "git add failed.".to_string()
        } else {
            out.stderr
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn git_unstage(workspace_path: String, paths: Vec<String>) -> Result<(), String> {
    let dir = workspace_dir(&workspace_path)?;
    if paths.is_empty() {
        return Ok(());
    }
    let mut rel_paths: Vec<String> = Vec::new();
    for path in &paths {
        rel_paths.push(
            safe_relative_path(path)?
                .to_string_lossy()
                .replace('\\', "/"),
        );
    }
    let mut args: Vec<String> = vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()];
    args.extend(rel_paths.iter().cloned());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_git(&dir, &arg_refs).await?;
    if out.success {
        return Ok(());
    }
    // A repository without commits has no HEAD to reset against.
    let mut rm_args: Vec<String> = vec![
        "rm".into(),
        "--cached".into(),
        "-q".into(),
        "-r".into(),
        "--".into(),
    ];
    rm_args.extend(rel_paths);
    let rm_refs: Vec<&str> = rm_args.iter().map(String::as_str).collect();
    let rm = run_git(&dir, &rm_refs).await?;
    if !rm.success {
        return Err(if out.stderr.is_empty() {
            rm.stderr
        } else {
            out.stderr
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn git_commit(workspace_path: String, message: String) -> Result<String, String> {
    let dir = workspace_dir(&workspace_path)?;
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message first.".to_string());
    }
    let out = run_git(&dir, &["commit", "-m", message]).await?;
    if !out.success {
        return Err(if out.stderr.is_empty() {
            "git commit failed.".to_string()
        } else {
            out.stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[tauri::command]
pub async fn git_branches(workspace_path: String) -> Result<Vec<GitBranch>, String> {
    let dir = workspace_dir(&workspace_path)?;
    let out = run_git(
        &dir,
        &[
            "branch",
            "--format=%(HEAD)|%(refname:short)",
            "--sort=-committerdate",
        ],
    )
    .await?;
    if !out.success {
        return Err(if out.stderr.is_empty() {
            "Could not list branches.".to_string()
        } else {
            out.stderr
        });
    }
    let mut branches: Vec<GitBranch> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let (head, name) = line.split_once('|')?;
            let name = name.trim();
            if name.is_empty() {
                return None;
            }
            Some(GitBranch {
                name: name.to_string(),
                current: head.trim() == "*",
            })
        })
        .collect();
    branches.sort_by(|a, b| b.current.cmp(&a.current).then(a.name.cmp(&b.name)));
    Ok(branches)
}

fn safe_branch_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("A branch name is required.".to_string());
    }
    if trimmed.starts_with('-')
        || trimmed.contains("..")
        || trimmed.contains(char::is_whitespace)
        || trimmed.chars().any(|c| c.is_control())
    {
        return Err(format!("Invalid branch name: {name}"));
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
pub async fn git_checkout_branch(workspace_path: String, name: String) -> Result<(), String> {
    let dir = workspace_dir(&workspace_path)?;
    let name = safe_branch_name(&name)?;
    let out = run_git(&dir, &["switch", &name]).await?;
    if out.success {
        return Ok(());
    }
    let fallback = run_git(&dir, &["checkout", &name]).await?;
    if !fallback.success {
        let detail = if fallback.stderr.is_empty() {
            out.stderr
        } else {
            fallback.stderr
        };
        return Err(if detail.is_empty() {
            format!("Could not switch to {name}.")
        } else {
            detail
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths_reject_traversal_and_git_metadata() {
        assert!(safe_relative_path("src/app.ts").is_ok());
        assert!(safe_relative_path("../secret.txt").is_err());
        assert!(safe_relative_path("/etc/passwd").is_err());
        assert!(safe_relative_path(".git/config").is_err());
        assert!(safe_relative_path("nested/.git/hooks/pre-commit").is_err());
    }

    #[test]
    fn parses_branch_headers() {
        let (b, u, a, beh) = parse_branch_header("## main...origin/main [ahead 2, behind 1]");
        assert_eq!(b.as_deref(), Some("main"));
        assert_eq!(u.as_deref(), Some("origin/main"));
        assert_eq!((a, beh), (2, 1));
        let (b2, u2, _, _) = parse_branch_header("## No commits yet on master");
        assert_eq!(b2.as_deref(), Some("master"));
        assert!(u2.is_none());
    }

    #[test]
    fn rejects_unsafe_branch_names() {
        assert!(safe_branch_name("feature/git-panel").is_ok());
        assert!(safe_branch_name("-D main").is_err());
        assert!(safe_branch_name("a b").is_err());
        assert!(safe_branch_name("a..b").is_err());
    }
}
