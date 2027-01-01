//! Token-protected HTTPS LAN remote control that serves the real NexusAgent UI.
//!
//! `remote_access_start` binds a local HTTPS server (rustls + ephemeral ECDSA
//! P-256 self-signed certificate generated in memory via `ring`; plain HTTP is
//! rejected) and hands out a QR link (`https://<lan-ip>:<port>/?token=<token>`).
//! The phone opens the same embedded frontend shell the desktop uses; a marker
//! meta tag makes that page boot as a mirror client that polls
//! `/api/remote/state` and forwards prompts, Stop and thread actions to
//! `/api/remote/action`, which the desktop executes on its live store.
//!
//! Security model:
//! - The SHA-256 certificate fingerprint is surfaced in Settings → Automation
//!   so users on untrusted Wi-Fi can verify it before accepting the warning.
//! - Every route requires the 128-bit session token, checked in constant time:
//!   the one-time `?token=` link is exchanged for an HttpOnly, Secure,
//!   SameSite=Strict cookie when the app shell is served; API callers may also
//!   send `X-Remote-Token`. Cross-origin POSTs are rejected.
//! - Each connection runs on a bounded worker thread with per-IP limits and
//!   strict total deadlines, so unauthenticated or slow clients cannot stall
//!   real requests.

use crate::remote_tls::{generate_self_signed_tls, GeneratedTls};
use rustls::ServerConfig;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const MAX_HEAD_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_CONCURRENT_CONNS: usize = 64;
const MAX_CONNS_PER_IP: usize = 16;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(3);
const READ_STEP_CAP: Duration = Duration::from_secs(1);

const MAX_SNAPSHOT_BYTES: usize = 2_000_000;
const COOKIE_NAME: &str = "nexus_remote";
const APP_CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";
const REMOTE_MARKER: &str = "<meta name=\"nexus-remote\" content=\"1\">";

type EventEmitterFn = Arc<dyn Fn(&str, String) + Send + Sync>;

struct ConnLimits {
    active: AtomicUsize,
    per_ip: Mutex<HashMap<IpAddr, usize>>,
}

impl ConnLimits {
    fn new() -> Self {
        Self {
            active: AtomicUsize::new(0),
            per_ip: Mutex::new(HashMap::new()),
        }
    }

    fn try_acquire(self: &Arc<Self>, ip: IpAddr) -> Option<ConnGuard> {
        let mut map = self.per_ip.lock().ok()?;
        let current_total = self.active.load(Ordering::Acquire);
        if current_total >= MAX_CONCURRENT_CONNS {
            return None;
        }
        let count = map.entry(ip).or_insert(0);
        if *count >= MAX_CONNS_PER_IP {
            return None;
        }
        *count += 1;
        self.active.fetch_add(1, Ordering::Release);
        Some(ConnGuard {
            limits: Arc::clone(self),
            ip,
        })
    }
}

struct ConnGuard {
    limits: Arc<ConnLimits>,
    ip: IpAddr,
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.limits.active.fetch_sub(1, Ordering::Release);
        if let Ok(mut map) = self.limits.per_ip.lock() {
            if let Some(count) = map.get_mut(&self.ip) {
                if *count <= 1 {
                    map.remove(&self.ip);
                } else {
                    *count -= 1;
                }
            }
        }
    }
}

type AssetLookupFn = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

struct SessionState {
    stop: AtomicBool,
    port: u16,
    token: String,
    urls: Vec<String>,
    cert_fingerprint: String,
    tls_config: Arc<ServerConfig>,
    limits: Arc<ConnLimits>,
    assets: AssetLookupFn,
}

struct ServerCtl {
    session: Mutex<Option<Arc<SessionState>>>,
    accept_thread: Mutex<Option<JoinHandle<()>>>,
    snapshot: Mutex<String>,
}

static CTL: OnceLock<ServerCtl> = OnceLock::new();

fn ctl() -> &'static ServerCtl {
    CTL.get_or_init(|| ServerCtl {
        session: Mutex::new(None),
        accept_thread: Mutex::new(None),
        snapshot: Mutex::new(String::new()),
    })
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAccessInfo {
    pub port: u16,
    pub token: String,
    pub urls: Vec<String>,
    pub cert_fingerprint: String,
    pub tls: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAccessStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub token: Option<String>,
    pub urls: Vec<String>,
    pub cert_fingerprint: Option<String>,
    pub tls: bool,
}

fn valid_port(port: u16) -> Result<(), String> {
    if port < 1024 {
        return Err("Choose a port between 1024 and 65535.".to_string());
    }
    Ok(())
}

fn valid_token(token: &str) -> Result<(), String> {
    let len = token.len();
    if !(16..=128).contains(&len)
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Remote access token is invalid.".to_string());
    }
    Ok(())
}

/// Every non-loopback, non-link-local IPv4 address a UDP route probe reveals.
///
/// One probe follows a single default route and can land on a link-local
/// (169.254.x.x) address that no phone can reach. Probing a few destinations
/// and skipping loopback/link-local addresses yields the real LAN address(es)
/// so the UI can offer more than one candidate link.
fn local_ipv4s() -> Vec<Ipv4Addr> {
    const PROBES: [&str; 4] = [
        "10.255.255.255:1",
        "192.168.1.1:1",
        "172.16.0.1:1",
        "8.8.8.8:1",
    ];
    let mut found: Vec<Ipv4Addr> = Vec::new();
    for target in PROBES {
        let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
            continue;
        };
        if socket.connect(target).is_err() {
            continue;
        }
        let Ok(local) = socket.local_addr() else {
            continue;
        };
        let IpAddr::V4(ip) = local.ip() else {
            continue;
        };
        if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() || found.contains(&ip) {
            continue;
        }
        found.push(ip);
    }
    found
}

fn build_urls(port: u16, token: &str, lan_ips: &[Ipv4Addr]) -> Vec<String> {
    let mut urls = Vec::new();
    for ip in lan_ips {
        urls.push(format!("https://{ip}:{port}/?token={token}"));
    }
    urls.push(format!("https://127.0.0.1:{port}/?token={token}"));
    urls
}

