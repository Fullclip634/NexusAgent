//! Loopback approval server that lets local CLIs ask NexusAgent to approve or
//! deny tool calls instead of silently denying them in headless mode.
//!
//! Two wire formats share one loopback HTTP listener (127.0.0.1, per-run bearer
//! token) and one pending-request queue:
//!
//! * **Claude Code** — `--permission-prompt-tool mcp__nexus_approvals__approve`
//!   makes the CLI call an MCP tool over Streamable HTTP (`/mcp`) whenever a
//!   tool would otherwise open an interactive permission dialog. The answer is
//!   a single text content block with `{"behavior":"allow","updatedInput":{}}`
//!   or `{"behavior":"deny","message":"..."}`. Verified against `claude`
//!   2.1.358: `initialize`, `notifications/initialized`, `tools/list`, then one
//!   blocking `tools/call` per prompt.
//! * **CodeBuddy** — a `PreToolUse` hook (`/hook/codebuddy`) posts its stdin
//!   JSON and reads `hookSpecificOutput.permissionDecision` (`allow`/`deny`).
//!   Read-only tools pass through with HTTP 204 so only calls that would prompt
//!   reach the user.
//! * **Codex** — a `PermissionRequest` hook (`/hook/codex`) posts its stdin JSON
//!   and reads `hookSpecificOutput.decision.behavior` (`allow`/`deny`).
//!
//! Hook adapters are only started for Ask and Auto-edit runs.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// MCP server key written into the CLI's `--mcp-config` file.
pub const APPROVAL_SERVER_NAME: &str = "nexus_approvals";
/// MCP tool name exposed by the bridge.
pub const APPROVAL_TOOL_NAME: &str = "approve";
/// Fully-qualified MCP tool reference passed to `--permission-prompt-tool`.
pub const APPROVAL_TOOL_REF: &str = "mcp__nexus_approvals__approve";
/// Tauri event emitted for every pending permission request.
pub const APPROVAL_REQUEST_EVENT: &str = "cli-approval-request";
/// Maximum time a tool call waits for the user before being denied.
pub const APPROVAL_WAIT: Duration = Duration::from_secs(600);
/// Hook command wait, a few seconds longer than the bridge wait so a timed-out
/// bridge answer still reaches the CLI as a clean deny instead of a killed hook.
pub const HOOK_WAIT_SECONDS: u64 = 605;
/// Hook endpoint used by the CodeBuddy `PreToolUse` adapter.
pub const HOOK_PATH_CODEBUDDY: &str = "/hook/codebuddy";
/// Hook endpoint used by the Codex `PermissionRequest` adapter.
pub const HOOK_PATH_CODEX: &str = "/hook/codex";
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;

/// Which hook wire contract a bridge serves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookKind {
    CodeBuddy,
    Codex,
}

impl HookKind {
    fn path(self) -> &'static str {
        match self {
            HookKind::CodeBuddy => HOOK_PATH_CODEBUDDY,
            HookKind::Codex => HOOK_PATH_CODEX,
        }
    }
}

#[derive(Clone, Debug)]
struct HookPolicy {
    kind: HookKind,
    mode: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    Allow,
    Always,
    Deny,
}

impl ApprovalDecision {
    fn allows(self) -> bool {
        matches!(self, ApprovalDecision::Allow | ApprovalDecision::Always)
    }
}

/// Payload sent to the frontend for each permission prompt.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalEvent {
    pub session_id: String,
    pub request_id: String,
    pub tool_name: String,
    pub input: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_use_id: Option<String>,
}

struct Pending {
    decision: Mutex<Option<ApprovalDecision>>,
    ready: Condvar,
}

impl Pending {
    fn new() -> Self {
        Self {
            decision: Mutex::new(None),
            ready: Condvar::new(),
        }
    }

    fn set(&self, decision: ApprovalDecision) {
        let mut guard = self.decision.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(decision);
            self.ready.notify_all();
        }
    }

    fn wait(&self, timeout: Duration) -> ApprovalDecision {
        let mut guard = self.decision.lock().unwrap_or_else(|e| e.into_inner());
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(decision) = *guard {
                return decision;
            }
            let now = Instant::now();
            if now >= deadline {
                return ApprovalDecision::Deny;
            }
            let (next, _) = self
                .ready
                .wait_timeout(guard, deadline - now)
                .unwrap_or_else(|e| e.into_inner());
            guard = next;
        }
    }
}

struct Inner {
    session_id: String,
    token: String,
    shutdown: AtomicBool,
    emit: Arc<dyn Fn(ApprovalEvent) + Send + Sync>,
    pending: Mutex<HashMap<String, Arc<Pending>>>,
    counter: AtomicU64,
    hook_policy: Option<HookPolicy>,
}

/// A running loopback MCP server for one CLI run.
pub struct ApprovalBridge {
    port: u16,
    token: String,
    inner: Arc<Inner>,
    accept_thread: Option<JoinHandle<()>>,
}

impl ApprovalBridge {
    /// Binds an ephemeral loopback port and starts serving the approval tool.
    /// `emit` is called on a connection thread for every permission prompt.
    pub fn start<F>(session_id: &str, emit: F) -> Result<Self, String>
    where
        F: Fn(ApprovalEvent) + Send + Sync + 'static,
    {
        Self::start_with_policy(session_id, None, emit)
    }

