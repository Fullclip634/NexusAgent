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
/// Checking out a worktree copies the whole tree, so allow more time than status/diff.
const WORKTREE_TIMEOUT: Duration = Duration::from_secs(180);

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeInfo {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub is_main: bool,
    pub detached: bool,
    pub prunable: bool,
    pub bare: bool,
    /// Absolute path of the main working tree that owns this worktree.
    pub repo_root: String,
}

struct GitOutput {
    success: bool,
    stdout: Vec<u8>,
    stderr: String,
}

async fn run_git_timeout(
    workspace: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<GitOutput, String> {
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
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| "git took too long to respond.".to_string())?
        .map_err(|err| format!("git failed: {err}"))?;
    Ok(GitOutput {
        success: output.status.success(),
        stdout: output.stdout,
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
    })
}

async fn run_git(workspace: &Path, args: &[&str]) -> Result<GitOutput, String> {
    run_git_timeout(workspace, args, GIT_TIMEOUT).await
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

fn normalize_path_key(path: &Path) -> String {
    let resolved = if path.exists() {
        std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        match std::fs::canonicalize(parent) {
            Ok(canonical) => canonical.join(name),
            Err(_) => path.to_path_buf(),
        }
    } else {
        path.to_path_buf()
    };
    let mut text = resolved.to_string_lossy().replace('\\', "/");
    if let Some(stripped) = text.strip_prefix("//?/") {
        text = stripped.to_string();
    }
    let text = text.trim_end_matches('/').to_string();
    #[cfg(windows)]
    {
        text.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        text
    }
}

fn path_is_inside(child: &Path, parent: &Path) -> bool {
    let child_key = normalize_path_key(child);
    let parent_key = normalize_path_key(parent);
    child_key == parent_key || child_key.starts_with(&format!("{parent_key}/"))
}

fn parse_worktree_porcelain(stdout: &str) -> Vec<GitWorktreeInfo> {
    let mut entries: Vec<GitWorktreeInfo> = Vec::new();
    let mut current: Option<GitWorktreeInfo> = None;
    let flush = |entries: &mut Vec<GitWorktreeInfo>, current: &mut Option<GitWorktreeInfo>| {
        if let Some(mut entry) = current.take() {
            entry.is_main = entries.is_empty();
            entries.push(entry);
        }
    };
    for line in stdout.lines() {
        let line = line.trim_end();
        if line.is_empty() {
            flush(&mut entries, &mut current);
            continue;
        }
        if let Some(path) = line.strip_prefix("worktree ") {
            flush(&mut entries, &mut current);
            current = Some(GitWorktreeInfo {
                path: path.trim().to_string(),
                branch: None,
                head: None,
                is_main: false,
                detached: false,
                prunable: false,
                bare: false,
                repo_root: String::new(),
            });
            continue;
        }
        let Some(entry) = current.as_mut() else {
            continue;
        };
        if let Some(head) = line.strip_prefix("HEAD ") {
            let head = head.trim();
            entry.head = if head.is_empty() || head.chars().all(|c| c == '0') {
                None
            } else {
                Some(head.to_string())
            };
        } else if let Some(branch) = line.strip_prefix("branch ") {
            let branch = branch.trim();
            let branch = branch.strip_prefix("refs/heads/").unwrap_or(branch);
            if !branch.is_empty() {
                entry.branch = Some(branch.to_string());
            }
        } else if line == "detached" {
            entry.detached = true;
        } else if line == "bare" {
            entry.bare = true;
        } else if line.starts_with("prunable") {
            entry.prunable = true;
        }
    }
    flush(&mut entries, &mut current);
    let main_root = entries
        .first()
        .map(|entry| entry.path.clone())
        .unwrap_or_default();
    for entry in &mut entries {
        entry.repo_root = main_root.clone();
    }
    entries
}

fn default_worktree_path(repo_root: &Path, branch: &str) -> Result<PathBuf, String> {
    let parent = repo_root.parent().ok_or_else(|| {
        "Cannot place a worktree next to a repository at the filesystem root.".to_string()
    })?;
    let repo_name = repo_root
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("repo");
    let mut slug: String = branch
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    slug = slug.trim_matches('-').to_string();
    if slug.len() > 48 {
        slug = slug
            .chars()
            .take(48)
            .collect::<String>()
            .trim_matches('-')
            .to_string();
    }
    if slug.is_empty() {
        slug = "worktree".to_string();
    }
    let base = format!("{repo_name}-{slug}");
    let mut candidate = parent.join(&base);
    let mut suffix = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{base}-{suffix}"));
        suffix += 1;
    }
    Ok(candidate)
}

