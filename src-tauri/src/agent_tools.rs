use crate::cli_runner::kill_process_tree;
use crate::workspace_diff::{collect_modified_files, take_workspace_snapshot, ModifiedFileInfo};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
#[cfg(target_os = "linux")]
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{watch, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MAX_SEARCH_FILE_BYTES: u64 = 512_000;
const MAX_SEARCH_MATCHES: usize = 200;
const OUTPUT_HEAD_KEEP_BYTES: usize = 8_000;
const OUTPUT_TAIL_KEEP_BYTES: usize = 24_000;

const TOOL_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
    ".turbo",
    ".cache",
    "coverage",
];

pub type ShellCancellers = Arc<Mutex<HashMap<String, watch::Sender<bool>>>>;

#[derive(Clone, Default)]
pub struct ShellRunnerState {
    pub(crate) cancellers: ShellCancellers,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub relative_path: String,
    pub line_number: usize,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandRunResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub duration_ms: u64,
    pub modified_files: Vec<ModifiedFileInfo>,
    pub modified_files_truncated: bool,
    pub sandboxed: bool,
    pub sandbox_mode: String,
}

fn normalize_secret_segment(segment: &str) -> &str {
    let trimmed = segment.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        segment
    } else {
        trimmed
    }
}

fn is_secret_cleaned_path(cleaned: &str) -> bool {
    if cleaned.is_empty() {
        return false;
    }
    let segments: Vec<&str> = cleaned
        .split('/')
        .filter(|s| !s.is_empty())
        .map(normalize_secret_segment)
        .collect();
    let base = segments.last().copied().unwrap_or("");
    if base.is_empty() {
        return false;
    }
    if base == ".env" || base.starts_with(".env.") || base == ".envrc" {
        return true;
    }
    // `.git/config` (and submodule/worktree configs) can embed remote URLs with
    // credentials. File tools already refuse `.git` internals; shell reads must
    // not treat them as harmless.
    if let Some(git_idx) = segments.iter().position(|s| *s == ".git") {
        if segments.len() > git_idx + 1 && (base == "config" || base == "config.worktree") {
            return true;
        }
    }
    if matches!(
        base,
        ".npmrc"
            | ".pypirc"
            | ".netrc"
            | ".git-credentials"
            | ".pgpass"
            | ".htpasswd"
            | "credentials"
            | "credentials.json"
            | "credentials.yaml"
            | "credentials.yml"
            | "secrets.json"
            | "secrets.yaml"
            | "secrets.yml"
    ) {
        return true;
    }
    if segments.len() >= 2 && segments[segments.len() - 2] == ".docker" && base == "config.json" {
        return true;
    }
    // Terraform state can contain plaintext credentials and provider tokens.
    if base == "terraform.tfstate" || base.ends_with(".tfstate") || base.contains(".tfstate.") {
        return true;
    }
    if [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"]
        .iter()
        .any(|ext| base.ends_with(ext))
    {
        return true;
    }
    if let Some(rest) = base.strip_prefix("id_") {
        for prefix in ["rsa", "dsa", "ecdsa", "ed25519"] {
            if let Some(suffix) = rest.strip_prefix(prefix) {
                let boundary_ok = suffix.is_empty()
                    || suffix.starts_with('.')
                    || suffix.starts_with('_')
                    || suffix.starts_with('-');
                if boundary_ok && !base.ends_with(".pub") {
                    return true;
                }
            }
        }
    }
    false
}

/// Removes POSIX shell quoting and backslash escapes from one shell word.
/// `.\env` and `.e\nv` both collapse to `.env` in a POSIX shell, which is why
/// treating backslashes only as Windows path separators missed them.
fn posix_unescape_word(raw: &str) -> String {
    let mut out = String::new();
    let mut quote: Option<char> = None;
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some('\'') => {
                if ch == '\'' {
                    quote = None;
                } else {
                    out.push(ch);
                }
            }
            Some('"') => {
                if ch == '"' {
                    quote = None;
                } else if ch == '\\' {
                    if let Some(&next) = chars.peek() {
                        if matches!(next, '"' | '\\' | '$' | '`') {
                            out.push(next);
                            chars.next();
                        } else {
                            // Inside double quotes a backslash before other characters is literal.
                            out.push(ch);
                        }
                    } else {
                        out.push(ch);
                    }
                } else {
                    out.push(ch);
                }
            }
            _ => match ch {
                '\'' | '"' => quote = Some(ch),
                '\\' => {
                    if let Some(next) = chars.next() {
                        if next != '\n' {
                            out.push(next);
                        }
                    } else {
                        out.push(ch);
                    }
                }
                _ => out.push(ch),
            },
        }
    }
    out
}

/// Path interpretations for a shell word/path:
/// - Windows: backslash is a path separator.
/// - POSIX shell: backslash escapes the next character and quotes are removed.
///
/// Checking both keeps the guard conservative on every platform.
fn secret_path_variants(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let unquoted = trimmed.trim_matches(|c| c == '"' || c == '\'');
    let mut variants = vec![unquoted.replace('\\', "/").to_lowercase()];
    let posix = posix_unescape_word(trimmed).to_lowercase();
    if !posix.is_empty() && !variants.contains(&posix) {
        variants.push(posix.clone());
    }
    let posix_separators = posix.replace('\\', "/");
    if !posix_separators.is_empty() && !variants.contains(&posix_separators) {
        variants.push(posix_separators);
    }
    variants
}

/// Returns true for secret/credential files (`.env*`, private keys, `.npmrc`,
/// credential stores, `.git/config`, Terraform state) that must never be
/// auto-read or surfaced through unconsented search matches. Keep in sync with
/// `src/lib/secretFiles.ts`.
pub(crate) fn is_secret_file_path(rel_or_name: &str) -> bool {
    secret_path_variants(rel_or_name)
        .iter()
        .any(|variant| is_secret_cleaned_path(variant))
}