fn cert_ips(lan_ips: &[Ipv4Addr]) -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = lan_ips.iter().map(|ip| IpAddr::V4(*ip)).collect();
    ips.push(IpAddr::V4(Ipv4Addr::LOCALHOST));
    ips
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push((h * 16 + l) as u8);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn query_value(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        let name = parts.next()?;
        if name == key {
            return Some(percent_decode(parts.next().unwrap_or("")));
        }
    }
    None
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    // Compare over the longer length and fold the length difference into the
    // result, so neither mismatched lengths nor the first differing byte can
    // return early and leak timing information.
    let mut diff = a.len() ^ b.len();
    let longest = a.len().max(b.len());
    for i in 0..longest {
        let left = a.get(i).copied().unwrap_or(0);
        let right = b.get(i).copied().unwrap_or(0);
        diff |= usize::from(left ^ right);
    }
    diff == 0
}

fn find_head_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

struct RequestHead {
    method: String,
    path: String,
    query: String,
    headers: Vec<(String, String)>,
}

fn parse_head(head: &str) -> Option<RequestHead> {
    let mut lines = head.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target, String::new()),
    };
    let mut headers = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    Some(RequestHead {
        method,
        path,
        query,
        headers,
    })
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}

fn cookie_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    let raw = header(headers, "cookie")?;
    for pair in raw.split(';') {
        if let Some((key, value)) = pair.trim().split_once('=') {
            if key == name {
                return Some(value);
            }
        }
    }
    None
}

fn authorized_head(head: &RequestHead, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let candidate = header(&head.headers, "x-remote-token")
        .map(str::to_string)
        .or_else(|| query_value(&head.query, "token"))
        .or_else(|| cookie_value(&head.headers, COOKIE_NAME).map(str::to_string));
    candidate
        .map(|c| constant_time_eq(&c, token))
        .unwrap_or(false)
}

/// Inserts the remote-client marker into the SPA shell so the real frontend
/// boots in LAN-mirror mode. The shell's CSP allows only same-origin scripts,
/// so this is a plain meta tag rather than an inline script.
fn inject_remote_marker(html: &str) -> String {
    if html.contains(REMOTE_MARKER) {
        return html.to_string();
    }
    if let Some(pos) = html.find("<head>") {
        let insert_at = pos + "<head>".len();
        return format!(
            "{}  {REMOTE_MARKER}\n{}",
            &html[..insert_at],
            &html[insert_at..]
        );
    }
    if let Some(pos) = html.find("<head ") {
        if let Some(rel) = html[pos..].find('>') {
            let insert_at = pos + rel + 1;
            return format!(
                "{}{REMOTE_MARKER}{}",
                &html[..insert_at],
                &html[insert_at..]
            );
        }
    }
    html.to_string()
}

/// Maps a URL path to a bundled frontend asset path, rejecting traversal.
fn asset_path_for(path: &str) -> Option<String> {
    let trimmed = path.strip_prefix('/')?;
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.contains("..") {
        return None;
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'))
    {
        return None;
    }
    if trimmed.split('/').any(str::is_empty) {
        return None;
    }
    Some(trimmed.to_string())
}

/// Validates a mirror action from the phone and returns the canonical JSON the
/// desktop bridge will execute, or None when the action is malformed.
fn validated_remote_action(body: &[u8]) -> Option<String> {
    let value = serde_json::from_slice::<serde_json::Value>(body).ok()?;
    let kind = value.get("type").and_then(|v| v.as_str())?;
    let text_field = |name: &str, max: usize| -> Option<String> {
        let raw = value.get(name).and_then(|v| v.as_str())?.trim();
        if raw.is_empty() || raw.chars().count() > max {
            return None;
        }
        Some(raw.to_string())
    };
    let canonical = match kind {
        "send_message" => {
            serde_json::json!({ "type": "send_message", "text": text_field("text", 8000)? })
        }
        "stop" => serde_json::json!({ "type": "stop" }),
        "new_thread" => serde_json::json!({ "type": "new_thread" }),
        "select_thread" => {
            serde_json::json!({ "type": "select_thread", "threadId": text_field("threadId", 200)? })
        }
        "delete_thread" => {
            serde_json::json!({ "type": "delete_thread", "threadId": text_field("threadId", 200)? })
        }
        "rename_thread" => serde_json::json!({
            "type": "rename_thread",
            "threadId": text_field("threadId", 200)?,
            "title": text_field("title", 200)?,
        }),
        "set_permission" => {
            let mode = text_field("mode", 40)?;
            if !matches!(mode.as_str(), "plan" | "ask" | "auto_edit" | "full_auto") {
                return None;
            }
            serde_json::json!({
                "type": "set_permission",
                "threadId": text_field("threadId", 200)?,
                "mode": mode,
            })
        }
        "set_model" => {
            let provider_id = text_field("providerId", 120)?;
            let model = value.get("model").and_then(|v| v.as_str())?.trim();
            if model.chars().count() > 200 {
                return None;
            }
            let mut action = serde_json::json!({
                "type": "set_model",
                "threadId": text_field("threadId", 200)?,
                "providerId": provider_id,
                "model": model,
            });
            if let Some(style) = value.get("apiStyle").and_then(|v| v.as_str()) {
                if !matches!(style, "chat_completions" | "responses") {
                    return None;
                }
                action["apiStyle"] = serde_json::Value::String(style.to_string());
            }
            action
        }
        "set_effort" => {
            let effort = value
                .get("effort")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if effort.chars().count() > 64 {
                return None;
            }
            serde_json::json!({
                "type": "set_effort",
                "threadId": text_field("threadId", 200)?,
                "effort": effort,
            })
        }
        "set_prompt_mode" => {
            let mode = value.get("mode").and_then(|v| v.as_str())?;
            if !matches!(mode, "agentic" | "chat") {
                return None;
            }
            serde_json::json!({ "type": "set_prompt_mode", "mode": mode })
        }
        "approval" => {
            let choice = value.get("choice").and_then(|v| v.as_str())?;
            if !matches!(choice, "allow" | "always" | "deny") {
                return None;
            }
            serde_json::json!({
                "type": "approval",
                "approvalId": text_field("approvalId", 200)?,
                "choice": choice,
            })
        }
        _ => return None,
    };
    serde_json::to_string(&canonical).ok()
}

fn origin_allowed(headers: &[(String, String)]) -> bool {
    let Some(origin) = header(headers, "origin") else {
        return true;
    };
    if origin.eq_ignore_ascii_case("null") {
        return false;
    }
    let Some(host) = header(headers, "host") else {
        return false;
    };
    // The allow-list is derived from the request's own Host header, so it must
    // at least be a syntactically valid host (no user info, path or spaces).
    if host.is_empty()
        || host.len() > 255
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
    {
        return false;
    }
    origin.eq_ignore_ascii_case(&format!("https://{host}"))
}

fn set_remaining_timeouts(stream: &TcpStream, deadline: Instant) -> bool {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return false;
    }
    let step = remaining.min(READ_STEP_CAP);
    let _ = stream.set_read_timeout(Some(step));
    let _ = stream.set_write_timeout(Some(step));
    true
}

