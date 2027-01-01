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
const DEFAULT_HTTP_CONNECT_TIMEOUT_MS: u64 = 15_000;
const MAX_HTTP_ERROR_BODY: usize = 600;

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
    /// "stdio" (default), "http" (Streamable HTTP), or "sse" (legacy HTTP+SSE).
    #[serde(default)]
    pub transport: Option<String>,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

impl McpServerSpec {
    fn transport(&self) -> &str {
        match self.transport.as_deref().map(str::trim) {
            Some("http") => "http",
            Some("sse") => "sse",
            _ => "stdio",
        }
    }

    fn signature(&self) -> Result<String, String> {
        serde_json::to_string(&(
            self.transport(),
            &self.command,
            &self.args,
            &self.env,
            &self.url,
            &self.headers,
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
    pending: PendingMap,
    transport: McpTransport,
}

enum McpTransport {
    Stdio {
        writer: Arc<Mutex<ChildStdin>>,
        child: Arc<Mutex<Child>>,
        last_stderr: Arc<StdMutex<String>>,
    },
    Http(HttpTransport),
    Sse(SseTransport),
}

struct HttpTransport {
    client: reqwest::Client,
    url: String,
    headers: reqwest::header::HeaderMap,
    session_id: Mutex<Option<String>>,
    protocol_version: Mutex<Option<String>>,
}

struct SseTransport {
    client: reqwest::Client,
    endpoint: Arc<Mutex<Option<String>>>,
    headers: reqwest::header::HeaderMap,
    stream_abort: StdMutex<Option<tokio::task::AbortHandle>>,
}

async fn stdio_write(
    writer: &Arc<Mutex<ChildStdin>>,
    server_id: &str,
    value: &Value,
) -> Result<(), String> {
    let mut line = serde_json::to_string(value)
        .map_err(|e| format!("Failed to encode MCP JSON-RPC message: {e}"))?;
    line.push('\n');
    let mut writer = writer.lock().await;
    writer
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("MCP `{server_id}` stdin write failed: {e}"))?;
    writer
        .flush()
        .await
        .map_err(|e| format!("MCP `{server_id}` stdin flush failed: {e}"))
}

async fn await_pending(
    pending: &PendingMap,
    id: u64,
    server_id: &str,
    method: &str,
    rx: oneshot::Receiver<Result<Value, String>>,
    timeout_ms: u64,
    stderr_hint: &str,
) -> Result<Value, String> {
    match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
        Ok(Ok(Ok(result))) => Ok(result),
        Ok(Ok(Err(err))) => Err(format!("MCP `{server_id}` {method} failed: {err}")),
        Ok(Err(_)) => Err(format!(
            "MCP `{server_id}` closed its stream unexpectedly.{stderr_hint}"
        )),
        Err(_) => {
            pending.lock().await.remove(&id);
            Err(format!(
                "MCP `{server_id}` timed out after {}s on `{method}`.{stderr_hint}",
                timeout_ms / 1000
            ))
        }
    }
}

impl McpSession {
    fn stderr_hint(&self) -> String {
        let McpTransport::Stdio { last_stderr, .. } = &self.transport else {
            return String::new();
        };
        let text = last_stderr
            .lock()
            .map(|s| s.trim().chars().take(240).collect::<String>())
            .unwrap_or_default();
        if text.is_empty() {
            String::new()
        } else {
            format!(" Server stderr: {text}")
        }
    }

    async fn set_protocol_version(&self, version: &str) {
        if let McpTransport::Http(http) = &self.transport {
            *http.protocol_version.lock().await = Some(version.to_string());
        }
    }

