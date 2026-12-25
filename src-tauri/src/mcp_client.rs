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
        serde_json::to_string(&(
            &self.command,
            &self.args,
            &self.env,
            &self.name,
        ))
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

async fn spawn_session(spec: &McpServerSpec, workspace: Option<&str>) -> Result<Arc<McpSession>, String> {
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

    if let Some(ws) = workspace.filter(|p| PathBuf::from(p).is_dir()) {
        cmd.current_dir(ws);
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

    // Drain stderr so the pipe never fills up, and keep a short tail for diagnostics.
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

    // Reader loop: route JSON-RPC responses by ID and reject unsupported
    // server-initiated requests with -32601 so servers never hang waiting on us.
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
                                let reply = json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "error": {
                                        "code": -32601,
                                        "message": format!("NexusAgent MCP client does not implement `{method}`")
                                    }
                                });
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
                                let _ = tx.send(Ok(val.get("result").cloned().unwrap_or(Value::Null)));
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
        signature: spec.signature()?,
        next_id: AtomicU64::new(0),
        writer,
        pending,
        child: child_arc,
        last_stderr,
    });

    // Perform MCP lifecycle handshake.
    let init_result = session
        .request(
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {
                    "name": "nexus-agent",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
            INIT_TIMEOUT_MS,
        )
        .await;

    if let Err(err) = init_result {
        session.shutdown().await;
        return Err(format!("MCP `{}` initialize failed: {err}", spec.name));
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
        let signature = spec.signature()?;
        {
            let map = self.sessions.lock().await;
            if let Some(existing) = map.get(&spec.id) {
                if existing.signature == signature {
                    return Ok(existing.clone());
                }
            }
        }

        // Drop any stale session for the same ID before connecting fresh.
        self.disconnect(&spec.id).await;

        let fresh = spawn_session(spec, workspace_path).await?;
        let mut map = self.sessions.lock().await;
        if let Some(existing) = map.get(&spec.id) {
            if existing.signature == signature {
                let existing_cloned = existing.clone();
                drop(map);
                fresh.shutdown().await;
                return Ok(existing_cloned);
            }
        }
        map.insert(spec.id.clone(), fresh.clone());
        Ok(fresh)
    }

    pub async fn disconnect(&self, server_id: &str) {
        let removed = {
            let mut map = self.sessions.lock().await;
            map.remove(server_id)
        };
        if let Some(session) = removed {
            session.shutdown().await;
        }
    }
}

fn enabled_only(servers: &[McpServerSpec]) -> Vec<&McpServerSpec> {
    servers.iter().filter(|s| s.enabled).collect()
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
/// and returns each server's tools or connection error independently.
#[tauri::command]
pub async fn mcp_list_tools(
    state: State<'_, McpClientState>,
    servers: Vec<McpServerSpec>,
    workspace_path: Option<String>,
) -> Result<Vec<McpServerToolsReport>, String> {
    let mut reports = Vec::new();
    for spec in enabled_only(&servers) {
        match state.get_or_connect(spec, workspace_path.as_deref()).await {
            Ok(session) => match session.list_all_tools().await {
                Ok(tools) => reports.push(McpServerToolsReport {
                    server_id: spec.id.clone(),
                    server_name: spec.name.clone(),
                    tools,
                    error: None,
                }),
                Err(err) => {
                    // A failed tools/list on a cached session likely means a dead process;
                    // drop it so the next run reconnects cleanly.
                    state.disconnect(&spec.id).await;
                    reports.push(McpServerToolsReport {
                        server_id: spec.id.clone(),
                        server_name: spec.name.clone(),
                        tools: Vec::new(),
                        error: Some(err),
                    });
                }
            },
            Err(err) => reports.push(McpServerToolsReport {
                server_id: spec.id.clone(),
                server_name: spec.name.clone(),
                tools: Vec::new(),
                error: Some(err),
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
) -> Result<Value, String> {
    let session = {
        let map = state.sessions.lock().await;
        map.get(&server_id).cloned()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spec_signature_changes_when_command_or_args_change() {
        let a = McpServerSpec {
            id: "s1".to_string(),
            name: "Memory".to_string(),
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "server-memory".to_string()],
            env: None,
            enabled: true,
        };
        let mut b = a.clone();
        assert_eq!(a.signature().unwrap(), b.signature().unwrap());
        b.args.push("--extra".to_string());
        assert_ne!(a.signature().unwrap(), b.signature().unwrap());
        let mut disabled = a.clone();
        disabled.enabled = false;
        // `enabled` is excluded from signature so toggling doesn't break tool cache identity
        assert_eq!(a.signature().unwrap(), disabled.signature().unwrap());
    }

    #[test]
    fn truncate_utf8_front_handles_multibyte_boundaries_without_panicking() {
        // 4-byte emoji repeated 1500 times = 6000 bytes; 6000 - 2048 = 3952 (exact boundary)
        // Add 1 ASCII byte prefix so 6001 - 2048 = 3953 (lands inside a 4-byte emoji!).
        let mut s = String::from("a");
        s.push_str(&"🚀".repeat(1500));
        truncate_utf8_front(&mut s, 4096, 2048);
        assert!(s.len() <= 2048);
        assert!(s.chars().all(|c| c == '🚀'));
    }
}
