//! Token-protected HTTPS LAN remote console for NexusAgent.
//!
//! Lets a phone or another computer on the same network (via the QR/link shown
//! in Settings → Automation) view the active conversation and send prompts or
//! stop the current run while the desktop app is open.
//!
//! Security model:
//! - Encrypted end-to-end with TLS (rustls + ephemeral ECDSA P-256 self-signed
//!   certificate generated in memory via `ring`). Plain HTTP is rejected.
//! - The SHA-256 certificate fingerprint is surfaced in Settings → Automation
//!   so users on untrusted Wi-Fi can verify it before accepting the warning.
//! - Every route requires the 128-bit session token checked in constant time.
//!   The web page immediately strips `?token=` from the URL bar and sends the
//!   token in the `X-Remote-Token` header on API calls.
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
const MAX_SNAPSHOT_BYTES: usize = 200_000;
const MAX_CONCURRENT_CONNS: usize = 64;
const MAX_CONNS_PER_IP: usize = 16;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(3);
const READ_STEP_CAP: Duration = Duration::from_secs(1);

const PAGE_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE_HTML: &str = r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NexusAgent Remote</title>
<style>
body{font-family:system-ui,sans-serif;background:#0b0c0e;color:#e7e9ee;margin:0;display:flex;flex-direction:column;height:100vh}
header{padding:10px 14px;border-bottom:1px solid #23262d;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
#s{opacity:.65;font-size:12px;font-weight:400}
pre{flex:1;overflow:auto;padding:12px 14px;white-space:pre-wrap;word-break:break-word;margin:0;font:13px/1.55 ui-monospace,monospace}
form{display:flex;gap:8px;padding:10px;border-top:1px solid #23262d}
input{flex:1;min-width:0;background:#16181d;border:1px solid #2c3038;color:#e7e9ee;border-radius:8px;padding:10px;font-size:15px}
button{background:#f4f4f5;border:0;color:#0a0a0b;border-radius:8px;padding:10px 14px;font-size:14px;font-weight:600}
button.ghost{background:#2a2e36;color:#f4f4f5;font-weight:500}
</style></head>
<body>
<header>NexusAgent Remote <span id="s">connecting…</span></header>
<pre id="log">Loading…</pre>
<form id="f"><input id="m" placeholder="Message NexusAgent…" autocomplete="off"><button type="submit">Send</button><button type="button" class="ghost" id="stop">Stop</button></form>
<script>
var params=new URLSearchParams(location.search);
var hashParams=new URLSearchParams(location.hash.replace(/^#/,''));
var token=params.get('token')||hashParams.get('token')||'';
if(token&&history.replaceState){history.replaceState(null,'','/');}
var log=document.getElementById('log'),st=document.getElementById('s');
function api(p,opts){var o=Object.assign({cache:'no-store'},opts||{});o.headers=Object.assign({},o.headers||{},{'X-Remote-Token':token});return fetch(p,o);}
function poll(){api('/api/state').then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(d){log.textContent=d.text||'(no conversation yet)';st.textContent=d.title?('· '+d.title):'· connected';log.scrollTop=log.scrollHeight;}).catch(function(){st.textContent='· disconnected';});}
setInterval(poll,1500);poll();
document.getElementById('f').addEventListener('submit',function(e){e.preventDefault();var m=document.getElementById('m');var text=m.value.trim();if(!text)return;m.value='';st.textContent='sending…';api('/api/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:text})}).then(function(r){if(!r.ok)throw new Error(r.status);st.textContent='sent';setTimeout(poll,600);}).catch(function(err){st.textContent='failed: '+err.message;});});
document.getElementById('stop').addEventListener('click',function(){api('/api/stop',{method:'POST'}).then(function(r){if(!r.ok)throw new Error(r.status);st.textContent='stopping…';poll();}).catch(function(err){st.textContent='failed: '+err.message;});});
</script>
</body></html>
"#;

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

struct SessionState {
    stop: AtomicBool,
    port: u16,
    token: String,
    urls: Vec<String>,
    cert_fingerprint: String,
    tls_config: Arc<ServerConfig>,
    limits: Arc<ConnLimits>,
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

fn local_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("10.255.255.255:1").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

fn build_urls(port: u16, token: &str, lan_ip: Option<Ipv4Addr>) -> Vec<String> {
    let mut urls = Vec::new();
    if let Some(ip) = lan_ip {
        urls.push(format!("https://{ip}:{port}/?token={token}"));
    }
    urls.push(format!("https://127.0.0.1:{port}/?token={token}"));
    urls
}

fn cert_ips(lan_ip: Option<Ipv4Addr>) -> Vec<IpAddr> {
    let mut ips = Vec::new();
    if let Some(ip) = lan_ip {
        ips.push(IpAddr::V4(ip));
    }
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
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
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

fn authorized_head(head: &RequestHead, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let candidate = header(&head.headers, "x-remote-token")
        .map(str::to_string)
        .or_else(|| query_value(&head.query, "token"));
    candidate
        .map(|c| constant_time_eq(&c, token))
        .unwrap_or(false)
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
    let deadline = Instant::now() + WRITE_TIMEOUT;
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
        let n = read_tls_chunk(conn, stream, &mut chunk, stop, deadline)?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_head_end(&buf) {
            head_end = pos;
            break;
        }
        if buf.len() > MAX_HEAD_BYTES {
            return None;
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
        let csp_header = format!("Content-Security-Policy: {PAGE_CSP}\r\n");
        send_response(
            &mut conn,
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            PAGE_HTML.as_bytes(),
            &csp_header,
        );
        return;
    }
    if head.path == "/api/state" {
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

fn stop_active_session() {
    let c = ctl();
    if let Ok(mut guard) = c.session.lock() {
        if let Some(prev) = guard.take() {
            prev.stop.store(true, Ordering::Release);
        }
    }
    let handle = c.accept_thread.lock().ok().and_then(|mut g| g.take());
    if let Some(h) = handle {
        let _ = h.join();
    }
}

#[tauri::command]
pub fn remote_access_status() -> RemoteAccessStatus {
    let session = ctl().session.lock().ok().and_then(|g| g.clone());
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

    let lan_ip = local_ipv4();
    let GeneratedTls {
        config: tls_config,
        fingerprint_sha256: cert_fingerprint,
        ..
    } = generate_self_signed_tls(&cert_ips(lan_ip))?;

    let listener = TcpListener::bind(("0.0.0.0", port))
        .map_err(|e| format!("Could not listen on port {port}: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Could not configure listener: {e}"))?;

    let urls = build_urls(port, &token, lan_ip);
    let session = Arc::new(SessionState {
        stop: AtomicBool::new(false),
        port,
        token: token.clone(),
        urls: urls.clone(),
        cert_fingerprint: cert_fingerprint.clone(),
        tls_config,
        limits: Arc::new(ConnLimits::new()),
    });

    let c = ctl();
    if let Ok(mut g) = c.session.lock() {
        *g = Some(Arc::clone(&session));
    }

    let app_handle = app.clone();
    let emit: EventEmitterFn = Arc::new(move |event, payload| {
        if event == "remote-access-stop" {
            let _ = app_handle.emit(event, true);
        } else {
            let _ = app_handle.emit(event, payload);
        }
    });
    let handle = spawn_accept_loop(listener, session, emit, &c.snapshot);
    if let Ok(mut g) = c.accept_thread.lock() {
        *g = Some(handle);
    }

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
    if let Ok(mut s) = ctl().snapshot.lock() {
        *s = state;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::pki_types::{CertificateDer, ServerName};
    use rustls::{ClientConfig, ClientConnection, RootCertStore};

    fn start_test_server(token: &str) -> (u16, Vec<u8>, Arc<SessionState>, JoinHandle<()>) {
        let ips = vec![IpAddr::V4(Ipv4Addr::LOCALHOST)];
        let tls = generate_self_signed_tls(&ips).expect("TLS cert generates");
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("binds ephemeral port");
        let port = listener.local_addr().expect("has local addr").port();
        listener.set_nonblocking(true).expect("sets nonblocking");
        let session = Arc::new(SessionState {
            stop: AtomicBool::new(false),
            port,
            token: token.to_string(),
            urls: build_urls(port, token, None),
            cert_fingerprint: tls.fingerprint_sha256,
            tls_config: tls.config,
            limits: Arc::new(ConnLimits::new()),
        });
        let snapshot: &'static Mutex<String> = Box::leak(Box::new(Mutex::new(
            "{\"title\":\"Test\",\"text\":\"hello\"}".to_string(),
        )));
        let emit: EventEmitterFn = Arc::new(|_, _| {});
        let worker_session = Arc::clone(&session);
        let handle = spawn_accept_loop(listener, worker_session, emit, snapshot);
        (port, tls.cert_der, session, handle)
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
        let urls = build_urls(8765, "tok", Some(Ipv4Addr::new(192, 168, 1, 10)));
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
        let (port, cert_der, session, handle) = start_test_server(token);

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
        assert!(ok_resp.contains("\"title\":\"Test\""));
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

        // Valid token on / serves HTML with CSP and token-stripping script.
        let page = tls_http_request(
            port,
            &cert_der,
            &format!("GET /?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        );
        assert!(page.starts_with("HTTP/1.1 200 OK"));
        assert!(page.contains("Content-Security-Policy:"));
        assert!(page.contains("history.replaceState"));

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
}