    /// Starts a bridge that serves a hook-based CLI adapter instead of the
    /// Claude Code MCP tool. `mode` decides which CodeBuddy tool calls need a
    /// prompt; Codex only calls its `PermissionRequest` hook when it already
    /// needs approval.
    pub fn start_hook<F>(
        session_id: &str,
        kind: HookKind,
        mode: &str,
        emit: F,
    ) -> Result<Self, String>
    where
        F: Fn(ApprovalEvent) + Send + Sync + 'static,
    {
        Self::start_with_policy(
            session_id,
            Some(HookPolicy {
                kind,
                mode: mode.to_string(),
            }),
            emit,
        )
    }

    fn start_with_policy<F>(
        session_id: &str,
        hook_policy: Option<HookPolicy>,
        emit: F,
    ) -> Result<Self, String>
    where
        F: Fn(ApprovalEvent) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Failed to bind approval bridge: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read approval bridge address: {e}"))?
            .port();
        let token = random_token();
        let inner = Arc::new(Inner {
            session_id: session_id.to_string(),
            token: token.clone(),
            shutdown: AtomicBool::new(false),
            emit: Arc::new(emit),
            pending: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(0),
            hook_policy,
        });
        let accept_inner = Arc::clone(&inner);
        let accept_thread = thread::Builder::new()
            .name("nexus-approval-bridge".to_string())
            .spawn(move || accept_loop(listener, accept_inner))
            .map_err(|e| format!("Failed to start approval bridge thread: {e}"))?;
        Ok(Self {
            port,
            token,
            inner,
            accept_thread: Some(accept_thread),
        })
    }

    /// `--mcp-config` entry that points Claude Code at this bridge.
    pub fn mcp_server_entry(&self) -> Value {
        json!({
            "type": "http",
            "url": format!("http://127.0.0.1:{}/mcp", self.port),
            "headers": {
                "Authorization": format!("Bearer {}", self.token),
            },
        })
    }

    /// Loopback URL a hook command POSTs its stdin JSON to.
    pub fn hook_url(&self, kind: HookKind) -> String {
        format!("http://127.0.0.1:{}{}", self.port, kind.path())
    }

    /// Per-run bearer token passed to hook commands through the environment.
    pub fn token(&self) -> &str {
        &self.token
    }

    /// Delivers the user's decision to a waiting `tools/call`. Returns false
    /// when the request is unknown (already answered, timed out, or cancelled).
    pub fn resolve(&self, request_id: &str, decision: ApprovalDecision) -> bool {
        let pending = {
            let map = self.inner.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.get(request_id).cloned()
        };
        match pending {
            Some(entry) => {
                entry.set(decision);
                true
            }
            None => false,
        }
    }

    /// Denies every waiting request (run ended, cancelled, or timed out).
    pub fn cancel_all(&self) {
        let entries: Vec<Arc<Pending>> = {
            let map = self.inner.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.values().cloned().collect()
        };
        for entry in entries {
            entry.set(ApprovalDecision::Deny);
        }
    }
}

impl Drop for ApprovalBridge {
    fn drop(&mut self) {
        self.cancel_all();
        self.inner.shutdown.store(true, Ordering::SeqCst);
        // Wake the blocking `accept()` so the accept thread can observe the flag.
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

fn random_token() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::with_capacity(64);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    for round in 0..4u64 {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u64(nanos);
        hasher.write_u32(std::process::id());
        hasher.write_u64(round);
        out.push_str(&format!("{:016x}", hasher.finish()));
    }
    out
}

fn accept_loop(listener: TcpListener, inner: Arc<Inner>) {
    for stream in listener.incoming() {
        if inner.shutdown.load(Ordering::SeqCst) {
            break;
        }
        if let Ok(stream) = stream {
            let conn_inner = Arc::clone(&inner);
            let _ = thread::Builder::new()
                .name("nexus-approval-conn".to_string())
                .spawn(move || {
                    let _ = handle_connection(stream, conn_inner);
                });
        }
    }
}

struct HttpResponse {
    status: u16,
    body: Option<Vec<u8>>,
    headers: Vec<(String, String)>,
}

impl HttpResponse {
    fn json(status: u16, body: Value) -> Self {
        Self {
            status,
            body: Some(body.to_string().into_bytes()),
            headers: vec![("Content-Type".to_string(), "application/json".to_string())],
        }
    }

    fn empty(status: u16) -> Self {
        Self {
            status,
            body: None,
            headers: Vec::new(),
        }
    }

    fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_string(), value.to_string()));
        self
    }
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        _ => "OK",
    }
}

fn write_response(
    stream: &mut TcpStream,
    response: &HttpResponse,
    keep_alive: bool,
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\n",
        response.status,
        reason_phrase(response.status)
    );
    for (name, value) in &response.headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(body) = &response.body {
        head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    } else if response.status != 204 {
        head.push_str("Content-Length: 0\r\n");
    }
    head.push_str(if keep_alive {
        "Connection: keep-alive\r\n"
    } else {
        "Connection: close\r\n"
    });
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if let Some(body) = &response.body {
        stream.write_all(body)?;
    }
    stream.flush()
}

