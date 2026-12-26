use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    pub path: String,
    pub relative_path: Option<String>,
    pub source: String,
}

fn clean_yaml_value(value: &str) -> String {
    value
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .to_string()
}

/// Parses simple `---` YAML frontmatter (`name:`, `description:`) from a SKILL.md file,
/// including folded/literal multiline descriptions (`>` / `|`).
pub(crate) fn parse_skill_frontmatter(content: &str) -> (Option<String>, Option<String>) {
    let normalized = content.replace("\r\n", "\n");
    let mut name: Option<String> = None;
    let mut description: Option<String> = None;

    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            let fm = &rest[..end];
            let fm_lines: Vec<&str> = fm.lines().collect();
            let mut idx = 0;
            while idx < fm_lines.len() {
                let line = fm_lines[idx];
                if let Some((key, val)) = line.split_once(':') {
                    match key.trim() {
                        "name" => {
                            let v = clean_yaml_value(val);
                            if !v.is_empty() {
                                name = Some(v);
                            }
                        }
                        "description" => {
                            let raw_val = val.trim();
                            if matches!(raw_val, ">" | ">-" | "|" | "|-") {
                                let mut block_lines = Vec::new();
                                let mut next = idx + 1;
                                while next < fm_lines.len() {
                                    let cont = fm_lines[next];
                                    if cont.starts_with(' ') || cont.starts_with('\t') {
                                        block_lines.push(cont.trim());
                                        next += 1;
                                    } else if cont.trim().is_empty() {
                                        block_lines.push("");
                                        next += 1;
                                    } else {
                                        break;
                                    }
                                }
                                let joiner = if raw_val.starts_with('|') { "\n" } else { " " };
                                let combined = block_lines
                                    .into_iter()
                                    .filter(|l| !l.is_empty())
                                    .collect::<Vec<_>>()
                                    .join(joiner)
                                    .trim()
                                    .to_string();
                                if !combined.is_empty() {
                                    description = Some(combined);
                                }
                                idx = next;
                                continue;
                            } else {
                                let v = clean_yaml_value(raw_val);
                                if !v.is_empty() {
                                    description = Some(v);
                                }
                            }
                        }
                        _ => {}
                    }
                }
                idx += 1;
            }
        }
    }

    if name.is_none() {
        for line in normalized.lines() {
            let t = line.trim();
            if let Some(h) = t.strip_prefix("# ") {
                name = Some(h.trim().to_string());
                break;
            }
        }
    }

    (name, description)
}

fn scan_skills_dir(
    dir: &Path,
    workspace_root: Option<&Path>,
    source: &str,
    results: &mut Vec<SkillInfo>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut subdirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.is_dir())
        .collect();
    subdirs.sort();

    for sub in subdirs {
        if results.len() >= 60 {
            return;
        }
        let skill_file = sub.join("SKILL.md");
        let Ok(meta) = std::fs::metadata(&skill_file) else {
            continue;
        };
        if !meta.is_file() || meta.len() > 256_000 {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(&skill_file) else {
            continue;
        };
        let (fm_name, desc) = parse_skill_frontmatter(&content);
        let fallback_name = sub
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "skill".to_string());
        let name = fm_name.unwrap_or(fallback_name);
        if results
            .iter()
            .any(|s: &SkillInfo| s.name.eq_ignore_ascii_case(&name))
        {
            continue;
        }
        let relative_path = workspace_root.and_then(|root| {
            skill_file
                .strip_prefix(root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
        });
        results.push(SkillInfo {
            name,
            description: desc.unwrap_or_default().chars().take(400).collect(),
            path: skill_file.to_string_lossy().to_string(),
            relative_path,
            source: source.to_string(),
        });
    }
}

/// Shared between skill discovery and `read_skill_file_safe` so only these
/// canonical skill roots can ever be read through the skill-file command.
pub(crate) const WORKSPACE_SKILL_DIRS: &[&str] = &[
    ".agents/skills",
    ".codex/skills",
    ".claude/skills",
    ".nexus/skills",
    ".gemini/skills",
];

#[tauri::command]
pub fn list_workspace_skills(workspace_path: String) -> Result<Vec<SkillInfo>, String> {
    let mut results = Vec::new();
    let root = PathBuf::from(&workspace_path);
    if !workspace_path.trim().is_empty() && root.is_dir() {
        // Workspace-scoped skills take precedence over user-global skills.
        for rel_dir in WORKSPACE_SKILL_DIRS {
            let clean_source = rel_dir
                .split('/')
                .next()
                .unwrap_or("agents")
                .trim_start_matches('.');
            scan_skills_dir(&root.join(rel_dir), Some(&root), clean_source, &mut results);
        }
    }

    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let home_path = PathBuf::from(home);
        for rel_dir in WORKSPACE_SKILL_DIRS {
            let clean_source = rel_dir
                .split('/')
                .next()
                .unwrap_or("agents")
                .trim_start_matches('.');
            scan_skills_dir(&home_path.join(rel_dir), None, clean_source, &mut results);
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_skill_yaml_frontmatter_and_heading_fallback() {
        let content =
            "---\nname: pdf-tools\ndescription: \"Extract PDF tables\"\n---\n# Body\nDo things.";
        let (name, desc) = parse_skill_frontmatter(content);
        assert_eq!(name.as_deref(), Some("pdf-tools"));
        assert_eq!(desc.as_deref(), Some("Extract PDF tables"));

        let (h_name, _) = parse_skill_frontmatter("# Repo Convention\nUse pnpm.");
        assert_eq!(h_name.as_deref(), Some("Repo Convention"));

        let folded = "---\nname: multi\ndescription: >\n  Line one\n  line two\n---\nBody";
        let (m_name, m_desc) = parse_skill_frontmatter(folded);
        assert_eq!(m_name.as_deref(), Some("multi"));
        assert_eq!(m_desc.as_deref(), Some("Line one line two"));

        let literal = "---\nname: lit\ndescription: |\n  First\n  Second\n---\nBody";
        let (_, l_desc) = parse_skill_frontmatter(literal);
        assert_eq!(l_desc.as_deref(), Some("First\nSecond"));
    }
}
