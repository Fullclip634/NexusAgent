mod agent_tools;
mod agents;
mod approval_bridge;
mod artifact_preview;
mod cli_runner;
mod git_ops;
mod github;
mod http_fetch;
mod keyring_store;
mod mcp_client;
mod remote_access;
mod remote_tls;
mod skills;
mod terminal;
mod tray;
mod web_tools;
mod window_state;
mod workspace_diff;

use agent_tools::{agent_run_command, agent_search_files, cancel_agent_shell, ShellRunnerState};
use agents::list_custom_agents;
use artifact_preview::{publish_artifact_preview, ArtifactStore};
use base64::Engine;
use cli_runner::{
    cancel_agent_cli, cancel_cli_install, detect_cli_status, detect_cli_tools, fetch_cli_usage,
    install_cli_tool, launch_cli_login, launch_cli_logout, plan_cli_installs,
    preview_cli_invocations, resolve_cli_approval, run_agent_cli, CliRunnerState,
};
use git_ops::{
    git_branches, git_checkout_branch, git_commit, git_file_diff, git_stage, git_status,
    git_unstage, git_worktree_add, git_worktree_list, git_worktree_remove,
};
use github::{
    github_clear_token, github_fetch, github_identity, github_issue_comment, github_issue_create,
    github_issue_list, github_pr_checks, github_pr_comment, github_pr_comments,
    github_pr_conversation_comments, github_pr_create, github_pr_list, github_pr_merge,
    github_pr_review, github_push, github_repo, github_set_token,
};
use http_fetch::{api_http_fetch, cancel_api_http_fetch, set_allowed_api_origins, ApiHttpState};
use keyring_store::{delete_api_key, get_api_key, get_keychain_status, set_api_key};
use mcp_client::{
    mcp_call_tool, mcp_disconnect, mcp_disconnect_all, mcp_list_tools, mcp_test_server,
    McpClientState,
};
use remote_access::{
    remote_access_set_state, remote_access_start, remote_access_status, remote_access_stop,
};
use serde::Serialize;
use skills::list_workspace_skills;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;
use terminal::{terminal_kill, terminal_resize, terminal_spawn, terminal_write, TerminalState};
use tray::{get_background_mode, handle_window_event, set_background_mode};
use web_tools::{web_fetch_url, web_search_query};

static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Decodes UTF-8 (with or without BOM) and UTF-16LE/BE (BOM, plus a conservative
/// BOM-less UTF-16LE heuristic for PowerShell-style redirected output).
/// Rejects binary data containing NUL bytes or invalid text sequences.
pub(crate) fn decode_text_bytes(bytes: &[u8]) -> Result<String, String> {
    let decoded = if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        return Err("UTF-32 text is not supported; convert the file to UTF-8.".to_string());
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        decode_utf16(&bytes[2..], true)?
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        decode_utf16(&bytes[2..], false)?
    } else if !bytes.contains(&0) {
        String::from_utf8(bytes.to_vec())
            .map_err(|e| format!("File is not valid UTF-8 text: {e}"))?
    } else if bytes.len() >= 8 && bytes.len().is_multiple_of(2) {
        let pairs = bytes.len() / 2;
        let odd_zeros = bytes[1..].iter().step_by(2).filter(|b| **b == 0).count();
        let even_zeros = bytes[0..].iter().step_by(2).filter(|b| **b == 0).count();
        if odd_zeros * 10 >= pairs * 3 && even_zeros * 20 < pairs {
            decode_utf16(bytes, true)?
        } else {
            return Err("Binary file cannot be read as text (contains NUL bytes).".to_string());
        }
    } else {
        return Err("Binary file cannot be read as text (contains NUL bytes).".to_string());
    };

    if decoded.contains('\0') {
        return Err("Binary file cannot be read as text (decoded NUL character).".to_string());
    }
    Ok(decoded.trim_start_matches('\u{FEFF}').to_string())
}

fn decode_utf16(payload: &[u8], little_endian: bool) -> Result<String, String> {
    if !payload.len().is_multiple_of(2) {
        return Err("Malformed UTF-16 byte stream (odd byte count).".to_string());
    }
    let units: Vec<u16> = payload
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| {
            if little_endian {
                u16::from_le_bytes(*c)
            } else {
                u16::from_be_bytes(*c)
            }
        })
        .collect();
    String::from_utf16(&units).map_err(|e| format!("Invalid UTF-16 text: {e}"))
}

/// Atomically replaces `path` with `bytes` via a temporary file in the same directory,
/// preserving existing file permissions and cleaning up the temp file on failure.
pub(crate) fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| format!("Target path has no parent directory: {}", path.display()))?;
    let existing_perms = std::fs::metadata(path).ok().map(|m| m.permissions());
    let counter = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(
        ".nexus-atomic-{}-{}.tmp",
        std::process::id(),
        counter
    ));

    let write_result = (|| -> Result<(), String> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temporary file: {e}"))?;
        file.write_all(bytes)
            .map_err(|e| format!("Failed to write temporary file: {e}"))?;
        let _ = file.sync_all();
        drop(file);
        if let Some(perms) = existing_perms {
            let _ = std::fs::set_permissions(&tmp_path, perms);
        }
        replace_file(&tmp_path, path).map_err(|e| format!("Failed to replace file atomically: {e}"))
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    write_result
}

#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::rename(from, to)
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    let from_wide: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to_wide: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    // MOVEFILE_REPLACE_EXISTING (0x1) | MOVEFILE_WRITE_THROUGH (0x8)
    let ok = unsafe { MoveFileExW(from_wide.as_ptr(), to_wide.as_ptr(), 0x1 | 0x8) };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

/// Opens an external http(s) URL in the OS default browser without deprecated shell APIs.
fn open_external_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open external browser: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open external browser (xdg-open): {e}"))
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(0x08000000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open external browser: {e}"))
    }
}

#[tauri::command]
async fn open_external_url_safe(url: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        if url.len() > 2048 || url.chars().any(|c| c.is_control()) {
            return Err("Invalid or oversized URL.".to_string());
        }
        let parsed = url::Url::parse(&url).map_err(|_| "Invalid URL.".to_string())?;
        match parsed.scheme() {
            "mailto" => {
                if parsed.path().is_empty() {
                    return Err("mailto: URL must include an address.".to_string());
                }
            }
            "http" | "https" => {
                if parsed.host_str().map(str::is_empty).unwrap_or(true) {
                    return Err("URL must include a host.".to_string());
                }
                if !parsed.username().is_empty() || parsed.password().is_some() {
                    return Err("URLs with embedded credentials are not allowed.".to_string());
                }
            }
            other => return Err(format!("Unsupported link protocol: {other}")),
        }
        open_external_url(parsed.as_str())
    })
    .await
    .map_err(|e| format!("Open URL task failed: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceNode {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub children: Option<Vec<WorkspaceNode>>,
}

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "__pycache__",
    ".venv",
    "venv",
    ".cargo",
    "coverage",
    ".turbo",
    ".cache",
    ".workbuddy-ai",
];

