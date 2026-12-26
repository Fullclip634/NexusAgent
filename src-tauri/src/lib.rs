mod agent_tools;
mod artifact_preview;
mod cli_runner;
mod keyring_store;
mod mcp_client;
mod skills;

use agent_tools::{agent_run_command, agent_search_files, cancel_agent_shell, ShellRunnerState};
use artifact_preview::{publish_artifact_preview, ArtifactStore};
use cli_runner::{
    cancel_agent_cli, detect_cli_tools, launch_cli_login, run_agent_cli, CliRunnerState,
};
use keyring_store::{delete_api_key, get_api_key, get_keychain_status, set_api_key};
use mcp_client::{
    mcp_call_tool, mcp_disconnect, mcp_disconnect_all, mcp_list_tools, mcp_test_server,
    McpClientState,
};
use serde::Serialize;
use skills::list_workspace_skills;
use std::path::{Path, PathBuf};
use tauri::Manager;
use tauri_plugin_shell::ShellExt;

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

fn scan_dir(root: &Path, dir: &Path, depth: usize, max_depth: usize) -> Vec<WorkspaceNode> {
    if depth > max_depth {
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

            let relative_path = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");

            let children = if is_dir && depth < max_depth {
                Some(scan_dir(root, &path, depth + 1, max_depth))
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
    let depth_limit = max_depth.unwrap_or(4).min(8);
    tokio::task::spawn_blocking(move || scan_dir(&root_path, &root_path, 0, depth_limit))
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
        "mcpTransportSupported": true,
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
    if bytes.contains(&0) {
        return Err(format!(
            "Binary file cannot be read as text: {relative_path}"
        ));
    }
    String::from_utf8(bytes)
        .map_err(|e| format!("File is not valid UTF-8 text (`{relative_path}`): {e}"))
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
    std::fs::write(&final_path, content.as_bytes())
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
    std::fs::write(&target, original_content.as_bytes())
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
            let nav_handle = app.handle().clone();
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
                    let _ = nav_handle.shell().open(url.as_str(), None);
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
            write_workspace_file_safe,
            delete_workspace_file_safe,
            read_skill_file_safe,
            revert_workspace_file,
            detect_cli_tools,
            launch_cli_login,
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

    let _ = app.run(|app_handle, event| {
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
            info.get("mcpTransportSupported").and_then(|v| v.as_bool()),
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
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "original");

        revert_workspace_file(root_str, "src/example.txt".to_string(), String::new(), true)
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
        assert!(read_workspace_file_safe(root_str, "bin.dat".to_string(), None).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}