async fn validate_branch_name(dir: &Path, name: &str) -> Result<String, String> {
    let name = safe_branch_name(name)?;
    let out = run_git(dir, &["check-ref-format", "--branch", &name]).await?;
    if !out.success {
        return Err(format!("Invalid branch name: {name}"));
    }
    Ok(name)
}

/// Creates a linked worktree for `branch`. If the branch does not exist it is
/// created from HEAD; if it exists locally (and is not checked out elsewhere)
/// it is checked out as-is. Returns the new worktree's path, branch and repo root.
#[tauri::command]
pub async fn git_worktree_add(
    workspace_path: String,
    branch: String,
    path: Option<String>,
) -> Result<GitWorktreeInfo, String> {
    let dir = workspace_dir(&workspace_path)?;
    let check = run_git(&dir, &["rev-parse", "--is-inside-work-tree"]).await?;
    if !check.success || String::from_utf8_lossy(&check.stdout).trim() != "true" {
        return Err("This folder is not a Git repository.".to_string());
    }
    let head_check = run_git(&dir, &["rev-parse", "--verify", "HEAD"]).await?;
    if !head_check.success {
        return Err(
            "Commit something first — Git worktrees need at least one commit in the repository."
                .to_string(),
        );
    }
    let branch = validate_branch_name(&dir, &branch).await?;

    let list_out = run_git(&dir, &["worktree", "list", "--porcelain"]).await?;
    if !list_out.success {
        return Err(if list_out.stderr.is_empty() {
            "Could not list Git worktrees.".to_string()
        } else {
            list_out.stderr
        });
    }
    let worktrees = parse_worktree_porcelain(&String::from_utf8_lossy(&list_out.stdout));
    if let Some(existing) = worktrees
        .iter()
        .find(|entry| entry.branch.as_deref() == Some(branch.as_str()))
    {
        return Err(format!(
            "Branch \"{branch}\" is already checked out in {}.",
            existing.path
        ));
    }
    let main_root = worktrees
        .first()
        .map(|entry| entry.path.clone())
        .filter(|path| !path.is_empty())
        .ok_or_else(|| "Could not find the main repository worktree.".to_string())?;

    let target = match path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => {
            let candidate = PathBuf::from(raw);
            if !candidate.is_absolute() {
                return Err("Worktree path must be an absolute path.".to_string());
            }
            candidate
        }
        None => default_worktree_path(Path::new(&main_root), &branch)?,
    };
    if target.exists() {
        return Err(format!(
            "A file or folder already exists at {}.",
            target.display()
        ));
    }
    for existing in &worktrees {
        if path_is_inside(&target, Path::new(&existing.path)) {
            return Err(format!(
                "The worktree folder must be outside existing working trees (it is inside {}).",
                existing.path
            ));
        }
    }
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("Could not create the worktree parent folder: {err}"))?;
        }
    }

    let branch_exists = run_git(
        &dir,
        &[
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .await?
    .success;
    let target_arg = target.to_string_lossy().replace('\\', "/");
    let out = if branch_exists {
        run_git_timeout(
            &dir,
            &["worktree", "add", &target_arg, &branch],
            WORKTREE_TIMEOUT,
        )
        .await?
    } else {
        run_git_timeout(
            &dir,
            &["worktree", "add", "-b", &branch, &target_arg],
            WORKTREE_TIMEOUT,
        )
        .await?
    };
    if !out.success {
        return Err(if out.stderr.is_empty() {
            format!("Could not create a worktree for {branch}.")
        } else {
            out.stderr
        });
    }

    let head = run_git(&target, &["rev-parse", "HEAD"])
        .await
        .ok()
        .filter(|out| out.success)
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|value| !value.is_empty());

    Ok(GitWorktreeInfo {
        path: target.to_string_lossy().into_owned(),
        branch: Some(branch),
        head,
        is_main: false,
        detached: false,
        prunable: false,
        bare: false,
        repo_root: main_root,
    })
}

#[tauri::command]
pub async fn git_worktree_list(workspace_path: String) -> Result<Vec<GitWorktreeInfo>, String> {
    let dir = workspace_dir(&workspace_path)?;
    let check = run_git(&dir, &["rev-parse", "--is-inside-work-tree"]).await?;
    if !check.success || String::from_utf8_lossy(&check.stdout).trim() != "true" {
        return Err("This folder is not a Git repository.".to_string());
    }
    let out = run_git(&dir, &["worktree", "list", "--porcelain"]).await?;
    if !out.success {
        return Err(if out.stderr.is_empty() {
            "Could not list Git worktrees.".to_string()
        } else {
            out.stderr
        });
    }
    Ok(parse_worktree_porcelain(&String::from_utf8_lossy(
        &out.stdout,
    )))
}