fn handle_connection(stream: TcpStream, inner: Arc<Inner>) -> std::io::Result<()> {
    let _ = stream.set_nodelay(true);
    let mut writer = stream.try_clone()?;
    let mut reader = BufReader::new(stream);
    loop {
        let mut request_line = String::new();
        if reader.read_line(&mut request_line)? == 0 {
            return Ok(());
        }
        let line = request_line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let path = parts.next().unwrap_or("").to_string();

        let mut headers: HashMap<String, String> = HashMap::new();
        loop {
            let mut header_line = String::new();
            if reader.read_line(&mut header_line)? == 0 {
                return Ok(());
            }
            let trimmed = header_line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                break;
            }
            if let Some((name, value)) = trimmed.split_once(':') {
                headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
            }
        }

        let content_length: usize = headers
            .get("content-length")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if content_length > MAX_BODY_BYTES {
            let response =
                HttpResponse::json(413, json!({ "error": "approval request body too large" }));
            write_response(&mut writer, &response, false)?;
            return Ok(());
        }
        let mut body = vec![0u8; content_length];
        if content_length > 0 {
            reader.read_exact(&mut body)?;
        }

        let keep_alive = headers
            .get("connection")
            .map(|v| !v.eq_ignore_ascii_case("close"))
            .unwrap_or(true);
        let response = route_request(&method, &path, &headers, &body, &inner);
        write_response(&mut writer, &response, keep_alive)?;

        if !keep_alive || inner.shutdown.load(Ordering::SeqCst) {
            return Ok(());
        }
    }
}

fn route_request(
    method: &str,
    path: &str,
    headers: &HashMap<String, String>,
    body: &[u8],
    inner: &Arc<Inner>,
) -> HttpResponse {
    let expected_auth = format!("Bearer {}", inner.token);
    let authorized = headers
        .get("authorization")
        .map(|value| value == &expected_auth)
        .unwrap_or(false);
    if !authorized {
        return HttpResponse::json(
            401,
            json!({ "error": "missing or invalid approval bridge token" }),
        )
        .with_header("WWW-Authenticate", "Bearer");
    }

    if path == "/mcp" || path.starts_with("/mcp?") {
        return match method {
            "POST" => handle_post(body, inner),
            // Streamable HTTP clients may probe for a standalone SSE stream.
            "GET" => HttpResponse::empty(405).with_header("Allow", "POST, DELETE"),
            "DELETE" => HttpResponse::empty(204),
            _ => HttpResponse::empty(405).with_header("Allow", "POST, DELETE"),
        };
    }

    let hook_kind = match path {
        HOOK_PATH_CODEBUDDY => Some(HookKind::CodeBuddy),
        HOOK_PATH_CODEX => Some(HookKind::Codex),
        _ => None,
    };
    if let Some(kind) = hook_kind {
        let served = inner
            .hook_policy
            .as_ref()
            .map(|policy| policy.kind == kind)
            .unwrap_or(false);
        if !served {
            return HttpResponse::json(404, json!({ "error": "not found" }));
        }
        if method != "POST" {
            return HttpResponse::empty(405).with_header("Allow", "POST");
        }
        return handle_hook_post(body, inner, kind);
    }

    HttpResponse::json(404, json!({ "error": "not found" }))
}

/// Whether a hook-observed tool call should be shown to the user.
///
/// Codex only fires `PermissionRequest` when its own policy needs approval, so
/// every request is forwarded. CodeBuddy fires `PreToolUse` for every tool, so
/// read-only tools pass through and Auto-edit only asks for shell commands
/// (edits are already auto-applied by `acceptEdits`).
fn hook_needs_approval(kind: HookKind, mode: &str, tool_name: &str) -> bool {
    match kind {
        HookKind::Codex => true,
        HookKind::CodeBuddy => {
            let name = tool_name.trim().to_ascii_lowercase();
            let read_only = matches!(
                name.as_str(),
                "read"
                    | "glob"
                    | "grep"
                    | "ls"
                    | "list"
                    | "list_files"
                    | "search_files"
                    | "read_file"
                    | "todowrite"
                    | "update_tasks"
                    | "task"
                    | "agent"
                    | "skill"
                    | "notebookread"
            );
            if read_only {
                return false;
            }
            match mode {
                "auto_edit" => matches!(
                    name.as_str(),
                    "bash"
                        | "shell"
                        | "exec_command"
                        | "local_shell"
                        | "run_command"
                        | "powershell"
                        | "cmd"
                        | "terminal"
                ),
                _ => true,
            }
        }
    }
}

fn codebuddy_hook_response(decision: ApprovalDecision, deny_reason: &str) -> Value {
    let (permission_decision, reason) = if decision.allows() {
        ("allow", "Approved in NexusAgent.")
    } else {
        ("deny", deny_reason)
    };
    json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": permission_decision,
            "permissionDecisionReason": reason,
        }
    })
}

fn codex_hook_response(decision: ApprovalDecision, deny_reason: &str) -> Value {
    if decision.allows() {
        json!({
            "hookSpecificOutput": {
                "hookEventName": "PermissionRequest",
                "decision": { "behavior": "allow" },
            }
        })
    } else {
        json!({
            "hookSpecificOutput": {
                "hookEventName": "PermissionRequest",
                "decision": { "behavior": "deny", "message": deny_reason },
            }
        })
    }
}

