use crate::cli_runner::{configure_command, kill_process_tree, resolve_binary};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{oneshot, Mutex};

const INIT_TIMEOUT_MS: u64 = 45_000;
const REQUEST_TIMEOUT_MS: u64 = 30_000;
const TOOL_CALL_TIMEOUT_MS: u64 = 120_000;
const SESSION_KEY_SEP: &str = "\u{1f}";

fn canonical_workspace_key(workspace_path: Option<&str>) -> String {
    let Some(raw) = workspace_path.map(str::trim).filter(|p| !p.is_empty()) else {
        return "<default>".to_string();
    };
    let norm = match std::fs::canonicalize(raw) {
        Ok(p) => p.to_string_lossy().replace('\\', "/"),
        Err(_) => raw.replace('\\', "/").trim_end_matches('/').to_string(),
    };
    #[cfg(windows)]
    {
        norm.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        norm
    }
}

fn session_key(server_id: &str, workspace_path: Option<&str>) -> String {
    format!(
        "{server_id}{SESSION_KEY_SEP}{}",
        canonical_workspace_key(workspace_path)
    )
}

fn truncate_utf8_front(s: &mut String, max_bytes: usize, keep_bytes: usize) {
    if s.len() <= max_bytes {
        return;
    }
    let mut drop_len = s.len().saturating_sub(keep_bytes);
    while drop_len < s.len() && !s.is_char_boundary(drop_len) {
        drop_len += 1;
    }
    s.drain(..drop_len);
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSpec {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

impl McpServerSpec {
    fn signature(&self) -> Result<String, String> {
        serde_json::to_string(&(&self.command, &self.args, &self.env, &self.name))
            .map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only_hint: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerToolsReport {
    pub server_id: String,
    pub server_name: String,
    pub tools: Vec<McpToolInfo>,
    pub error: Option<String>,
}

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

struct McpSession {
    server_id: String,
    server_name: String,
    workspace_key: String,
    signature: String,
    next_id: AtomicU64,
    writer: Arc<Mutex<ChildStdin>>,
    pending: PendingMap,
    child: Arc<Mutex<Child>>,
    last_stderr: Arc<StdMutex<String>>,
}

impl McpSession {
    async fn write_json(&self, value: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(value)
            .map_err(|e| format!("Failed to encode MCP JSON-RPC message: {e}"))?;
        line.push('\n');
        let mut writer = self.writer.lock().await;
        writer
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("MCP `{}` stdin write failed: {e}", self.server_id))?;
        writer
            .flush()
            .await
            .map_err(|e| format!("MCP `{}` stdin flush failed: {e}", self.server_id))
    }

    fn stderr_hint(&self) -> String {
        let text = self
            .last_stderr
            .lock()
            .map(|s| s.trim().chars().take(240).collect::<String>())
            .unwrap_or_default();
        if text.is_empty() {
            String::new()
        } else {
            format!(" Server stderr: {text}")
        }
    }

    async fn request(&self, method: &str, params: Value, timeout_ms: u64) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let message = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        if let Err(err) = self.write_json(&message).await {
            self.pending.lock().await.remove(&id);
            return Err(err);
        }

        match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(Ok(result))) => Ok(result),
            Ok(Ok(Err(err))) => Err(format!("MCP `{}` {method} failed: {err}", self.server_id)),
            Ok(Err(_)) => Err(format!(
                "MCP `{}` closed its stdout stream unexpectedly.{}",
                self.server_id,
                self.stderr_hint()
            )),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(format!(
                    "MCP `{}` timed out after {}s on `{method}`.{}",
                    self.server_id,
                    timeout_ms / 1000,
                    self.stderr_hint()
                ))
            }
        }
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.write_json(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
        .await
    }

    async fn list_all_tools(&self) -> Result<Vec<McpToolInfo>, String> {
        let mut tools = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..20 {
            let mut params = json!({});
            if let Some(c) = &cursor {
                params["cursor"] = json!(c);
            }
            let result = self
                .request("tools/list", params, REQUEST_TIMEOUT_MS)
                .await?;
            if let Some(items) = result.get("tools").and_then(Value::as_array) {
                for item in items {
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if name.is_empty() {
                        continue;
                    }
                    tools.push(McpToolInfo {
                        server_id: self.server_id.clone(),
                        server_name: self.server_name.clone(),
                        name,
                        description: item
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        input_schema: item
                            .get("inputSchema")
                            .cloned()
                            .unwrap_or_else(|| json!({ "type": "object" })),
                        read_only_hint: item
                            .get("annotations")
                            .and_then(|a| a.get("readOnlyHint"))
                            .and_then(Value::as_bool),
                    });
                }
            }
            cursor = result
                .get("nextCursor")
                .and_then(Value::as_str)
                .map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
        Ok(tools)
    }

    async fn shutdown(&self) {
        {
            let mut child = self.child.lock().await;
            kill_process_tree(&mut child).await;
        }
        let mut pending = self.pending.lock().await;
        for (_, tx) in pending.drain() {
            let _ = tx.send(Err(format!("MCP session `{}` shut down.", self.server_id)));
        }
    }
}

async fn spawn_session(
    spec: &McpServerSpec,
    workspace: Option<&str>,
) -> Result<Arc<McpSession>, String> {
    if spec.command.trim().is_empty() {
        return Err("MCP server command cannot be empty.".to_string());
    }
    let binary: PathBuf = resolve_binary(spec.command.trim(), Some(spec.command.trim()))
        .ok_or_else(|| {
            format!(
                "MCP command `{}` was not found on PATH. Use a full executable path (e.g. node, npx, python, or uvx).",
                spec.command
            )
        })?;

    let mut cmd = configure_command(&binary, &spec.args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(unix)]
    cmd.process_group(0);

    if let Some(ws) = workspace.map(str::trim).filter(|p| !p.is_empty()) {
        let ws_path = PathBuf::from(ws);
        if !ws_path.is_dir() {
            return Err(format!(
                "MCP `{}` workspace directory does not exist: `{ws}`. Refusing to silently fall back to process cwd.",
                spec.name
            ));
        }
        cmd.current_dir(&ws_path);
    }
    if let Some(env) = &spec.env {
        for (k, v) in env {
            if !k.trim().is_empty() {
                cmd.env(k, v);
            }
        }
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to launch MCP server `{}` ({}): {e}",
            spec.name, spec.command
        )
    })?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open MCP server stdin pipe.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open MCP server stdout pipe.".to_string())?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to open MCP server stderr pipe.".to_string())?;

    let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
    let writer = Arc::new(Mutex::new(stdin));
    let child_arc = Arc::new(Mutex::new(child));
    let last_stderr = Arc::new(StdMutex::new(String::new()));

    {
        let stderr_buf = last_stderr.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                if let Ok(mut s) = stderr_buf.lock() {
                    s.push_str(&String::from_utf8_lossy(&buf[..n]));
                    truncate_utf8_front(&mut s, 4096, 2048);
                }
            }
        });
    }

    {
        let pending_reader = pending.clone();
        let writer_reader = writer.clone();
        let session_id_for_reply = spec.id.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                            continue;
                        };
                        if let Some(method) = val.get("method").and_then(Value::as_str) {
                            if let Some(req_id) = val.get("id").cloned() {
                                // MCP spec: servers may send `ping` requests and expect an
                                // empty result object. Other unimplemented server->client
                                // requests (sampling/roots) get -32601 since we do not
                                // advertise those client capabilities.
                                let reply = if method == "ping" {
                                    json!({
                                        "jsonrpc": "2.0",
                                        "id": req_id,
                                        "result": {}
                                    })
                                } else {
                                    json!({
                                        "jsonrpc": "2.0",
                                        "id": req_id,
                                        "error": {
                                            "code": -32601,
                                            "message": format!("NexusAgent MCP client does not implement `{method}`")
                                        }
                                    })
                                };
                                let mut text = serde_json::to_string(&reply).unwrap_or_default();
                                text.push('\n');
                                let mut w = writer_reader.lock().await;
                                let _ = w.write_all(text.as_bytes()).await;
                                let _ = w.flush().await;
                            }
                            continue;
                        }
                        let Some(id) = val.get("id").and_then(Value::as_u64) else {
                            continue;
                        };
                        let sender = {
                            let mut map = pending_reader.lock().await;
                            map.remove(&id)
                        };
                        if let Some(tx) = sender {
                            if let Some(err_obj) = val.get("error") {
                                let msg = err_obj
                                    .get("message")
                                    .and_then(Value::as_str)
                                    .unwrap_or("JSON-RPC error");
                                let _ = tx.send(Err(msg.to_string()));
                            } else {
                                let _ =
                                    tx.send(Ok(val.get("result").cloned().unwrap_or(Value::Null)));
                            }
                        }
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
            let mut map = pending_reader.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(Err(format!(
                    "MCP server `{session_id_for_reply}` stdout stream ended."
                )));
            }
        });
    }

    let session = Arc::new(McpSession {
        server_id: spec.id.clone(),
        server_name: spec.name.clone(),
        workspace_key: canonical_workspace_key(workspace),
        signature: spec.signature()?,
        next_id: AtomicU64::new(0),
        writer,
        pending,
        child: child_arc,
        last_stderr,
    });

    // MCP lifecycle version negotiation: offer our newest supported version
    // first, fall back to 2024-11-05, and prioritize versions advertised in a
    // server's unsupported-version error. The server's returned
    // `result.protocolVersion` (or our accepted request version) governs the session.
    let mut queue: Vec<String> = MCP_PROTOCOL_VERSION_CANDIDATES
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut tried: Vec<String> = Vec::new();
    let mut last_err: Option<String> = None;
    let mut initialized = false;
    while !queue.is_empty() {
        let ver = queue.remove(0);
        if tried.contains(&ver) {
            continue;
        }
        tried.push(ver.clone());
        let res = session
            .request(
                "initialize",
                json!({
                    "protocolVersion": ver,
                    "capabilities": {},
                    "clientInfo": {
                        "name": "nexus-agent",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
                INIT_TIMEOUT_MS,
            )
            .await;
        match res {
            Ok(value) => {
                let agreed = value
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or(&ver);
                // Sanity-check the returned version looks like a date version string.
                if is_plausible_protocol_version(agreed) {
                    initialized = true;
                    break;
                }
                last_err = Some(format!(
                    "Server returned invalid protocolVersion `{agreed}`"
                ));
            }
            Err(err) => {
                let supported = extract_supported_versions_from_error(&err);
                let mut next_queue = Vec::new();
                for v in supported {
                    if !next_queue.contains(&v) {
                        next_queue.push(v);
                    }
                }
                for q in &queue {
                    if !next_queue.contains(q) {
                        next_queue.push(q.clone());
                    }
                }
                queue = next_queue;
                last_err = Some(err);
            }
        }
    }

    if !initialized {
        session.shutdown().await;
        return Err(format!(
            "MCP `{}` initialize failed: {}",
            spec.name,
            last_err.unwrap_or_else(|| "no mutually supported protocol version".to_string())
        ));
    }

    if let Err(err) = session.notify("notifications/initialized", json!({})).await {
        session.shutdown().await;
        return Err(err);
    }

    Ok(session)
}

#[derive(Clone, Default)]
pub struct McpClientState {
    sessions: Arc<Mutex<HashMap<String, Arc<McpSession>>>>,
}

impl McpClientState {
    pub async fn shutdown_all(&self) {
        let sessions: Vec<Arc<McpSession>> = {
            let mut map = self.sessions.lock().await;
            map.drain().map(|(_, s)| s).collect()
        };
        for session in sessions {
            session.shutdown().await;
        }
    }

    async fn get_or_connect(
        &self,
        spec: &McpServerSpec,
        workspace_path: Option<&str>,
    ) -> Result<Arc<McpSession>, String> {
        let key = session_key(&spec.id, workspace_path);
        let signature = spec.signature()?;
        // Remove only the stale session for THIS (server, workspace) key — never
        // tear down sessions belonging to other workspaces.
        let replaced = {
            let mut map = self.sessions.lock().await;
            match map.get(&key) {
                Some(existing) if existing.signature == signature => {
                    return Ok(existing.clone());
                }
                Some(_) => map.remove(&key),
                None => None,
            }
        };
        if let Some(old) = replaced {
            old.shutdown().await;
        }

        let fresh = spawn_session(spec, workspace_path).await?;
        let mut map = self.sessions.lock().await;
        if let Some(existing) = map.get(&key) {
            if existing.signature == signature {
                let existing_cloned = existing.clone();
                drop(map);
                fresh.shutdown().await;
                return Ok(existing_cloned);
            }
        }
        map.insert(key, fresh.clone());
        Ok(fresh)
    }

    async fn disconnect_key(&self, key: &str) {
        let removed = {
            let mut map = self.sessions.lock().await;
            map.remove(key)
        };
        if let Some(session) = removed {
            session.shutdown().await;
        }
    }

    /// Disconnects all sessions for a server ID across every workspace.
    pub async fn disconnect(&self, server_id: &str) {
        let removed: Vec<Arc<McpSession>> = {
            let mut map = self.sessions.lock().await;
            let keys: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.server_id == server_id)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for session in removed {
            session.shutdown().await;
        }
    }
}

fn enabled_only(servers: &[McpServerSpec]) -> Vec<McpServerSpec> {
    servers.iter().filter(|s| s.enabled).cloned().collect()
}

/// Spawns a temporary MCP server process, runs the handshake, lists its tools,
/// and terminates the process. Used by the Settings "Test & List Tools" button.
#[tauri::command]
pub async fn mcp_test_server(
    spec: McpServerSpec,
    workspace_path: Option<String>,
) -> Result<Vec<McpToolInfo>, String> {
    let session = spawn_session(&spec, workspace_path.as_deref()).await?;
    let tools_result = session.list_all_tools().await;
    session.shutdown().await;
    tools_result
}

/// Connects (or reuses live persistent sessions) for every enabled MCP server
/// concurrently (preserving server order) and returns tools or errors per server.
#[tauri::command]
pub async fn mcp_list_tools(
    state: State<'_, McpClientState>,
    servers: Vec<McpServerSpec>,
    workspace_path: Option<String>,
) -> Result<Vec<McpServerToolsReport>, String> {
    let mut handles = Vec::new();
    for spec in enabled_only(&servers) {
        let state_clone = state.inner().clone();
        let ws = workspace_path.clone();
        let server_id = spec.id.clone();
        let server_name = spec.name.clone();
        let handle = tokio::spawn(async move {
            let report = match state_clone.get_or_connect(&spec, ws.as_deref()).await {
                Ok(session) => match session.list_all_tools().await {
                    Ok(tools) => McpServerToolsReport {
                        server_id: spec.id.clone(),
                        server_name: spec.name.clone(),
                        tools,
                        error: None,
                    },
                    Err(err) => {
                        // Drop only this workspace's cached session on dead process.
                        let key = session_key(&spec.id, ws.as_deref());
                        state_clone.disconnect_key(&key).await;
                        McpServerToolsReport {
                            server_id: spec.id.clone(),
                            server_name: spec.name.clone(),
                            tools: Vec::new(),
                            error: Some(err),
                        }
                    }
                },
                Err(err) => McpServerToolsReport {
                    server_id: spec.id.clone(),
                    server_name: spec.name.clone(),
                    tools: Vec::new(),
                    error: Some(err),
                },
            };
            report
        });
        handles.push((server_id, server_name, handle));
    }

    let mut reports = Vec::with_capacity(handles.len());
    for (server_id, server_name, handle) in handles {
        match handle.await {
            Ok(report) => reports.push(report),
            Err(err) => reports.push(McpServerToolsReport {
                server_id,
                server_name,
                tools: Vec::new(),
                error: Some(format!("MCP task join failed: {err}")),
            }),
        }
    }
    Ok(reports)
}

#[tauri::command]
pub async fn mcp_call_tool(
    state: State<'_, McpClientState>,
    server_id: String,
    tool_name: String,
    arguments: Option<Value>,
    workspace_path: Option<String>,
) -> Result<Value, String> {
    let key = session_key(&server_id, workspace_path.as_deref());
    let session = {
        let map = state.sessions.lock().await;
        map.get(&key).cloned().or_else(|| {
            map.values()
                .find(|s| {
                    s.server_id == server_id && s.workspace_key == canonical_workspace_key(None)
                })
                .cloned()
        })
    };
    let Some(session) = session else {
        return Err(format!(
            "MCP server `{server_id}` is not connected. Re-send the message to reconnect enabled MCP servers."
        ));
    };
    session
        .request(
            "tools/call",
            json!({
                "name": tool_name,
                "arguments": arguments.unwrap_or_else(|| json!({})),
            }),
            TOOL_CALL_TIMEOUT_MS,
        )
        .await
}

#[tauri::command]
pub async fn mcp_disconnect(
    state: State<'_, McpClientState>,
    server_id: String,
) -> Result<(), String> {
    state.disconnect(&server_id).await;
    Ok(())
}

#[tauri::command]
pub async fn mcp_disconnect_all(state: State<'_, McpClientState>) -> Result<(), String> {
    state.shutdown_all().await;
    Ok(())
}

const MCP_PROTOCOL_VERSION_CANDIDATES: [&str; 2] = ["2025-06-18", "2024-11-05"];

fn is_plausible_protocol_version(v: &str) -> bool {
    is_plausible_protocol_version_bytes(v.as_bytes())
}

fn is_plausible_protocol_version_bytes(b: &[u8]) -> bool {
    b.len() == 10
        && b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[4] == b'-'
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[7] == b'-'
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

/// Extracts `YYYY-MM-DD` version tokens from a server's error text so supported
/// versions can be tried ahead of our defaults.
fn extract_supported_versions_from_error(err: &str) -> Vec<String> {
    let b = err.as_bytes();
    let mut out = Vec::new();
    for i in 0..b.len().saturating_sub(9) {
        if is_plausible_protocol_version_bytes(&b[i..i + 10]) {
            if let Ok(s) = std::str::from_utf8(&b[i..i + 10]) {
                if !out.iter().any(|x| x == s) {
                    out.push(s.to_string());
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_version_candidates_and_error_extraction() {
        assert_eq!(MCP_PROTOCOL_VERSION_CANDIDATES[0], "2025-06-18");
        assert!(is_plausible_protocol_version("2024-11-05"));
        assert!(!is_plausible_protocol_version("1.0.0"));
        assert!(!is_plausible_protocol_version("2024-13-45x"));
        let versions = extract_supported_versions_from_error(
            "Unsupported protocol version. Supported versions: 2025-06-18, 2024-11-05 (and 2024-11-05 again)",
        );
        assert_eq!(versions, vec!["2025-06-18", "2024-11-05"]);
    }

    fn sample_spec() -> McpServerSpec {
        McpServerSpec {
            id: "s1".to_string(),
            name: "Memory".to_string(),
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "server-memory".to_string()],
            env: None,
            enabled: true,
        }
    }

    #[test]
    fn spec_signature_changes_when_command_or_args_change() {
        let a = sample_spec();
        let mut b = a.clone();
        assert_eq!(a.signature().unwrap(), b.signature().unwrap());
        b.args.push("--extra".to_string());
        assert_ne!(a.signature().unwrap(), b.signature().unwrap());
        let mut disabled = a.clone();
        disabled.enabled = false;
        assert_eq!(a.signature().unwrap(), disabled.signature().unwrap());
    }

    #[test]
    fn session_keys_are_distinct_per_workspace() {
        let k1 = session_key("s1", Some("C:/repo-a"));
        let k2 = session_key("s1", Some("C:/repo-b"));
        let k_default = session_key("s1", None);
        assert_ne!(k1, k2);
        assert_ne!(k1, k_default);
        assert!(k1.starts_with("s1"));
        assert_eq!(k1, session_key("s1", Some("C:/repo-a/")));
    }

    #[test]
    fn truncate_utf8_front_handles_multibyte_boundaries_without_panicking() {
        let mut s = String::from("a");
        s.push_str(&"🚀".repeat(1500));
        truncate_utf8_front(&mut s, 4096, 2048);
        assert!(s.len() <= 2048);
        assert!(s.chars().all(|c| c == '🚀'));
    }
}