    async fn request(&self, method: &str, params: Value, timeout_ms: u64) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let message = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        match &self.transport {
            McpTransport::Stdio { writer, .. } => {
                let (tx, rx) = oneshot::channel();
                self.pending.lock().await.insert(id, tx);
                if let Err(err) = stdio_write(writer, &self.server_id, &message).await {
                    self.pending.lock().await.remove(&id);
                    return Err(err);
                }
                await_pending(
                    &self.pending,
                    id,
                    &self.server_id,
                    method,
                    rx,
                    timeout_ms,
                    &self.stderr_hint(),
                )
                .await
            }
            McpTransport::Http(http) => {
                let result = tokio::time::timeout(
                    Duration::from_millis(timeout_ms),
                    http_post_message(http, &message, Some(id)),
                )
                .await;
                match result {
                    Ok(Ok(value)) => Ok(value),
                    Ok(Err(err)) => Err(format!("MCP `{}` {method} failed: {err}", self.server_id)),
                    Err(_) => Err(format!(
                        "MCP `{}` timed out after {}s on `{method}`.",
                        self.server_id,
                        timeout_ms / 1000
                    )),
                }
            }
            McpTransport::Sse(sse) => {
                let (tx, rx) = oneshot::channel();
                self.pending.lock().await.insert(id, tx);
                if let Err(err) = sse_post(sse, &self.server_id, &message).await {
                    self.pending.lock().await.remove(&id);
                    return Err(err);
                }
                await_pending(
                    &self.pending,
                    id,
                    &self.server_id,
                    method,
                    rx,
                    timeout_ms,
                    &self.stderr_hint(),
                )
                .await
            }
        }
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        let message = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        match &self.transport {
            McpTransport::Stdio { writer, .. } => {
                stdio_write(writer, &self.server_id, &message).await
            }
            McpTransport::Http(http) => http_post_message(http, &message, None).await.map(|_| ()),
            McpTransport::Sse(sse) => sse_post(sse, &self.server_id, &message).await,
        }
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
        match &self.transport {
            McpTransport::Stdio { child, .. } => {
                let mut child = child.lock().await;
                kill_process_tree(&mut child).await;
            }
            McpTransport::Http(http) => {
                let session_id = http.session_id.lock().await.clone();
                if let Some(session_id) = session_id {
                    let _ = tokio::time::timeout(
                        Duration::from_secs(3),
                        http_close_session(http, &session_id),
                    )
                    .await;
                }
            }
            McpTransport::Sse(sse) => {
                if let Some(handle) = sse.stream_abort.lock().ok().and_then(|mut g| g.take()) {
                    handle.abort();
                }
            }
        }
        let mut pending = self.pending.lock().await;
        for (_, tx) in pending.drain() {
            let _ = tx.send(Err(format!("MCP session `{}` shut down.", self.server_id)));
        }
    }
}

fn is_reserved_mcp_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "content-type" | "accept" | "mcp-session-id" | "mcp-protocol-version"
    )
}

fn build_header_map(
    headers: &Option<HashMap<String, String>>,
) -> Result<reqwest::header::HeaderMap, String> {
    let mut map = reqwest::header::HeaderMap::new();
    let Some(headers) = headers else {
        return Ok(map);
    };
    for (name, value) in headers {
        let name = name.trim();
        if name.is_empty() || is_reserved_mcp_header(name) {
            continue;
        }
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("Invalid MCP HTTP header name `{name}`."))?;
        let header_value = reqwest::header::HeaderValue::from_str(value.trim())
            .map_err(|_| format!("Invalid MCP HTTP header value for `{name}`."))?;
        map.insert(header_name, header_value);
    }
    Ok(map)
}

fn mcp_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(DEFAULT_HTTP_CONNECT_TIMEOUT_MS))
        .build()
        .map_err(|e| format!("Failed to create MCP HTTP client: {e}"))
}