fn complete_tls_handshake(
    conn: &mut rustls::ServerConnection,
    stream: &mut TcpStream,
    stop: &AtomicBool,
    deadline: Instant,
) -> bool {
    while conn.is_handshaking() {
        if stop.load(Ordering::Acquire) || !set_remaining_timeouts(stream, deadline) {
            return false;
        }
        match conn.complete_io(stream) {
            Ok(_) => {}
            Err(ref e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                if Instant::now() >= deadline {
                    return false;
                }
            }
            Err(ref e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
    true
}

fn read_tls_chunk(
    conn: &mut rustls::ServerConnection,
    stream: &mut TcpStream,
    chunk: &mut [u8],
    stop: &AtomicBool,
    deadline: Instant,
) -> Option<usize> {
    loop {
        if stop.load(Ordering::Acquire) || !set_remaining_timeouts(stream, deadline) {
            return None;
        }
        let result = {
            let mut tls = rustls::Stream::new(conn, stream);
            tls.read(chunk)
        };
        match result {
            Ok(n) => return Some(n),
            Err(ref e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                if Instant::now() >= deadline {
                    return None;
                }
            }
            Err(ref e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}

fn write_tls_all(
    conn: &mut rustls::ServerConnection,
    stream: &mut TcpStream,
    mut data: &[u8],
    deadline: Instant,
) {
    while !data.is_empty() {
        if !set_remaining_timeouts(stream, deadline) {
            return;
        }
        let result = {
            let mut tls = rustls::Stream::new(conn, stream);
            tls.write(data)
        };
        match result {
            Ok(0) => return,
            Ok(n) => data = &data[n..],
            Err(ref e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                if Instant::now() >= deadline {
                    return;
                }
            }
            Err(ref e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return,
        }
    }
    let _ = set_remaining_timeouts(stream, deadline);
    let mut tls = rustls::Stream::new(conn, stream);
    let _ = tls.flush();
}

fn send_response(
    conn: &mut rustls::ServerConnection,
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &str,
) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\n{extra_headers}Connection: close\r\n\r\n",
        body.len()
    );
    // A multi-megabyte asset (the Monaco chunk is ~2.9 MB) cannot be written
    // inside 3 s over a slow LAN link; scale the budget with the body size so
    // large responses are not cut off mid-flight.
    let write_budget = WRITE_TIMEOUT + Duration::from_secs((body.len() / 65_536) as u64);
    let deadline = Instant::now() + write_budget;
    write_tls_all(conn, stream, head.as_bytes(), deadline);
    write_tls_all(conn, stream, body, deadline);
    conn.send_close_notify();
    let _ = set_remaining_timeouts(stream, deadline);
    let _ = conn.write_tls(stream);
    let _ = stream.flush();
}

fn read_request_head(
    conn: &mut rustls::ServerConnection,
    stream: &mut TcpStream,
    stop: &AtomicBool,
    deadline: Instant,
) -> Option<(RequestHead, Vec<u8>)> {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end;
    loop {
        // Never read past MAX_HEAD_BYTES: the old check ran after appending a
        // whole 4 KB chunk, so an unterminated head could reach MAX_HEAD_BYTES
        // + 4096 before being rejected.
        let remaining = MAX_HEAD_BYTES.saturating_sub(buf.len());
        if remaining == 0 {
            return None;
        }
        let want = remaining.min(chunk.len());
        let n = read_tls_chunk(conn, stream, &mut chunk[..want], stop, deadline)?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_head_end(&buf) {
            head_end = pos;
            break;
        }
    }
    let head_text = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let head = parse_head(&head_text)?;
    let leftover = buf[head_end + 4..].to_vec();
    Some((head, leftover))
}

fn read_request_body(
    conn: &mut rustls::ServerConnection,
    stream: &mut TcpStream,
    head: &RequestHead,
    mut body: Vec<u8>,
    stop: &AtomicBool,
    deadline: Instant,
) -> Result<Vec<u8>, (&'static str, &'static [u8])> {
    if header(&head.headers, "transfer-encoding").is_some() {
        return Err((
            "400 Bad Request",
            b"{\"error\":\"chunked encoding is not supported\"}",
        ));
    }
    let content_length = match header(&head.headers, "content-length") {
        Some(raw) => raw.parse::<usize>().map_err(|_| {
            (
                "400 Bad Request",
                b"{\"error\":\"invalid content-length\"}" as &'static [u8],
            )
        })?,
        None => 0,
    };
    if content_length > MAX_BODY_BYTES {
        return Err((
            "413 Payload Too Large",
            b"{\"error\":\"request body is too large\"}",
        ));
    }
    if body.len() > content_length {
        body.truncate(content_length);
    }
    let mut chunk = [0u8; 4096];
    while body.len() < content_length {
        let Some(n) = read_tls_chunk(conn, stream, &mut chunk, stop, deadline) else {
            return Err(("408 Request Timeout", b"{\"error\":\"request timed out\"}"));
        };
        if n == 0 {
            return Err(("400 Bad Request", b"{\"error\":\"incomplete body\"}"));
        }
        body.extend_from_slice(&chunk[..n]);
        if body.len() > MAX_BODY_BYTES {
            return Err((
                "413 Payload Too Large",
                b"{\"error\":\"request body is too large\"}",
            ));
        }
    }
    body.truncate(content_length);
    Ok(body)
}

fn handle_client(
    mut stream: TcpStream,
    session: Arc<SessionState>,
    emit: EventEmitterFn,
    snapshot_store: &Mutex<String>,
) {
    let Ok(mut conn) = rustls::ServerConnection::new(Arc::clone(&session.tls_config)) else {
        return;
    };
    let handshake_deadline = Instant::now() + HANDSHAKE_TIMEOUT;
    if !complete_tls_handshake(&mut conn, &mut stream, &session.stop, handshake_deadline) {
        return;
    }

    let req_deadline = Instant::now() + REQUEST_TIMEOUT;
    let Some((head, leftover)) =
        read_request_head(&mut conn, &mut stream, &session.stop, req_deadline)
    else {
        send_response(
            &mut conn,
            &mut stream,
            "400 Bad Request",
            "text/plain; charset=utf-8",
            b"Bad request.",
            "",
        );
        return;
    };

    if session.stop.load(Ordering::Acquire) {
        return;
    }

    // No CORS headers on purpose: only the bundled console page (same origin)
    // can talk to the API, and every call must present the session token.
    // Auth is checked before reading request bodies so strangers cannot stall
    // the handler or trigger body allocations.
    if head.path == "/" || head.path == "/index.html" {
        if head.method != "GET" {
            send_response(
                &mut conn,
                &mut stream,
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                b"Use GET.",
                "",
            );
            return;
        }
        if !authorized_head(&head, &session.token) {
            send_response(
                &mut conn,
                &mut stream,
                "401 Unauthorized",
                "text/plain; charset=utf-8",
                b"Invalid or missing token. Scan the QR code in Settings -> Automation again.",
                "",
            );
            return;
        }
        let Some((bytes, _mime)) = (session.assets)("index.html") else {
            send_response(
                &mut conn,
                &mut stream,
                "500 Internal Server Error",
                "text/plain; charset=utf-8",
                b"App shell is unavailable.",
                "",
            );
            return;
        };
        // Serve the real frontend shell with the remote marker; the HttpOnly
        // cookie authenticates the asset and API requests that follow.
        let html = inject_remote_marker(&String::from_utf8_lossy(&bytes));
        let headers = format!(
            "Content-Security-Policy: {APP_CSP}\r\nSet-Cookie: {COOKIE_NAME}={}; Path=/; Max-Age=86400; Secure; HttpOnly; SameSite=Strict\r\n",
            session.token
        );
        send_response(
            &mut conn,
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            html.as_bytes(),
            &headers,
        );
        return;
    }
    if head.path == "/api/state" || head.path == "/api/remote/state" {
        if head.method != "GET" {
            send_response(
                &mut conn,
                &mut stream,
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                b"Use GET.",
                "",
            );
            return;
        }
        if !authorized_head(&head, &session.token) {
            send_response(
                &mut conn,
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
                "",
            );
            return;
        }
        let snapshot = snapshot_store.lock().map(|g| g.clone()).unwrap_or_default();
        let body = if snapshot.is_empty() {
            "{}".to_string()
        } else {
            snapshot
        };
        send_response(
            &mut conn,
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            body.as_bytes(),
            "",
        );
        return;
    }
    if head.path == "/api/remote/action" {
        if head.method != "POST" {
            send_response(
                &mut conn,
                &mut stream,
                "405 Method Not Allowed",
                "application/json; charset=utf-8",
                b"{\"error\":\"use POST\"}",
                "",
            );
            return;
        }
        if !origin_allowed(&head.headers) {
            send_response(
                &mut conn,
                &mut stream,
                "403 Forbidden",
                "application/json; charset=utf-8",
                b"{\"error\":\"forbidden origin\"}",
                "",
            );
            return;
        }
        if !authorized_head(&head, &session.token) {
            send_response(
                &mut conn,
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
                "",
            );
            return;
        }
        let body = match read_request_body(
            &mut conn,
            &mut stream,
            &head,
            leftover,
            &session.stop,
            req_deadline,
        ) {
            Ok(b) => b,
            Err((status, msg)) => {
                send_response(
                    &mut conn,
                    &mut stream,
                    status,
                    "application/json; charset=utf-8",
                    msg,
                    "",
                );
                return;
            }
        };
        let Some(action) = validated_remote_action(&body) else {
            send_response(
                &mut conn,
                &mut stream,
                "400 Bad Request",
                "application/json; charset=utf-8",
                b"{\"error\":\"unsupported remote action\"}",
                "",
            );
            return;
        };
        if session.stop.load(Ordering::Acquire) {
            return;
        }
        emit("remote-access-action", action);
        send_response(
            &mut conn,
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"ok\":true}",
            "",
        );
        return;
    }
    if head.path == "/api/send" {
        if head.method != "POST" {
            send_response(
                &mut conn,
                &mut stream,
                "405 Method Not Allowed",
                "application/json; charset=utf-8",
                b"{\"error\":\"use POST\"}",
                "",
            );
            return;
        }
        if !origin_allowed(&head.headers) {
            send_response(
                &mut conn,
                &mut stream,
                "403 Forbidden",
                "application/json; charset=utf-8",
                b"{\"error\":\"forbidden origin\"}",
                "",
            );
            return;
        }
        if !authorized_head(&head, &session.token) {
            send_response(
                &mut conn,
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
                "",
            );
            return;
        }
        let body = match read_request_body(
            &mut conn,
            &mut stream,
            &head,
            leftover,
            &session.stop,
            req_deadline,
        ) {
            Ok(b) => b,
            Err((status, msg)) => {
                send_response(
                    &mut conn,
                    &mut stream,
                    status,
                    "application/json; charset=utf-8",
                    msg,
                    "",
                );
                return;
            }
        };
        let text = serde_json::from_slice::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
            .map(|t| t.trim().to_string())
            .unwrap_or_default();
        if text.is_empty() || text.len() > 8000 {
            send_response(
                &mut conn,
                &mut stream,
                "400 Bad Request",
                "application/json; charset=utf-8",
                b"{\"error\":\"text must be 1-8000 characters\"}",
                "",
            );
            return;
        }
        if session.stop.load(Ordering::Acquire) {
            return;
        }
        emit("remote-access-send", text);
        send_response(
            &mut conn,
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"ok\":true}",
            "",
        );
        return;
    }
    if head.path == "/api/stop" {
        if head.method != "POST" {
            send_response(
                &mut conn,
                &mut stream,
                "405 Method Not Allowed",
                "application/json; charset=utf-8",
                b"{\"error\":\"use POST\"}",
                "",
            );
            return;
        }
        if !origin_allowed(&head.headers) {
            send_response(
                &mut conn,
                &mut stream,
                "403 Forbidden",
                "application/json; charset=utf-8",
                b"{\"error\":\"forbidden origin\"}",
                "",
            );
            return;
        }
        if !authorized_head(&head, &session.token) {
            send_response(
                &mut conn,
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
                "",
            );
            return;
        }
        if session.stop.load(Ordering::Acquire) {
            return;
        }
        emit("remote-access-stop", "true".to_string());
        send_response(
            &mut conn,
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"ok\":true}",
            "",
        );
        return;
    }
    if !head.path.starts_with("/api/") {
        if head.method != "GET" {
            send_response(
                &mut conn,
                &mut stream,
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                b"Use GET.",
                "",
            );
            return;
        }
        if !authorized_head(&head, &session.token) {
            send_response(
                &mut conn,
                &mut stream,
                "401 Unauthorized",
                "text/plain; charset=utf-8",
                b"Scan the QR code in Settings -> Automation again.",
                "",
            );
            return;
        }
        let Some(asset_path) = asset_path_for(&head.path) else {
            send_response(
                &mut conn,
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Not found.",
                "",
            );
            return;
        };
        match (session.assets)(&asset_path) {
            Some((bytes, mime)) => {
                send_response(&mut conn, &mut stream, "200 OK", &mime, &bytes, "")
            }
            None => send_response(
                &mut conn,
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Not found.",
                "",
            ),
        }
        return;
    }
    send_response(
        &mut conn,
        &mut stream,
        "404 Not Found",
        "text/plain; charset=utf-8",
        b"Not found.",
        "",
    );
}

fn spawn_accept_loop(
    listener: TcpListener,
    session: Arc<SessionState>,
    emit: EventEmitterFn,
    snapshot_store: &'static Mutex<String>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        while !session.stop.load(Ordering::Acquire) {
            match listener.accept() {
                Ok((stream, addr)) => {
                    let Some(guard) = session.limits.try_acquire(addr.ip()) else {
                        drop(stream);
                        continue;
                    };
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_nodelay(true);
                    let worker_session = Arc::clone(&session);
                    let worker_emit = Arc::clone(&emit);
                    let _ = thread::Builder::new()
                        .name("remote-client".to_string())
                        .spawn(move || {
                            let _guard = guard;
                            handle_client(stream, worker_session, worker_emit, snapshot_store);
                        });
                }
                Err(ref e) if e.kind() == ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => thread::sleep(Duration::from_millis(40)),
            }
        }
    })
}

fn lock_session(ctl_ref: &ServerCtl) -> std::sync::MutexGuard<'_, Option<Arc<SessionState>>> {
    ctl_ref.session.lock().unwrap_or_else(|e| e.into_inner())
}

fn lock_snapshot(ctl_ref: &ServerCtl) -> std::sync::MutexGuard<'_, String> {
    ctl_ref.snapshot.lock().unwrap_or_else(|e| e.into_inner())
}

