//! GitHub control for the workspace: token storage in the OS keychain,
//! authenticated `git fetch` / `git push`, and pull-request create / list /
//! review / merge against `https://api.github.com`.
//!
//! Security rules enforced here:
//! * The token is read from the OS keychain and is never returned to the UI.
//! * `git` receives the token through environment-injected config
//!   (`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0`), never on
//!   the command line and never written into `.git/config`, so it cannot leak
//!   through the process list or through the repository.
//! * Only `github.com` remotes are authenticated; every other host is refused
//!   for push instead of silently sending credentials elsewhere.
//! * Every error string is scrubbed of token-shaped substrings.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

use crate::keyring_store;

/// Keychain account that holds the GitHub token.
pub const GITHUB_TOKEN_ACCOUNT: &str = "github-token";

const API_BASE: &str = "https://api.github.com";
const API_VERSION: &str = "2022-11-28";
const GIT_TIMEOUT: Duration = Duration::from_secs(60);
const PUSH_TIMEOUT: Duration = Duration::from_secs(180);
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubIdentity {
    pub has_token: bool,
    pub login: Option<String>,
    pub scopes: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubRepoInfo {
    pub is_repo: bool,
    pub remote: Option<String>,
    pub url: Option<String>,
    pub host: Option<String>,
    pub owner: Option<String>,
    pub repo: Option<String>,
    pub is_github: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullRequest {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub draft: bool,
    pub html_url: String,
    pub head_ref: String,
    pub base_ref: String,
    pub author: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubPushResult {
    pub remote: String,
    pub branch: String,
    pub summary: String,
}

/// `owner/repo` parsed out of a git remote URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoSlug {
    pub host: String,
    pub owner: String,
    pub repo: String,
}

impl RepoSlug {
    pub fn is_github(&self) -> bool {
        self.host == "github.com"
    }
}

fn valid_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment.len() <= 100
        && !segment.starts_with('.')
        && !segment.ends_with('.')
        && !segment.contains("..")
        && segment
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

/// Parses `https://github.com/owner/repo.git`, `git@github.com:owner/repo.git`
/// and `ssh://git@github.com:22/owner/repo` into a slug. Anything with extra
/// path segments, traversal, or a non-host-like authority is rejected.
pub fn parse_remote_url(url: &str) -> Option<RepoSlug> {
    let raw = url.trim();
    if raw.is_empty() || raw.chars().any(char::is_whitespace) {
        return None;
    }

    let (authority, path) = if let Some((_, rest)) = raw.split_once("://") {
        match rest.split_once('/') {
            Some((authority, path)) => (authority.to_string(), path.to_string()),
            None => (rest.to_string(), String::new()),
        }
    } else if let Some((authority, path)) = raw.split_once(':') {
        (authority.to_string(), path.to_string())
    } else {
        return None;
    };

    let authority = authority.rsplit('@').next().unwrap_or(&authority);
    let host = authority.split(':').next().unwrap_or(authority);
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return None;
    }

    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/');
    let owner = parts.next()?;
    let repo = parts.next()?;
    if parts.next().is_some() || !valid_segment(owner) || !valid_segment(repo) {
        return None;
    }

    Some(RepoSlug {
        host,
        owner: owner.to_string(),
        repo: repo.to_string(),
    })
}

/// Strips any `user:password@` userinfo from a remote URL. A remote URL can
/// embed a credential (`https://user:ghp_…@github.com/owner/repo.git`), and the
/// UI must never receive it.
pub fn sanitize_remote_url(url: &str) -> String {
    let raw = url.trim();
    if let Some((scheme, rest)) = raw.split_once("://") {
        let (authority, path) = match rest.split_once('/') {
            Some((authority, path)) => (authority, Some(path)),
            None => (rest, None),
        };
        let host = authority.rsplit('@').next().unwrap_or(authority);
        return match path {
            Some(path) => format!("{scheme}://{host}/{path}"),
            None => format!("{scheme}://{host}"),
        };
    }
    // scp-like `user@host:path` — keep only `host:path`.
    if let Some((authority, path)) = raw.split_once(':') {
        if !authority.contains('/') {
            let host = authority.rsplit('@').next().unwrap_or(authority);
            return format!("{host}:{path}");
        }
    }
    raw.to_string()
}

/// `Authorization: Basic` value for `x-access-token:<token>`.
pub fn basic_auth_value(token: &str) -> String {
    B64.encode(format!("x-access-token:{token}"))
}

fn is_token_shape(word: &str) -> bool {
    const PREFIXES: [&str; 6] = ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"];
    PREFIXES.iter().any(|p| word.starts_with(p)) && word.len() >= 20
}

/// Removes the live token, its base64 forms, and any token-shaped substring
/// from a message that may be shown in the UI or written to a log.
pub fn scrub_secrets(text: &str, token: &str) -> String {
    let mut out = text.to_string();
    if !token.is_empty() {
        out = out.replace(token, "***");
        out = out.replace(&basic_auth_value(token), "***");
        out = out.replace(&B64.encode(token), "***");
    }
    out.split_inclusive(|c: char| c.is_whitespace() || c == '"' || c == '\'')
        .map(|word| {
            let trimmed = word.trim_matches(|c: char| c.is_whitespace() || c == '"' || c == '\'');
            if is_token_shape(trimmed) {
                word.replace(trimmed, "***")
            } else {
                word.to_string()
            }
        })
        .collect()
}

struct GitOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

async fn run_git(
    workspace: &Path,
    args: &[&str],
    timeout: Duration,
    token: Option<&str>,
) -> Result<GitOutput, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(workspace).args(args);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("LC_ALL", "C");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    if let Some(token) = token.filter(|t| !t.is_empty()) {
        cmd.env("GIT_CONFIG_COUNT", "1");
        cmd.env("GIT_CONFIG_KEY_0", "http.https://github.com/.extraheader");
        cmd.env(
            "GIT_CONFIG_VALUE_0",
            format!("Authorization: Basic {}", basic_auth_value(token)),
        );
    }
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
        stdout: String::from_utf8_lossy(&output.stdout).trim().to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
    })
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