fn handle_hook_post(body: &[u8], inner: &Arc<Inner>, kind: HookKind) -> HttpResponse {
    let payload: Value = match serde_json::from_slice(body) {
        Ok(value) => value,
        // Empty 400: the hook exits 0 with no output, so the CLI falls back to
        // its normal headless decision (deny) instead of trusting a bad request.
        Err(_) => return HttpResponse::empty(400),
    };
    let Some(tool_name) = payload
        .get("tool_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return HttpResponse::empty(400);
    };
    let raw_input = payload.get("tool_input").cloned().unwrap_or(Value::Null);
    let input = if raw_input.is_object() {
        raw_input
    } else if raw_input.is_null() {
        json!({})
    } else {
        json!({ "value": raw_input })
    };
    let tool_use_id = payload
        .get("tool_use_id")
        .or_else(|| payload.get("call_id"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let mode = inner
        .hook_policy
        .as_ref()
        .map(|policy| policy.mode.as_str())
        .unwrap_or("ask");
    if !hook_needs_approval(kind, mode, &tool_name) {
        return HttpResponse::empty(204);
    }

    let (decision, deny_reason) = request_approval(inner, tool_name, input, tool_use_id);
    let response = match kind {
        HookKind::CodeBuddy => codebuddy_hook_response(decision, deny_reason),
        HookKind::Codex => codex_hook_response(decision, deny_reason),
    };
    HttpResponse::json(200, response)
}

fn handle_post(body: &[u8], inner: &Arc<Inner>) -> HttpResponse {
    let message: Value = match serde_json::from_slice(body) {
        Ok(value) => value,
        Err(_) => {
            return HttpResponse::json(
                400,
                json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": "Parse error" }
                }),
            );
        }
    };
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);

    // Notifications carry no id and expect an empty 202.
    if id.is_none() {
        return HttpResponse::empty(202);
    }
    let id = id.unwrap_or(Value::Null);

    let result = match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("2025-06-18");
            Ok((
                json!({
                    "protocolVersion": requested,
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": APPROVAL_SERVER_NAME,
                        "version": env!("CARGO_PKG_VERSION"),
                    }
                }),
                Some(format!(
                    "nexus-{}-{}",
                    inner.session_id,
                    inner.counter.fetch_add(1, Ordering::SeqCst)
                )),
            ))
        }
        "ping" => Ok((json!({}), None)),
        "tools/list" => Ok((
            json!({
                "tools": [{
                    "name": APPROVAL_TOOL_NAME,
                    "description": "Ask the NexusAgent user to approve or deny a tool call.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "tool_name": { "type": "string", "description": "Name of the tool requesting permission" },
                            "input": { "type": "object", "description": "Input the tool will receive" },
                            "tool_use_id": { "type": "string", "description": "Tool use identifier" }
                        },
                        "required": ["tool_name", "input"]
                    }
                }]
            }),
            None,
        )),
        "tools/call" => Ok((handle_tools_call(&params, inner), None)),
        _ => Err((-32601, "Method not found")),
    };

    match result {
        Ok((result, session_header)) => {
            let mut resp =
                HttpResponse::json(200, json!({ "jsonrpc": "2.0", "id": id, "result": result }));
            if let Some(session) = session_header {
                resp = resp.with_header("Mcp-Session-Id", &session);
            }
            resp
        }
        Err((code, message)) => HttpResponse::json(
            200,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": code, "message": message }
            }),
        ),
    }
}

fn tool_result_text(text: String) -> Value {
    // Claude Code requires exactly one text block and no structuredContent.
    json!({ "content": [{ "type": "text", "text": text }] })
}

fn approval_response_json(decision: ApprovalDecision, deny_reason: &str) -> String {
    if decision.allows() {
        json!({ "behavior": "allow", "updatedInput": {} }).to_string()
    } else {
        json!({ "behavior": "deny", "message": deny_reason }).to_string()
    }
}

fn handle_tools_call(params: &Value, inner: &Arc<Inner>) -> Value {
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    if name != APPROVAL_TOOL_NAME {
        return json!({
            "content": [{ "type": "text", "text": format!("Unknown approval tool: {name}") }],
            "isError": true
        });
    }
    let arguments = params.get("arguments").cloned().unwrap_or(Value::Null);
    let tool_name = arguments
        .get("tool_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let Some(tool_name) = tool_name else {
        return tool_result_text(approval_response_json(
            ApprovalDecision::Deny,
            "NexusAgent received a malformed approval request (missing tool_name).",
        ));
    };
    let input = arguments.get("input").cloned().unwrap_or_else(|| json!({}));
    let tool_use_id = arguments
        .get("tool_use_id")
        .and_then(Value::as_str)
        .map(str::to_string);

    let (decision, reason) = request_approval(inner, tool_name, input, tool_use_id);
    tool_result_text(approval_response_json(decision, reason))
}

