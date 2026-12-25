mod agent_tools;
mod cli_runner;
mod keyring_store;
mod mcp_client;
mod skills;

use agent_tools::{agent_run_command, agent_search_files};
use skills::list_workspace_skills;
use cli_runner::{
    cancel_agent_cli, detect_cli_tools, launch_cli_login, run_agent_cli, CliRunnerState,
};
use keyring_store::{delete_api_key, get_api_key, get_keychain_status, set_api_key};
use mcp_client::{
    mcp_call_tool, mcp_disconnect, mcp_disconnect_all, mcp_list_tools, mcp_test_server,
    McpClientState,
};
use tauri::Manager;
use serde::Serialize;
use std::path::{Path, PathBuf};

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

/// Scans a workspace folder up to `max_depth` levels, skipping build/VCS artifacts.
#[tauri::command]
fn scan_workspace(root: String, max_depth: Option<usize>) -> Result<Vec<WorkspaceNode>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.exists() {
        return Err(format!("Workspace path does not exist: {root}"));
    }
    if !root_path.is_dir() {
        return Err(format!("Workspace path is not a directory: {root}"));
    }
    let depth_limit = max_depth.unwrap_or(4).min(8);
    Ok(scan_dir(&root_path, &root_path, 0, depth_limit))
}

/// Returns basic runtime information for the settings diagnostics panel.
#[tauri::command]
fn get_runtime_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "version": env!("CARGO_PKG_VERSION"),
        "cliWrappersSupported": true,
        "mcpTransportSupported": true
    })
}

fn resolve_contained_path(workspace_path: &str, relative_path: &str) -> Result<PathBuf, String> {
    let normalized = relative_path.replace('\\', "/");
    let rel = Path::new(&normalized);
    if normalized.starts_with('/')
        || rel
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::Prefix(_)))
    {
        return Err(format!(
            "Invalid relative path (outside workspace rejected): {relative_path}"
        ));
    }

    let root = std::fs::canonicalize(workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    let target = root.join(rel);

    // If target exists, verify its resolved path stays within workspace root (guards symlinks).
    if target.exists() {
        let canonical_target = std::fs::canonicalize(&target)
            .map_err(|e| format!("Unable to resolve target path `{relative_path}`: {e}"))?;
        if !canonical_target.starts_with(&root) {
            return Err(format!(
                "Refusing to modify path outside workspace: {relative_path}"
            ));
        }
        return Ok(canonical_target);
    }

    let mut ancestor = target.parent();
    while let Some(dir) = ancestor {
        if dir.exists() {
            let canonical_dir = std::fs::canonicalize(dir)
                .map_err(|e| format!("Unable to resolve parent path for `{relative_path}`: {e}"))?;
            if !canonical_dir.starts_with(&root) {
                return Err(format!(
                    "Refusing to modify path outside workspace: {relative_path}"
                ));
            }
            break;
        }
        ancestor = dir.parent();
    }

    Ok(target)
}

/// Reverts a CLI-modified file on disk back to its pre-run content, or deletes
/// it when `delete_file` is true (for newly created untracked files).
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
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to recreate parent directory for `{relative_path}`: {e}"))?;
        }
    }
    std::fs::write(&target, original_content)
        .map_err(|e| format!("Failed to restore `{relative_path}`: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(CliRunnerState::default())
        .manage(McpClientState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            scan_workspace,
            get_runtime_info,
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
            list_workspace_skills,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NexusAgent");

    let _ = app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let state = app_handle.state::<McpClientState>().inner().clone();
            tauri::async_runtime::block_on(async move {
                let _ = tokio::time::timeout(
                    std::time::Duration::from_secs(2),
                    state.shutdown_all(),
                )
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

    #[test]
    fn scan_workspace_sorts_dirs_first_and_skips_ignored() {
        let root = make_temp_dir("scan");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("README.md"), "# Test").unwrap();
        std::fs::write(root.join("src/app.ts"), "export {};").unwrap();

        let nodes = scan_workspace(root.to_string_lossy().to_string(), Some(3)).unwrap();
        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["src", "README.md"]);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn runtime_info_has_flat_expected_keys() {
        let info = get_runtime_info();
        assert_eq!(info.get("cliWrappersSupported").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(info.get("mcpTransportSupported").and_then(|v| v.as_bool()), Some(true));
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

        revert_workspace_file(
            root_str,
            "src/example.txt".to_string(),
            String::new(),
            true,
        )
        .unwrap();
        assert!(!file.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