fn should_ignore(name: &str, is_dir: bool) -> bool {
    if is_dir {
        return IGNORED_DIRS.contains(&name);
    }
    name == ".DS_Store" || name == "Thumbs.db"
}

fn scan_dir(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    budget: &mut usize,
) -> Vec<WorkspaceNode> {
    if depth > max_depth || *budget == 0 {
        return Vec::new();
    }

    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut nodes: Vec<WorkspaceNode> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let path: PathBuf = entry.path();
            let file_type = entry.file_type().ok()?;
            if file_type.is_symlink() {
                return None;
            }
            let is_dir = file_type.is_dir();
            let name = entry.file_name().to_string_lossy().to_string();

            if should_ignore(&name, is_dir) {
                return None;
            }
            if *budget == 0 {
                return None;
            }
            *budget -= 1;

            let relative_path = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");

            let children = if is_dir && depth < max_depth {
                Some(scan_dir(root, &path, depth + 1, max_depth, budget))
            } else if is_dir {
                Some(Vec::new())
            } else {
                None
            };

            Some(WorkspaceNode {
                name,
                path: path.to_string_lossy().to_string(),
                relative_path,
                is_dir,
                children,
            })
        })
        .collect();

    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    nodes
}

#[tauri::command]
async fn scan_workspace(
    root: String,
    max_depth: Option<usize>,
) -> Result<Vec<WorkspaceNode>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.exists() {
        return Err(format!("Workspace path does not exist: {root}"));
    }
    if !root_path.is_dir() {
        return Err(format!("Workspace path is not a directory: {root}"));
    }
    let depth_limit = max_depth.unwrap_or(12).min(32);
    tokio::task::spawn_blocking(move || {
        let mut budget: usize = 25_000;
        scan_dir(&root_path, &root_path, 0, depth_limit, &mut budget)
    })
    .await
    .map_err(|e| format!("Workspace scan task failed: {e}"))
}

#[tauri::command]
async fn list_workspace_dir_children(
    workspace_path: String,
    relative_path: String,
) -> Result<Vec<WorkspaceNode>, String> {
    let root = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    let target = resolve_contained_path(&workspace_path, &relative_path)?;
    if !target.is_dir() {
        return Err(format!("Not a directory: {relative_path}"));
    }
    tokio::task::spawn_blocking(move || {
        let mut entries = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&target) {
            for e in rd.filter_map(|e| e.ok()) {
                let p = e.path();
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                let name = e.file_name().to_string_lossy().to_string();
                let is_dir = ft.is_dir();
                if should_ignore(&name, is_dir) {
                    continue;
                }
                let rel = p
                    .strip_prefix(&root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .replace('\\', "/");
                entries.push(WorkspaceNode {
                    name,
                    path: p.to_string_lossy().to_string(),
                    relative_path: rel,
                    is_dir,
                    children: if is_dir { Some(Vec::new()) } else { None },
                });
            }
        }
        entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });
        entries
    })
    .await
    .map_err(|e| format!("Directory list task failed: {e}"))
}

#[tauri::command]
fn get_runtime_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "version": env!("CARGO_PKG_VERSION"),
        "cliWrappersSupported": true,
        "mcpSupported": true,
        "mcpTransports": ["stdio"]
    })
}

/// True when any path segment targets `.git` metadata (`.git/config`,
/// `.git/hooks/*`, `.git` itself). Trailing dots/spaces are ignored because
/// Windows normalizes them away, which would otherwise bypass the check.
fn is_git_metadata_path(relative_path: &str) -> bool {
    relative_path
        .trim()
        .replace('\\', "/")
        .split('/')
        .any(|segment| {
            segment
                .trim()
                .trim_end_matches(['.', ' '])
                .eq_ignore_ascii_case(".git")
        })
}

fn resolve_contained_path(workspace_path: &str, relative_path: &str) -> Result<PathBuf, String> {
    let normalized = relative_path.trim().replace('\\', "/");
    if is_git_metadata_path(&normalized) {
        return Err(format!(
            "Access to `.git` metadata is blocked: {relative_path}"
        ));
    }
    let root = std::fs::canonicalize(workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;

    if normalized.is_empty() || normalized == "." {
        return Ok(root);
    }

    let first_seg = normalized.split('/').next().unwrap_or("");
    let rel = Path::new(&normalized);
    if normalized.starts_with('/')
        || first_seg.contains(':')
        || rel.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::Prefix(_)
                    | std::path::Component::RootDir
            )
        })
    {
        return Err(format!(
            "Invalid relative path (outside workspace rejected): {relative_path}"
        ));
    }

    let target = root.join(rel);

    if std::fs::symlink_metadata(&target).is_ok() {
        let canonical_target = std::fs::canonicalize(&target)
            .map_err(|e| format!("Unable to resolve target path `{relative_path}`: {e}"))?;
        if !canonical_target.starts_with(&root) {
            return Err(format!(
                "Refusing to access path outside workspace: {relative_path}"
            ));
        }
        return Ok(canonical_target);
    }

    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = target.as_path();
    loop {
        let parent = cursor
            .parent()
            .ok_or_else(|| format!("Cannot resolve parent for `{relative_path}`"))?;
        if std::fs::symlink_metadata(parent).is_ok() {
            let canonical_parent = std::fs::canonicalize(parent)
                .map_err(|e| format!("Unable to resolve parent path for `{relative_path}`: {e}"))?;
            if !canonical_parent.starts_with(&root) {
                return Err(format!(
                    "Refusing to access path outside workspace: {relative_path}"
                ));
            }
            if let Some(name) = cursor.file_name() {
                missing.push(name.to_os_string());
            }
            let mut out = canonical_parent;
            for part in missing.iter().rev() {
                out.push(part);
            }
            return Ok(out);
        }
        if let Some(name) = cursor.file_name() {
            missing.push(name.to_os_string());
        }
        cursor = parent;
    }
}

#[tauri::command]
fn read_workspace_file_safe(
    workspace_path: String,
    relative_path: String,
    max_bytes: Option<u64>,
) -> Result<String, String> {
    let target = resolve_contained_path(&workspace_path, &relative_path)?;
    if !target.exists() {
        return Err(format!("File not found: {relative_path}"));
    }
    if !target.is_file() {
        return Err(format!("Path is not a file: {relative_path}"));
    }
    let limit = max_bytes.unwrap_or(2_000_000).min(10_000_000);
    let meta =
        std::fs::metadata(&target).map_err(|e| format!("Cannot stat `{relative_path}`: {e}"))?;
    if meta.len() > limit {
        return Err(format!(
            "File `{relative_path}` is too large to read ({} bytes, limit {} bytes).",
            meta.len(),
            limit
        ));
    }
    let bytes =
        std::fs::read(&target).map_err(|e| format!("Failed to read `{relative_path}`: {e}"))?;
    decode_text_bytes(&bytes).map_err(|e| format!("Cannot read `{relative_path}`: {e}"))
}