fn stop_active_session() {
    let c = ctl();
    // Recover from a poisoned mutex instead of silently skipping the stop: a
    // panicked worker must not leave the old listener serving.
    {
        let mut guard = lock_session(c);
        if let Some(prev) = guard.take() {
            prev.stop.store(true, Ordering::Acquire);
        }
    }
    let handle = c
        .accept_thread
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    if let Some(h) = handle {
        let _ = h.join();
    }
    // Do not keep serving the last desktop snapshot (titles, messages) in
    // memory after remote control is switched off.
    lock_snapshot(c).clear();
}

#[tauri::command]
pub fn remote_access_status() -> RemoteAccessStatus {
    let session = lock_session(ctl()).clone();
    match session {
        Some(s) => RemoteAccessStatus {
            running: true,
            port: Some(s.port),
            token: Some(s.token.clone()),
            urls: s.urls.clone(),
            cert_fingerprint: Some(s.cert_fingerprint.clone()),
            tls: true,
        },
        None => RemoteAccessStatus {
            running: false,
            port: None,
            token: None,
            urls: Vec::new(),
            cert_fingerprint: None,
            tls: true,
        },
    }
}

#[tauri::command]
pub fn remote_access_start(
    app: AppHandle,
    port: u16,
    token: String,
) -> Result<RemoteAccessInfo, String> {
    valid_port(port)?;
    valid_token(&token)?;
    stop_active_session();

    let lan_ips = local_ipv4s();
    let GeneratedTls {
        config: tls_config,
        fingerprint_sha256: cert_fingerprint,
        ..
    } = generate_self_signed_tls(&cert_ips(&lan_ips))?;

    let listener = TcpListener::bind(("0.0.0.0", port))
        .map_err(|e| format!("Could not listen on port {port}: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Could not configure listener: {e}"))?;

    let urls = build_urls(port, &token, &lan_ips);
    let asset_app = app.clone();
    let assets: AssetLookupFn = Arc::new(move |path: &str| {
        asset_app
            .asset_resolver()
            .get(path.to_string())
            .map(|asset| (asset.bytes, asset.mime_type))
    });
    let session = Arc::new(SessionState {
        stop: AtomicBool::new(false),
        port,
        token: token.clone(),
        urls: urls.clone(),
        cert_fingerprint: cert_fingerprint.clone(),
        tls_config,
        limits: Arc::new(ConnLimits::new()),
        assets,
    });

    let c = ctl();
    *lock_session(c) = Some(Arc::clone(&session));

    let app_handle = app.clone();
    let emit: EventEmitterFn = Arc::new(move |event, payload| {
        if event == "remote-access-stop" {
            let _ = app_handle.emit(event, true);
        } else {
            let _ = app_handle.emit(event, payload);
        }
    });
    let handle = spawn_accept_loop(listener, session, emit, &c.snapshot);
    *c.accept_thread.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);

    Ok(RemoteAccessInfo {
        port,
        token,
        urls,
        cert_fingerprint,
        tls: true,
    })
}