/// Queues one approval request for the UI and blocks until the user answers,
/// the bridge shuts down, or [`APPROVAL_WAIT`] elapses.
fn request_approval(
    inner: &Arc<Inner>,
    tool_name: String,
    input: Value,
    tool_use_id: Option<String>,
) -> (ApprovalDecision, &'static str) {
    let request_id = format!(
        "req-{}-{}",
        inner.session_id,
        inner.counter.fetch_add(1, Ordering::SeqCst)
    );
    let pending = Arc::new(Pending::new());
    {
        let mut map = inner.pending.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(request_id.clone(), Arc::clone(&pending));
    }
    let event = ApprovalEvent {
        session_id: inner.session_id.clone(),
        request_id: request_id.clone(),
        tool_name,
        input,
        tool_use_id,
    };
    (inner.emit)(event);

    let decision = pending.wait(APPROVAL_WAIT);
    {
        let mut map = inner.pending.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&request_id);
    }
    if inner.shutdown.load(Ordering::SeqCst) {
        return (
            ApprovalDecision::Deny,
            "NexusAgent stopped this CLI run before the action was approved.",
        );
    }
    let reason = match decision {
        ApprovalDecision::Allow | ApprovalDecision::Always => "",
        ApprovalDecision::Deny => "The user denied this tool call in NexusAgent.",
    };
    (decision, reason)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::sync::mpsc;

    fn send(
        port: u16,
        token: &str,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> (u16, String, HashMap<String, String>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let payload = body.unwrap_or("");
        let mut req =
            format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
        if !token.is_empty() {
            req.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        if body.is_some() {
            req.push_str("Content-Type: application/json\r\n");
            req.push_str(&format!("Content-Length: {}\r\n", payload.len()));
        }
        req.push_str("\r\n");
        req.push_str(payload);
        stream.write_all(req.as_bytes()).expect("write request");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).expect("read response");
        let text = String::from_utf8_lossy(&raw).to_string();
        let (head, body_text) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let mut lines = head.lines();
        let status: u16 = lines
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let mut headers = HashMap::new();
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }
        (status, body_text.to_string(), headers)
    }

    fn start_with_channel() -> (ApprovalBridge, mpsc::Receiver<ApprovalEvent>, String) {
        let (tx, rx) = mpsc::channel();
        let bridge = ApprovalBridge::start("sess-1", move |ev| {
            let _ = tx.send(ev);
        })
        .expect("start bridge");
        let token = bridge.token.clone();
        (bridge, rx, token)
    }

    fn post_json(bridge: &ApprovalBridge, token: &str, body: Value) -> (u16, Value) {
        let (status, text, _) = send(bridge.port, token, "POST", "/mcp", Some(&body.to_string()));
        let parsed = serde_json::from_str(&text).unwrap_or(Value::Null);
        (status, parsed)
    }

    #[test]
    fn initialize_and_tools_list_advertise_single_approval_tool() {
        let (bridge, _rx, token) = start_with_channel();
        let (status, init) = post_json(
            &bridge,
            &token,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25" } }),
        );
        assert_eq!(status, 200);
        assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
        assert!(init["result"]["capabilities"]["tools"].is_object());

        let (status, list) = post_json(
            &bridge,
            &token,
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        );
        assert_eq!(status, 200);
        let tools = list["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], APPROVAL_TOOL_NAME);
        let required = tools[0]["inputSchema"]["required"].as_array().unwrap();
        assert!(required.iter().any(|v| v == "tool_name"));
        assert!(required.iter().any(|v| v == "input"));
    }

    #[test]
    fn notification_initialized_returns_202_without_body() {
        let (bridge, _rx, token) = start_with_channel();
        let (status, text, _) = send(
            bridge.port,
            &token,
            "POST",
            "/mcp",
            Some(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string()),
        );
        assert_eq!(status, 202);
        assert!(text.is_empty());
    }

    #[test]
    fn missing_or_wrong_token_is_rejected() {
        let (bridge, _rx, _token) = start_with_channel();
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }).to_string();
        let (status, _, _) = send(bridge.port, "", "POST", "/mcp", Some(&body));
        assert_eq!(status, 401);
        let (status, _, _) = send(bridge.port, "wrong-token", "POST", "/mcp", Some(&body));
        assert_eq!(status, 401);
    }

    #[test]
    fn tools_call_blocks_until_allow_and_returns_allow_contract() {
        let (bridge, rx, token) = start_with_channel();
        let port = bridge.port;
        let token_for_thread = token.clone();
        let handle = thread::spawn(move || {
            let (status, text, _) = send(
                port,
                &token_for_thread,
                "POST",
                "/mcp",
                Some(
                    &json!({
                        "jsonrpc": "2.0",
                        "id": 7,
                        "method": "tools/call",
                        "params": {
                            "name": "approve",
                            "arguments": {
                                "tool_name": "Write",
                                "input": { "file_path": "hello.txt" },
                                "tool_use_id": "toolu_1"
                            }
                        }
                    })
                    .to_string(),
                ),
            );
            (status, text)
        });

        let event = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("approval event");
        assert_eq!(event.session_id, "sess-1");
        assert_eq!(event.tool_name, "Write");
        assert_eq!(event.input["file_path"], "hello.txt");
        assert_eq!(event.tool_use_id.as_deref(), Some("toolu_1"));
        assert!(bridge.resolve(&event.request_id, ApprovalDecision::Allow));

        let (status, text) = handle.join().expect("join");
        assert_eq!(status, 200);
        let response: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(response["id"], 7);
        let content = response["result"]["content"].as_array().expect("content");
        assert_eq!(content.len(), 1);
        assert_eq!(content[0]["type"], "text");
        assert!(response["result"].get("structuredContent").is_none());
        let decision: Value = serde_json::from_str(content[0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(decision["behavior"], "allow");
        assert!(decision["updatedInput"].is_object());
    }

    #[test]
    fn tools_call_returns_deny_with_message_and_always_allows() {
        for (decision, expected) in [
            (ApprovalDecision::Deny, "deny"),
            (ApprovalDecision::Always, "allow"),
        ] {
            let (bridge, rx, token) = start_with_channel();
            let port = bridge.port;
            let token_for_thread = token.clone();
            let handle = thread::spawn(move || {
                send(
                    port,
                    &token_for_thread,
                    "POST",
                    "/mcp",
                    Some(
                        &json!({
                            "jsonrpc": "2.0",
                            "id": 9,
                            "method": "tools/call",
                            "params": { "name": "approve", "arguments": { "tool_name": "Bash", "input": { "command": "ls" } } }
                        })
                        .to_string(),
                    ),
                )
            });
            let event = rx.recv_timeout(Duration::from_secs(5)).expect("event");
            assert!(bridge.resolve(&event.request_id, decision));
            let (_status, text, _) = handle.join().expect("join");
            let response: Value = serde_json::from_str(&text).unwrap();
            let text_block = response["result"]["content"][0]["text"].as_str().unwrap();
            let parsed: Value = serde_json::from_str(text_block).unwrap();
            assert_eq!(parsed["behavior"], expected);
            if expected == "deny" {
                assert!(parsed["message"].as_str().unwrap().contains("denied"));
            }
        }
    }

    #[test]
    fn resolving_unknown_request_returns_false() {
        let (bridge, _rx, _token) = start_with_channel();
        assert!(!bridge.resolve("does-not-exist", ApprovalDecision::Allow));
    }

    #[test]
    fn cancel_all_unblocks_pending_requests_with_deny() {
        let (bridge, rx, token) = start_with_channel();
        let port = bridge.port;
        let token_for_thread = token.clone();
        let handle = thread::spawn(move || {
            send(
                port,
                &token_for_thread,
                "POST",
                "/mcp",
                Some(
                    &json!({
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": { "name": "approve", "arguments": { "tool_name": "Bash", "input": {} } }
                    })
                    .to_string(),
                ),
            )
        });
        let _event = rx.recv_timeout(Duration::from_secs(5)).expect("event");
        bridge.cancel_all();
        let (_status, text, _) = handle.join().expect("join");
        let response: Value = serde_json::from_str(&text).unwrap();
        let text_block = response["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(text_block).unwrap();
        assert_eq!(parsed["behavior"], "deny");
    }

    #[test]
    fn unknown_method_returns_jsonrpc_error_and_get_is_405() {
        let (bridge, _rx, token) = start_with_channel();
        let (status, response) = post_json(
            &bridge,
            &token,
            json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" }),
        );
        assert_eq!(status, 200);
        assert_eq!(response["error"]["code"], -32601);

        let (status, _, headers) = send(bridge.port, &token, "GET", "/mcp", None);
        assert_eq!(status, 405);
        assert!(headers
            .get("allow")
            .map(|v| v.contains("POST"))
            .unwrap_or(false));
    }

    #[test]
    fn mcp_server_entry_points_at_loopback_with_bearer_token() {
        let (bridge, _rx, token) = start_with_channel();
        let entry = bridge.mcp_server_entry();
        assert_eq!(entry["type"], "http");
        let url = entry["url"].as_str().unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));
        assert!(url.ends_with("/mcp"));
        assert_eq!(entry["headers"]["Authorization"], format!("Bearer {token}"));
    }

    fn start_hook_with_channel(
        kind: HookKind,
        mode: &str,
    ) -> (ApprovalBridge, mpsc::Receiver<ApprovalEvent>, String) {
        let (tx, rx) = mpsc::channel();
        let bridge = ApprovalBridge::start_hook("sess-1", kind, mode, move |ev| {
            let _ = tx.send(ev);
        })
        .expect("start hook bridge");
        let token = bridge.token().to_string();
        (bridge, rx, token)
    }

    #[test]
    fn hook_endpoints_require_token_and_matching_kind() {
        let (bridge, _rx, token) = start_hook_with_channel(HookKind::CodeBuddy, "ask");
        assert!(bridge
            .hook_url(HookKind::CodeBuddy)
            .ends_with("/hook/codebuddy"));
        assert!(bridge.hook_url(HookKind::Codex).ends_with("/hook/codex"));
        let body = json!({ "tool_name": "Bash", "tool_input": { "command": "ls" } }).to_string();
        let (status, _, _) = send(bridge.port, "", "POST", HOOK_PATH_CODEBUDDY, Some(&body));
        assert_eq!(status, 401);
        let (status, _, _) = send(bridge.port, &token, "POST", HOOK_PATH_CODEX, Some(&body));
        assert_eq!(status, 404);
        let (status, _, _) = send(bridge.port, &token, "GET", HOOK_PATH_CODEBUDDY, None);
        assert_eq!(status, 405);
    }

    #[test]
    fn codebuddy_hook_asks_for_shell_in_ask_and_auto_edit_and_skips_reads() {
        for (mode, tool, expect_prompt) in [
            ("ask", "Bash", true),
            ("ask", "Write", true),
            ("ask", "Read", false),
            ("auto_edit", "Bash", true),
            ("auto_edit", "Write", false),
            ("auto_edit", "Read", false),
        ] {
            let (bridge, rx, token) = start_hook_with_channel(HookKind::CodeBuddy, mode);
            let body = json!({
                "hook_event_name": "PreToolUse",
                "tool_name": tool,
                "tool_input": { "command": "echo hi", "file_path": "a.txt" },
                "tool_use_id": "call_1"
            })
            .to_string();
            let port = bridge.port;
            let token_for_thread = token.clone();
            let path = HOOK_PATH_CODEBUDDY.to_string();
            let handle =
                thread::spawn(move || send(port, &token_for_thread, "POST", &path, Some(&body)));
            if expect_prompt {
                let event = rx
                    .recv_timeout(Duration::from_secs(5))
                    .expect("approval event");
                assert_eq!(event.tool_name, tool);
                assert_eq!(event.tool_use_id.as_deref(), Some("call_1"));
                assert!(bridge.resolve(&event.request_id, ApprovalDecision::Allow));
                let (status, text, _) = handle.join().expect("join");
                assert_eq!(status, 200);
                let response: Value = serde_json::from_str(&text).unwrap();
                assert_eq!(
                    response["hookSpecificOutput"]["hookEventName"],
                    "PreToolUse"
                );
                assert_eq!(
                    response["hookSpecificOutput"]["permissionDecision"],
                    "allow"
                );
            } else {
                let (status, text, _) = handle.join().expect("join");
                assert_eq!(status, 204, "tool {tool} in mode {mode}");
                assert!(text.is_empty());
                assert!(rx.try_recv().is_err());
            }
        }
    }

    #[test]
    fn codebuddy_hook_returns_deny_decision_and_reason() {
        let (bridge, rx, token) = start_hook_with_channel(HookKind::CodeBuddy, "ask");
        let port = bridge.port;
        let token_for_thread = token.clone();
        let handle = thread::spawn(move || {
            send(
                port,
                &token_for_thread,
                "POST",
                HOOK_PATH_CODEBUDDY,
                Some(
                    &json!({ "tool_name": "Bash", "tool_input": { "command": "rm -rf ." } })
                        .to_string(),
                ),
            )
        });
        let event = rx.recv_timeout(Duration::from_secs(5)).expect("event");
        assert!(bridge.resolve(&event.request_id, ApprovalDecision::Deny));
        let (status, text, _) = handle.join().expect("join");
        assert_eq!(status, 200);
        let response: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(response["hookSpecificOutput"]["permissionDecision"], "deny");
        assert!(response["hookSpecificOutput"]["permissionDecisionReason"]
            .as_str()
            .unwrap()
            .contains("denied"));
    }

    #[test]
    fn codex_hook_returns_permission_request_decision_contract() {
        for (decision, expected) in [
            (ApprovalDecision::Allow, "allow"),
            (ApprovalDecision::Deny, "deny"),
            (ApprovalDecision::Always, "allow"),
        ] {
            let (bridge, rx, token) = start_hook_with_channel(HookKind::Codex, "ask");
            let port = bridge.port;
            let token_for_thread = token.clone();
            let handle = thread::spawn(move || {
                send(
                    port,
                    &token_for_thread,
                    "POST",
                    HOOK_PATH_CODEX,
                    Some(
                        &json!({
                            "hook_event_name": "PermissionRequest",
                            "tool_name": "shell",
                            "tool_input": { "command": ["echo", "hi"] },
                            "call_id": "call_9"
                        })
                        .to_string(),
                    ),
                )
            });
            let event = rx.recv_timeout(Duration::from_secs(5)).expect("event");
            assert_eq!(event.tool_name, "shell");
            assert_eq!(event.input["command"][0], "echo");
            assert_eq!(event.tool_use_id.as_deref(), Some("call_9"));
            assert!(bridge.resolve(&event.request_id, decision));
            let (status, text, _) = handle.join().expect("join");
            assert_eq!(status, 200);
            let response: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(
                response["hookSpecificOutput"]["hookEventName"],
                "PermissionRequest"
            );
            assert_eq!(
                response["hookSpecificOutput"]["decision"]["behavior"],
                expected
            );
            if expected == "deny" {
                assert!(response["hookSpecificOutput"]["decision"]["message"]
                    .as_str()
                    .unwrap()
                    .contains("denied"));
            }
        }
    }

    #[test]
    fn hook_rejects_malformed_body_without_prompting() {
        let (bridge, rx, token) = start_hook_with_channel(HookKind::CodeBuddy, "ask");
        let (status, text, _) = send(
            bridge.port,
            &token,
            "POST",
            HOOK_PATH_CODEBUDDY,
            Some("not json"),
        );
        assert_eq!(status, 400);
        assert!(text.is_empty());
        let (status, _, _) = send(bridge.port, &token, "POST", HOOK_PATH_CODEBUDDY, Some("{}"));
        assert_eq!(status, 400);
        assert!(rx.try_recv().is_err());
    }

    /// Minimal stand-in for the Anthropic Messages API: first call answers with
    /// a `Write` tool_use, the follow-up (containing a tool_result) ends the turn.
    struct MockAnthropic {
        port: u16,
        requests: Arc<AtomicU64>,
    }

    impl MockAnthropic {
        fn start() -> Self {
            let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind mock api");
            let port = listener.local_addr().unwrap().port();
            let requests = Arc::new(AtomicU64::new(0));
            let counter = Arc::clone(&requests);
            thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(stream) = stream else { continue };
                    let count = Arc::clone(&counter);
                    thread::spawn(move || {
                        let _ = serve_mock_api(stream, count);
                    });
                }
            });
            Self { port, requests }
        }

        fn base_url(&self) -> String {
            format!("http://127.0.0.1:{}", self.port)
        }
    }

    fn serve_mock_api(stream: TcpStream, requests: Arc<AtomicU64>) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut writer = stream;
        let mut request_line = String::new();
        reader.read_line(&mut request_line)?;
        let mut content_length = 0usize;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line)? == 0 {
                break;
            }
            let trimmed = line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                break;
            }
            if let Some((name, value)) = trimmed.split_once(':') {
                if name.eq_ignore_ascii_case("content-length") {
                    content_length = value.trim().parse().unwrap_or(0);
                }
            }
        }
        let mut body = vec![0u8; content_length];
        reader.read_exact(&mut body)?;
        let request: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let has_tool_result = request["messages"]
            .as_array()
            .map(|messages| {
                messages.iter().any(|m| {
                    m["content"]
                        .as_array()
                        .map(|blocks| {
                            blocks
                                .iter()
                                .any(|b| b["type"].as_str() == Some("tool_result"))
                        })
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        requests.fetch_add(1, Ordering::SeqCst);

        let mut out = String::from(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        );
        let event =
            |name: &str, data: Value| -> String { format!("event: {name}\ndata: {data}\n\n") };
        out.push_str(&event(
            "message_start",
            json!({ "type": "message_start", "message": {
                "id": "msg_e2e", "type": "message", "role": "assistant", "model": "claude-sonnet-4-5",
                "content": [], "stop_reason": null, "stop_sequence": null,
                "usage": { "input_tokens": 10, "output_tokens": 1 } } }),
        ));
        if has_tool_result {
            out.push_str(&event(
                "content_block_start",
                json!({
                "type": "content_block_start", "index": 0,
                "content_block": { "type": "text", "text": "" } }),
            ));
            out.push_str(&event(
                "content_block_delta",
                json!({
                "type": "content_block_delta", "index": 0,
                "delta": { "type": "text_delta", "text": "Wrote hello.txt." } }),
            ));
            out.push_str(&event(
                "content_block_stop",
                json!({ "type": "content_block_stop", "index": 0 }),
            ));
            out.push_str(&event(
                "message_delta",
                json!({
                "type": "message_delta",
                "delta": { "stop_reason": "end_turn", "stop_sequence": null },
                "usage": { "output_tokens": 5 } }),
            ));
        } else {
            out.push_str(&event("content_block_start", json!({
                "type": "content_block_start", "index": 0,
                "content_block": { "type": "tool_use", "id": "toolu_e2e", "name": "Write", "input": {} } })));
            let input =
                json!({ "file_path": "hello.txt", "content": "hello from approval bridge\n" });
            out.push_str(&event(
                "content_block_delta",
                json!({
                "type": "content_block_delta", "index": 0,
                "delta": { "type": "input_json_delta", "partial_json": input.to_string() } }),
            ));
            out.push_str(&event(
                "content_block_stop",
                json!({ "type": "content_block_stop", "index": 0 }),
            ));
            out.push_str(&event(
                "message_delta",
                json!({
                "type": "message_delta",
                "delta": { "stop_reason": "tool_use", "stop_sequence": null },
                "usage": { "output_tokens": 20 } }),
            ));
        }
        out.push_str(&event("message_stop", json!({ "type": "message_stop" })));
        writer.write_all(out.as_bytes())?;
        writer.flush()
    }

    fn run_real_claude_scenario(
        bin: &str,
        root: &std::path::Path,
        decision: ApprovalDecision,
    ) -> (bool, bool, u64, Option<String>) {
        use std::process::{Command, Stdio};

        let ws = root.join("ws");
        let cfg_dir = root.join("cfg");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&cfg_dir).unwrap();

        let api = MockAnthropic::start();
        let (tx, rx) = mpsc::channel();
        let bridge = Arc::new(
            ApprovalBridge::start("e2e-session", move |event| {
                let _ = tx.send(event);
            })
            .expect("start bridge"),
        );
        let cfg = json!({
            "mcpServers": { APPROVAL_SERVER_NAME: bridge.mcp_server_entry() }
        });
        let cfg_path = root.join("mcp.json");
        std::fs::write(&cfg_path, cfg.to_string()).unwrap();

        let failure: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        let approve = Arc::clone(&bridge);
        let decider_failure = Arc::clone(&failure);
        let decider_stop = Arc::clone(&stop);
        let decider = thread::spawn(move || loop {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(event) => {
                    // Claude Code resolves relative paths before asking, so the
                    // request carries the workspace-qualified path.
                    let expected_path = event.input["file_path"]
                        .as_str()
                        .map(|p| p.ends_with("hello.txt"))
                        .unwrap_or(false);
                    if event.tool_name != "Write" || !expected_path {
                        *decider_failure.lock().unwrap() = Some(format!(
                            "unexpected approval request: {} {}",
                            event.tool_name, event.input
                        ));
                        approve.resolve(&event.request_id, ApprovalDecision::Deny);
                        continue;
                    }
                    approve.resolve(&event.request_id, decision);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if decider_stop.load(Ordering::SeqCst) {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        });

        let output = Command::new(bin)
            .current_dir(&ws)
            .env("CLAUDE_CONFIG_DIR", &cfg_dir)
            .env("ANTHROPIC_BASE_URL", api.base_url())
            .env("ANTHROPIC_API_KEY", "sk-ant-e2e-test")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .args([
                "-p",
                "Create hello.txt with a greeting",
                "--output-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "default",
                "--mcp-config",
                cfg_path.to_str().unwrap(),
                "--permission-prompt-tool",
                APPROVAL_TOOL_REF,
            ])
            .stdin(Stdio::null())
            .output()
            .expect("run claude");

        assert!(
            output.status.success(),
            "claude failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        bridge.cancel_all();
        drop(bridge);
        stop.store(true, Ordering::SeqCst);
        let _ = decider.join();
        let failure_msg = failure.lock().unwrap().clone();
        let has_greeting = std::fs::read_to_string(ws.join("hello.txt"))
            .map(|c| c.contains("hello from approval bridge"))
            .unwrap_or(false);
        (
            output.status.success(),
            has_greeting,
            api.requests.load(Ordering::SeqCst),
            failure_msg,
        )
    }

    /// End-to-end check against a real Claude Code binary. Not run in CI: set
    /// `NEXUS_CLAUDE_BIN=/path/to/claude` and run with `--ignored`.
    #[test]
    #[ignore = "requires NEXUS_CLAUDE_BIN pointing at a real claude binary"]
    fn real_claude_routes_permission_prompt_through_bridge() {
        let bin = std::env::var("NEXUS_CLAUDE_BIN").expect("set NEXUS_CLAUDE_BIN");
        let base = std::env::temp_dir().join(format!("nexus-approval-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);

        let (_ok, written, requests, failure) =
            run_real_claude_scenario(&bin, &base.join("allow"), ApprovalDecision::Allow);
        assert!(written, "an allowed Write must create hello.txt");
        assert!(
            requests >= 2,
            "CLI should call the API twice (tool_use + final)"
        );
        assert!(
            failure.is_none(),
            "unexpected approval request: {failure:?}"
        );

        let (_ok, written, _requests, failure) =
            run_real_claude_scenario(&bin, &base.join("deny"), ApprovalDecision::Deny);
        assert!(!written, "a denied Write must not create hello.txt");
        assert!(
            failure.is_none(),
            "unexpected approval request: {failure:?}"
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