#[tauri::command]
fn read_workspace_file_bytes_base64(
    workspace_path: String,
    relative_path: String,
    max_bytes: Option<u64>,
) -> Result<Option<String>, String> {
    let target = resolve_contained_path(&workspace_path, &relative_path)?;
    if !target.exists() {
        return Ok(None);
    }
    if !target.is_file() {
        return Err(format!("Path is not a file: {relative_path}"));
    }
    let limit = max_bytes.unwrap_or(5_000_000).min(10_000_000);
    let meta =
        std::fs::metadata(&target).map_err(|e| format!("Cannot stat `{relative_path}`: {e}"))?;
    if meta.len() > limit {
        return Err(format!(
            "File `{relative_path}` is too large to snapshot ({} bytes, limit {} bytes).",
            meta.len(),
            limit
        ));
    }
    let bytes =
        std::fs::read(&target).map_err(|e| format!("Failed to read `{relative_path}`: {e}"))?;
    Ok(Some(
        base64::engine::general_purpose::STANDARD.encode(bytes),
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExternalFileInfo {
    name: String,
    path: String,
    size: u64,
    mime_type: Option<String>,
    /// "text" (inlined), "image" (base64 for vision input), "document" (base64 PDF/Office
    /// bytes for text extraction or native model input), or "binary" (path reference only).
    kind: String,
    text: Option<String>,
    base64: Option<String>,
}

fn mime_from_extension(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        "mkv" => Some("video/x-matroska"),
        "avi" => Some("video/x-msvideo"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "ogg" | "oga" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "flac" => Some("audio/flac"),
        "pdf" => Some("application/pdf"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "zip" => Some("application/zip"),
        "json" => Some("application/json"),
        "md" => Some("text/markdown"),
        "txt" | "log" => Some("text/plain"),
        "csv" => Some("text/csv"),
        "html" | "htm" => Some("text/html"),
        "css" => Some("text/css"),
        "js" | "mjs" | "cjs" | "jsx" => Some("text/javascript"),
        "ts" | "tsx" => Some("text/typescript"),
        "py" => Some("text/x-python"),
        "rs" => Some("text/x-rust"),
        "go" => Some("text/x-go"),
        "java" => Some("text/x-java"),
        "c" | "h" | "cpp" | "hpp" => Some("text/x-c"),
        "sh" | "bash" | "zsh" => Some("text/x-shellscript"),
        "yml" | "yaml" | "toml" | "ini" => Some("text/plain"),
        _ => None,
    }
}

/// Reads a user-picked file from anywhere on disk so it can be attached to a
/// prompt. Text, small images, and PDF/Office documents (up to 10 MB, returned
/// as base64 for extraction or native model input) are returned inline;
/// everything else (video, audio, archives, large binaries) only returns
/// metadata so the caller can pass the absolute path to a local CLI agent
/// instead of loading it in memory.
#[tauri::command]
fn read_external_file(path: String, max_bytes: Option<u64>) -> Result<ExternalFileInfo, String> {
    let p = PathBuf::from(&path);
    let meta = std::fs::metadata(&p).map_err(|e| format!("Cannot read `{path}`: {e}"))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {path}"));
    }
    let size = meta.len();
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = mime_from_extension(&ext).map(str::to_string);
    let limit = max_bytes.unwrap_or(2_000_000).min(20_000_000);
    let is_image = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif");
    if is_image {
        if size > 1_800_000 {
            return Err(format!(
                "Image `{name}` is too large ({:.1} MB; max 1.8 MB per image).",
                size as f64 / 1_048_576.0
            ));
        }
        let bytes = std::fs::read(&p).map_err(|e| format!("Failed to read `{name}`: {e}"))?;
        return Ok(ExternalFileInfo {
            name,
            path,
            size,
            mime_type: mime,
            kind: "image".to_string(),
            text: None,
            base64: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
        });
    }
    let is_document = matches!(ext.as_str(), "pdf" | "docx" | "xlsx" | "pptx");
    if is_document {
        if size > 10_000_000 {
            return Err(format!(
                "`{name}` is too large ({:.1} MB; max 10 MB for PDF and Office files).",
                size as f64 / 1_048_576.0
            ));
        }
        let bytes = std::fs::read(&p).map_err(|e| format!("Failed to read `{name}`: {e}"))?;
        return Ok(ExternalFileInfo {
            name,
            path,
            size,
            mime_type: mime,
            kind: "document".to_string(),
            text: None,
            base64: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
        });
    }
    if size <= limit {
        if let Ok(bytes) = std::fs::read(&p) {
            if let Ok(text) = decode_text_bytes(&bytes) {
                return Ok(ExternalFileInfo {
                    name,
                    path,
                    size,
                    mime_type: mime,
                    kind: "text".to_string(),
                    text: Some(text),
                    base64: None,
                });
            }
        }
    }
    Ok(ExternalFileInfo {
        name,
        path,
        size,
        mime_type: mime,
        kind: "binary".to_string(),
        text: None,
        base64: None,
    })
}

/// Writes an attached image to a per-user temp folder and returns its absolute
/// path so local CLI agents can open it with their own file tools.
#[tauri::command]
fn save_temp_attachment(name: String, base64_data: String) -> Result<String, String> {
    let dir = std::env::temp_dir().join("nexusagent-attachments");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create attachment folder: {e}"))?;
    // Opportunistic cleanup: drop files older than a day so the folder does not grow forever.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let cutoff =
            std::time::SystemTime::now().checked_sub(std::time::Duration::from_secs(24 * 60 * 60));
        for entry in entries.flatten() {
            if let (Some(cutoff), Ok(meta)) = (cutoff, entry.metadata()) {
                if meta.is_file() {
                    if let Ok(modified) = meta.modified() {
                        if modified < cutoff {
                            let _ = std::fs::remove_file(entry.path());
                        }
                    }
                }
            }
        }
    }
    let safe_name: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_name = if safe_name.trim_matches('.').is_empty() {
        "attachment".to_string()
    } else {
        safe_name.chars().take(80).collect()
    };
    let unique = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = format!("{unique}-{safe_name}");
    let target = dir.join(file_name);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.as_bytes())
        .map_err(|e| format!("Invalid image data: {e}"))?;
    std::fs::write(&target, bytes).map_err(|e| format!("Cannot save attachment: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn write_workspace_file_safe(
    workspace_path: String,
    relative_path: String,
    content: String,
) -> Result<(), String> {
    let root = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    let target = resolve_contained_path(&workspace_path, &relative_path)?;
    if target.is_dir() {
        return Err(format!("Cannot write file over directory: {relative_path}"));
    }
    let parent = target
        .parent()
        .ok_or_else(|| format!("Invalid parent directory for `{relative_path}`"))?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create parent directory for `{relative_path}`: {e}"))?;
    let canonical_parent = std::fs::canonicalize(parent)
        .map_err(|e| format!("Failed to resolve parent directory: {e}"))?;
    if !canonical_parent.starts_with(&root) {
        return Err(format!(
            "Refusing to write outside workspace: {relative_path}"
        ));
    }
    let file_name = target
        .file_name()
        .ok_or_else(|| format!("Invalid file name in `{relative_path}`"))?;
    let final_path = canonical_parent.join(file_name);
    atomic_write_bytes(&final_path, content.as_bytes())
        .map_err(|e| format!("Failed to write `{relative_path}`: {e}"))
}

/// Writes a user-chosen export file (the Markdown transcript saved through the
/// native save dialog). The path comes from that dialog, so any location is
/// allowed; the payload is size-capped and written atomically.
#[tauri::command]
fn write_export_file(path: String, content: String) -> Result<(), String> {
    const MAX_EXPORT_BYTES: usize = 8 * 1024 * 1024;
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Export path is empty.".to_string());
    }
    if content.len() > MAX_EXPORT_BYTES {
        return Err("Export is too large to save (limit 8 MB).".to_string());
    }
    let target = PathBuf::from(trimmed);
    if target.is_dir() {
        return Err("Export path is a directory.".to_string());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create export folder: {e}"))?;
        }
    }
    atomic_write_bytes(&target, content.as_bytes())
        .map_err(|e| format!("Failed to write export file: {e}"))
}

#[tauri::command]
fn delete_workspace_file_safe(workspace_path: String, relative_path: String) -> Result<(), String> {
    let target = resolve_contained_path(&workspace_path, &relative_path)?;
    if !target.exists() {
        return Ok(());
    }
    if !target.is_file() {
        return Err(format!("Refusing to delete non-file path: {relative_path}"));
    }
    std::fs::remove_file(&target).map_err(|e| format!("Failed to delete `{relative_path}`: {e}"))
}

/// Computes the canonical set of allowed `skills` parent directories for
/// user-global skills and (when given) this workspace's skills directories.
fn allowed_skill_roots(workspace_path: Option<&str>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(ws) = workspace_path.map(str::trim).filter(|s| !s.is_empty()) {
        for rel in skills::WORKSPACE_SKILL_DIRS {
            if let Ok(c) = std::fs::canonicalize(PathBuf::from(ws).join(rel)) {
                roots.push(c);
            }
        }
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        for rel in skills::WORKSPACE_SKILL_DIRS {
            if let Ok(c) = std::fs::canonicalize(PathBuf::from(&home).join(rel)) {
                roots.push(c);
            }
        }
    }
    roots
}

#[tauri::command]
async fn read_skill_file_safe(
    path: String,
    workspace_path: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let canonical = std::fs::canonicalize(&path)
            .map_err(|e| format!("Cannot resolve skill path `{path}`: {e}"))?;
        let is_skill_md = canonical
            .file_name()
            .map(|n| n.to_string_lossy().eq_ignore_ascii_case("SKILL.md"))
            .unwrap_or(false);
        if !is_skill_md {
            return Err("Refusing to read a file that is not named SKILL.md.".to_string());
        }
        // Must be exactly `<allowed skills root>/<single skill dir>/SKILL.md`
        // after canonicalization (blocks arbitrary `**/skills/**/SKILL.md` on disk).
        let skill_dir = canonical
            .parent()
            .ok_or_else(|| "Invalid skill file path.".to_string())?;
        let skills_root = skill_dir
            .parent()
            .ok_or_else(|| "Invalid skill file path.".to_string())?;
        if skill_dir.file_name().is_none() {
            return Err("Invalid skill directory.".to_string());
        }
        let roots = allowed_skill_roots(workspace_path.as_deref());
        if !roots.iter().any(|r| r == skills_root) {
            return Err(
                "Refusing to read SKILL.md outside known workspace or user-global skill directories."
                    .to_string(),
            );
        }
        let meta = std::fs::metadata(&canonical).map_err(|e| format!("Cannot stat skill file: {e}"))?;
        if !meta.is_file() || meta.len() > 256_000 {
            return Err("Skill file is missing or exceeds size limit.".to_string());
        }
        std::fs::read_to_string(&canonical).map_err(|e| format!("Failed to read skill file: {e}"))
    })
    .await
    .map_err(|e| format!("Skill read task failed: {e}"))?
}

