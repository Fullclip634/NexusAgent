mod agent_tools;
mod artifact_preview;
mod cli_runner;
mod keyring_store;
mod mcp_client;
mod skills;
mod workspace_diff;

use agent_tools::{agent_run_command, agent_search_files, cancel_agent_shell, ShellRunnerState};
use artifact_preview::{publish_artifact_preview, ArtifactStore};
use base64::Engine;
use cli_runner::{
    cancel_agent_cli, detect_cli_tools, launch_cli_login, preview_cli_invocations, run_agent_cli,
    CliRunnerState,
};
use keyring_store::{delete_api_key, get_api_key, get_keychain_status, set_api_key};
use mcp_client::{
    mcp_call_tool, mcp_disconnect, mcp_disconnect_all, mcp_list_tools, mcp_test_server,
    McpClientState,
};
use serde::Serialize;
use skills::list_workspace_skills;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;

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
fn open_external_url(url: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(0x08000000)
            .spawn();
    }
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
    let depth_limit = max_depth.unwrap_or(8).min(32);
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

fn resolve_contained_path(workspace_path: &str, relative_path: &str) -> Result<PathBuf, String> {
    let normalized = relative_path.trim().replace('\\', "/");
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

#[tauri::command]
fn read_skill_file_safe(path: String) -> Result<String, String> {
    let canonical = std::fs::canonicalize(&path)
        .map_err(|e| format!("Cannot resolve skill path `{path}`: {e}"))?;
    let is_skill_md = canonical
        .file_name()
        .map(|n| n.to_string_lossy().eq_ignore_ascii_case("SKILL.md"))
        .unwrap_or(false);
    let normalized = canonical.to_string_lossy().replace('\\', "/");
    if !is_skill_md || !normalized.contains("/skills/") {
        return Err("Refusing to read non-skill file outside SKILL.md directories.".to_string());
    }
    let meta = std::fs::metadata(&canonical).map_err(|e| format!("Cannot stat skill file: {e}"))?;
    if !meta.is_file() || meta.len() > 256_000 {
        return Err("Skill file is missing or exceeds size limit.".to_string());
    }
    std::fs::read_to_string(&canonical).map_err(|e| format!("Failed to read skill file: {e}"))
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
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(|app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("NexusAgent")
            .inner_size(1360.0, 860.0)
            .min_inner_size(960.0, 620.0)
            .resizable(true)
            .center()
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
                    open_external_url(url.as_str());
                }
                false
            })
            .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_workspace,
            list_workspace_dir_children,
            get_runtime_info,
            publish_artifact_preview,
            read_workspace_file_safe,
            read_workspace_file_bytes_base64,
            write_workspace_file_safe,
            delete_workspace_file_safe,
            read_skill_file_safe,
            revert_workspace_file,
            detect_cli_tools,
            launch_cli_login,
            preview_cli_invocations,
            run_agent_cli,
            cancel_agent_cli,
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
            agent_run_command,
            cancel_agent_shell,
            list_workspace_skills,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NexusAgent");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let state = app_handle.state::<McpClientState>().inner().clone();
            tauri::async_runtime::block_on(async move {
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(2), state.shutdown_all())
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

    fn parse_plugin_url_pattern(
        s: &str,
    ) -> Result<urlpattern::UrlPattern, urlpattern::quirks::Error> {
        // Mirrors tauri-plugin-http-2.10.0 `src/scope.rs` `parse_url_pattern` exactly.
        let mut init =
            urlpattern::UrlPatternInit::parse_constructor_string::<regex::Regex>(s, None)?;
        if init.search.as_ref().map(|p| p.is_empty()).unwrap_or(true) {
            init.search.replace("*".to_string());
        }
        if init.hash.as_ref().map(|p| p.is_empty()).unwrap_or(true) {
            init.hash.replace("*".to_string());
        }
        if init
            .pathname
            .as_ref()
            .map(|p| p.is_empty() || p == "/")
            .unwrap_or(true)
        {
            init.pathname.replace("*".to_string());
        }
        urlpattern::UrlPattern::parse(init, Default::default())
    }

    #[test]
    fn http_capability_patterns_parse_and_match_expected_hosts() {
        let raw = include_str!("../capabilities/default.json");
        let value: serde_json::Value = serde_json::from_str(raw).unwrap();
        let permissions = value["permissions"].as_array().unwrap();
        let http_entry = permissions
            .iter()
            .find(|p| p.get("identifier").and_then(|v| v.as_str()) == Some("http:default"))
            .expect("http:default capability present");
        let allow = http_entry["allow"].as_array().unwrap();
        let mut patterns = Vec::new();
        for item in allow {
            let url_str = item["url"].as_str().unwrap();
            let pat = parse_plugin_url_pattern(url_str)
                .unwrap_or_else(|e| panic!("Invalid URL pattern `{url_str}`: {e:?}"));
            patterns.push(pat);
        }
        use urlpattern::UrlPatternMatchInput;
        let allowed = |u: &str| {
            let url = url::Url::parse(u).unwrap();
            patterns.iter().any(|p| {
                p.test(UrlPatternMatchInput::Url(url.clone()))
                    .unwrap_or(false)
            })
        };
        assert!(allowed("https://api.anthropic.com/v1/messages"));
        assert!(allowed("https://api.openai.com/v1/chat/completions"));
        assert!(allowed("http://localhost:11434/api/tags"));
        assert!(allowed("http://127.0.0.1:8080/v1/chat/completions"));
        assert!(!allowed("http://evil.example.com/v1/chat/completions"));
        // Root cause of P0-1: urlpattern 0.6 rejects bracketed IPv6 literals; none may appear in capability scopes.
        assert!(parse_plugin_url_pattern("http://[::1]:*").is_err());
        assert!(parse_plugin_url_pattern("http://[::1]/*").is_err());
        assert!(!raw.contains("[::1]"));
    }

    /// Executes the real `tauri-plugin-http` IPC commands through a mock Tauri app
    /// built with the real `tauri.conf.json` + `capabilities/default.json` ACL, against
    /// a real loopback HTTP server. Catches capability scope deserialization failures
    /// (P0-1) and verifies allowed loopback traffic works end-to-end.
    #[test]
    fn plugin_http_scope_deserializes_and_fetches_loopback_over_ipc() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
        use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
        use tauri::webview::InvokeRequest;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            listener
                .set_nonblocking(true)
                .expect("set listener nonblocking");
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
            let mut served = 0u32;
            while served < 1 && std::time::Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut buf = [0u8; 2048];
                        let _ = stream.read(&mut buf);
                        let body = b"nexus-http-scope-ok";
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = stream.write_all(head.as_bytes());
                        let _ = stream.write_all(body);
                        let _ = stream.flush();
                        served += 1;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                    Err(_) => break,
                }
            }
            assert_eq!(
                served, 1,
                "loopback server must receive exactly one request"
            );
        });

        let app = mock_builder()
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_http::init())
            .plugin(tauri_plugin_shell::init())
            .plugin(tauri_plugin_store::Builder::default().build())
            .build(tauri::generate_context!())
            .expect("mock app builds with real capabilities");

        let webview = tauri::WebviewWindowBuilder::new(
            &app,
            "main",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .build()
        .expect("create main webview on mock app");

        // The local app origin is platform specific: `tauri://localhost` on Linux/macOS
        // and `http://tauri.localhost` on Windows. Derive it from the real webview so the
        // ACL check sees a local origin on every platform.
        let webview_origin = webview.url().expect("main webview url");

        let url = format!("http://127.0.0.1:{port}/v1/models");
        let client_config = serde_json::json!({
            "method": "GET",
            "url": url,
            "headers": [],
            "connectTimeout": 5000
        })
        .to_string();
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert(
            "client-config",
            tauri::http::HeaderValue::from_str(&client_config).unwrap(),
        );

        let fetch_res = get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: "plugin:http|fetch".to_string(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: webview_origin.clone(),
                body: InvokeBody::Raw(Vec::new()),
                headers,
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .unwrap_or_else(|e| panic!("plugin:http|fetch rejected by scope: {e}"));
        let InvokeResponseBody::Json(rid_json) = fetch_res else {
            panic!("expected JSON rid from fetch, got non-json");
        };
        let rid: u32 = serde_json::from_str(&rid_json).expect("rid is u32");

        let send_body = serde_json::json!({ "rid": rid }).to_string();
        let send_res = get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: "plugin:http|fetch_send".to_string(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: webview_origin.clone(),
                body: InvokeBody::Json(serde_json::from_str(&send_body).unwrap()),
                headers: tauri::http::HeaderMap::new(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .unwrap_or_else(|e| panic!("plugin:http|fetch_send failed: {e}"));
        let InvokeResponseBody::Json(meta_json) = send_res else {
            panic!("expected JSON metadata from fetch_send");
        };
        let meta: serde_json::Value = serde_json::from_str(&meta_json).unwrap();
        assert_eq!(
            meta["status"],
            serde_json::json!(200),
            "status meta: {meta}"
        );

        let read_res = get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: "plugin:http|fetch_read_body".to_string(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: webview_origin.clone(),
                body: InvokeBody::Json(serde_json::json!({ "rid": rid })),
                headers: tauri::http::HeaderMap::new(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .unwrap_or_else(|e| panic!("plugin:http|fetch_read_body failed: {e}"));
        let InvokeResponseBody::Raw(bytes) = read_res else {
            panic!("expected raw bytes from fetch_read_body");
        };
        let body_bytes: &[u8] = if bytes.last() == Some(&0) {
            &bytes[..bytes.len() - 1]
        } else {
            &bytes[..]
        };
        assert_eq!(body_bytes, b"nexus-http-scope-ok");

        // Non-allowed plain-HTTP public host must still be blocked by the capability scope.
        let bad_config = serde_json::json!({
            "method": "GET",
            "url": "http://evil.example.com/v1/models",
            "headers": [],
            "connectTimeout": 1000
        })
        .to_string();
        let mut bad_headers = tauri::http::HeaderMap::new();
        bad_headers.insert(
            "client-config",
            tauri::http::HeaderValue::from_str(&bad_config).unwrap(),
        );
        let bad_res = get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: "plugin:http|fetch".to_string(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: webview_origin.clone(),
                body: InvokeBody::Raw(Vec::new()),
                headers: bad_headers,
                invoke_key: INVOKE_KEY.to_string(),
            },
        );
        assert!(
            bad_res.is_err(),
            "disallowed plain-HTTP host should be denied"
        );

        let _ = server.join();
    }
}