fn read_token() -> Result<Option<String>, String> {
    let token = keyring_store::get_api_key(GITHUB_TOKEN_ACCOUNT.to_string())?;
    Ok(token.filter(|t| !t.trim().is_empty()))
}

async fn current_branch(dir: &Path) -> Result<String, String> {
    let out = run_git(
        dir,
        &["rev-parse", "--abbrev-ref", "HEAD"],
        GIT_TIMEOUT,
        None,
    )
    .await?;
    if !out.success {
        return Err(if out.stderr.is_empty() {
            "Could not read the current branch.".to_string()
        } else {
            out.stderr
        });
    }
    let branch = out.stdout.trim().to_string();
    if branch.is_empty() || branch == "HEAD" {
        return Err(
            "HEAD is detached — check out a branch before using GitHub actions.".to_string(),
        );
    }
    Ok(branch)
}

async fn upstream_branch(dir: &Path) -> Option<String> {
    let out = run_git(
        dir,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        GIT_TIMEOUT,
        None,
    )
    .await
    .ok()?;
    if !out.success {
        return None;
    }
    let upstream = out.stdout.trim().to_string();
    (!upstream.is_empty()).then_some(upstream)
}

/// Remote name + URL, preferring `origin`.
async fn remote_url(dir: &Path) -> Result<(String, String), String> {
    let list = run_git(dir, &["remote"], GIT_TIMEOUT, None).await?;
    if !list.success {
        return Err("Could not read git remotes.".to_string());
    }
    let remotes: Vec<&str> = list
        .stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if remotes.is_empty() {
        return Err("This repository has no git remote.".to_string());
    }
    let name = if remotes.contains(&"origin") {
        "origin".to_string()
    } else {
        remotes[0].to_string()
    };
    let out = run_git(dir, &["remote", "get-url", &name], GIT_TIMEOUT, None).await?;
    if !out.success || out.stdout.trim().is_empty() {
        return Err(format!("Could not read the URL of remote '{name}'."));
    }
    Ok((name, out.stdout.trim().to_string()))
}