fn resolve_contained_parent_target(
    workspace_path: &str,
    relative_path: &str,
    allow_root: bool,
) -> Result<(PathBuf, PathBuf), String> {
    let normalized = relative_path.trim().replace('\\', "/");
    if is_git_metadata_path(&normalized) {
        return Err(format!(
            "Access to `.git` metadata is blocked: {relative_path}"
        ));
    }
    let root = std::fs::canonicalize(workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    if allow_root && (normalized.is_empty() || normalized == ".") {
        return Ok((root.clone(), root));
    }
    if normalized.is_empty() || normalized == "." || normalized.starts_with('/') {
        return Err(format!(
            "Invalid workspace-relative path: `{relative_path}`"
        ));
    }
    let first_seg = normalized.split('/').next().unwrap_or("");
    let rel = Path::new(&normalized);
    if first_seg.contains(':')
        || rel.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::Prefix(_)
                    | std::path::Component::RootDir
            )
        })
    {
        return Err(format!(
            "Invalid relative path (outside workspace rejected): {relative_path}"
        ));
    }
    let target = root.join(rel);
    let parent = target
        .parent()
        .ok_or_else(|| format!("Missing parent directory for `{relative_path}`"))?;
    let canonical_parent = std::fs::canonicalize(parent)
        .map_err(|e| format!("Parent directory does not exist for `{relative_path}`: {e}"))?;
    if !canonical_parent.starts_with(&root) {
        return Err(format!(
            "Refusing to access path outside workspace: {relative_path}"
        ));
    }
    Ok((root, target))
}

#[tauri::command]
async fn create_workspace_entry(
    workspace_path: String,
    relative_path: String,
    is_dir: bool,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (_, target) = resolve_contained_parent_target(&workspace_path, &relative_path, false)?;
        match std::fs::symlink_metadata(&target) {
            Ok(_) => return Err(format!("`{relative_path}` already exists.")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!("Failed to inspect `{relative_path}`: {error}"));
            }
        }
        let parent = target
            .parent()
            .ok_or_else(|| "Invalid parent directory.".to_string())?;
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent folder for `{relative_path}`: {e}"))?;
        // Re-verify canonical containment after parent creation (guards against races).
        let canon_parent = std::fs::canonicalize(parent)
            .map_err(|e| format!("Cannot resolve parent for `{relative_path}`: {e}"))?;
        let canon_root = std::fs::canonicalize(&workspace_path)
            .map_err(|e| format!("Cannot resolve workspace: {e}"))?;
        if !canon_parent.starts_with(&canon_root) {
            return Err(format!("Path escapes workspace: `{relative_path}`"));
        }
        if is_dir {
            std::fs::create_dir(&target)
                .map_err(|e| format!("Failed to create folder `{relative_path}`: {e}"))?;
        } else {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|e| format!("Failed to create file `{relative_path}`: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Create entry task failed: {e}"))?
}