fn validate_mcp_url(spec: &McpServerSpec) -> Result<String, String> {
    let raw = spec.url.as_deref().map(str::trim).unwrap_or("");
    if raw.is_empty() {
        return Err(format!(
            "MCP `{}` uses the {} transport and needs a URL.",
            spec.name,
            spec.transport()
        ));
    }
    let parsed =
        url::Url::parse(raw).map_err(|e| format!("MCP `{}` URL is invalid: {e}", spec.name))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        other => Err(format!(
            "MCP `{}` URL must use http:// or https:// (got `{other}`).",
            spec.name
        )),
    }
}

fn extract_jsonrpc_result(value: &Value, id: u64) -> Option<Result<Value, String>> {
    match value {
        Value::Array(items) => items
            .iter()
            .find_map(|item| extract_jsonrpc_result(item, id)),
        Value::Object(obj) => {
            if obj.get("id").and_then(Value::as_u64) != Some(id) {
                return None;
            }
            if let Some(err_obj) = obj.get("error") {
                let msg = err_obj
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("JSON-RPC error")
                    .to_string();
                Some(Err(msg))
            } else {
                Some(Ok(obj.get("result").cloned().unwrap_or(Value::Null)))
            }
        }
        _ => None,
    }
}

struct SseParser {
    buf: Vec<u8>,
    event: String,
    data: String,
}

impl SseParser {
    fn new() -> Self {
        Self {
            buf: Vec::new(),
            event: String::new(),
            data: String::new(),
        }
    }

    /// Feeds raw bytes and returns completed `(event, data)` frames. Handles
    /// chunk boundaries that split lines or multi-byte UTF-8 sequences.
    fn push(&mut self, bytes: &[u8]) -> Vec<(String, String)> {
        self.buf.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = self.buf.drain(..=pos).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line).into_owned();
            if line.is_empty() {
                if !self.data.is_empty() || !self.event.is_empty() {
                    let data = std::mem::take(&mut self.data);
                    let data = data.strip_suffix('\n').unwrap_or(&data).to_string();
                    let event = if self.event.is_empty() {
                        "message".to_string()
                    } else {
                        std::mem::take(&mut self.event)
                    };
                    events.push((event, data));
                }
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            let (field, value) = match line.split_once(':') {
                Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
                None => (line.as_str(), ""),
            };
            match field {
                "event" => self.event = value.to_string(),
                "data" => {
                    self.data.push_str(value);
                    self.data.push('\n');
                }
                _ => {}
            }
        }
        events
    }
}

async fn read_sse_response_for_id(mut resp: reqwest::Response, id: u64) -> Result<Value, String> {
    let mut parser = SseParser::new();
    loop {
        match resp.chunk().await {
            Ok(Some(bytes)) => {
                for (event, data) in parser.push(&bytes) {
                    if event != "message" && !event.is_empty() {
                        continue;
                    }
                    if let Ok(val) = serde_json::from_str::<Value>(&data) {
                        if let Some(result) = extract_jsonrpc_result(&val, id) {
                            return result;
                        }
                    }
                }
            }
            Ok(None) => {
                return Err("closed the response stream before replying.".to_string());
            }
            Err(e) => return Err(format!("response stream failed: {e}")),
        }
    }
}