struct RepoContext {
    dir: PathBuf,
    remote: String,
    slug: RepoSlug,
}

async fn repo_context(workspace_path: &str) -> Result<RepoContext, String> {
    let dir = workspace_dir(workspace_path)?;
    let inside = run_git(
        &dir,
        &["rev-parse", "--is-inside-work-tree"],
        GIT_TIMEOUT,
        None,
    )
    .await?;
    if !inside.success || inside.stdout.trim() != "true" {
        return Err("This folder is not a Git repository.".to_string());
    }
    let (remote, url) = remote_url(&dir).await?;
    let slug = parse_remote_url(&url)
        .ok_or_else(|| format!("Could not read owner/repo from the remote URL of '{remote}'."))?;
    if !slug.is_github() {
        return Err(format!(
            "NexusAgent only authenticates github.com remotes; '{remote}' points at {}.",
            slug.host
        ));
    }
    Ok(RepoContext { dir, remote, slug })
}

struct ApiResponse {
    status: u16,
    json: Value,
    scopes: Vec<String>,
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .user_agent(concat!("NexusAgent/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| format!("Could not initialize the HTTP client: {err}"))
}

fn api_error_message(status: u16, json: &Value) -> String {
    let message = json
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("GitHub rejected the request.");
    let detail = json
        .get("errors")
        .and_then(Value::as_array)
        .and_then(|errors| errors.first())
        .and_then(|first| first.get("message").or_else(|| first.get("code")))
        .and_then(Value::as_str);
    match detail {
        Some(detail) if !detail.is_empty() => {
            format!("GitHub returned {status}: {message} ({detail})")
        }
        _ => format!("GitHub returned {status}: {message}"),
    }
}

async fn api_call(
    token: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<ApiResponse, String> {
    let client = http_client()?;
    let url = format!("{API_BASE}{path}");
    let mut req = client
        .request(method, &url)
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", API_VERSION);
    if let Some(body) = body {
        req = req
            .header("Content-Type", "application/json")
            .body(body.to_string());
    }
    let response = req
        .send()
        .await
        .map_err(|err| scrub_secrets(&format!("Could not reach GitHub: {err}"), token))?;
    let status = response.status().as_u16();
    let scopes = response
        .headers()
        .get("x-oauth-scopes")
        .and_then(|value| value.to_str().ok())
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|scope| !scope.is_empty())
                .map(str::to_string)
                .collect::<Vec<String>>()
        })
        .unwrap_or_default();
    let text = response
        .text()
        .await
        .map_err(|err| scrub_secrets(&format!("Could not read GitHub's response: {err}"), token))?;
    let json = if text.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&text).unwrap_or(Value::Null)
    };
    Ok(ApiResponse {
        status,
        json,
        scopes,
    })
}