/// Representative secret basenames used to decide whether a shell glob pattern
/// (`cat .en*`, `cat .e?v`, `cat .[e]nv`, `cat *`, `type *`) could expand to a
/// secret file on POSIX shells or Windows `cmd.exe`.
const SECRET_BASENAMES: &[&str] = &[
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    ".env.test",
    ".envrc",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".git-credentials",
    ".pgpass",
    ".htpasswd",
    "credentials",
    "credentials.json",
    "credentials.yaml",
    "credentials.yml",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    "terraform.tfstate",
    "terraform.tfstate.backup",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "server.pem",
    "private.key",
    "cert.p12",
    "app.pfx",
    "store.jks",
    "app.keystore",
];

fn glob_matches(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    glob_match_slices(&p, &t)
}

fn glob_match_slices(p: &[char], t: &[char]) -> bool {
    if p.is_empty() {
        return t.is_empty();
    }
    match p[0] {
        '*' => {
            let rest = &p[1..];
            if rest.is_empty() {
                return true;
            }
            for i in 0..=t.len() {
                if glob_match_slices(rest, &t[i..]) {
                    return true;
                }
            }
            false
        }
        '?' => !t.is_empty() && glob_match_slices(&p[1..], &t[1..]),
        '[' => {
            if let Some(close_rel) = p.iter().skip(1).position(|c| *c == ']') {
                let end = close_rel + 1;
                if t.is_empty() {
                    return false;
                }
                let mut class = &p[1..end];
                let negate = class
                    .first()
                    .map(|c| *c == '!' || *c == '^')
                    .unwrap_or(false);
                if negate {
                    class = &class[1..];
                }
                let mut matched = false;
                let mut k = 0;
                while k < class.len() {
                    if k + 2 < class.len() && class[k + 1] == '-' {
                        if t[0] >= class[k] && t[0] <= class[k + 2] {
                            matched = true;
                        }
                        k += 3;
                    } else {
                        if t[0] == class[k] {
                            matched = true;
                        }
                        k += 1;
                    }
                }
                if matched == negate {
                    return false;
                }
                glob_match_slices(&p[end + 1..], &t[1..])
            } else {
                !t.is_empty() && t[0] == '[' && glob_match_slices(&p[1..], &t[1..])
            }
        }
        c => !t.is_empty() && t[0] == c && glob_match_slices(&p[1..], &t[1..]),
    }
}

fn expand_braces(pattern: &str) -> Vec<String> {
    if let Some(open) = pattern.find('{') {
        if let Some(rel_close) = pattern[open + 1..].find('}') {
            let close = open + 1 + rel_close;
            let options: Vec<&str> = pattern[open + 1..close].split(',').collect();
            if options.len() >= 2 {
                let prefix = &pattern[..open];
                let suffix = &pattern[close + 1..];
                let mut out = Vec::new();
                for option in options {
                    for expanded in expand_braces(&format!("{prefix}{option}{suffix}")) {
                        if out.len() < 32 {
                            out.push(expanded);
                        }
                    }
                }
                return out;
            }
        }
    }
    vec![pattern.to_string()]
}

