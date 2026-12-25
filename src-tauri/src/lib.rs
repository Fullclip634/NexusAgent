mod cli_runner;

use cli_runner::{
    cancel_agent_cli, detect_cli_tools, launch_cli_login, run_agent_cli, CliRunnerState,
};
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
        "mcpTransportSupported": false
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(CliRunnerState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            scan_workspace,
            get_runtime_info,
            detect_cli_tools,
            launch_cli_login,
            run_agent_cli,
            cancel_agent_cli,
        ])
        .run(tauri::generate_context!())
        .expect("error while running NexusAgent");
}