fn pull_request_from_json(value: &Value) -> Option<GithubPullRequest> {
    Some(GithubPullRequest {
        number: value.get("number")?.as_u64()?,
        title: value
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("(untitled)")
            .to_string(),
        state: value
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("open")
            .to_string(),
        draft: value.get("draft").and_then(Value::as_bool).unwrap_or(false),
        html_url: value
            .get("html_url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        head_ref: value
            .pointer("/head/ref")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        base_ref: value
            .pointer("/base/ref")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        author: value
            .pointer("/user/login")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        created_at: value
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        updated_at: value
            .get("updated_at")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
    })
}

async fn identity_for_token(token: &str) -> GithubIdentity {
    match api_call(token, reqwest::Method::GET, "/user", None).await {
        Ok(res) if res.status == 200 => GithubIdentity {
            has_token: true,
            login: res
                .json
                .get("login")
                .and_then(Value::as_str)
                .map(str::to_string),
            scopes: res.scopes,
            error: None,
        },
        Ok(res) => GithubIdentity {
            has_token: true,
            login: None,
            scopes: Vec::new(),
            error: Some(scrub_secrets(
                &api_error_message(res.status, &res.json),
                token,
            )),
        },
        Err(err) => GithubIdentity {
            has_token: true,
            login: None,
            scopes: Vec::new(),
            error: Some(err),
        },
    }
}

#[tauri::command]
pub async fn github_identity() -> GithubIdentity {
    match read_token() {
        Ok(Some(token)) => identity_for_token(&token).await,
        Ok(None) => GithubIdentity {
            has_token: false,
            login: None,
            scopes: Vec::new(),
            error: None,
        },
        Err(err) => GithubIdentity {
            has_token: false,
            login: None,
            scopes: Vec::new(),
            error: Some(err),
        },
    }
}

/// Verifies the token against `GET /user` and only then stores it, so a bad
/// token can never be saved and later used for a push.
#[tauri::command]
pub async fn github_set_token(token: String) -> Result<GithubIdentity, String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("Paste a GitHub token first.".to_string());
    }
    if token.chars().any(char::is_whitespace) {
        return Err("A GitHub token cannot contain spaces.".to_string());
    }
    let res = api_call(&token, reqwest::Method::GET, "/user", None).await?;
    if res.status != 200 {
        return Err(scrub_secrets(
            &api_error_message(res.status, &res.json),
            &token,
        ));
    }
    keyring_store::set_api_key(GITHUB_TOKEN_ACCOUNT.to_string(), token.clone())?;
    Ok(GithubIdentity {
        has_token: true,
        login: res
            .json
            .get("login")
            .and_then(Value::as_str)
            .map(str::to_string),
        scopes: res.scopes,
        error: None,
    })
}

#[tauri::command]
pub async fn github_clear_token() -> Result<GithubIdentity, String> {
    keyring_store::delete_api_key(GITHUB_TOKEN_ACCOUNT.to_string())?;
    Ok(GithubIdentity {
        has_token: false,
        login: None,
        scopes: Vec::new(),
        error: None,
    })
}

#[tauri::command]
pub async fn github_repo(workspace_path: String) -> GithubRepoInfo {
    let empty = GithubRepoInfo {
        is_repo: false,
        remote: None,
        url: None,
        host: None,
        owner: None,
        repo: None,
        is_github: false,
        branch: None,
        upstream: None,
        error: None,
    };
    let dir = match workspace_dir(&workspace_path) {
        Ok(dir) => dir,
        Err(err) => {
            return GithubRepoInfo {
                error: Some(err),
                ..empty
            }
        }
    };
    let inside = match run_git(
        &dir,
        &["rev-parse", "--is-inside-work-tree"],
        GIT_TIMEOUT,
        None,
    )
    .await
    {
        Ok(out) => out,
        Err(err) => {
            return GithubRepoInfo {
                error: Some(err),
                ..empty
            }
        }
    };
    if !inside.success || inside.stdout.trim() != "true" {
        return GithubRepoInfo {
            error: Some("This folder is not a Git repository.".to_string()),
            ..empty
        };
    }

    let (remote, url) = match remote_url(&dir).await {
        Ok(pair) => pair,
        Err(err) => {
            return GithubRepoInfo {
                is_repo: true,
                branch: current_branch(&dir).await.ok(),
                upstream: upstream_branch(&dir).await,
                error: Some(err),
                ..empty
            }
        }
    };
    let slug = parse_remote_url(&url);
    GithubRepoInfo {
        is_repo: true,
        remote: Some(remote),
        url: Some(sanitize_remote_url(&url)),
        host: slug.as_ref().map(|s| s.host.clone()),
        owner: slug.as_ref().map(|s| s.owner.clone()),
        repo: slug.as_ref().map(|s| s.repo.clone()),
        is_github: slug.as_ref().is_some_and(RepoSlug::is_github),
        branch: current_branch(&dir).await.ok(),
        upstream: upstream_branch(&dir).await,
        error: None,
    }
}