async fn http_post_message(
    http: &HttpTransport,
    message: &Value,
    id: Option<u64>,
) -> Result<Value, String> {
    let body = serde_json::to_vec(message)
        .map_err(|e| format!("failed to encode JSON-RPC message: {e}"))?;
    let mut req = http
        .client
        .post(&http.url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(
            reqwest::header::ACCEPT,
            "application/json, text/event-stream",
        )
        .headers(http.headers.clone())
        .body(body);
    if let Some(session_id) = http.session_id.lock().await.clone() {
        req = req.header("Mcp-Session-Id", session_id);
    }
    if let Some(version) = http.protocol_version.lock().await.clone() {
        req = req.header("MCP-Protocol-Version", version);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("HTTP request failed: {e}"))?;

    if let Some(session_id) = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        *http.session_id.lock().await = Some(session_id.to_string());
    }

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.trim().chars().take(MAX_HTTP_ERROR_BODY).collect();
        return Err(format!(
            "HTTP {status}{}",
            if snippet.is_empty() {
                String::new()
            } else {
                format!(": {snippet}")
            }
        ));
    }

    let Some(id) = id else {
        // JSON-RPC notification: 202/204/200 with no body expected.
        let _ = resp.bytes().await;
        return Ok(Value::Null);
    };

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("text/event-stream") {
        return read_sse_response_for_id(resp, id).await;
    }

    let text = resp
        .text()
        .await
        .map_err(|e| format!("could not read HTTP response: {e}"))?;
    if text.trim().is_empty() {
        return Err(format!("returned an empty response for request {id}"));
    }
    let value: Value =
        serde_json::from_str(&text).map_err(|e| format!("returned invalid JSON: {e}"))?;
    extract_jsonrpc_result(&value, id).unwrap_or_else(|| {
        Err(format!(
            "response did not contain a JSON-RPC result for id {id}"
        ))
    })
}

async fn http_close_session(http: &HttpTransport, session_id: &str) -> Result<(), String> {
    let mut req = http
        .client
        .delete(&http.url)
        .headers(http.headers.clone())
        .header("Mcp-Session-Id", session_id);
    if let Some(version) = http.protocol_version.lock().await.clone() {
        req = req.header("MCP-Protocol-Version", version);
    }
    let _ = req.send().await;
    Ok(())
}