#[tauri::command]
async fn rename_workspace_entry(
    workspace_path: String,
    old_relative_path: String,
    new_relative_path: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (root, old_target) =
            resolve_contained_parent_target(&workspace_path, &old_relative_path, false)?;
        if !old_target.exists() {
            return Err(format!("`{old_relative_path}` does not exist."));
        }
        let (_, new_target) =
            resolve_contained_parent_target(&workspace_path, &new_relative_path, false)?;
        if new_target == root || new_target == old_target {
            if new_target == old_target {
                return Ok(());
            }
            return Err("Refusing to overwrite workspace root.".to_string());
        }
        if new_target.starts_with(&old_target) {
            return Err("Cannot move a folder inside itself.".to_string());
        }
        if new_target.exists() {
            return Err(format!("Destination `{new_relative_path}` already exists."));
        }
        if let Some(p) = new_target.parent() {
            std::fs::create_dir_all(p)
                .map_err(|e| format!("Failed to create destination folder: {e}"))?;
            let canon_parent = std::fs::canonicalize(p)
                .map_err(|e| format!("Cannot resolve destination folder: {e}"))?;
            if !canon_parent.starts_with(&root) {
                return Err("Destination escapes workspace.".to_string());
            }
        }
        std::fs::rename(&old_target, &new_target).map_err(|e| {
            format!("Failed to rename `{old_relative_path}` to `{new_relative_path}`: {e}")
        })
    })
    .await
    .map_err(|e| format!("Rename task failed: {e}"))?
}

#[tauri::command]
async fn delete_workspace_entry_safe(
    workspace_path: String,
    relative_path: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (_, target) = resolve_contained_parent_target(&workspace_path, &relative_path, false)?;
        let meta = std::fs::symlink_metadata(&target)
            .map_err(|e| format!("Cannot access `{relative_path}`: {e}"))?;
        if meta.file_type().is_symlink() || meta.is_file() {
            std::fs::remove_file(&target)
                .map_err(|e| format!("Failed to delete `{relative_path}`: {e}"))?;
        } else if meta.is_dir() {
            // Rust std remove_dir_all does not traverse symlinks inside the tree.
            std::fs::remove_dir_all(&target)
                .map_err(|e| format!("Failed to delete folder `{relative_path}`: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Delete task failed: {e}"))?
}

#[tauri::command]
async fn reveal_workspace_path_in_os(
    workspace_path: String,
    relative_path: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (_, target) = resolve_contained_parent_target(&workspace_path, &relative_path, true)?;
        if !target.exists() {
            return Err(format!("`{relative_path}` does not exist."));
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg("-R")
                .arg(&target)
                .spawn()
                .map_err(|e| format!("Failed to open Finder: {e}"))?;
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("explorer")
                .arg(format!("/select,{}", target.to_string_lossy()))
                .creation_flags(0x08000000)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let dir = if target.is_dir() {
                target.clone()
            } else {
                target
                    .parent()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| target.clone())
            };
            std::process::Command::new("xdg-open")
                .arg(&dir)
                .spawn()
                .map_err(|e| format!("Failed to open file manager (xdg-open): {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Reveal task failed: {e}"))?
}

#[tauri::command]
fn revert_workspace_file(
    workspace_path: String,
    relative_path: String,
    original_content: String,
    delete_file: bool,
    original_base64: Option<String>,
) -> Result<(), String> {
    let target = resolve_contained_path(&workspace_path, &relative_path)?;
    if delete_file {
        if target.is_file() {
            std::fs::remove_file(&target)
                .map_err(|e| format!("Failed to remove `{relative_path}`: {e}"))?;
        }
        return Ok(());
    }

    if let Some(parent) = target.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| {
                format!("Failed to recreate parent directory for `{relative_path}`: {e}")
            })?;
        }
    }
    let bytes = if let Some(b64) = original_base64.as_deref().filter(|s| !s.is_empty()) {
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Invalid original base64 for `{relative_path}`: {e}"))?
    } else {
        original_content.into_bytes()
    };
    atomic_write_bytes(&target, &bytes)
        .map_err(|e| format!("Failed to restore `{relative_path}`: {e}"))
}