#[tauri::command]
pub async fn github_fetch(workspace_path: String) -> Result<String, String> {
    let ctx = repo_context(&workspace_path).await?;
    let token = read_token()?;
    let out = run_git(
        &ctx.dir,
        &["fetch", "--prune", &ctx.remote],
        GIT_TIMEOUT,
        token.as_deref(),
    )
    .await?;
    if !out.success {
        return Err(scrub_secrets(
            &if out.stderr.is_empty() {
                format!("git fetch from '{}' failed.", ctx.remote)
            } else {
                out.stderr
            },
            token.as_deref().unwrap_or_default(),
        ));
    }
    Ok(format!("Fetched {}.", ctx.remote))
}

#[tauri::command]
pub async fn github_push(
    workspace_path: String,
    set_upstream: bool,
) -> Result<GithubPushResult, String> {
    let ctx = repo_context(&workspace_path).await?;
    let token = read_token()?
        .ok_or_else(|| "Add a GitHub token in Settings → GitHub before pushing.".to_string())?;
    let branch = current_branch(&ctx.dir).await?;
    let args: Vec<&str> = if set_upstream {
        vec!["push", "--set-upstream", &ctx.remote, &branch]
    } else {
        vec!["push", &ctx.remote, &branch]
    };
    let out = run_git(&ctx.dir, &args, PUSH_TIMEOUT, Some(&token)).await?;
    if !out.success {
        return Err(scrub_secrets(
            &if out.stderr.is_empty() {
                format!("Pushing {branch} to '{}' failed.", ctx.remote)
            } else {
                out.stderr
            },
            &token,
        ));
    }
    Ok(GithubPushResult {
        remote: ctx.remote,
        branch,
        summary: if out.stderr.is_empty() {
            "Push complete.".to_string()
        } else {
            scrub_secrets(&out.stderr, &token)
        },
    })
}

#[tauri::command]
pub async fn github_pr_list(
    workspace_path: String,
    state: String,
) -> Result<Vec<GithubPullRequest>, String> {
    let ctx = repo_context(&workspace_path).await?;
    let token = read_token()?.ok_or_else(|| {
        "Add a GitHub token in Settings → GitHub before listing pull requests.".to_string()
    })?;
    let state = match state.trim() {
        "closed" | "all" => state.trim().to_string(),
        _ => "open".to_string(),
    };
    let path = format!(
        "/repos/{}/{}/pulls?state={state}&per_page=30",
        ctx.slug.owner, ctx.slug.repo
    );
    let res = api_call(&token, reqwest::Method::GET, &path, None).await?;
    if res.status != 200 {
        return Err(scrub_secrets(
            &api_error_message(res.status, &res.json),
            &token,
        ));
    }
    let items = res
        .json
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(pull_request_from_json)
        .collect();
    Ok(items)
}

