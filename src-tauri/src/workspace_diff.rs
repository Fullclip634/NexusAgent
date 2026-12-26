//! Deterministic pre/post workspace change tracking for CLI runs and shell commands.
//!
//! Uses `git status --porcelain -z -uall` in git repositories (so C-quoted filenames
//! and `->` rename strings are never mangled) and falls back to a sorted filesystem
//! snapshot in non-git folders so review and rollback still work there.

use crate::decode_text_bytes;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MAX_TRACKED_FILE_BYTES: u64 = 1_000_000;
/// Bound pre-run dirty file snapshots for git repos (sorted deterministically).
const MAX_SNAPSHOT_DIRTY_FILES: usize = 2_000;
/// Bound non-git full-workspace snapshots (sorted deterministic walk order).
const MAX_WALK_SNAPSHOT_FILES: usize = 10_000;
/// Safety ceiling for reported file changes; normal runs never approach this.
pub(crate) const MAX_MODIFIED_RESULTS: usize = 500;

const SNAPSHOT_IGNORED_DIRS: &[&str] = &[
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
    ".turbo",
    ".cache",
    "coverage",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModifiedFileInfo {
    pub relative_path: String,
    pub status: String,
    pub original_content: String,
    pub current_content: String,
    pub is_new: bool,
    pub is_deleted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_base64: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct SnapFile {
    pub(crate) text: Option<String>,
    pub(crate) base64: Option<String>,
}

impl SnapFile {
    fn from_bytes(bytes: Vec<u8>) -> Self {
        match decode_text_bytes(&bytes) {
            Ok(text) => Self {
                text: Some(text),
                base64: None,
            },
            Err(_) => {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                Self {
                    text: None,
                    base64: Some(b64),
                }
            }
        }
    }

    fn content_eq(&self, other: &Self) -> bool {
        self.text == other.text && self.base64 == other.base64
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct WorkspaceSnapshot {
    pub(crate) is_git: bool,
    /// For git: pre-run snapshots of dirty paths (`None` value = absent/deleted).
    /// For non-git: pre-run snapshots of all readable workspace files.
    pub(crate) files: BTreeMap<String, Option<SnapFile>>,
}

fn normalize_rel(raw: &str) -> String {
    let replaced = raw.replace('\\', "/");
    replaced.strip_prefix("./").unwrap_or(&replaced).to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitStatusEntry {
    pub code: String,
    pub orig_rel: Option<String>,
}

fn parse_porcelain_z(bytes: &[u8]) -> BTreeMap<String, GitStatusEntry> {
    let mut map = BTreeMap::new();
    let mut tokens = bytes.split(|b| *b == 0).filter(|t| !t.is_empty());
    while let Some(tok) = tokens.next() {
        if tok.len() < 4 {
            continue;
        }
        let xy = String::from_utf8_lossy(&tok[..2]).to_string();
        let rel = normalize_rel(&String::from_utf8_lossy(&tok[3..]));
        let is_rename_or_copy = xy.contains('R') || xy.contains('C');
        let orig_rel = if is_rename_or_copy {
            // In `-z` output the field order is `XY <newPath>\0<origPath>\0`.
            tokens
                .next()
                .map(|t| normalize_rel(&String::from_utf8_lossy(t)))
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        if rel.is_empty() {
            continue;
        }
        let trimmed = xy.trim();
        let code = if xy == "??" {
            "??".to_string()
        } else if !trimmed.is_empty() {
            let x = xy.as_bytes()[0] as char;
            let y = xy.as_bytes()[1] as char;
            if y != ' ' && y != '?' {
                y.to_string()
            } else {
                x.to_string()
            }
        } else {
            "M".to_string()
        };
        map.insert(
            rel,
            GitStatusEntry {
                code,
                orig_rel: orig_rel.filter(|o| !o.is_empty()),
            },
        );
    }
    map
}

async fn git_status_entries(workspace_dir: &Path) -> Option<BTreeMap<String, GitStatusEntry>> {
    let mut cmd = Command::new("git");
    cmd.args(["status", "--porcelain", "-z", "-uall"])
        .current_dir(workspace_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = tokio::time::timeout(Duration::from_millis(4000), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(parse_porcelain_z(&out.stdout))
}

async fn git_show_head_bytes(workspace_dir: &Path, relative_path: &str) -> Option<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.args(["show", &format!("HEAD:{relative_path}")])
        .current_dir(workspace_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_millis(2000), cmd.output()).await else {
        return None;
    };
    if !out.status.success() {
        return None;
    }
    Some(out.stdout)
}

fn read_file_snap(full: &Path) -> Option<SnapFile> {
    let meta = std::fs::symlink_metadata(full).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_TRACKED_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(full).ok()?;
    Some(SnapFile::from_bytes(bytes))
}

fn walk_snapshot_into(root: &Path, dir: &Path, out: &mut BTreeMap<String, Option<SnapFile>>) {
    if out.len() >= MAX_WALK_SNAPSHOT_FILES {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|x| x.path())).collect();
    paths.sort();
    for p in paths {
        if out.len() >= MAX_WALK_SNAPSHOT_FILES {
            break;
        }
        let Ok(meta) = std::fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if meta.is_dir() {
            if SNAPSHOT_IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk_snapshot_into(root, &p, out);
        } else if meta.is_file() && meta.len() <= MAX_TRACKED_FILE_BYTES {
            if let Some(snap) = read_file_snap(&p) {
                let rel = normalize_rel(&p.strip_prefix(root).unwrap_or(&p).to_string_lossy());
                out.insert(rel, Some(snap));
            }
        }
    }
}

pub(crate) async fn take_workspace_snapshot(workspace_dir: &Path) -> Option<WorkspaceSnapshot> {
    if !workspace_dir.is_dir() {
        return None;
    }
    if let Some(statuses) = git_status_entries(workspace_dir).await {
        let mut files: BTreeMap<String, Option<SnapFile>> = BTreeMap::new();
        for (rel, entry) in &statuses {
            if files.len() >= MAX_SNAPSHOT_DIRTY_FILES {
                break;
            }
            files.insert(rel.clone(), read_file_snap(&workspace_dir.join(rel)));
            if let Some(orig) = &entry.orig_rel {
                if files.len() < MAX_SNAPSHOT_DIRTY_FILES {
                    files.insert(orig.clone(), read_file_snap(&workspace_dir.join(orig)));
                }
            }
        }
        return Some(WorkspaceSnapshot {
            is_git: true,
            files,
        });
    }
    // Non-git workspace fallback: full sorted filesystem snapshot.
    let mut files: BTreeMap<String, Option<SnapFile>> = BTreeMap::new();
    walk_snapshot_into(workspace_dir, workspace_dir, &mut files);
    Some(WorkspaceSnapshot {
        is_git: false,
        files,
    })
}

fn changed_entry(
    rel: String,
    status: String,
    orig: Option<&SnapFile>,
    cur: Option<&SnapFile>,
) -> ModifiedFileInfo {
    let is_new = orig.is_none() && cur.is_some();
    let is_deleted = cur.is_none() && orig.is_some();
    ModifiedFileInfo {
        relative_path: rel,
        status: if is_new {
            "??".to_string()
        } else if is_deleted {
            "D".to_string()
        } else {
            status
        },
        original_content: orig.and_then(|s| s.text.clone()).unwrap_or_default(),
        current_content: cur.and_then(|s| s.text.clone()).unwrap_or_default(),
        is_new,
        is_deleted,
        original_base64: orig.and_then(|s| s.base64.clone()),
        current_base64: cur.and_then(|s| s.base64.clone()),
    }
}

pub(crate) async fn collect_modified_files(
    workspace_dir: &Path,
    before: Option<WorkspaceSnapshot>,
) -> (Vec<ModifiedFileInfo>, bool) {
    let Some(before) = before else {
        return (Vec::new(), false);
    };
    let mut results: Vec<ModifiedFileInfo> = Vec::new();

    if before.is_git {
        let Some(after_statuses) = git_status_entries(workspace_dir).await else {
            return (Vec::new(), false);
        };
        let mut candidates: BTreeSet<String> = after_statuses.keys().cloned().collect();
        for rel in before.files.keys() {
            candidates.insert(rel.clone());
        }
        // Renames/copies have no clean `HEAD:<newPath>` — decompose each rename into
        // a deletion entry for `<origPath>` and a new-file entry for `<newPath>` so
        // diff cards show both paths and rollback restores old + removes new.
        let mut handled_paths: BTreeSet<String> = BTreeSet::new();
        for (new_rel, status_entry) in &after_statuses {
            let Some(orig_rel) = status_entry.orig_rel.as_ref().filter(|o| *o != new_rel) else {
                continue;
            };
            let orig_snap: Option<SnapFile> = match before.files.get(orig_rel) {
                Some(entry) => entry.clone(),
                None => git_show_head_bytes(workspace_dir, orig_rel)
                    .await
                    .map(SnapFile::from_bytes),
            };
            let cur_full = workspace_dir.join(new_rel);
            let cur_snap = if cur_full.is_file() {
                match read_file_snap(&cur_full) {
                    Some(s) => Some(s),
                    None => continue, // oversized/unreadable new file — don't misattribute
                }
            } else {
                None
            };
            if let Some(orig_s) = orig_snap.as_ref() {
                results.push(changed_entry(
                    orig_rel.clone(),
                    "D".to_string(),
                    Some(orig_s),
                    None,
                ));
            }
            results.push(changed_entry(
                new_rel.clone(),
                "R".to_string(),
                None,
                cur_snap.as_ref(),
            ));
            handled_paths.insert(orig_rel.clone());
            handled_paths.insert(new_rel.clone());
        }

        for rel in candidates {
            if handled_paths.contains(&rel) {
                continue;
            }
            let code = after_statuses
                .get(&rel)
                .map(|e| e.code.clone())
                .unwrap_or_else(|| "M".to_string());
            let full_path = workspace_dir.join(&rel);
            let cur_exists = std::fs::symlink_metadata(&full_path)
                .map(|m| m.is_file() && !m.file_type().is_symlink())
                .unwrap_or(false);
            if cur_exists && read_file_snap(&full_path).is_none() {
                // Current file exceeds size cap; don't misattribute.
                continue;
            }
            let cur_snap = if cur_exists {
                read_file_snap(&full_path)
            } else {
                None
            };
            let cur_ref = cur_snap.as_ref();

            let orig_snap: Option<SnapFile> = if let Some(before_entry) = before.files.get(&rel) {
                before_entry.clone()
            } else if code == "??" || code == "A" {
                None
            } else {
                git_show_head_bytes(workspace_dir, &rel)
                    .await
                    .map(SnapFile::from_bytes)
            };
            if cur_ref.is_some()
                && orig_snap.is_none()
                && code != "??"
                && !before.files.contains_key(&rel)
            {
                // Original existed in HEAD but couldn't be read; skip rather than show fake add.
                continue;
            }

            let unchanged = match (&orig_snap, cur_ref) {
                (None, None) => true,
                (Some(a), Some(b)) => a.content_eq(b),
                _ => false,
            };
            if unchanged {
                continue;
            }
            results.push(changed_entry(rel, code, orig_snap.as_ref(), cur_ref));
        }
    } else {
        let mut after_files: BTreeMap<String, Option<SnapFile>> = BTreeMap::new();
        walk_snapshot_into(workspace_dir, workspace_dir, &mut after_files);
        let mut all_keys: BTreeSet<String> = before.files.keys().cloned().collect();
        all_keys.extend(after_files.keys().cloned());
        for rel in all_keys {
            let orig = before.files.get(&rel).and_then(|v| v.as_ref());
            let cur = after_files.get(&rel).and_then(|v| v.as_ref());
            let unchanged = match (orig, cur) {
                (None, None) => true,
                (Some(a), Some(b)) => a.content_eq(b),
                _ => false,
            };
            if !unchanged {
                results.push(changed_entry(rel, "M".to_string(), orig, cur));
            }
        }
    }

    results.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    let truncated = results.len() > MAX_MODIFIED_RESULTS;
    if truncated {
        results.truncate(MAX_MODIFIED_RESULTS);
    }
    (results, truncated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_z_handles_unicode_renames_and_spaces() {
        let raw =
            b"R  b.txt\0a.txt\0 M keep.txt\0R  \xc3\xa92.txt\0\xc3\xa9.txt\0?? new file.txt\0";
        let map = parse_porcelain_z(raw);
        assert_eq!(map.len(), 4);
        assert_eq!(map.get("b.txt").map(|e| e.code.as_str()), Some("R"));
        assert_eq!(
            map.get("b.txt").and_then(|e| e.orig_rel.as_deref()),
            Some("a.txt")
        );
        assert_eq!(map.get("keep.txt").map(|e| e.code.as_str()), Some("M"));
        assert_eq!(
            map.get("keep.txt").and_then(|e| e.orig_rel.as_deref()),
            None
        );
        assert_eq!(map.get("é2.txt").map(|e| e.code.as_str()), Some("R"));
        assert_eq!(map.get("new file.txt").map(|e| e.code.as_str()), Some("??"));
        assert!(!map.contains_key("a.txt"));
    }

    #[tokio::test]
    async fn non_git_snapshot_tracks_create_modify_and_delete_without_tiny_caps() {
        let base = std::env::temp_dir().join(format!(
            "nexus_nongit_diff_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("stay.txt"), "unchanged").unwrap();
        std::fs::write(base.join("del.txt"), "bye").unwrap();
        std::fs::write(base.join("mod.txt"), "before").unwrap();
        std::fs::write(base.join(".hidden.txt"), "dotfile before").unwrap();
        std::fs::create_dir_all(base.join(".config")).unwrap();
        std::fs::write(base.join(".config/inside"), "cfg before").unwrap();

        let snap = take_workspace_snapshot(&base).await;
        assert!(snap.is_some());
        assert!(!snap.as_ref().unwrap().is_git);

        std::fs::remove_file(base.join("del.txt")).unwrap();
        std::fs::write(base.join("mod.txt"), "after").unwrap();
        std::fs::write(base.join(".hidden.txt"), "dotfile after").unwrap();
        for i in 0..20 {
            std::fs::write(base.join(format!("new_{i:02}.txt")), format!("v{i}")).unwrap();
        }

        let diffs = collect_modified_files(&base, snap).await.0;
        assert_eq!(
            diffs.len(),
            23,
            "expected 20 new + 2 modified + 1 deleted, got {diffs:?}"
        );
        assert!(diffs.iter().any(|d| d.relative_path == ".hidden.txt"));
        assert!(diffs.iter().all(|d| d.relative_path != ".config/inside"));
        let mod_f = diffs.iter().find(|d| d.relative_path == "mod.txt").unwrap();
        assert_eq!(mod_f.original_content, "before");
        assert_eq!(mod_f.current_content, "after");
        let del_f = diffs.iter().find(|d| d.relative_path == "del.txt").unwrap();
        assert!(del_f.is_deleted);
        assert_eq!(del_f.original_content, "bye");
        assert!(!diffs.iter().any(|d| d.relative_path == "stay.txt"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn git_clean_rename_reports_old_deleted_and_new_added_for_rollback() {
        fn git(dir: &Path, args: &[&str]) {
            let out = std::process::Command::new("git")
                .args(args)
                .current_dir(dir)
                .stdin(Stdio::null())
                .output()
                .expect("run git");
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        }
        let dir = std::env::temp_dir().join(format!(
            "nexus_git_rename_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        git(&dir, &["config", "user.email", "test@example.com"]);
        git(&dir, &["config", "user.name", "Test"]);
        git(&dir, &["config", "commit.gpgsign", "false"]);
        std::fs::write(dir.join("old_name.ts"), "export const value = 42;\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "init"]);

        let before = take_workspace_snapshot(&dir).await;
        git(&dir, &["mv", "old_name.ts", "new_name.ts"]);
        let (files, truncated) = collect_modified_files(&dir, before).await;
        assert!(!truncated);
        let old_entry = files
            .iter()
            .find(|f| f.relative_path == "old_name.ts")
            .expect("old path reported");
        assert!(
            old_entry.is_deleted,
            "old path must be marked deleted: {old_entry:?}"
        );
        assert_eq!(old_entry.original_content, "export const value = 42;\n");
        let new_entry = files
            .iter()
            .find(|f| f.relative_path == "new_name.ts")
            .expect("new path reported");
        assert!(
            new_entry.is_new,
            "new path must be marked new: {new_entry:?}"
        );
        assert_eq!(new_entry.current_content, "export const value = 42;\n");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