/// Removes a linked worktree that is registered with the repository. Refuses
/// arbitrary paths and the main working tree; the branch itself is kept.
#[tauri::command]
pub async fn git_worktree_remove(
    workspace_path: String,
    worktree_path: String,
    force: Option<bool>,
) -> Result<(), String> {
    let dir = workspace_dir(&workspace_path)?;
    let raw_target = worktree_path.trim();
    if raw_target.is_empty() {
        return Err("A worktree path is required.".to_string());
    }
    let target = PathBuf::from(raw_target);
    let list_out = run_git(&dir, &["worktree", "list", "--porcelain"]).await?;
    if !list_out.success {
        return Err(if list_out.stderr.is_empty() {
            "Could not list Git worktrees.".to_string()
        } else {
            list_out.stderr
        });
    }
    let worktrees = parse_worktree_porcelain(&String::from_utf8_lossy(&list_out.stdout));
    let target_key = normalize_path_key(&target);
    let Some(entry) = worktrees
        .iter()
        .find(|item| normalize_path_key(Path::new(&item.path)) == target_key)
    else {
        return Err(format!(
            "Refusing to remove {}: it is not a registered worktree of this repository.",
            target.display()
        ));
    };
    if entry.is_main {
        return Err("The main working tree cannot be removed.".to_string());
    }
    let main_dir = worktrees
        .first()
        .map(|item| PathBuf::from(&item.path))
        .filter(|path| path.is_dir())
        .unwrap_or_else(|| dir.clone());

    if !Path::new(&entry.path).exists() {
        let prune = run_git(&main_dir, &["worktree", "prune"]).await?;
        if !prune.success {
            return Err(if prune.stderr.is_empty() {
                "Could not prune stale worktrees.".to_string()
            } else {
                prune.stderr
            });
        }
        return Ok(());
    }

    let mut args: Vec<&str> = vec!["worktree", "remove"];
    if force.unwrap_or(false) {
        args.push("--force");
    }
    args.push(&entry.path);
    let out = run_git_timeout(&main_dir, &args, WORKTREE_TIMEOUT).await?;
    if !out.success {
        return Err(if out.stderr.is_empty() {
            "Could not remove the worktree.".to_string()
        } else {
            out.stderr
        });
    }
    let _ = run_git(&main_dir, &["worktree", "prune"]).await;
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

    #[test]
    fn parses_worktree_porcelain_output() {
        let output = "worktree /tmp/repo\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n\nworktree /tmp/repo-feature\nHEAD 2222222222222222222222222222222222222222\nbranch refs/heads/feature/login\n\nworktree /tmp/repo-detached\nHEAD 3333333333333333333333333333333333333333\ndetached\nprunable gitdir file points to non-existent location\n";
        let entries = parse_worktree_porcelain(output);
        assert_eq!(entries.len(), 3);
        assert!(entries[0].is_main);
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert_eq!(entries[0].repo_root, "/tmp/repo");
        assert!(!entries[1].is_main);
        assert_eq!(entries[1].branch.as_deref(), Some("feature/login"));
        assert_eq!(entries[1].repo_root, "/tmp/repo");
        assert!(entries[2].detached);
        assert!(entries[2].prunable);
        assert!(entries[2].branch.is_none());
        assert!(entries[2].head.is_some());
    }

    #[test]
    fn default_worktree_path_uses_sibling_with_branch_slug() {
        let root = std::env::temp_dir().join(format!(
            "nexus-wt-slug-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let repo = root.join("my-app");
        std::fs::create_dir_all(&repo).unwrap();
        let first = default_worktree_path(&repo, "nexus/fix-login").unwrap();
        assert_eq!(first, root.join("my-app-nexus-fix-login"));
        std::fs::create_dir_all(&first).unwrap();
        let second = default_worktree_path(&repo, "nexus/fix-login").unwrap();
        assert_eq!(second, root.join("my-app-nexus-fix-login-2"));
        let blank = default_worktree_path(&repo, "///").unwrap();
        assert_eq!(blank, root.join("my-app-worktree"));
        std::fs::remove_dir_all(&root).ok();
    }

    fn temp_repo_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "nexus-wt-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    async fn init_repo_with_commit(repo: &Path) -> GitOutput {
        let init = run_git(repo, &["init", "-b", "main"]).await.unwrap();
        assert!(init.success, "git init failed: {}", init.stderr);
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        let add = run_git(repo, &["add", "."]).await.unwrap();
        assert!(add.success, "git add failed: {}", add.stderr);
        let commit = run_git(
            repo,
            &[
                "-c",
                "user.name=Nexus Test",
                "-c",
                "user.email=nexus-test@example.com",
                "commit",
                "-m",
                "init",
            ],
        )
        .await
        .unwrap();
        assert!(commit.success, "git commit failed: {}", commit.stderr);
        commit
    }

    #[tokio::test]
    async fn worktree_add_list_and_remove_roundtrip() {
        let root = temp_repo_root("roundtrip");
        let repo = root.join("project");
        std::fs::create_dir_all(&repo).unwrap();
        init_repo_with_commit(&repo).await;
        let repo_arg = repo.to_string_lossy().into_owned();

        let added = git_worktree_add(repo_arg.clone(), "feature/login".into(), None)
            .await
            .unwrap();
        assert_eq!(added.branch.as_deref(), Some("feature/login"));
        assert!(!added.is_main);
        // Git reports the long path on Windows while temp_dir() may be an 8.3 short path.
        assert_eq!(
            normalize_path_key(Path::new(&added.repo_root)),
            normalize_path_key(&repo)
        );
        let wt_path = PathBuf::from(&added.path);
        assert!(wt_path.is_dir());
        assert!(wt_path.join("README.md").is_file());
        assert!(added.head.is_some());

        let list = git_worktree_list(repo_arg.clone()).await.unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].is_main);
        assert!(list
            .iter()
            .any(|entry| entry.branch.as_deref() == Some("feature/login")));

        // Same branch cannot be checked out in two worktrees.
        let duplicate = git_worktree_add(repo_arg.clone(), "feature/login".into(), None).await;
        assert!(duplicate.is_err());
        assert!(duplicate.unwrap_err().contains("already checked out"));

        // The main working tree can never be removed.
        let remove_main = git_worktree_remove(repo_arg.clone(), repo_arg.clone(), None).await;
        assert!(remove_main.is_err());

        // Arbitrary paths are refused even if they exist.
        let outside = root.join("not-a-worktree");
        std::fs::create_dir_all(&outside).unwrap();
        let remove_outside = git_worktree_remove(
            repo_arg.clone(),
            outside.to_string_lossy().into_owned(),
            Some(true),
        )
        .await;
        assert!(remove_outside.is_err());
        assert!(outside.is_dir());

        // Uncommitted changes block removal without force.
        std::fs::write(wt_path.join("dirty.txt"), "work in progress").unwrap();
        let dirty = git_worktree_remove(repo_arg.clone(), added.path.clone(), None).await;
        assert!(dirty.is_err());
        assert!(wt_path.is_dir());
        std::fs::remove_file(wt_path.join("dirty.txt")).unwrap();

        git_worktree_remove(repo_arg.clone(), added.path.clone(), None)
            .await
            .unwrap();
        assert!(!wt_path.exists());
        let after = git_worktree_list(repo_arg.clone()).await.unwrap();
        assert_eq!(after.len(), 1);
        assert!(after[0].is_main);

        // The branch and its commit are kept after the worktree is removed.
        let branch = run_git(&repo, &["show-ref", "--verify", "refs/heads/feature/login"])
            .await
            .unwrap();
        assert!(branch.success);

        std::fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn worktree_add_requires_a_commit_and_valid_branch() {
        let root = temp_repo_root("unborn");
        let repo = root.join("empty");
        std::fs::create_dir_all(&repo).unwrap();
        let init = run_git(&repo, &["init", "-b", "main"]).await.unwrap();
        assert!(init.success, "git init failed: {}", init.stderr);
        let repo_arg = repo.to_string_lossy().into_owned();

        let unborn = git_worktree_add(repo_arg.clone(), "feature/one".into(), None).await;
        assert!(unborn.is_err());
        assert!(unborn.unwrap_err().contains("Commit something first"));

        init_repo_with_commit(&repo).await;
        let bad_branch = git_worktree_add(repo_arg.clone(), "bad..branch".into(), None).await;
        assert!(bad_branch.is_err());
        let nested = git_worktree_add(
            repo_arg.clone(),
            "feature/nested".into(),
            Some(repo.join("inside").to_string_lossy().into_owned()),
        )
        .await;
        assert!(nested.is_err());

        std::fs::remove_dir_all(&root).ok();
    }
}