#[tauri::command]
pub async fn github_pr_create(
    workspace_path: String,
    title: String,
    body: String,
    base: Option<String>,
    draft: bool,
) -> Result<GithubPullRequest, String> {
    let ctx = repo_context(&workspace_path).await?;
    let token = read_token()?.ok_or_else(|| {
        "Add a GitHub token in Settings → GitHub before opening a pull request.".to_string()
    })?;
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("A pull request title is required.".to_string());
    }
    let head = current_branch(&ctx.dir).await?;
    let base = match base.map(|b| b.trim().to_string()).filter(|b| !b.is_empty()) {
        Some(base) => base,
        None => {
            let res = api_call(
                &token,
                reqwest::Method::GET,
                &format!("/repos/{}/{}", ctx.slug.owner, ctx.slug.repo),
                None,
            )
            .await?;
            if res.status != 200 {
                return Err(scrub_secrets(
                    &api_error_message(res.status, &res.json),
                    &token,
                ));
            }
            res.json
                .get("default_branch")
                .and_then(Value::as_str)
                .unwrap_or("main")
                .to_string()
        }
    };
    if base == head {
        return Err(format!(
            "The base branch and the head branch are both '{base}' — push a feature branch first."
        ));
    }

    let payload = json!({
        "title": title,
        "body": body,
        "head": head,
        "base": base,
        "draft": draft,
    });
    let path = format!("/repos/{}/{}/pulls", ctx.slug.owner, ctx.slug.repo);
    let res = api_call(&token, reqwest::Method::POST, &path, Some(payload)).await?;
    if res.status != 201 {
        let message = api_error_message(res.status, &res.json);
        let hint = if res.status == 422 && message.contains("head") {
            " Push the branch to GitHub first."
        } else {
            ""
        };
        return Err(scrub_secrets(&format!("{message}{hint}"), &token));
    }
    pull_request_from_json(&res.json).ok_or_else(|| {
        "GitHub created the pull request but returned an unexpected response.".to_string()
    })
}

#[tauri::command]
pub async fn github_pr_merge(
    workspace_path: String,
    number: u64,
    method: String,
) -> Result<String, String> {
    let ctx = repo_context(&workspace_path).await?;
    let token = read_token()?.ok_or_else(|| {
        "Add a GitHub token in Settings → GitHub before merging a pull request.".to_string()
    })?;
    if number == 0 {
        return Err("A pull request number is required.".to_string());
    }
    let merge_method = match method.trim() {
        "merge" | "rebase" | "squash" => method.trim().to_string(),
        other => {
            return Err(format!(
                "Unsupported merge method '{other}' — use squash, merge or rebase."
            ))
        }
    };
    let path = format!(
        "/repos/{}/{}/pulls/{number}/merge",
        ctx.slug.owner, ctx.slug.repo
    );
    let res = api_call(
        &token,
        reqwest::Method::PUT,
        &path,
        Some(json!({ "merge_method": merge_method })),
    )
    .await?;
    if res.status != 200 {
        return Err(scrub_secrets(
            &api_error_message(res.status, &res.json),
            &token,
        ));
    }
    Ok(format!("Merged #{number} ({merge_method})."))
}