#[tauri::command]
pub fn remote_access_stop() -> Result<(), String> {
    stop_active_session();
    Ok(())
}

#[tauri::command]
pub fn remote_access_set_state(state: String) -> Result<(), String> {
    if state.len() > MAX_SNAPSHOT_BYTES {
        return Err("Remote state snapshot is too large.".to_string());
    }
    *lock_snapshot(ctl()) = state;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::pki_types::{CertificateDer, ServerName};
    use rustls::{ClientConfig, ClientConnection, RootCertStore};

    type TestEvents = Arc<Mutex<Vec<(String, String)>>>;

    fn start_test_server(
        token: &str,
    ) -> (u16, Vec<u8>, Arc<SessionState>, JoinHandle<()>, TestEvents) {
        let ips = vec![IpAddr::V4(Ipv4Addr::LOCALHOST)];
        let tls = generate_self_signed_tls(&ips).expect("TLS cert generates");
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("binds ephemeral port");
        let port = listener.local_addr().expect("has local addr").port();
        listener.set_nonblocking(true).expect("sets nonblocking");
        let assets: AssetLookupFn = Arc::new(|path: &str| {
            match path {
            "index.html" => Some((
                b"<!doctype html><html><head><title>NexusAgent</title></head><body><div id=\"root\"></div></body></html>".to_vec(),
                "text/html".to_string(),
            )),
            "assets/app.js" => Some((
                b"console.log('nexus');".to_vec(),
                "text/javascript".to_string(),
            )),
            _ => None,
        }
        });
        let session = Arc::new(SessionState {
            stop: AtomicBool::new(false),
            port,
            token: token.to_string(),
            urls: build_urls(port, token, &[]),
            cert_fingerprint: tls.fingerprint_sha256,
            tls_config: tls.config,
            limits: Arc::new(ConnLimits::new()),
            assets,
        });
        let snapshot: &'static Mutex<String> = Box::leak(Box::new(Mutex::new(
            "{\"threads\":[],\"activeThreadId\":\"t1\"}".to_string(),
        )));
        let events: TestEvents = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&events);
        let emit: EventEmitterFn = Arc::new(move |event, payload| {
            if let Ok(mut list) = sink.lock() {
                list.push((event.to_string(), payload));
            }
        });
        let worker_session = Arc::clone(&session);
        let handle = spawn_accept_loop(listener, worker_session, emit, snapshot);
        (port, tls.cert_der, session, handle, events)
    }

    fn tls_http_request(port: u16, cert_der: &[u8], raw_request: &str) -> String {
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from(cert_der.to_vec()))
            .expect("adds self-signed cert to test root store");
        let client_cfg = ClientConfig::builder_with_provider(crate::remote_tls::crypto_provider())
            .with_safe_default_protocol_versions()
            .expect("TLS versions ok")
            .with_root_certificates(roots)
            .with_no_client_auth();
        let server_name = ServerName::try_from("127.0.0.1").expect("valid IP server name");
        let mut conn =
            ClientConnection::new(Arc::new(client_cfg), server_name).expect("creates client conn");
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connects to server");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .expect("sets read timeout");
        stream
            .set_write_timeout(Some(Duration::from_secs(3)))
            .expect("sets write timeout");
        let mut tls = rustls::Stream::new(&mut conn, &mut stream);
        tls.write_all(raw_request.as_bytes())
            .expect("writes request over TLS");
        tls.flush().expect("flushes request");
        let mut response = Vec::new();
        let _ = tls.read_to_end(&mut response);
        String::from_utf8_lossy(&response).to_string()
    }

    #[test]
    fn validates_ports_and_tokens() {
        assert!(valid_port(8765).is_ok());
        assert!(valid_port(1024).is_ok());
        assert!(valid_port(80).is_err());
        assert!(valid_token("0123456789abcdef0123456789abcdef").is_ok());
        assert!(valid_token("abc-DEF_0123456789").is_ok());
        assert!(valid_token("too-short").is_err());
        assert!(valid_token("has spaces and is long enough").is_err());
        assert!(valid_token(&"a".repeat(129)).is_err());
    }

    #[test]
    fn builds_https_urls_only() {
        let urls = build_urls(8765, "tok", &[Ipv4Addr::new(192, 168, 1, 10)]);
        assert_eq!(urls[0], "https://192.168.1.10:8765/?token=tok");
        assert_eq!(urls[1], "https://127.0.0.1:8765/?token=tok");
        assert!(urls.iter().all(|u| u.starts_with("https://")));
    }

    #[test]
    fn parses_request_line_headers_and_query() {
        let head = parse_head(
            "POST /api/send?token=abc123&x=1 HTTP/1.1\r\nHost: 192.168.1.5:8765\r\nX-Remote-Token: secret-token-value\r\nContent-Length: 12",
        )
        .expect("head parses");
        assert_eq!(head.method, "POST");
        assert_eq!(head.path, "/api/send");
        assert_eq!(head.query, "token=abc123&x=1");
        assert_eq!(
            header(&head.headers, "x-remote-token"),
            Some("secret-token-value")
        );
        assert_eq!(header(&head.headers, "content-length"), Some("12"));
        assert_eq!(query_value(&head.query, "token").as_deref(), Some("abc123"));
        assert_eq!(
            query_value("token=a%20b+c&z", "token").as_deref(),
            Some("a b c")
        );
        assert_eq!(query_value("x=1", "token"), None);
        assert!(parse_head("garbage").is_none());
    }

    #[test]
    fn token_comparison_is_exact_and_length_safe() {
        assert!(constant_time_eq("abc123", "abc123"));
        assert!(!constant_time_eq("abc123", "abc124"));
        assert!(!constant_time_eq("abc123", "abc1234"));
        assert!(!constant_time_eq("abc123", "abc12"));
    }

    #[test]
    fn authorization_and_origin_checks() {
        let head = |query: &str, headers: Vec<(String, String)>| RequestHead {
            method: "GET".to_string(),
            path: "/".to_string(),
            query: query.to_string(),
            headers,
        };
        let token = "0123456789abcdef0123456789abcdef";
        assert!(authorized_head(
            &head("", vec![("x-remote-token".into(), token.into())]),
            token
        ));
        assert!(authorized_head(
            &head(&format!("token={token}"), vec![]),
            token
        ));
        assert!(!authorized_head(&head("token=wrong", vec![]), token));
        assert!(!authorized_head(&head("", vec![]), token));
        assert!(!authorized_head(&head("token=", vec![]), ""));

        assert!(origin_allowed(&[("host".into(), "127.0.0.1:8765".into())]));
        assert!(origin_allowed(&[
            ("host".into(), "127.0.0.1:8765".into()),
            ("origin".into(), "https://127.0.0.1:8765".into()),
        ]));
        assert!(!origin_allowed(&[
            ("host".into(), "127.0.0.1:8765".into()),
            ("origin".into(), "https://evil.example".into()),
        ]));
        assert!(!origin_allowed(&[
            ("host".into(), "127.0.0.1:8765".into()),
            ("origin".into(), "null".into()),
        ]));
    }

    #[test]
    fn https_server_enforces_tls_and_token_and_resists_idle_socket_stalls() {
        let token = "0123456789abcdef0123456789abcdef";
        let (port, cert_der, session, handle, events) = start_test_server(token);

        // Plain HTTP must be rejected without serving data.
        let mut plain = TcpStream::connect(("127.0.0.1", port)).expect("connects plain TCP");
        plain
            .set_read_timeout(Some(Duration::from_secs(1)))
            .expect("sets timeout");
        let _ = plain.write_all(
            format!("GET /?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes(),
        );
        let mut plain_resp = Vec::new();
        let _ = plain.read_to_end(&mut plain_resp);
        assert!(
            !String::from_utf8_lossy(&plain_resp).starts_with("HTTP/1.1 200"),
            "plain HTTP must never receive a 200 response"
        );

        // Open 10 idle sockets and 1 partial slowloris socket to mimic strangers stalling.
        let mut stalls: Vec<TcpStream> = Vec::new();
        for _ in 0..10 {
            stalls.push(TcpStream::connect(("127.0.0.1", port)).expect("opens idle socket"));
        }
        let mut slow = TcpStream::connect(("127.0.0.1", port)).expect("opens slow socket");
        let _ = slow.write_all(b"\x16\x03\x01");
        stalls.push(slow);

        // A real authenticated HTTPS request must succeed promptly despite stalled sockets.
        let started = Instant::now();
        let ok_resp = tls_http_request(
            port,
            &cert_der,
            &format!(
                "GET /api/state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Remote-Token: {token}\r\n\r\n"
            ),
        );
        let elapsed = started.elapsed();
        assert!(
            ok_resp.starts_with("HTTP/1.1 200 OK"),
            "expected 200 OK, got: {ok_resp}"
        );
        assert!(ok_resp.contains("\"activeThreadId\":\"t1\""));
        assert!(
            elapsed < Duration::from_secs(1),
            "authenticated request stalled for {elapsed:?}"
        );

        // Missing token must return 401 over TLS.
        let unauth = tls_http_request(
            port,
            &cert_der,
            &format!("GET /?token=wrong HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        );
        assert!(unauth.starts_with("HTTP/1.1 401 Unauthorized"));

        // Valid token on / serves the real SPA shell with the remote marker, CSP
        // and the HttpOnly session cookie that authenticates the assets/API.
        let page = tls_http_request(
            port,
            &cert_der,
            &format!("GET /?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        );
        assert!(page.starts_with("HTTP/1.1 200 OK"));
        assert!(page.contains("Content-Security-Policy:"));
        assert!(page.contains("<meta name=\"nexus-remote\" content=\"1\">"));
        assert!(page.contains("<div id=\"root\"></div>"));
        assert!(page.contains(&format!(
            "Set-Cookie: nexus_remote={token}; Path=/; Max-Age=86400; Secure; HttpOnly; SameSite=Strict"
        )));
        assert!(page.contains("Content-Type: text/html"));

        // Static assets need the cookie; the phone sends it automatically after the page load.
        let cookie = format!("nexus_remote={token}");
        let asset_unauth = tls_http_request(
            port,
            &cert_der,
            &format!("GET /assets/app.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        );
        assert!(asset_unauth.starts_with("HTTP/1.1 401 Unauthorized"));
        let asset = tls_http_request(
            port,
            &cert_der,
            &format!(
                "GET /assets/app.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: theme=dark; {cookie}\r\n\r\n"
            ),
        );
        assert!(asset.starts_with("HTTP/1.1 200 OK"), "asset: {asset}");
        assert!(asset.contains("Content-Type: text/javascript"));
        assert!(asset.contains("console.log('nexus');"));
        let cookie_index = tls_http_request(
            port,
            &cert_der,
            &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: {cookie}\r\n\r\n"),
        );
        assert!(cookie_index.starts_with("HTTP/1.1 200 OK"));
        assert!(cookie_index.contains("nexus-remote"));
        let traversal = tls_http_request(
            port,
            &cert_der,
            &format!(
                "GET /assets/../../secret HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: {cookie}\r\n\r\n"
            ),
        );
        assert!(
            traversal.starts_with("HTTP/1.1 404 Not Found"),
            "traversal: {traversal}"
        );
        let missing_asset = tls_http_request(
            port,
            &cert_der,
            &format!(
                "GET /assets/missing.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: {cookie}\r\n\r\n"
            ),
        );
        assert!(missing_asset.starts_with("HTTP/1.1 404 Not Found"));

        // Mirror state is readable with the cookie and mirror actions reach the desktop.
        let mirror_state = tls_http_request(
            port,
            &cert_der,
            &format!(
                "GET /api/remote/state HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: {cookie}\r\n\r\n"
            ),
        );
        assert!(mirror_state.starts_with("HTTP/1.1 200 OK"));
        assert!(mirror_state.contains("\"activeThreadId\":\"t1\""));
        let send_body = "{\"type\":\"send_message\",\"text\":\"  hello from phone  \"}";
        let send = tls_http_request(
            port,
            &cert_der,
            &format!(
                "POST /api/remote/action HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://127.0.0.1:{port}\r\nCookie: {cookie}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{send_body}",
                send_body.len()
            ),
        );
        assert!(send.starts_with("HTTP/1.1 200 OK"), "send: {send}");
        {
            let log = events.lock().expect("events lock");
            assert_eq!(log.len(), 1, "one action event expected: {log:?}");
            assert_eq!(log[0].0, "remote-access-action");
            assert_eq!(
                log[0].1,
                "{\"text\":\"hello from phone\",\"type\":\"send_message\"}"
            );
        }
        let bad_action = tls_http_request(
            port,
            &cert_der,
            &format!(
                "POST /api/remote/action HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: {cookie}\r\nContent-Length: {}\r\n\r\n{}",
                "{\"type\":\"rm -rf\"}".len(),
                "{\"type\":\"rm -rf\"}"
            ),
        );
        assert!(
            bad_action.starts_with("HTTP/1.1 400 Bad Request"),
            "bad action: {bad_action}"
        );
        let cross_origin_action = tls_http_request(
            port,
            &cert_der,
            &format!(
                "POST /api/remote/action HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nCookie: {cookie}\r\nContent-Length: {}\r\n\r\n{}",
                "{\"type\":\"stop\"}".len(),
                "{\"type\":\"stop\"}"
            ),
        );
        assert!(cross_origin_action.starts_with("HTTP/1.1 403 Forbidden"));
        let no_cookie_action = tls_http_request(
            port,
            &cert_der,
            &format!(
                "POST /api/remote/action HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {}\r\n\r\n{}",
                "{\"type\":\"stop\"}".len(),
                "{\"type\":\"stop\"}"
            ),
        );
        assert!(no_cookie_action.starts_with("HTTP/1.1 401 Unauthorized"));

        // Cross-origin POST must be rejected even with token.
        let bad_origin = tls_http_request(
            port,
            &cert_der,
            &format!(
                "POST /api/stop HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nX-Remote-Token: {token}\r\nContent-Length: 0\r\n\r\n"
            ),
        );
        assert!(bad_origin.starts_with("HTTP/1.1 403 Forbidden"));

        drop(stalls);
        session.stop.store(true, Ordering::Release);
        let _ = handle.join();
    }

    #[test]
    fn injects_remote_marker_and_normalizes_asset_paths() {
        let html = "<!doctype html><html><head><title>x</title></head><body></body></html>";
        let marked = inject_remote_marker(html);
        assert!(marked.contains("<head>  <meta name=\"nexus-remote\" content=\"1\">"));
        assert_eq!(inject_remote_marker(&marked), marked);
        assert!(
            inject_remote_marker("<head lang=\"en\"><title>x</title></head>")
                .starts_with("<head lang=\"en\"><meta name=\"nexus-remote\" content=\"1\">")
        );
        assert_eq!(
            inject_remote_marker("<html><body>no head</body></html>"),
            "<html><body>no head</body></html>"
        );
        assert_eq!(
            asset_path_for("/assets/app.js"),
            Some("assets/app.js".to_string())
        );
        assert_eq!(
            asset_path_for("/nexus-icon.svg"),
            Some("nexus-icon.svg".to_string())
        );
        assert_eq!(asset_path_for("/"), None);
        assert_eq!(asset_path_for("/assets/../secret"), None);
        assert_eq!(asset_path_for("/assets//app.js"), None);
        assert_eq!(asset_path_for("/assets/app.js?x=1"), None);
        assert_eq!(asset_path_for("assets/app.js"), None);
        assert_eq!(asset_path_for("/assets/%2e%2e/x"), None);
    }

    #[test]
    fn extracts_session_cookie_from_request_headers() {
        let headers = vec![(
            "cookie".to_string(),
            "theme=dark; nexus_remote=abc123; other=1".to_string(),
        )];
        assert_eq!(cookie_value(&headers, COOKIE_NAME), Some("abc123"));
        assert_eq!(cookie_value(&headers, "missing"), None);
        assert_eq!(cookie_value(&[], COOKIE_NAME), None);
        let head = RequestHead {
            method: "GET".to_string(),
            path: "/".to_string(),
            query: String::new(),
            headers,
        };
        assert!(authorized_head(&head, "abc123"));
        assert!(!authorized_head(&head, "abc124"));
    }

    #[test]
    fn validates_remote_actions_and_builds_canonical_json() {
        let action = |body: &str| validated_remote_action(body.as_bytes());
        assert_eq!(
            action(r#"{"type":"send_message","text":"  hi  ","extra":1}"#).as_deref(),
            Some(r#"{"text":"hi","type":"send_message"}"#)
        );
        assert!(action(r#"{"type":"send_message","text":"   "}"#).is_none());
        assert!(action(&format!(
            r#"{{"type":"send_message","text":"{}"}}"#,
            "a".repeat(8001)
        ))
        .is_none());
        assert_eq!(
            action(r#"{"type":"stop"}"#).as_deref(),
            Some(r#"{"type":"stop"}"#)
        );
        assert_eq!(
            action(r#"{"type":"new_thread"}"#).as_deref(),
            Some(r#"{"type":"new_thread"}"#)
        );
        assert_eq!(
            action(r#"{"type":"select_thread","threadId":" t1 "}"#).as_deref(),
            Some(r#"{"threadId":"t1","type":"select_thread"}"#)
        );
        assert_eq!(
            action(r#"{"type":"rename_thread","threadId":"t1","title":"New name"}"#).as_deref(),
            Some(r#"{"threadId":"t1","title":"New name","type":"rename_thread"}"#)
        );
        assert_eq!(
            action(r#"{"type":"approval","approvalId":" apr-1 ","choice":"always"}"#).as_deref(),
            Some(r#"{"approvalId":"apr-1","choice":"always","type":"approval"}"#)
        );
        // Approvals must be bound to a specific request id; stale/unknown ids are rejected.
        assert!(action(r#"{"type":"approval","choice":"always"}"#).is_none());
        assert!(action(r#"{"type":"approval","approvalId":"","choice":"allow"}"#).is_none());
        assert!(action(r#"{"type":"approval","approvalId":"apr-1","choice":"maybe"}"#).is_none());
        assert_eq!(
            action(r#"{"type":"set_permission","threadId":"t1","mode":"plan"}"#).as_deref(),
            Some(r#"{"mode":"plan","threadId":"t1","type":"set_permission"}"#)
        );
        assert!(action(r#"{"type":"set_permission","threadId":"t1","mode":"yolo"}"#).is_none());
        assert!(action(r#"{"type":"set_permission","mode":"plan"}"#).is_none());
        assert_eq!(
            action(r#"{"type":"set_model","threadId":"t1","providerId":"openai-compatible:deepseek","model":"deepseek-v4-pro","apiStyle":"chat_completions"}"#).as_deref(),
            Some(r#"{"apiStyle":"chat_completions","model":"deepseek-v4-pro","providerId":"openai-compatible:deepseek","threadId":"t1","type":"set_model"}"#)
        );
        assert_eq!(
            action(r#"{"type":"set_model","threadId":"t1","providerId":"anthropic","model":""}"#)
                .as_deref(),
            Some(r#"{"model":"","providerId":"anthropic","threadId":"t1","type":"set_model"}"#)
        );
        assert!(action(r#"{"type":"set_model","threadId":"t1","providerId":"x","model":"m","apiStyle":"websocket"}"#).is_none());
        assert!(action(r#"{"type":"set_model","threadId":"t1","model":"m"}"#).is_none());
        assert_eq!(
            action(r#"{"type":"set_effort","threadId":"t1","effort":"high"}"#).as_deref(),
            Some(r#"{"effort":"high","threadId":"t1","type":"set_effort"}"#)
        );
        assert_eq!(
            action(r#"{"type":"set_effort","threadId":"t1","effort":""}"#).as_deref(),
            Some(r#"{"effort":"","threadId":"t1","type":"set_effort"}"#)
        );
        assert!(action(r#"{"type":"set_effort","threadId":"t1","effort":"huge"}"#).is_some());
        assert!(action(&format!(
            r#"{{"type":"set_effort","threadId":"t1","effort":"{}"}}"#,
            "a".repeat(65)
        ))
        .is_none());
        assert!(action(r#"{"type":"set_effort","effort":"high"}"#).is_none());
        assert_eq!(
            action(r#"{"type":"set_prompt_mode","mode":"chat"}"#).as_deref(),
            Some(r#"{"mode":"chat","type":"set_prompt_mode"}"#)
        );
        assert!(action(r#"{"type":"set_prompt_mode","mode":"turbo"}"#).is_none());
        assert!(action(r#"{"type":"delete_thread"}"#).is_none());
        assert!(action(r#"{"type":"eval"}"#).is_none());
        assert!(action("not json").is_none());
        assert!(action("[]").is_none());
    }
}