async fn sse_post(sse: &SseTransport, server_id: &str, message: &Value) -> Result<(), String> {
    let endpoint = sse
        .endpoint
        .lock()
        .await
        .clone()
        .ok_or_else(|| format!("MCP `{server_id}` SSE endpoint is not ready."))?;
    let body = serde_json::to_vec(message)
        .map_err(|e| format!("MCP `{server_id}` failed to encode JSON-RPC message: {e}"))?;
    let resp = sse
        .client
        .post(&endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(
            reqwest::header::ACCEPT,
            "application/json, text/event-stream",
        )
        .headers(sse.headers.clone())
        .body(body)
        .send()
        .await
        .map_err(|e| format!("MCP `{server_id}` SSE message POST failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.trim().chars().take(MAX_HTTP_ERROR_BODY).collect();
        return Err(format!(
            "MCP `{server_id}` SSE message POST failed: HTTP {status}{}",
            if snippet.is_empty() {
                String::new()
            } else {
                format!(": {snippet}")
            }
        ));
    }
    let _ = resp.bytes().await;
    Ok(())
}

async fn route_sse_message(
    value: &Value,
    pending: &PendingMap,
    client: &reqwest::Client,
    endpoint: &Arc<Mutex<Option<String>>>,
    headers: &reqwest::header::HeaderMap,
) {
    if let Some(method) = value.get("method").and_then(Value::as_str) {
        if let Some(req_id) = value.get("id").cloned() {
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
            if let Some(ep) = endpoint.lock().await.clone() {
                if let Ok(body) = serde_json::to_vec(&reply) {
                    let _ = client
                        .post(&ep)
                        .header(reqwest::header::CONTENT_TYPE, "application/json")
                        .headers(headers.clone())
                        .body(body)
                        .send()
                        .await;
                }
            }
        }
        return;
    }
    let Some(id) = value.get("id").and_then(Value::as_u64) else {
        return;
    };
    let sender = pending.lock().await.remove(&id);
    if let Some(tx) = sender {
        if let Some(err_obj) = value.get("error") {
            let msg = err_obj
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("JSON-RPC error");
            let _ = tx.send(Err(msg.to_string()));
        } else {
            let _ = tx.send(Ok(value.get("result").cloned().unwrap_or(Value::Null)));
        }
    }
}

fn spawn_http_session(
    spec: &McpServerSpec,
    workspace: Option<&str>,
) -> Result<Arc<McpSession>, String> {
    let url = validate_mcp_url(spec)?;
    let headers = build_header_map(&spec.headers)?;
    let client = mcp_http_client()?;
    Ok(Arc::new(McpSession {
        server_id: spec.id.clone(),
        server_name: spec.name.clone(),
        workspace_key: canonical_workspace_key(workspace),
        signature: spec.signature()?,
        next_id: AtomicU64::new(0),
        pending: Arc::new(Mutex::new(HashMap::new())),
        transport: McpTransport::Http(HttpTransport {
            client,
            url,
            headers,
            session_id: Mutex::new(None),
            protocol_version: Mutex::new(None),
        }),
    }))
}

async fn spawn_sse_session(
    spec: &McpServerSpec,
    workspace: Option<&str>,
) -> Result<Arc<McpSession>, String> {
    let url = validate_mcp_url(spec)?;
    let headers = build_header_map(&spec.headers)?;
    let client = mcp_http_client()?;
    let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
    let endpoint: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let (endpoint_tx, endpoint_rx) = oneshot::channel::<String>();

    let resp = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .headers(headers.clone())
        .send()
        .await
        .map_err(|e| format!("MCP `{}` SSE connect failed: {e}", spec.name))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.trim().chars().take(MAX_HTTP_ERROR_BODY).collect();
        return Err(format!(
            "MCP `{}` SSE connect failed: HTTP {status}{}",
            spec.name,
            if snippet.is_empty() {
                String::new()
            } else {
                format!(": {snippet}")
            }
        ));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !content_type.contains("text/event-stream") {
        return Err(format!(
            "MCP `{}` did not return an SSE stream (content-type `{content_type}`). If this is a Streamable HTTP server, choose the HTTP transport instead.",
            spec.name
        ));
    }

    let server_name = spec.name.clone();
    let base_url = url.clone();
    let endpoint_task = endpoint.clone();
    let pending_task = pending.clone();
    let client_task = client.clone();
    let headers_task = headers.clone();
    let reader = tokio::spawn(async move {
        let mut resp = resp;
        let mut parser = SseParser::new();
        let mut endpoint_tx = Some(endpoint_tx);
        loop {
            match resp.chunk().await {
                Ok(Some(bytes)) => {
                    for (event, data) in parser.push(&bytes) {
                        if event == "endpoint" {
                            let raw = data.trim();
                            if raw.is_empty() {
                                continue;
                            }
                            let resolved = match url::Url::parse(&base_url) {
                                Ok(base) => base
                                    .join(raw)
                                    .map(|u| u.to_string())
                                    .unwrap_or_else(|_| raw.to_string()),
                                Err(_) => raw.to_string(),
                            };
                            *endpoint_task.lock().await = Some(resolved.clone());
                            if let Some(tx) = endpoint_tx.take() {
                                let _ = tx.send(resolved);
                            }
                        } else if event == "message" || event.is_empty() {
                            if let Ok(val) = serde_json::from_str::<Value>(&data) {
                                route_sse_message(
                                    &val,
                                    &pending_task,
                                    &client_task,
                                    &endpoint_task,
                                    &headers_task,
                                )
                                .await;
                            }
                        }
                    }
                }
                Ok(None) => break,
                Err(_) => break,
            }
        }
        let mut map = pending_task.lock().await;
        for (_, tx) in map.drain() {
            let _ = tx.send(Err(format!("MCP server `{server_name}` SSE stream ended.")));
        }
    });
    let abort_handle = reader.abort_handle();

    match tokio::time::timeout(Duration::from_millis(INIT_TIMEOUT_MS), endpoint_rx).await {
        Ok(Ok(_)) => {}
        Ok(Err(_)) => {
            abort_handle.abort();
            return Err(format!(
                "MCP `{}` SSE stream ended before sending an endpoint event.",
                spec.name
            ));
        }
        Err(_) => {
            abort_handle.abort();
            return Err(format!(
                "MCP `{}` did not send an SSE endpoint event within {}s.",
                spec.name,
                INIT_TIMEOUT_MS / 1000
            ));
        }
    }

    Ok(Arc::new(McpSession {
        server_id: spec.id.clone(),
        server_name: spec.name.clone(),
        workspace_key: canonical_workspace_key(workspace),
        signature: spec.signature()?,
        next_id: AtomicU64::new(0),
        pending,
        transport: McpTransport::Sse(SseTransport {
            client,
            endpoint,
            headers,
            stream_abort: StdMutex::new(Some(abort_handle)),
        }),
    }))
}

async fn spawn_stdio_session(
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
    // AppImage launchers export PYTHONHOME/PYTHONPATH (and friends) pointing at
    // the bundle's private Python. Inherited by MCP children they make every
    // system-Python server abort before main() with a "Python path
    // configuration" fatal error. Strip them; a server that really needs them
    // can still set them explicitly through `spec.env` below.
    for key in ["PYTHONHOME", "PYTHONPATH", "PYTHONDONTWRITEBYTECODE"] {
        cmd.env_remove(key);
    }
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

    Ok(Arc::new(McpSession {
        server_id: spec.id.clone(),
        server_name: spec.name.clone(),
        workspace_key: canonical_workspace_key(workspace),
        signature: spec.signature()?,
        next_id: AtomicU64::new(0),
        pending,
        transport: McpTransport::Stdio {
            writer,
            child: child_arc,
            last_stderr,
        },
    }))
}

async fn initialize_session(session: &Arc<McpSession>, spec: &McpServerSpec) -> Result<(), String> {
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
                    .unwrap_or(&ver)
                    .to_string();
                // Sanity-check the returned version looks like a date version string.
                if is_plausible_protocol_version(&agreed) {
                    session.set_protocol_version(&agreed).await;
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

    Ok(())
}

async fn spawn_session(
    spec: &McpServerSpec,
    workspace: Option<&str>,
) -> Result<Arc<McpSession>, String> {
    let session = match spec.transport() {
        "http" => spawn_http_session(spec, workspace)?,
        "sse" => spawn_sse_session(spec, workspace).await?,
        _ => spawn_stdio_session(spec, workspace).await?,
    };
    initialize_session(&session, spec).await?;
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
            transport: None,
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "server-memory".to_string()],
            env: None,
            url: None,
            headers: None,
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

    #[test]
    fn sse_parser_handles_chunk_boundaries_and_multiline_data() {
        let mut parser = SseParser::new();
        let events = parser.push(b"event: endpoint\ndata: /messages?si");
        assert!(events.is_empty());
        let events = parser.push(b"d=abc\n\nevent: message\ndata: {\"a\":1}\ndata: {\"b\":2}\n\n");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].0, "endpoint");
        assert_eq!(events[0].1, "/messages?sid=abc");
        assert_eq!(events[1].0, "message");
        assert_eq!(events[1].1, "{\"a\":1}\n{\"b\":2}");
    }

    #[test]
    fn jsonrpc_result_extraction_handles_errors_and_batches() {
        let ok = json!({"jsonrpc":"2.0","id":3,"result":{"tools":[]}});
        assert_eq!(
            extract_jsonrpc_result(&ok, 3).unwrap().unwrap()["tools"],
            json!([]).clone()
        );
        let err = json!({"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"nope"}});
        assert_eq!(
            extract_jsonrpc_result(&err, 4).unwrap().unwrap_err(),
            "nope"
        );
        let batch = json!([
            {"jsonrpc":"2.0","id":5,"result":{"a":1}},
            {"jsonrpc":"2.0","method":"notifications/progress"}
        ]);
        assert_eq!(extract_jsonrpc_result(&batch, 5).unwrap().unwrap()["a"], 1);
        assert!(extract_jsonrpc_result(&batch, 6).is_none());
    }

    fn read_http_request(stream: &mut std::net::TcpStream) -> Option<(String, String, Vec<u8>)> {
        use std::io::Read;
        let mut buf = Vec::new();
        let mut tmp = [0u8; 2048];
        loop {
            let n = stream.read(&mut tmp).ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                let request_line = head.lines().next()?.to_string();
                let mut content_length = 0usize;
                for line in head.lines().skip(1) {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_length = v.trim().parse().unwrap_or(0);
                        }
                    }
                }
                let mut body = buf[pos + 4..].to_vec();
                while body.len() < content_length {
                    let n = stream.read(&mut tmp).ok()?;
                    if n == 0 {
                        break;
                    }
                    body.extend_from_slice(&tmp[..n]);
                }
                body.truncate(content_length);
                return Some((request_line, head, body));
            }
        }
    }

    fn write_http_response(
        stream: &mut std::net::TcpStream,
        status: &str,
        headers: &[(&str, &str)],
        body: &[u8],
    ) {
        use std::io::Write;
        let mut resp = format!("HTTP/1.1 {status}\r\n");
        for (k, v) in headers {
            resp.push_str(&format!("{k}: {v}\r\n"));
        }
        resp.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        ));
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.write_all(body);
        let _ = stream.flush();
    }

    fn http_spec(addr: std::net::SocketAddr, transport: &str) -> McpServerSpec {
        McpServerSpec {
            id: "remote-1".into(),
            name: "remote mock".into(),
            transport: Some(transport.into()),
            command: String::new(),
            args: vec![],
            env: None,
            url: Some(format!("http://{addr}/mcp")),
            headers: None,
            enabled: true,
        }
    }

    #[tokio::test]
    async fn http_transport_handshakes_lists_tools_and_calls() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
        let seen_server = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let Some((request_line, head, body)) = read_http_request(&mut stream) else {
                    continue;
                };
                if request_line.starts_with("DELETE ") {
                    write_http_response(&mut stream, "204 No Content", &[], b"");
                    continue;
                }
                let lower_head = head.to_ascii_lowercase();
                if lower_head.contains("mcp-session-id: sess-1")
                    && lower_head.contains("mcp-protocol-version: 2025-06-18")
                {
                    seen_server.lock().unwrap().push(request_line.clone());
                }
                let msg: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
                let id = msg.get("id").cloned();
                match method {
                    "initialize" => {
                        let body = json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"mock","version":"1"}}}).to_string();
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            &[
                                ("Content-Type", "application/json"),
                                ("Mcp-Session-Id", "sess-1"),
                            ],
                            body.as_bytes(),
                        );
                    }
                    "notifications/initialized" => {
                        write_http_response(&mut stream, "202 Accepted", &[], b"");
                    }
                    "tools/list" => {
                        // Reply as an SSE stream to exercise Streamable HTTP event parsing.
                        let frame = format!(
                            "event: message\ndata: {}\n\n",
                            json!({"jsonrpc":"2.0","id":id,"result":{"tools":[{"name":"echo","description":"Echo","inputSchema":{"type":"object"}}]}})
                        );
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            &[("Content-Type", "text/event-stream")],
                            frame.as_bytes(),
                        );
                    }
                    "tools/call" => {
                        let body = json!({"jsonrpc":"2.0","id":id,"result":{"content":[{"type":"text","text":"ok"}]}}).to_string();
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            &[("Content-Type", "application/json")],
                            body.as_bytes(),
                        );
                    }
                    _ => write_http_response(&mut stream, "400 Bad Request", &[], b"bad"),
                }
            }
        });

        let session = spawn_session(&http_spec(addr, "http"), None)
            .await
            .expect("http session");
        let tools = session.list_all_tools().await.expect("tools");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
        let result = session
            .request("tools/call", json!({"name":"echo","arguments":{}}), 5000)
            .await
            .expect("call");
        assert_eq!(result["content"][0]["text"], "ok");
        session.shutdown().await;
        assert!(
            !seen.lock().unwrap().is_empty(),
            "session id and protocol version headers must be sent on later requests"
        );
    }

    #[tokio::test]
    async fn sse_transport_resolves_endpoint_and_streams_responses() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let sse_writer: Arc<StdMutex<Option<std::net::TcpStream>>> = Arc::new(StdMutex::new(None));
        let writer_server = sse_writer.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let Some((request_line, _head, body)) = read_http_request(&mut stream) else {
                    continue;
                };
                if request_line.starts_with("GET ") {
                    use std::io::Write;
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n\r\n");
                    let _ = stream.write_all(b"event: endpoint\ndata: /messages?sid=abc\n\n");
                    let _ = stream.flush();
                    *writer_server.lock().unwrap() = Some(stream);
                    continue;
                }
                let msg: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
                let id = msg.get("id").cloned();
                write_http_response(&mut stream, "202 Accepted", &[], b"");
                let reply = match method {
                    "initialize" => Some(
                        json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"mock-sse","version":"1"}}}),
                    ),
                    "tools/list" => Some(
                        json!({"jsonrpc":"2.0","id":id,"result":{"tools":[{"name":"sse_tool","description":"SSE tool","inputSchema":{"type":"object"}}]}}),
                    ),
                    "tools/call" => Some(
                        json!({"jsonrpc":"2.0","id":id,"result":{"content":[{"type":"text","text":"sse-ok"}]}}),
                    ),
                    _ => None,
                };
                if let (Some(reply), Some(_)) = (reply, id) {
                    if let Some(w) = writer_server.lock().unwrap().as_mut() {
                        use std::io::Write;
                        let frame = format!("event: message\ndata: {}\n\n", reply);
                        let _ = w.write_all(frame.as_bytes());
                        let _ = w.flush();
                    }
                }
            }
        });

        let session = spawn_session(&http_spec(addr, "sse"), None)
            .await
            .expect("sse session");
        let tools = session.list_all_tools().await.expect("tools");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "sse_tool");
        let result = session
            .request(
                "tools/call",
                json!({"name":"sse_tool","arguments":{}}),
                5000,
            )
            .await
            .expect("call");
        assert_eq!(result["content"][0]["text"], "sse-ok");
        session.shutdown().await;
    }

    #[tokio::test]
    async fn stdio_transport_round_trips_tools_and_calls() {
        // Real stdio server: a tiny Node process speaking newline-delimited JSON-RPC.
        // Skipped only when Node is unavailable (it is present on GitHub runners).
        if std::process::Command::new("node")
            .arg("--version")
            .output()
            .is_err()
        {
            eprintln!("skipping stdio MCP round-trip: node is not installed");
            return;
        }
        let script = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  if (msg.method === 'initialize') {
    reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock-stdio', version: '1.0.0' } });
  } else if (msg.method === 'tools/list') {
    reply({ tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] });
  } else if (msg.method === 'tools/call') {
    const text = (msg.params && msg.params.arguments && msg.params.arguments.text) || '';
    reply({ content: [{ type: 'text', text: 'echo:' + text }] });
  } else {
    reply({});
  }
});
"#;
        let spec = McpServerSpec {
            id: "stdio-mock".into(),
            name: "stdio mock".into(),
            transport: Some("stdio".into()),
            command: "node".into(),
            args: vec!["-e".into(), script.into()],
            env: None,
            url: None,
            headers: None,
            enabled: true,
        };
        let session = spawn_session(&spec, None).await.expect("stdio session");
        let tools = session.list_all_tools().await.expect("tools");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
        let result = session
            .request(
                "tools/call",
                json!({"name":"echo","arguments":{"text":"hi"}}),
                5000,
            )
            .await
            .expect("call");
        assert_eq!(result["content"][0]["text"], "echo:hi");
        session.shutdown().await;
    }
}