/// Shows a native desktop notification. Called when a turn finishes while the
/// window is unfocused; the UI handles switching to the thread on window focus.
#[tauri::command]
fn notify_desktop(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    let title = title.trim();
    let body = body.trim();
    if title.is_empty() && body.is_empty() {
        return Ok(());
    }
    app.notification()
        .builder()
        .title(if title.is_empty() {
            "NexusAgent"
        } else {
            title
        })
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

/// Logical size of the primary monitor (falls back to 1920x1080).
fn primary_screen_size(app: &tauri::App) -> (f64, f64) {
    match app.primary_monitor() {
        Ok(Some(monitor)) => {
            let scale = monitor.scale_factor();
            if scale > 0.0 {
                (
                    monitor.size().width as f64 / scale,
                    monitor.size().height as f64 / scale,
                )
            } else {
                (1920.0, 1080.0)
            }
        }
        _ => (1920.0, 1080.0),
    }
}

/// Logical size/position of the main window, or `None` while maximized so a
/// maximized frame never overwrites the restored window size.
fn current_window_bounds(window: &tauri::WebviewWindow) -> Option<window_state::WindowBounds> {
    if window.is_maximized().unwrap_or(false) {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    if scale <= 0.0 {
        return None;
    }
    let size = window.inner_size().ok()?;
    let position = window.outer_position().ok();
    Some(window_state::WindowBounds {
        width: size.width as f64 / scale,
        height: size.height as f64 / scale,
        x: position.map(|p| p.x as f64 / scale),
        y: position.map(|p| p.y as f64 / scale),
    })
}

/// Persists the window bounds on move/resize (throttled) and on close.
fn watch_window_bounds(window: &tauri::WebviewWindow, data_dir: PathBuf) {
    let win = window.clone();
    let last_save = std::sync::Arc::new(std::sync::Mutex::new(std::time::Instant::now()));
    window.on_window_event(move |event| {
        let due = match event {
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => true,
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
                let Ok(mut guard) = last_save.lock() else {
                    return;
                };
                if guard.elapsed() < std::time::Duration::from_millis(500) {
                    return;
                }
                *guard = std::time::Instant::now();
                true
            }
            _ => false,
        };
        if !due {
            return;
        }
        if let Some(bounds) = current_window_bounds(&win) {
            window_state::save_bounds(&data_dir, bounds);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let artifact_store = ArtifactStore::default();
    let artifact_protocol_store = artifact_store.clone();
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("artifact", move |_ctx, request| {
            artifact_preview::handle_artifact_protocol(&artifact_protocol_store, &request)
        })
        .manage(artifact_store)
        .manage(CliRunnerState::default())
        .manage(McpClientState::default())
        .manage(ShellRunnerState::default())
        .manage(ApiHttpState::default())
        .manage(TerminalState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(handle_window_event)
        .setup(|app| {
            cli_runner::cleanup_stale_mcp_temp_files();
            let app_data_dir = app.path().app_data_dir().ok();
            // Fit the default window to the primary monitor so the composer is
            // never pushed off-screen on 768p laptops or small displays, and
            // restore the last saved size/position when it still fits the monitor.
            let (screen_width, screen_height) = primary_screen_size(app);
            let bounds = app_data_dir
                .as_deref()
                .and_then(|dir| window_state::load_bounds(dir, screen_width, screen_height))
                .unwrap_or_else(|| window_state::default_bounds(screen_width, screen_height));
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("NexusAgent")
            .inner_size(bounds.width, bounds.height)
            .min_inner_size(window_state::MIN_WIDTH, window_state::MIN_HEIGHT)
            .resizable(true);
            builder = match (bounds.x, bounds.y) {
                (Some(x), Some(y)) => builder.position(x, y),
                _ => builder.center(),
            };
            let window = builder
                .on_navigation(move |url| {
                    let scheme = url.scheme();
                    if matches!(scheme, "about" | "blob" | "data") {
                        return true;
                    }
                    if scheme == "tauri" || url.host_str() == Some("tauri.localhost") {
                        return true;
                    }
                    // Isolated artifact preview iframe (registered `artifact` protocol;
                    // Windows/WebView2 serves it as http://artifact.localhost). Let the
                    // iframe load it; its own CSP blocks network access and it runs in
                    // an opaque sandboxed origin.
                    if scheme == "artifact" || url.host_str() == Some("artifact.localhost") {
                        return true;
                    }
                    if matches!(url.host_str(), Some("localhost") | Some("127.0.0.1"))
                        && (cfg!(dev) || url.port() == Some(1420))
                    {
                        return true;
                    }
                    if scheme == "http" || scheme == "https" {
                        let _ = open_external_url(url.as_str());
                    }
                    false
                })
                .build()?;
            if let Some(dir) = app_data_dir {
                watch_window_bounds(&window, dir);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_workspace,
            list_workspace_dir_children,
            get_runtime_info,
            publish_artifact_preview,
            read_workspace_file_safe,
            read_workspace_file_bytes_base64,
            read_external_file,
            save_temp_attachment,
            write_workspace_file_safe,
            write_export_file,
            remote_access_status,
            remote_access_start,
            remote_access_stop,
            remote_access_set_state,
            delete_workspace_file_safe,
            read_skill_file_safe,
            revert_workspace_file,
            create_workspace_entry,
            rename_workspace_entry,
            delete_workspace_entry_safe,
            reveal_workspace_path_in_os,
            open_external_url_safe,
            detect_cli_tools,
            detect_cli_status,
            launch_cli_logout,
            web_fetch_url,
            web_search_query,
            plan_cli_installs,
            install_cli_tool,
            cancel_cli_install,
            fetch_cli_usage,
            launch_cli_login,
            preview_cli_invocations,
            run_agent_cli,
            cancel_agent_cli,
            resolve_cli_approval,
            get_keychain_status,
            set_api_key,
            get_api_key,
            delete_api_key,
            mcp_test_server,
            mcp_list_tools,
            mcp_call_tool,
            mcp_disconnect,
            mcp_disconnect_all,
            agent_search_files,
            notify_desktop,
            agent_run_command,
            cancel_agent_shell,
            list_workspace_skills,
            list_custom_agents,
            api_http_fetch,
            cancel_api_http_fetch,
            set_allowed_api_origins,
            terminal_spawn,
            terminal_write,
            terminal_resize,
            terminal_kill,
            git_status,
            git_file_diff,
            git_stage,
            git_unstage,
            git_commit,
            git_branches,
            git_checkout_branch,
            git_worktree_add,
            git_worktree_list,
            git_worktree_remove,
            github_identity,
            github_set_token,
            github_clear_token,
            github_repo,
            github_fetch,
            github_push,
            github_pr_list,
            github_pr_create,
            github_pr_merge,
            github_pr_review,
            github_pr_checks,
            github_pr_comments,
            github_pr_conversation_comments,
            github_pr_comment,
            github_issue_list,
            github_issue_create,
            github_issue_comment,
            set_background_mode,
            get_background_mode,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NexusAgent");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let mcp_state = app_handle.state::<McpClientState>().inner().clone();
            let cli_state = app_handle.state::<CliRunnerState>().inner().clone();
            app_handle.state::<TerminalState>().inner().shutdown_all();
            tauri::async_runtime::block_on(async move {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), async {
                    tokio::join!(mcp_state.shutdown_all(), cli_state.shutdown_all());
                })
                .await;
            });
        }
    });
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
        let dir = std::env::temp_dir().join(format!("nexus_agent_lib_{label}_{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn read_external_file_inlines_text_and_images_and_flags_binaries() {
        let dir = make_temp_dir("external");
        let text_path = dir.join("notes.md");
        std::fs::write(&text_path, "hello attachment").unwrap();
        let info = read_external_file(text_path.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(info.kind, "text");
        assert_eq!(info.text.as_deref(), Some("hello attachment"));
        assert_eq!(info.mime_type.as_deref(), Some("text/markdown"));

        let png_path = dir.join("pixel.png");
        std::fs::write(&png_path, [0x89u8, b'P', b'N', b'G', 1, 2, 3]).unwrap();
        let info = read_external_file(png_path.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(info.kind, "image");
        assert!(info.base64.is_some());
        assert_eq!(info.mime_type.as_deref(), Some("image/png"));

        let pdf_path = dir.join("report.pdf");
        std::fs::write(&pdf_path, b"%PDF-1.4\n%test\n").unwrap();
        let info = read_external_file(pdf_path.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(info.kind, "document");
        assert!(info.base64.is_some());
        assert_eq!(info.mime_type.as_deref(), Some("application/pdf"));

        let docx_path = dir.join("memo.docx");
        std::fs::write(&docx_path, [0x50u8, 0x4b, 3, 4]).unwrap();
        let info = read_external_file(docx_path.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(info.kind, "document");
        assert_eq!(
            info.mime_type.as_deref(),
            Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        );

        let video_path = dir.join("clip.mp4");
        std::fs::write(&video_path, [0u8, 0, 0, 1, 2, 3]).unwrap();
        let info = read_external_file(video_path.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(info.kind, "binary");
        assert!(info.text.is_none());
        assert!(info.base64.is_none());
        assert_eq!(info.mime_type.as_deref(), Some("video/mp4"));

        let missing = read_external_file(dir.join("nope.txt").to_string_lossy().to_string(), None);
        assert!(missing.is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_temp_attachment_writes_unique_sanitized_files() {
        let first = save_temp_attachment("my photo.png".into(), "AAAA".into()).unwrap();
        let second = save_temp_attachment("my photo.png".into(), "AAAA".into()).unwrap();
        assert_ne!(first, second);
        let path = PathBuf::from(&first);
        assert!(path.exists());
        assert_eq!(std::fs::read(&path).unwrap(), vec![0, 0, 0]);
        assert!(path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .ends_with("my_photo.png"));
        let _ = std::fs::remove_file(&first);
        let _ = std::fs::remove_file(&second);
        assert!(save_temp_attachment("x.png".into(), "not base64!!".into()).is_err());
    }

    /// The renderer types the result of `read_external_file` as `LocalFileInput`,
    /// whose field is `mimeType`. A snake_case payload silently left `mimeType`
    /// undefined, so every image picked through the native dialog was sent to the
    /// model as `image/png` regardless of its real type.
    #[test]
    fn read_external_file_serializes_camel_case_for_the_renderer() {
        let dir = make_temp_dir("external_contract");
        let jpeg_path = dir.join("photo.jpg");
        std::fs::write(&jpeg_path, [0xFFu8, 0xD8, 0xFF, 0xE0]).unwrap();
        let info = read_external_file(jpeg_path.to_string_lossy().to_string(), None).unwrap();
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["mimeType"], "image/jpeg");
        assert!(json.get("mime_type").is_none());
        assert_eq!(json["kind"], "image");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_external_file_rejects_oversize_images_and_documents() {
        let dir = make_temp_dir("external_caps");

        let big_image = dir.join("huge.png");
        std::fs::write(&big_image, vec![0u8; 1_800_001]).unwrap();
        let err = read_external_file(big_image.to_string_lossy().to_string(), None)
            .err()
            .expect("an oversize image must be refused");
        assert!(err.contains("too large"), "unexpected error: {err}");
        // The reported size and the limit are different numbers; assert both so a
        // change to the size formatting cannot pass.
        assert!(err.contains("1.7 MB"), "unexpected error: {err}");
        assert!(err.contains("max 1.8 MB"), "unexpected error: {err}");

        let big_pdf = dir.join("huge.pdf");
        std::fs::write(&big_pdf, vec![0u8; 10_000_001]).unwrap();
        let err = read_external_file(big_pdf.to_string_lossy().to_string(), None)
            .err()
            .expect("an oversize document must be refused");
        assert!(err.contains("too large"), "unexpected error: {err}");
        assert!(err.contains("9.5 MB"), "unexpected error: {err}");
        assert!(err.contains("max 10 MB"), "unexpected error: {err}");

        // Text over the caller's limit is not inlined — it degrades to metadata.
        let big_text = dir.join("big.log");
        std::fs::write(&big_text, "x".repeat(4096)).unwrap();
        let info = read_external_file(big_text.to_string_lossy().to_string(), Some(1024)).unwrap();
        assert_eq!(info.kind, "binary");
        assert!(info.text.is_none());

        let dir_path = dir.clone();
        assert!(read_external_file(dir_path.to_string_lossy().to_string(), None).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_export_file_writes_content_and_creates_missing_folders() {
        let dir = make_temp_dir("export_ok");
        let target = dir.join("nested").join("deeper").join("thread.md");
        write_export_file(
            target.to_string_lossy().to_string(),
            "# Thread\n\nbody\n".to_string(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "# Thread\n\nbody\n"
        );

        // Overwriting an existing export replaces it wholesale.
        write_export_file(target.to_string_lossy().to_string(), "second".to_string()).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "second");

        // No temporary file from the atomic write is left behind.
        let leftovers: Vec<String> = std::fs::read_dir(target.parent().unwrap())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name != "thread.md")
            .collect();
        assert!(leftovers.is_empty(), "unexpected leftovers: {leftovers:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_export_file_refuses_empty_paths_directories_and_oversize_payloads() {
        let dir = make_temp_dir("export_refusals");

        assert_eq!(
            write_export_file("   ".to_string(), "x".to_string()).unwrap_err(),
            "Export path is empty."
        );

        let err =
            write_export_file(dir.to_string_lossy().to_string(), "x".to_string()).unwrap_err();
        assert_eq!(err, "Export path is a directory.");

        let target = dir.join("too-big.md");
        let oversize = "a".repeat(8 * 1024 * 1024 + 1);
        let err = write_export_file(target.to_string_lossy().to_string(), oversize).unwrap_err();
        assert!(err.contains("too large"), "unexpected error: {err}");
        assert!(
            !target.exists(),
            "an oversize export must not create a file"
        );

        // Exactly at the limit is still allowed.
        let at_limit = "a".repeat(8 * 1024 * 1024);
        write_export_file(target.to_string_lossy().to_string(), at_limit).unwrap();
        assert_eq!(std::fs::metadata(&target).unwrap().len(), 8 * 1024 * 1024);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_prototype_freezing_disabled_for_monaco_startup() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["app"]["security"]["freezePrototype"].as_bool(),
            Some(false)
        );
    }

    #[test]
    fn ignores_build_and_vcs_entries() {
        assert!(should_ignore("node_modules", true));
        assert!(should_ignore(".git", true));
        assert!(!should_ignore("src", true));
        assert!(should_ignore(".DS_Store", false));
        assert!(!should_ignore("main.rs", false));
    }

    #[tokio::test]
    async fn scan_workspace_sorts_dirs_first_and_skips_ignored() {
        let root = make_temp_dir("scan");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("README.md"), "# Test").unwrap();
        std::fs::write(root.join("src/app.ts"), "export {};").unwrap();

        let nodes = scan_workspace(root.to_string_lossy().to_string(), Some(3))
            .await
            .unwrap();
        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["src", "README.md"]);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn read_skill_file_safe_restricts_to_known_skill_roots() {
        let root = make_temp_dir("skills");
        let ws = root.join("ws");
        std::fs::create_dir_all(ws.join(".claude/skills/my-skill")).unwrap();
        std::fs::create_dir_all(ws.join(".nexus/skills/nexus-skill")).unwrap();
        std::fs::create_dir_all(ws.join("random/skills/evil")).unwrap();
        std::fs::create_dir_all(ws.join("nested/skills/deep/bad")).unwrap();
        std::fs::write(ws.join(".claude/skills/my-skill/SKILL.md"), "good skill").unwrap();
        std::fs::write(ws.join(".nexus/skills/nexus-skill/SKILL.md"), "nexus skill").unwrap();
        std::fs::write(ws.join("random/skills/evil/SKILL.md"), "evil skill").unwrap();

        let ws_str = ws.to_string_lossy().to_string();
        let good = read_skill_file_safe(
            ws.join(".claude/skills/my-skill/SKILL.md")
                .to_string_lossy()
                .to_string(),
            Some(ws_str.clone()),
        )
        .await;
        assert_eq!(good.unwrap(), "good skill");

        let nexus = read_skill_file_safe(
            ws.join(".nexus/skills/nexus-skill/SKILL.md")
                .to_string_lossy()
                .to_string(),
            Some(ws_str.clone()),
        )
        .await;
        assert_eq!(nexus.unwrap(), "nexus skill");

        // Arbitrary `/skills/` directory not under a known skill root is rejected.
        let evil = read_skill_file_safe(
            ws.join("random/skills/evil/SKILL.md")
                .to_string_lossy()
                .to_string(),
            Some(ws_str.clone()),
        )
        .await;
        assert!(evil.is_err());

        // Nested non-immediate child of a known skills dir is rejected.
        let nested = read_skill_file_safe(
            ws.join("nested/skills/deep/bad/SKILL.md")
                .to_string_lossy()
                .to_string(),
            Some(ws_str.clone()),
        )
        .await;
        assert!(nested.is_err());

        // Non-SKILL.md file inside a valid skill folder is rejected.
        std::fs::write(ws.join(".claude/skills/my-skill/helper.md"), "helper").unwrap();
        let helper = read_skill_file_safe(
            ws.join(".claude/skills/my-skill/helper.md")
                .to_string_lossy()
                .to_string(),
            Some(ws_str),
        )
        .await;
        assert!(helper.is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn runtime_info_has_flat_expected_keys() {
        let info = get_runtime_info();
        assert_eq!(
            info.get("cliWrappersSupported").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert_eq!(
            info.get("mcpSupported").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert!(info.get("os").and_then(|v| v.as_str()).is_some());
        assert!(info.get("arch").and_then(|v| v.as_str()).is_some());
    }

    #[test]
    fn revert_workspace_file_restores_deletes_and_blocks_traversal() {
        let root = make_temp_dir("revert");
        let root_str = root.to_string_lossy().to_string();

        assert!(revert_workspace_file(
            root_str.clone(),
            "../escape.txt".to_string(),
            "nope".to_string(),
            false,
            None,
        )
        .is_err());

        let file = root.join("src/example.txt");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "modified").unwrap();

        revert_workspace_file(
            root_str.clone(),
            "src/example.txt".to_string(),
            "original".to_string(),
            false,
            None,
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "original");

        revert_workspace_file(
            root_str.clone(),
            "src/example.txt".to_string(),
            String::new(),
            false,
            Some("AAEC/w==".to_string()),
        )
        .unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), vec![0u8, 1, 2, 255]);

        revert_workspace_file(
            root_str,
            "src/example.txt".to_string(),
            String::new(),
            true,
            None,
        )
        .unwrap();
        assert!(!file.exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn git_metadata_paths_are_blocked_for_reads_writes_and_tree_ops() {
        let root = make_temp_dir("gitguard");
        let root_str = root.to_string_lossy().to_string();
        std::fs::create_dir_all(root.join(".git/hooks")).unwrap();
        std::fs::write(root.join(".git/config"), "[core]\n").unwrap();
        std::fs::write(root.join("a.txt"), "hello").unwrap();

        assert!(
            write_workspace_file_safe(root_str.clone(), ".git/config".into(), "x".into()).is_err()
        );
        assert!(write_workspace_file_safe(
            root_str.clone(),
            ".git/hooks/pre-commit".into(),
            "x".into()
        )
        .is_err());
        assert!(
            write_workspace_file_safe(root_str.clone(), ".GIT/config".into(), "x".into()).is_err()
        );
        assert!(
            write_workspace_file_safe(root_str.clone(), "sub/.git/config".into(), "x".into())
                .is_err()
        );
        assert!(read_workspace_file_safe(root_str.clone(), ".git/config".into(), None).is_err());
        assert!(
            read_workspace_file_bytes_base64(root_str.clone(), ".git/config".into(), None).is_err()
        );
        assert!(delete_workspace_file_safe(root_str.clone(), ".git/config".into()).is_err());
        assert!(
            create_workspace_entry(root_str.clone(), ".git/hooks/pre-commit".into(), false)
                .await
                .is_err()
        );
        assert!(
            rename_workspace_entry(root_str.clone(), "a.txt".into(), ".git/config".into())
                .await
                .is_err()
        );
        assert!(delete_workspace_entry_safe(root_str.clone(), ".git".into())
            .await
            .is_err());

        // Lookalike names remain writable.
        write_workspace_file_safe(root_str, ".gitignore".into(), "node_modules\n".into()).unwrap();
        assert!(root.join(".gitignore").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn create_workspace_entry_does_not_follow_dangling_symlinks() {
        use std::os::unix::fs::symlink;

        let root = make_temp_dir("dangling_symlink");
        let workspace = root.join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        let outside = root.join("outside.txt");
        symlink(&outside, workspace.join("escape.txt")).unwrap();

        let result = create_workspace_entry(
            workspace.to_string_lossy().to_string(),
            "escape.txt".into(),
            false,
        )
        .await;

        assert!(result.is_err());
        assert!(std::fs::symlink_metadata(workspace.join("escape.txt")).is_ok());
        assert!(!outside.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn safe_file_io_rejects_traversal_absolute_and_binary() {
        let root = make_temp_dir("safeio");
        let root_str = root.to_string_lossy().to_string();

        write_workspace_file_safe(
            root_str.clone(),
            "nested/deep/hello.txt".to_string(),
            "hello text".to_string(),
        )
        .unwrap();
        assert_eq!(
            read_workspace_file_safe(root_str.clone(), "nested/deep/hello.txt".to_string(), None)
                .unwrap(),
            "hello text"
        );

        for bad in [
            "../out.txt",
            "/abs.txt",
            "C:/escape.txt",
            "sub/../../out.txt",
        ] {
            assert!(
                write_workspace_file_safe(root_str.clone(), bad.to_string(), "x".into()).is_err(),
                "allowed {bad}"
            );
        }

        std::fs::write(root.join("bin.dat"), [0x41u8, 0x00, 0x42]).unwrap();
        assert!(read_workspace_file_safe(root_str.clone(), "bin.dat".to_string(), None).is_err());

        // UTF-16LE BOM (PowerShell `>` redirection default on Windows).
        let mut u16le = vec![0xFF, 0xFE];
        for u in "hello utf16\n".encode_utf16() {
            u16le.extend_from_slice(&u.to_le_bytes());
        }
        std::fs::write(root.join("ps_out.txt"), &u16le).unwrap();
        assert_eq!(
            read_workspace_file_safe(root_str.clone(), "ps_out.txt".to_string(), None).unwrap(),
            "hello utf16\n"
        );

        // UTF-16BE BOM.
        let mut u16be = vec![0xFE, 0xFF];
        for u in "be text".encode_utf16() {
            u16be.extend_from_slice(&u.to_be_bytes());
        }
        std::fs::write(root.join("be.txt"), &u16be).unwrap();
        assert_eq!(
            read_workspace_file_safe(root_str.clone(), "be.txt".to_string(), None).unwrap(),
            "be text"
        );

        // No leftover temp files after atomic writes.
        assert!(!std::fs::read_dir(&root)
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains("nexus-atomic")));

        let _ = std::fs::remove_dir_all(&root);
    }
}
