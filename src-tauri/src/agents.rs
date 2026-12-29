use serde::Serialize;
use std::path::{Path, PathBuf};

/// One custom subagent definition file discovered on disk. The frontend parses
/// the YAML frontmatter (`name`, `description`, `tools`, `model`, …).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAgentFile {
    /// File stem or directory name (fallback when frontmatter has no `name`).
    pub name: String,
    pub path: String,
    pub relative_path: Option<String>,
    /// "project" (workspace `.agents/agents`) or "user" (`~/.nexus/agents`).
    pub source: String,
    pub content: String,
}

const MAX_AGENT_FILES: usize = 40;
const MAX_AGENT_BYTES: u64 = 100_000;

/// Collects `<dir>/<name>.md` and `<dir>/<name>/agent.md` (one level deep, sorted).
pub(crate) fn collect_agents_in(
    dir: &Path,
    source: &str,
    workspace_root: Option<&Path>,
    out: &mut Vec<CustomAgentFile>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
    paths.sort();
    for path in paths {
        if out.len() >= MAX_AGENT_FILES {
            break;
        }
        let (file, fallback_name) = if path.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            (
                path.clone(),
                path.file_stem()
                    .and_then(|stem| stem.to_str())
                    .unwrap_or("agent")
                    .to_string(),
            )
        } else if path.is_dir() {
            let nested = path.join("agent.md");
            if nested.is_file() {
                (
                    nested,
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("agent")
                        .to_string(),
                )
            } else {
                continue;
            }
        } else {
            continue;
        };
        let Ok(meta) = std::fs::metadata(&file) else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_AGENT_BYTES {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(&file) else {
            continue;
        };
        let relative_path = workspace_root
            .and_then(|root| file.strip_prefix(root).ok())
            .map(|p| p.to_string_lossy().replace('\\', "/"));
        out.push(CustomAgentFile {
            name: fallback_name,
            path: file.to_string_lossy().to_string(),
            relative_path,
            source: source.to_string(),
            content,
        });
    }
}

/// Lists custom subagent definitions from the active workspace (`.agents/agents/`,
/// the same convention Antigravity uses) and the user folder (`~/.nexus/agents/`).
#[tauri::command]
pub fn list_custom_agents(workspace_path: Option<String>) -> Vec<CustomAgentFile> {
    let mut out = Vec::new();
    let workspace = workspace_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(workspace) = workspace.as_deref() {
        let root = PathBuf::from(workspace);
        collect_agents_in(
            &root.join(".agents").join("agents"),
            "project",
            Some(&root),
            &mut out,
        );
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        collect_agents_in(
            &PathBuf::from(home).join(".nexus").join("agents"),
            "user",
            None,
            &mut out,
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_markdown_agents_and_agent_folders() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-agents-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("nested-agent")).unwrap();
        std::fs::write(
            dir.join("code-auditor.md"),
            "---\nname: code-auditor\n---\nBody",
        )
        .unwrap();
        std::fs::write(dir.join("notes.txt"), "ignored").unwrap();
        std::fs::write(
            dir.join("nested-agent").join("agent.md"),
            "---\nname: nested\n---\n",
        )
        .unwrap();

        let mut out = Vec::new();
        collect_agents_in(&dir, "project", Some(&dir), &mut out);
        let names: Vec<&str> = out.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, vec!["code-auditor", "nested-agent"]);
        assert_eq!(out[0].source, "project");
        assert_eq!(out[0].relative_path.as_deref(), Some("code-auditor.md"));
        assert!(out[1]
            .relative_path
            .as_deref()
            .unwrap()
            .ends_with("agent.md"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