/// True when a shell word (possibly quoted, braced, escaped, or globbed) could
/// name or expand to a secret file: `.env`, `.e''nv`, `.\env`, `.e\nv`,
/// `.en*`, `.e?v`, `.[e]nv`, `*`.
fn word_could_match_secret(word: &str) -> bool {
    let trimmed = word.trim();
    if trimmed.is_empty() {
        return false;
    }
    for normalized in secret_path_variants(trimmed) {
        for variant in expand_braces(&normalized) {
            let segments: Vec<&str> = variant
                .split('/')
                .filter(|s| !s.is_empty())
                .map(normalize_secret_segment)
                .collect();
            let base = segments.last().copied().unwrap_or("");
            if base.is_empty() {
                continue;
            }
            if is_secret_cleaned_path(&variant) {
                return true;
            }
            if base.contains('*') || base.contains('?') || base.contains('[') {
                if SECRET_BASENAMES.iter().any(|name| glob_matches(base, name)) {
                    return true;
                }
                // Globs inside `.git/` can expand to config/config.worktree.
                if let Some(git_idx) = segments.iter().position(|s| *s == ".git") {
                    if segments.len() > git_idx + 1
                        && (glob_matches(base, "config") || glob_matches(base, "config.worktree"))
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Detects recursive content searches (`grep -r`, GNU `grep -d recurse`,
/// `--directories=recurse`, `rg`, `findstr /s`, `git grep`) that can read
/// secret files anywhere under the workspace.
fn command_is_recursive_content_search(command: &str) -> bool {
    for segment in command.to_lowercase().split([';', '|', '&', '\n']) {
        let words: Vec<&str> = segment
            .split_whitespace()
            .map(|w| w.trim_matches(|c| c == '"' || c == '\''))
            .collect();
        for (i, word) in words.iter().enumerate() {
            let base = word.rsplit('/').next().unwrap_or(word);
            match base {
                "grep" | "egrep" | "fgrep" => {
                    let mut j = i + 1;
                    while j < words.len() {
                        let arg = words[j];
                        if matches!(arg, "--recursive" | "--dereference-recursive") {
                            return true;
                        }
                        if matches!(arg, "-d" | "--directories")
                            && words.get(j + 1).map(|n| *n == "recurse").unwrap_or(false)
                        {
                            return true;
                        }
                        if arg.starts_with("--directories=") && arg.contains("recurse") {
                            return true;
                        }
                        if let Some(rest) = arg.strip_prefix("-d") {
                            if rest.starts_with("recurse") {
                                return true;
                            }
                        }
                        if arg.starts_with('-')
                            && !arg.starts_with("--")
                            && arg[1..].chars().any(|c| c == 'r' || c == 'R')
                        {
                            return true;
                        }
                        j += 1;
                    }
                }
                "rg" => return true,
                "findstr" if words.iter().any(|a| a.eq_ignore_ascii_case("/s")) => {
                    return true;
                }
                "git" if words.get(i + 1).is_some_and(|n| *n == "grep") => return true,
                _ => {}
            }
        }
    }
    false
}

fn split_shell_segments(command: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = command.chars();
    while let Some(ch) = chars.next() {
        match quote {
            Some(q) => {
                current.push(ch);
                if ch == q {
                    quote = None;
                } else if ch == '\\' && q == '"' {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                }
            }
            None => match ch {
                '"' | '\'' => {
                    quote = Some(ch);
                    current.push(ch);
                }
                '\\' => {
                    current.push(ch);
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                }
                ';' | '|' | '&' | '\n' => {
                    if !current.trim().is_empty() {
                        segments.push(current.trim().to_string());
                    }
                    current.clear();
                }
                _ => current.push(ch),
            },
        }
    }
    if !current.trim().is_empty() {
        segments.push(current.trim().to_string());
    }
    segments
}

fn git_log_arg_prints_patch(arg: &str) -> bool {
    let lower = arg.to_lowercase();
    if matches!(
        lower.as_str(),
        "-p" | "--patch" | "-u" | "--raw" | "--cc" | "--full-diff" | "--word-diff"
    ) || lower.starts_with("--patch-")
        || lower.starts_with("--word-diff=")
        || arg.starts_with("-L")
    {
        return true;
    }
    if lower.starts_with('-') && !lower.starts_with("--") {
        let flags = &lower[1..];
        if flags.contains('p') || flags.contains('u') {
            return true;
        }
    }
    false
}

/// Git commands that print repository file contents or patches. A committed
/// `.env` or other secret stays readable in history even after deletion, so
/// `git show` and `git log -p` must require explicit secret-access consent.
fn command_prints_git_content(command: &str) -> bool {
    for segment in split_shell_segments(command) {
        let tokens: Vec<String> = split_shell_words(&segment)
            .into_iter()
            .map(|token| posix_unescape_word(&token))
            .collect();
        let mut index = 0;
        while index < tokens.len() && tokens[index].contains('=') && !tokens[index].starts_with('-')
        {
            index += 1;
        }
        if index >= tokens.len() {
            continue;
        }
        let program = tokens[index]
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(tokens[index].as_str());
        if program != "git" && program != "git.exe" {
            continue;
        }
        index += 1;
        while index < tokens.len() {
            let token = tokens[index].as_str();
            if token == "--" {
                index += 1;
                break;
            }
            if matches!(
                token,
                "-C" | "-c"
                    | "--git-dir"
                    | "--work-tree"
                    | "--namespace"
                    | "--config-env"
                    | "--exec-path"
            ) {
                index += 2;
                continue;
            }
            if token.starts_with('-') {
                index += 1;
                continue;
            }
            break;
        }
        if index >= tokens.len() {
            continue;
        }
        let subcommand = tokens[index].to_lowercase();
        let args = &tokens[index + 1..];
        if subcommand == "show" {
            return true;
        }
        if subcommand == "log" && args.iter().any(|arg| git_log_arg_prints_patch(arg)) {
            return true;
        }
    }
    false
}

pub(crate) fn search_content_lines(
    relative_path: &str,
    content: &str,
    needle_lower: &str,
    out: &mut Vec<SearchMatch>,
    max: usize,
) {
    if out.len() >= max || content.contains('\0') {
        return;
    }
    for (idx, line) in content.lines().enumerate() {
        if line.to_lowercase().contains(needle_lower) {
            let trimmed: String = line.trim().chars().take(300).collect();
            out.push(SearchMatch {
                relative_path: relative_path.to_string(),
                line_number: idx + 1,
                line_text: trimmed,
            });
            if out.len() >= max {
                return;
            }
        }
    }
}

fn walk_search(
    root: &Path,
    dir: &Path,
    needle_lower: &str,
    out: &mut Vec<SearchMatch>,
    max: usize,
) {
    if out.len() >= max {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|x| x.path())).collect();
    paths.sort();
    for path in paths {
        if out.len() >= max {
            break;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if meta.is_dir() {
            if TOOL_IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk_search(root, &path, needle_lower, out, max);
        } else if meta.is_file() && meta.len() <= MAX_SEARCH_FILE_BYTES {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if is_secret_file_path(&rel) {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path) {
                if let Ok(content) = crate::decode_text_bytes(&bytes) {
                    search_content_lines(&rel, &content, needle_lower, out, max);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn agent_search_files(
    root: String,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<SearchMatch>, String> {
    // Run blocking directory walking/file reads off Tauri's main thread.
    tokio::task::spawn_blocking(move || {
        let root_path = PathBuf::from(&root);
        if !root_path.is_dir() {
            return Err(format!("Workspace directory does not exist: {root}"));
        }
        let root_canon = std::fs::canonicalize(&root_path)
            .map_err(|e| format!("Cannot resolve workspace directory: {e}"))?;
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Err("Search query cannot be empty.".to_string());
        }
        let max = max_results.unwrap_or(60).clamp(1, MAX_SEARCH_MATCHES);
        let mut results = Vec::new();
        walk_search(&root_canon, &root_canon, &needle, &mut results, max);
        Ok(results)
    })
    .await
    .map_err(|e| format!("Search task failed: {e}"))?
}

fn keep_tail_ring(buf: &mut Vec<u8>, max_keep: usize) {
    if buf.len() > max_keep * 2 {
        let drop_n = buf.len() - max_keep;
        buf.drain(..drop_n);
    }
}

async fn read_stream_capped<R>(mut reader: R) -> (String, bool)
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut head: Vec<u8> = Vec::new();
    let mut tail: Vec<u8> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let chunk = &buf[..n];
                total_bytes += n;
                if head.len() < OUTPUT_HEAD_KEEP_BYTES {
                    let take = (OUTPUT_HEAD_KEEP_BYTES - head.len()).min(n);
                    head.extend_from_slice(&chunk[..take]);
                    if take < n {
                        tail.extend_from_slice(&chunk[take..]);
                    }
                } else {
                    tail.extend_from_slice(chunk);
                }
                keep_tail_ring(&mut tail, OUTPUT_TAIL_KEEP_BYTES);
            }
        }
    }

    if tail.len() > OUTPUT_TAIL_KEEP_BYTES {
        let drop_n = tail.len() - OUTPUT_TAIL_KEEP_BYTES;
        tail.drain(..drop_n);
    }

    if total_bytes <= OUTPUT_HEAD_KEEP_BYTES + tail.len() {
        let mut all = head;
        all.extend_from_slice(&tail);
        return (String::from_utf8_lossy(&all).into_owned(), false);
    }

    let skipped = total_bytes.saturating_sub(head.len() + tail.len());
    let head_s = String::from_utf8_lossy(&head);
    let tail_s = String::from_utf8_lossy(&tail);
    (
        format!("{head_s}\n...[truncated {skipped} bytes in middle]...\n{tail_s}"),
        true,
    )
}

pub(crate) async fn cancel_shell_run(cancellers: &ShellCancellers, run_id: &str) -> bool {
    let tx = {
        let mut map = cancellers.lock().await;
        map.remove(run_id)
    };
    if let Some(tx) = tx {
        let _ = tx.send(true);
        return true;
    }
    false
}

async fn remove_canceller_if_owner(
    cancellers: &ShellCancellers,
    run_id: &str,
    owner_tx: &watch::Sender<bool>,
) {
    let mut map = cancellers.lock().await;
    let is_owner = map
        .get(run_id)
        .map(|cur| cur.same_channel(owner_tx))
        .unwrap_or(false);
    if is_owner {
        map.remove(run_id);
    }
}

fn split_shell_words(command: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for ch in command.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
        } else if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch.is_whitespace() || matches!(ch, ';' | '|' | '&' | '<' | '>' | '(' | ')' | '`')
        {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

fn normalize_lexical(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn path_inside_workspace(cwd: &Path, candidate: &Path) -> bool {
    let normalized = normalize_lexical(candidate);
    #[cfg(windows)]
    {
        let cwd_str = cwd.to_string_lossy().replace('/', "\\").to_lowercase();
        let cand_str = normalized
            .to_string_lossy()
            .replace('/', "\\")
            .to_lowercase();
        let cwd_trimmed = cwd_str.trim_end_matches('\\');
        cand_str == cwd_trimmed || cand_str.starts_with(&format!("{cwd_trimmed}\\"))
    }
    #[cfg(not(windows))]
    {
        normalized.starts_with(cwd)
    }
}

fn path_fragment_escapes_workspace(cwd: &Path, raw: &str) -> bool {
    let fragment = raw.trim();
    if fragment.is_empty() {
        return false;
    }
    if fragment.split(['/', '\\']).any(|seg| seg == "..") {
        return true;
    }
    if fragment == "~" || fragment.starts_with("~/") || fragment.starts_with("~\\") {
        return true;
    }
    let bytes = fragment.as_bytes();
    let is_drive_prefix = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if is_drive_prefix {
        return !path_inside_workspace(cwd, Path::new(fragment));
    }
    if fragment.starts_with("\\\\") {
        return true;
    }
    if fragment.starts_with('/') {
        if fragment == "/dev/null" || fragment == "/dev/stdout" || fragment == "/dev/stderr" {
            return false;
        }
        #[cfg(windows)]
        if fragment.len() == 2 && bytes[1].is_ascii_alphabetic() {
            return false; // cmd.exe switch such as /s or /b
        }
        return !path_inside_workspace(cwd, Path::new(fragment));
    }
    false
}

fn command_fragment_is_secret_path(raw: &str) -> bool {
    let frag = raw.trim();
    if frag.is_empty() {
        return false;
    }
    if is_secret_file_path(frag) {
        return true;
    }
    if let Some((_, after)) = frag.rsplit_once(':') {
        if is_secret_file_path(after) {
            return true;
        }
    }
    let collapsed: String = frag.chars().filter(|c| *c != '*' && *c != '?').collect();
    !collapsed.is_empty() && is_secret_file_path(&collapsed)
}

/// Rejects shell commands that reference home-directory environment variables or
/// secret files (unless the user explicitly consented to this specific secret
/// command via `allow_secret_access`).
fn validate_workspace_command(
    cwd: &Path,
    command: &str,
    allow_secret_access: bool,
) -> Result<(), String> {
    let lower = command.to_lowercase();
    for env_ref in [
        "$home",
        "${home",
        "$userprofile",
        "${userprofile",
        "%userprofile%",
        "%home%",
        "$env:userprofile",
        "$env:home",
        "%homedrive%",
        "%homepath%",
    ] {
        if lower.contains(env_ref) {
            return Err(format!(
                "Command references home-directory environment variable (`{env_ref}`); commands are restricted to the workspace."
            ));
        }
    }
    if !allow_secret_access && command_is_recursive_content_search(command) {
        return Err(
            "Recursive content search can read secret files (`.env`, keys) in the workspace; use the search_files tool or approve secret access explicitly.".to_string(),
        );
    }
    if !allow_secret_access && command_prints_git_content(command) {
        return Err(
            "Git commands that print patches or file contents can expose committed secrets; approve secret access explicitly or use metadata-only output (for example `git log --oneline`).".to_string(),
        );
    }
    for word in split_shell_words(command) {
        if !allow_secret_access && word_could_match_secret(&word) {
            return Err(format!(
                "Command references a pattern that could match secret/credential files (`{word}`); unconsented shell access to secret files is blocked."
            ));
        }
        for fragment in word.split(|c: char| {
            matches!(
                c,
                '\'' | '"' | '(' | ')' | '[' | ']' | '{' | '}' | ',' | ';' | '=' | '`'
            )
        }) {
            if path_fragment_escapes_workspace(cwd, fragment) {
                return Err(format!(
                    "Command references a path outside the workspace: `{fragment}`"
                ));
            }
            if !allow_secret_access && command_fragment_is_secret_path(fragment) {
                return Err(format!(
                    "Command references a secret/credential file (`{fragment}`); unconsented shell access to secret files is blocked."
                ));
            }
        }
    }
    Ok(())
}

/// Resolves existing path-like tokens through symlinks and rejects any that
/// escape the canonical workspace directory (closes `cat outside_link` bypass).
fn validate_resolved_command_paths(cwd: &Path, command: &str) -> Result<(), String> {
    for word in split_shell_words(command) {
        for fragment in word.split(|c: char| {
            matches!(
                c,
                '\'' | '"' | '(' | ')' | '[' | ']' | '{' | '}' | ',' | ';' | '=' | '`'
            )
        }) {
            let frag = fragment.trim();
            if frag.is_empty() || frag.starts_with('-') || frag.contains("://") {
                continue;
            }
            if matches!(frag, "/dev/null" | "/dev/stdout" | "/dev/stderr") {
                continue;
            }
            let candidate = if Path::new(frag).is_absolute() {
                PathBuf::from(frag)
            } else {
                cwd.join(frag)
            };
            if std::fs::symlink_metadata(&candidate).is_err() {
                continue;
            }
            if let Ok(resolved) = std::fs::canonicalize(&candidate) {
                if !resolved.starts_with(cwd) {
                    return Err(format!(
                        "Command path resolves outside the workspace (symlink escape): `{frag}`"
                    ));
                }
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn push_ro_bind_or_symlink(args: &mut Vec<String>, sys_path: &str) {
    let p = Path::new(sys_path);
    let Ok(meta) = std::fs::symlink_metadata(p) else {
        return;
    };
    if meta.file_type().is_symlink() {
        if let Ok(target) = std::fs::read_link(p) {
            // Absolute symlink targets like `/usr/bin` must become namespace-relative.
            let rel_target = target
                .strip_prefix("/")
                .unwrap_or(&target)
                .to_string_lossy()
                .to_string();
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if !name.is_empty() && !rel_target.is_empty() {
                args.push("--symlink".to_string());
                args.push(rel_target);
                args.push(format!("/{name}"));
            }
        }
    } else if meta.is_dir() || meta.is_file() {
        args.push("--ro-bind".to_string());
        args.push(sys_path.to_string());
        args.push(sys_path.to_string());
    }
}

#[cfg(target_os = "linux")]
fn bwrap_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        let version_ok = std::process::Command::new("bwrap")
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !version_ok {
            return false;
        }
        let mut probe = std::process::Command::new("bwrap");
        probe.args([
            "--die-with-parent",
            "--unshare-pid",
            "--ro-bind",
            "/usr",
            "/usr",
            "--symlink",
            "usr/bin",
            "/bin",
            "--symlink",
            "usr/lib",
            "/lib",
            "--symlink",
            "usr/lib64",
            "/lib64",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "/bin/true",
        ]);
        probe
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

#[cfg(target_os = "linux")]
fn build_bwrap_shell_command(cwd: &Path, command: &str, read_only: bool) -> Command {
    let mut args: Vec<String> = vec![
        "--die-with-parent".into(),
        "--new-session".into(),
        "--unshare-pid".into(),
        "--unshare-ipc".into(),
    ];
    push_ro_bind_or_symlink(&mut args, "/usr");
    for sys in [
        "/bin",
        "/sbin",
        "/lib",
        "/lib64",
        "/etc/alternatives",
        "/etc/ld.so.cache",
        "/etc/ld.so.conf",
        "/etc/ld.so.conf.d",
    ] {
        push_ro_bind_or_symlink(&mut args, sys);
    }
    args.extend([
        "--tmpfs".into(),
        "/tmp".into(),
        "--dev".into(),
        "/dev".into(),
        "--proc".into(),
        "/proc".into(),
    ]);
    // Neither mode gets network: the agent's shell is confined to the
    // workspace, so it must not be able to fetch or exfiltrate data over the
    // LAN or internet (previously only read-only commands were isolated).
    args.push("--unshare-net".into());
    if read_only {
        args.push("--ro-bind".into());
        args.push(cwd.to_string_lossy().to_string());
        args.push(cwd.to_string_lossy().to_string());
    } else {
        // Writable mode: the workspace is bind-mounted read-write. The host
        // files below stay read-only binds so tools that run offline keep
        // working (user/group lookup, timezone, CA files loaded at startup).
        for etc in [
            "/etc/resolv.conf",
            "/etc/hosts",
            "/etc/nsswitch.conf",
            "/etc/gai.conf",
            "/etc/passwd",
            "/etc/group",
            "/etc/ssl",
            "/etc/pki",
        ] {
            push_ro_bind_or_symlink(&mut args, etc);
        }
        args.push("--bind".into());
        args.push(cwd.to_string_lossy().to_string());
        args.push(cwd.to_string_lossy().to_string());
    }
    args.extend([
        "--setenv".into(),
        "HOME".into(),
        cwd.to_string_lossy().to_string(),
        "--chdir".into(),
        cwd.to_string_lossy().to_string(),
        "/bin/sh".into(),
        "-c".into(),
        command.to_string(),
    ]);

    let mut std_cmd = std::process::Command::new("bwrap");
    std_cmd.args(&args);
    Command::from(std_cmd)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_shell_inner(
    command: String,
    workspace_path: String,
    timeout: Duration,
    run_id: Option<String>,
    cancellers: ShellCancellers,
    restrict_to_workspace: bool,
    #[cfg_attr(not(target_os = "linux"), allow(unused_variables))] sandbox_read_only: bool,
    allow_secret_access: bool,
) -> Result<CommandRunResult, String> {
    if command.trim().is_empty() {
        return Err("Command cannot be empty.".to_string());
    }
    let cwd = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path `{workspace_path}`: {e}"))?;
    if !cwd.is_dir() {
        return Err("Workspace path is not a directory.".to_string());
    }
    if restrict_to_workspace {
        validate_workspace_command(&cwd, &command, allow_secret_access)?;
        validate_resolved_command_paths(&cwd, &command)?;
    }

    // Keep the fallback sender alive for the entire run; if a watch sender is
    // dropped, `changed()` resolves immediately with Err and would false-cancel.
    let (fallback_cancel_tx, mut cancel_rx) = watch::channel(false);
    let cancel_tx_keep_guard = fallback_cancel_tx.clone();
    let mut cancel_tx_keep: Option<watch::Sender<bool>> = None;
    let mut owned_run_id: Option<String> = None;

    if let Some(ref rid) = run_id {
        if !rid.trim().is_empty() {
            let (tx, rx) = watch::channel(false);
            {
                let mut map = cancellers.lock().await;
                if let Some(prev) = map.insert(rid.clone(), tx.clone()) {
                    let _ = prev.send(true);
                }
            }
            cancel_rx = rx;
            cancel_tx_keep = Some(tx);
            owned_run_id = Some(rid.clone());
        }
    }

    // Only Linux can be sandboxed (bubblewrap); every other platform reports the
    // unsandboxed defaults honestly in `CommandRunResult`.
    #[cfg(target_os = "linux")]
    let (use_bwrap, sandboxed, sandbox_mode) = {
        // Keep bubblewrap containment even when the user explicitly consented to a
        // secret-file command: bwrap still confines reads/writes to the workspace.
        if restrict_to_workspace && bwrap_available() {
            (
                true,
                true,
                if sandbox_read_only {
                    "bubblewrap-ro-no-net".to_string()
                } else {
                    "bubblewrap-ws-write".to_string()
                },
            )
        } else {
            (false, false, "cwd-only".to_string())
        }
    };
    #[cfg(not(target_os = "linux"))]
    let (use_bwrap, sandboxed, sandbox_mode) = (false, false, "cwd-only".to_string());

    let mut cmd = if use_bwrap {
        #[cfg(target_os = "linux")]
        {
            build_bwrap_shell_command(&cwd, &command, sandbox_read_only)
        }
        #[cfg(not(target_os = "linux"))]
        {
            unreachable!()
        }
    } else {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut std_cmd = std::process::Command::new("cmd");
            std_cmd.arg("/d").arg("/s");
            std_cmd.raw_arg(format!("/c \"{}\"", command));
            std_cmd.creation_flags(CREATE_NO_WINDOW);
            Command::from(std_cmd)
        }
        #[cfg(not(windows))]
        {
            let mut c = Command::new("sh");
            c.args(["-c", command.as_str()]);
            c
        }
    };

    #[cfg(unix)]
    cmd.process_group(0);

    cmd.current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let spawn_res = cmd.spawn();
    let mut child = match spawn_res {
        Ok(c) => c,
        Err(e) => {
            if let (Some(rid), Some(tx)) = (owned_run_id.as_deref(), cancel_tx_keep.as_ref()) {
                remove_canceller_if_owner(&cancellers, rid, tx).await;
            }
            return Err(format!("Failed to spawn shell command: {e}"));
        }
    };

    let started = Instant::now();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_task = tokio::spawn(async move {
        match stdout {
            Some(s) => read_stream_capped(s).await,
            None => (String::new(), false),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr {
            Some(s) => read_stream_capped(s).await,
            None => (String::new(), false),
        }
    });

    let cancel_wait = async {
        loop {
            match cancel_rx.changed().await {
                Ok(()) => {
                    if *cancel_rx.borrow_and_update() {
                        break;
                    }
                }
                Err(_) => std::future::pending::<()>().await,
            }
        }
    };
    tokio::pin!(cancel_wait);

    let mut timed_out = false;
    let mut cancelled = false;
    let status = tokio::select! {
        res = child.wait() => res.ok(),
        _ = &mut cancel_wait => {
            cancelled = true;
            kill_process_tree(&mut child).await;
            None
        }
        _ = tokio::time::sleep(timeout) => {
            timed_out = true;
            kill_process_tree(&mut child).await;
            None
        }
    };
    // Keep cancel_tx alive until after select loop so watch channel never closes early.
    let _ = (&cancel_tx_keep, &cancel_tx_keep_guard);

    let exit_code = status.and_then(|s| s.code());
    let (stdout_text, stdout_truncated) =
        tokio::time::timeout(Duration::from_secs(10), stdout_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_else(|| {
                (
                    "(stdout reader timed out after process exit)".to_string(),
                    false,
                )
            });
    let (stderr_text, stderr_truncated) =
        tokio::time::timeout(Duration::from_secs(10), stderr_task)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_else(|| {
                (
                    "(stderr reader timed out after process exit)".to_string(),
                    false,
                )
            });

    if let (Some(rid), Some(tx)) = (owned_run_id.as_deref(), cancel_tx_keep.as_ref()) {
        remove_canceller_if_owner(&cancellers, rid, tx).await;
    }

    Ok(CommandRunResult {
        exit_code,
        stdout: stdout_text,
        stderr: stderr_text,
        timed_out,
        cancelled,
        stdout_truncated,
        stderr_truncated,
        duration_ms: started.elapsed().as_millis() as u64,
        modified_files: Vec::new(),
        modified_files_truncated: false,
        sandboxed,
        sandbox_mode,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_run_command(
    command: String,
    workspace_path: String,
    timeout_ms: Option<u64>,
    run_id: Option<String>,
    restrict_to_workspace: Option<bool>,
    sandbox_read_only: Option<bool>,
    allow_secret_access: Option<bool>,
    state: State<'_, ShellRunnerState>,
) -> Result<CommandRunResult, String> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(120_000).clamp(1_000, 600_000));
    let restrict = restrict_to_workspace.unwrap_or(true);
    let allow_secrets = allow_secret_access.unwrap_or(false);
    let before_snap = if restrict {
        take_workspace_snapshot(Path::new(&workspace_path)).await
    } else {
        None
    };
    let mut result = run_shell_inner(
        command,
        workspace_path.clone(),
        timeout,
        run_id,
        state.cancellers.clone(),
        restrict,
        sandbox_read_only.unwrap_or(false),
        allow_secrets,
    )
    .await?;
    if restrict && !result.cancelled {
        let (mods, truncated) =
            collect_modified_files(Path::new(&workspace_path), before_snap).await;
        result.modified_files = mods;
        result.modified_files_truncated = truncated;
    }
    Ok(result)
}

#[tauri::command]
pub async fn cancel_agent_shell(
    run_id: String,
    state: State<'_, ShellRunnerState>,
) -> Result<bool, String> {
    Ok(cancel_shell_run(&state.cancellers, &run_id).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[test]
    fn search_content_finds_case_insensitive_matches_and_skips_binary() {
        let mut out = Vec::new();
        search_content_lines(
            "src/a.ts",
            "export const Foo = 1;\nconst bar = 2;\n",
            "foo",
            &mut out,
            10,
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].line_number, 1);

        let mut binary_out = Vec::new();
        search_content_lines("bin.dat", "foo\0foo", "foo", &mut binary_out, 10);
        assert!(binary_out.is_empty());
    }

    #[tokio::test]
    async fn read_stream_capped_keeps_both_head_and_tail_markers() {
        let (mut writer, reader) = tokio::io::duplex(80_000);
        let mut payload = vec![b'a'; OUTPUT_HEAD_KEEP_BYTES + 5_000];
        payload.extend(vec![b'b'; OUTPUT_TAIL_KEEP_BYTES + 1_000]);
        writer.write_all(&payload).await.unwrap();
        drop(writer);

        let (text, truncated) = read_stream_capped(reader).await;
        assert!(truncated);
        assert!(text.contains("truncated"));
        assert!(text.contains(&"a".repeat(500)));
        assert!(text.ends_with(&"b".repeat(500)));
    }

    #[tokio::test]
    async fn read_stream_capped_leaves_small_output_untouched() {
        let (mut writer, reader) = tokio::io::duplex(1_024);
        writer.write_all(b"short output\n").await.unwrap();
        drop(writer);
        let (text, truncated) = read_stream_capped(reader).await;
        assert!(!truncated);
        assert_eq!(text, "short output\n");
    }

    #[test]
    fn secret_dotenv_paths_are_recognized() {
        assert!(is_secret_file_path(".env"));
        assert!(is_secret_file_path("config/.env.local"));
        assert!(is_secret_file_path(".env.production"));
        assert!(!is_secret_file_path("src/env.ts"));
        assert!(!is_secret_file_path("environment.js"));
        for secret in [
            "id_rsa",
            "keys/id_ed25519",
            "id_ecdsa.bak",
            "server.pem",
            "tls.key",
            "cert.p12",
            ".npmrc",
            ".netrc",
            ".pypirc",
            ".git-credentials",
            "credentials.json",
            ".docker/config.json",
            ".envrc",
            "secrets.yaml",
            ".git/config",
            "sub/.git/config.worktree",
            "terraform.tfstate",
            "prod.tfstate.backup",
            ".e\\nv",
        ] {
            assert!(is_secret_file_path(secret), "expected secret: {secret}");
        }
        for non_secret in [
            "id_rsa.pub",
            "id_ed25519.pub",
            "src/env.ts",
            "package.json",
            "config.json",
            ".git/HEAD",
            "docs/git/config.md",
        ] {
            assert!(
                !is_secret_file_path(non_secret),
                "expected non-secret: {non_secret}"
            );
        }
    }

    #[test]
    fn workspace_command_guard_blocks_secret_files_and_home_env_vars_unless_consented() {
        let cwd = std::env::temp_dir().join("nexus-ws-secret-guard");
        for bad in [
            "cat .env",
            "type .env.local",
            "grep KEY .env.production",
            "cat ~/.ssh/id_rsa",
            "cat id_rsa",
            "cat server.pem",
            "type C:\\keys\\private.key",
            "git show HEAD:.env",
            "echo $HOME",
            "cat $HOME/.bashrc",
            "type %USERPROFILE%\\secret",
            // Shell glob, bracket, quote-concatenation, and brace bypasses.
            "cat .en*",
            "cat .e?v",
            "cat .[e]nv",
            "cat .e{nv,}",
            "cat .e''nv",
            "cat *",
            "type *",
            "type .en*",
            // GNU grep recursive spellings.
            "grep -d recurse KEY .",
            "grep --directories=recurse KEY .",
            "grep --directories recurse KEY .",
            "grep -drecurse KEY .",
            "git grep KEY",
            // POSIX backslash escapes that collapse to `.env` in a real shell.
            "cat .\\env",
            "cat .e\\nv",
            "cat .\\e\\nv",
            // `.git/config` and Terraform state can contain credentials.
            "cat .git/config",
            "cat .git\\config",
            "cat terraform.tfstate",
            "cat prod.tfstate.backup",
            // Git history patches/blobs can contain committed secrets.
            "git show",
            "git show HEAD",
            "git log -p",
            "git log -1 --patch",
            "git -C repo log -p --all",
            "g\\it show",
            "git log -\\p",
        ] {
            assert!(
                validate_workspace_command(&cwd, bad, false).is_err(),
                "expected unconsented rejection: {bad}"
            );
        }
        // Explicit per-call user consent permits in-workspace secret path tokens,
        // but never disables workspace containment or home env var blocks.
        assert!(validate_workspace_command(&cwd, "cat .env", true).is_ok());
        assert!(validate_workspace_command(&cwd, "cat .en*", true).is_ok());
        assert!(validate_workspace_command(&cwd, "grep -d recurse KEY .", true).is_ok());
        assert!(validate_workspace_command(&cwd, "git show", true).is_ok());
        assert!(validate_workspace_command(&cwd, "git log -p", true).is_ok());
        assert!(validate_workspace_command(&cwd, "cat ../.env", true).is_err());
        assert!(validate_workspace_command(&cwd, "cat $HOME/.env", true).is_err());
        // Non-secret commands stay allowed without consent.
        for ok in [
            "cat src/main.rs",
            "cat *.ts",
            "grep KEY src/main.rs",
            "grep -n KEY README.md",
            "ls src",
            "git status",
            "git log --oneline -5",
            "git log -1 --pretty=format:\"%h %s\"",
        ] {
            assert!(
                validate_workspace_command(&cwd, ok, false).is_ok(),
                "expected allowed: {ok}"
            );
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn bubblewrap_sandbox_confines_reads_and_writes_and_tracks_modifications() {
        if !bwrap_available() {
            return;
        }
        let base = std::env::temp_dir().join(format!(
            "nexus_bwrap_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let outside = base.join("outside");
        let ws = base.join("ws");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(outside.join("secret.txt"), "TOP_SECRET").unwrap();
        std::fs::write(ws.join("inside.txt"), "hello").unwrap();
        std::os::unix::fs::symlink(outside.join("secret.txt"), ws.join("outside_link")).unwrap();

        // 1. Symlink escape is rejected lexically/canonical-wise even without bwrap.
        assert!(validate_resolved_command_paths(
            &std::fs::canonicalize(&ws).unwrap(),
            "cat outside_link"
        )
        .is_err());

        // 2. Obfuscated host path (report 2.5 `chr(47)` bypass) bypasses lexical checks,
        // but bubblewrap minimal root hides `/etc/hostname` and outside workspace dirs.
        let ws_str = ws.to_string_lossy().to_string();
        let map: ShellCancellers = Arc::new(Mutex::new(HashMap::new()));
        assert!(validate_workspace_command(
            &std::fs::canonicalize(&ws).unwrap(),
            "python3 -c \"import os;print('HIDDEN_OK' if not os.path.exists(chr(47)+'etc/hostname') else 'LEAKED')\"",
            false,
        )
        .is_ok());
        let probe = run_shell_inner(
            "python3 -c \"import os;print('HIDDEN_OK' if not os.path.exists(chr(47)+'etc/hostname') else 'LEAKED')\""
                .to_string(),
            ws_str.clone(),
            Duration::from_secs(10),
            None,
            map.clone(),
            true,
            true,
            false,
        )
        .await
        .unwrap();
        assert!(probe.sandboxed, "expected bubblewrap sandbox active");
        assert!(
            probe.stdout.contains("HIDDEN_OK"),
            "stdout: {}",
            probe.stdout
        );

        // 3. Read-only sandbox blocks workspace writes AND external network.
        let ro_write = run_shell_inner(
            "echo blocked > should_fail.txt".to_string(),
            ws_str.clone(),
            Duration::from_secs(10),
            None,
            map.clone(),
            true,
            true,
            false,
        )
        .await
        .unwrap();
        assert_ne!(
            ro_write.exit_code,
            Some(0),
            "read-only sandbox allowed write"
        );
        assert!(!ws.join("should_fail.txt").exists());

        // 4. Workspace-write sandbox allows writing inside workspace and tracks the change.
        let snap = take_workspace_snapshot(&ws).await;
        let rw = run_shell_inner(
            "printf 'new content' > created.txt".to_string(),
            ws_str.clone(),
            Duration::from_secs(10),
            None,
            map.clone(),
            true,
            false,
            false,
        )
        .await
        .unwrap();
        assert_eq!(rw.exit_code, Some(0), "stderr: {}", rw.stderr);
        assert!(ws.join("created.txt").exists());
        let (mods, truncated) = collect_modified_files(&ws, snap).await;
        assert!(!truncated);
        assert!(mods.iter().any(|m| m.relative_path == "created.txt"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn workspace_path_guard_rejects_escapes_but_allows_relative_and_inside_absolute() {
        let cwd = std::env::temp_dir().join("nexus-ws-guard");
        let inside_abs = cwd.join("src").join("main.rs");
        let inside_str = inside_abs.to_string_lossy().to_string();
        for ok in [
            "git status".to_string(),
            "echo \"hello world\"".to_string(),
            "cat src/main.rs".to_string(),
            format!("cat {inside_str}"),
        ] {
            assert!(
                validate_workspace_command(&cwd, &ok, false).is_ok(),
                "expected allowed: {ok}"
            );
        }
        for bad in [
            "cat ../secret".to_string(),
            "cat src/../../secret".to_string(),
            "cat ~/.ssh/id_rsa".to_string(),
            "type C:\\Users\\Public\\secret.txt".to_string(),
            "cat /etc/passwd".to_string(),
            "cat \\\\server\\share\\file".to_string(),
            "node -e \"console.log(require('fs').readFileSync('/etc/passwd'))\"".to_string(),
        ] {
            assert!(
                validate_workspace_command(&cwd, &bad, false).is_err(),
                "expected rejected: {bad}"
            );
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_shell_preserves_quoted_arguments_and_supports_cancel() {
        use std::process::Command as StdCommand;
        let dir = std::env::temp_dir().join(format!(
            "nexus_shell_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for args in [
            vec!["init"],
            vec!["config", "user.email", "t@t.com"],
            vec!["config", "user.name", "T"],
            vec!["commit", "--allow-empty", "-m", "initial quoted subject"],
        ] {
            let st = StdCommand::new("git")
                .args(&args)
                .current_dir(&dir)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(st.success(), "git {:?} failed", args);
        }

        let map: ShellCancellers = Arc::new(Mutex::new(HashMap::new()));
        let log_res = run_shell_inner(
            "git log -1 --pretty=format:\"%h %s\"".to_string(),
            dir.to_string_lossy().to_string(),
            Duration::from_secs(15),
            None,
            map.clone(),
            true,
            false,
            false,
        )
        .await
        .unwrap();
        assert_eq!(log_res.exit_code, Some(0), "stderr: {}", log_res.stderr);
        assert!(
            log_res.stdout.trim().ends_with("initial quoted subject"),
            "stdout was: {:?}",
            log_res.stdout
        );

        let echo_res = run_shell_inner(
            "echo \"hello world\"".to_string(),
            dir.to_string_lossy().to_string(),
            Duration::from_secs(10),
            None,
            map.clone(),
            true,
            false,
            false,
        )
        .await
        .unwrap();
        assert_eq!(echo_res.stdout.trim(), "\"hello world\"");

        let dir_for_task = dir.to_string_lossy().to_string();
        let map_for_task = map.clone();
        let handle = tokio::spawn(async move {
            run_shell_inner(
                "ping -n 20 127.0.0.1 > NUL".to_string(),
                dir_for_task,
                Duration::from_secs(30),
                Some("cancel-unit-1".to_string()),
                map_for_task,
                false,
                false,
                false,
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(1_000)).await;
        assert!(cancel_shell_run(&map, "cancel-unit-1").await);
        let cancelled_out = tokio::time::timeout(Duration::from_secs(10), handle)
            .await
            .expect("cancelled command should finish quickly")
            .unwrap()
            .unwrap();
        assert!(cancelled_out.cancelled);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