#[tauri::command]
pub async fn github_pr_review(
    workspace_path: String,
    number: u64,
    event: String,
    body: String,
) -> Result<String, String> {
    let ctx = repo_context(&workspace_path).await?;
    let token = read_token()?.ok_or_else(|| {
        "Add a GitHub token in Settings → GitHub before reviewing a pull request.".to_string()
    })?;
    if number == 0 {
        return Err("A pull request number is required.".to_string());
    }
    let event = match event.trim() {
        "APPROVE" | "REQUEST_CHANGES" | "COMMENT" => event.trim().to_string(),
        other => {
            return Err(format!(
                "Unsupported review event '{other}' — use APPROVE, REQUEST_CHANGES or COMMENT."
            ))
        }
    };
    let body = body.trim().to_string();
    if body.is_empty() && event != "APPROVE" {
        return Err("A review comment is required for this review type.".to_string());
    }
    let path = format!(
        "/repos/{}/{}/pulls/{number}/reviews",
        ctx.slug.owner, ctx.slug.repo
    );
    let res = api_call(
        &token,
        reqwest::Method::POST,
        &path,
        Some(json!({ "event": event, "body": body })),
    )
    .await?;
    if res.status != 200 && res.status != 201 {
        return Err(scrub_secrets(
            &api_error_message(res.status, &res.json),
            &token,
        ));
    }
    Ok(format!("Review submitted on #{number} ({event})."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_ssh_and_scp_remotes() {
        let https = parse_remote_url("https://github.com/Fullclip634/NexusAgent.git").unwrap();
        assert_eq!(https.host, "github.com");
        assert_eq!(https.owner, "Fullclip634");
        assert_eq!(https.repo, "NexusAgent");
        assert!(https.is_github());

        let scp = parse_remote_url("git@github.com:Fullclip634/NexusAgent.git").unwrap();
        assert_eq!(scp, https);

        let ssh = parse_remote_url("ssh://git@github.com:22/Fullclip634/NexusAgent").unwrap();
        assert_eq!(ssh, https);

        let trailing = parse_remote_url("https://github.com/Fullclip634/NexusAgent/").unwrap();
        assert_eq!(trailing, https);
    }

    #[test]
    fn rejects_non_repo_and_traversal_remotes() {
        assert!(parse_remote_url("").is_none());
        assert!(parse_remote_url("https://github.com/owner").is_none());
        assert!(parse_remote_url("https://github.com/owner/repo/extra").is_none());
        assert!(parse_remote_url("https://github.com/../repo").is_none());
        assert!(parse_remote_url("https://github.com/owner/re po").is_none());
        assert!(parse_remote_url("https://exa mple.com/owner/repo").is_none());
    }

    #[test]
    fn sanitize_removes_embedded_credentials() {
        assert_eq!(
            sanitize_remote_url("https://user:ghp_secret@github.com/owner/repo.git"),
            "https://github.com/owner/repo.git"
        );
        assert_eq!(
            sanitize_remote_url("git@github.com:owner/repo.git"),
            "github.com:owner/repo.git"
        );
        assert_eq!(
            sanitize_remote_url("https://github.com/owner/repo.git"),
            "https://github.com/owner/repo.git"
        );
        assert_eq!(
            sanitize_remote_url("ssh://git@github.com:22/owner/repo"),
            "ssh://github.com:22/owner/repo"
        );
        // A bare host with no path keeps its shape.
        assert_eq!(
            sanitize_remote_url("https://user:pw@github.com"),
            "https://github.com"
        );
        // Anything that is not a URL is returned unchanged.
        assert_eq!(
            sanitize_remote_url("/srv/git/repo.git"),
            "/srv/git/repo.git"
        );
    }

    #[test]
    fn other_hosts_are_not_github() {
        let gitlab = parse_remote_url("https://gitlab.com/owner/repo.git").unwrap();
        assert!(!gitlab.is_github());
        assert_eq!(gitlab.host, "gitlab.com");
    }

    #[test]
    fn basic_auth_value_encodes_x_access_token() {
        assert_eq!(
            basic_auth_value("abc"),
            B64.encode("x-access-token:abc").as_str()
        );
    }

    #[test]
    fn scrub_removes_live_token_and_token_shapes() {
        let token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
        let message = format!(
            "remote: https://x-access-token:{token}@github.com failed; header Authorization: Basic {}",
            basic_auth_value(token)
        );
        let scrubbed = scrub_secrets(&message, token);
        assert!(!scrubbed.contains(token));
        assert!(!scrubbed.contains(&basic_auth_value(token)));
        assert!(scrubbed.contains("***"));
    }

    #[test]
    fn scrub_redacts_unknown_token_shapes() {
        let scrubbed = scrub_secrets("failed with ghp_zzzzzzzzzzzzzzzzzzzzzzzz", "");
        assert!(!scrubbed.contains("ghp_zzzzzzzzzzzzzzzzzzzzzzzz"));
        assert!(scrubbed.contains("***"));
    }

    #[test]
    fn scrub_keeps_ordinary_text() {
        assert_eq!(
            scrub_secrets("nothing secret here", ""),
            "nothing secret here"
        );
    }
}
