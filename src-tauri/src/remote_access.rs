//! Token-protected LAN remote console for NexusAgent.
//!
//! Lets a phone or another computer on the same network (via the QR/link shown
//! in Settings → Automation) view the active conversation and send prompts or
//! stop the current run while the desktop app is open. Minimal std-only HTTP/1.1
//! server; every route requires the session token. LAN/HTTP only — there is no
//! TLS and no cloud relay.

use serde::Serialize;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const MAX_HEAD_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_SNAPSHOT_BYTES: usize = 200_000;

const PAGE_HTML: &str = r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NexusAgent Remote</title>
<style>
body{font-family:system-ui,sans-serif;background:#0b0c0e;color:#e7e9ee;margin:0;display:flex;flex-direction:column;height:100vh}
header{padding:10px 14px;border-bottom:1px solid #23262d;font-weight:600;display:flex;align-items:center;gap:8px}
#s{opacity:.6;font-size:12px;font-weight:400}
pre{flex:1;overflow:auto;padding:12px 14px;white-space:pre-wrap;word-break:break-word;margin:0;font:13px/1.55 ui-monospace,monospace}
form{display:flex;gap:8px;padding:10px;border-top:1px solid #23262d}
input{flex:1;min-width:0;background:#16181d;border:1px solid #2c3038;color:#e7e9ee;border-radius:8px;padding:10px;font-size:15px}
button{background:#3b82f6;border:0;color:#fff;border-radius:8px;padding:10px 14px;font-size:14px}
button.ghost{background:#2a2e36}
</style></head>
<body>
<header>NexusAgent Remote <span id="s">connecting…</span></header>
<pre id="log">Loading…</pre>
<form id="f"><input id="m" placeholder="Message NexusAgent…" autocomplete="off"><button type="submit">Send</button><button type="button" class="ghost" id="stop">Stop</button></form>
<script>
var token=new URLSearchParams(location.search).get('token')||'';
var log=document.getElementById('log'),st=document.getElementById('s');
function api(p,opts){return fetch(p+'?token='+encodeURIComponent(token),Object.assign({cache:'no-store'},opts||{}));}
function poll(){api('/api/state').then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(d){log.textContent=d.text||'(no conversation yet)';st.textContent=d.title?('· '+d.title):'';log.scrollTop=log.scrollHeight;}).catch(function(){st.textContent='· disconnected';});}
setInterval(poll,1500);poll();
document.getElementById('f').addEventListener('submit',function(e){e.preventDefault();var m=document.getElementById('m');var text=m.value.trim();if(!text)return;m.value='';st.textContent='sending…';api('/api/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:text})}).then(function(r){if(!r.ok)throw new Error(r.status);st.textContent='sent';setTimeout(poll,600);}).catch(function(err){st.textContent='failed: '+err.message;});});
document.getElementById('stop').addEventListener('click',function(){api('/api/stop',{method:'POST'}).then(function(){st.textContent='stopping…';poll();});});
</script>
</body></html>
"#;

struct ServerCtl {
    running: AtomicBool,
    stop: AtomicBool,
    port: Mutex<Option<u16>>,
    token: Mutex<String>,
    snapshot: Mutex<String>,
}

static CTL: OnceLock<ServerCtl> = OnceLock::new();

fn ctl() -> &'static ServerCtl {
    CTL.get_or_init(|| ServerCtl {
        running: AtomicBool::new(false),
        stop: AtomicBool::new(false),
        port: Mutex::new(None),
        token: Mutex::new(String::new()),
        snapshot: Mutex::new(String::new()),
    })
}

#[derive(Serialize, Clone)]
pub struct RemoteAccessInfo {
    pub port: u16,
    pub token: String,
    pub urls: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct RemoteAccessStatus {
    pub running: bool,
    pub port: Option<u16>,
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

fn local_ipv4() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("10.255.255.255:1").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    if ip.is_loopback() || ip.is_unspecified() {
        None
    } else {
        Some(ip.to_string())
    }
}

fn build_urls(port: u16, token: &str) -> Vec<String> {
    let mut urls = Vec::new();
    if let Some(ip) = local_ipv4() {
        urls.push(format!("http://{ip}:{port}/?token={token}"));
    }
    urls.push(format!("http://127.0.0.1:{port}/?token={token}"));
    urls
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

struct ParsedRequest {
    method: String,
    path: String,
    query: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

fn authorized(req: &ParsedRequest, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let candidate = header(&req.headers, "x-remote-token")
        .map(str::to_string)
        .or_else(|| query_value(&req.query, "token"));
    candidate
        .map(|c| constant_time_eq(&c, token))
        .unwrap_or(false)
}

fn read_request(stream: &mut TcpStream) -> Option<ParsedRequest> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return None,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = find_head_end(&buf) {
                    head_end = pos;
                    break;
                }
                if buf.len() > MAX_HEAD_BYTES {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let RequestHead {
        method,
        path,
        query,
        headers,
    } = parse_head(&head)?;
    let content_length = header(&headers, "content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return None;
    }
    let mut body: Vec<u8> = buf[head_end + 4..].to_vec();
    if body.len() > content_length {
        body.truncate(content_length);
    }
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                body.extend_from_slice(&chunk[..n]);
                if body.len() > MAX_BODY_BYTES {
                    return None;
                }
            }
            Err(_) => break,
        }
    }
    body.truncate(content_length);
    Some(ParsedRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

fn send_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream, app: AppHandle) {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let token = ctl().token.lock().map(|g| g.clone()).unwrap_or_default();
    let Some(req) = read_request(&mut stream) else {
        send_response(
            &mut stream,
            "400 Bad Request",
            "text/plain; charset=utf-8",
            b"Bad request.",
        );
        return;
    };
    // No CORS headers on purpose: only the bundled console page (same origin)
    // can talk to the API, and every call must present the session token.
    if req.path == "/" || req.path == "/index.html" {
        if !authorized(&req, &token) {
            send_response(
                &mut stream,
                "401 Unauthorized",
                "text/plain; charset=utf-8",
                b"Invalid or missing token. Scan the QR code in Settings -> Automation again.",
            );
            return;
        }
        send_response(
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            PAGE_HTML.as_bytes(),
        );
        return;
    }
    if req.path == "/api/state" {
        if req.method != "GET" {
            send_response(
                &mut stream,
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                b"Use GET.",
            );
            return;
        }
        if !authorized(&req, &token) {
            send_response(
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
            );
            return;
        }
        let snapshot = ctl().snapshot.lock().map(|g| g.clone()).unwrap_or_default();
        let body = if snapshot.is_empty() {
            "{}".to_string()
        } else {
            snapshot
        };
        send_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            body.as_bytes(),
        );
        return;
    }
    if req.path == "/api/send" {
        if req.method != "POST" {
            send_response(
                &mut stream,
                "405 Method Not Allowed",
                "application/json; charset=utf-8",
                b"{\"error\":\"use POST\"}",
            );
            return;
        }
        if !authorized(&req, &token) {
            send_response(
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
            );
            return;
        }
        let text = serde_json::from_slice::<serde_json::Value>(&req.body)
            .ok()
            .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
            .map(|t| t.trim().to_string())
            .unwrap_or_default();
        if text.is_empty() || text.len() > 8000 {
            send_response(
                &mut stream,
                "400 Bad Request",
                "application/json; charset=utf-8",
                b"{\"error\":\"text must be 1-8000 characters\"}",
            );
            return;
        }
        let _ = app.emit("remote-access-send", text);
        send_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"ok\":true}",
        );
        return;
    }
    if req.path == "/api/stop" {
        if req.method != "POST" {
            send_response(
                &mut stream,
                "405 Method Not Allowed",
                "application/json; charset=utf-8",
                b"{\"error\":\"use POST\"}",
            );
            return;
        }
        if !authorized(&req, &token) {
            send_response(
                &mut stream,
                "401 Unauthorized",
                "application/json; charset=utf-8",
                b"{\"error\":\"unauthorized\"}",
            );
            return;
        }
        let _ = app.emit("remote-access-stop", true);
        send_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"ok\":true}",
        );
        return;
    }
    send_response(
        &mut stream,
        "404 Not Found",
        "text/plain; charset=utf-8",
        b"Not found.",
    );
}

#[tauri::command]
pub fn remote_access_status() -> RemoteAccessStatus {
    let c = ctl();
    RemoteAccessStatus {
        running: c.running.load(Ordering::SeqCst),
        port: c.port.lock().ok().and_then(|g| *g),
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
    let c = ctl();
    // Stop any previous session and give its accept loop a moment to release the port.
    c.stop.store(true, Ordering::SeqCst);
    c.running.store(false, Ordering::SeqCst);
    thread::sleep(Duration::from_millis(180));
    let listener = TcpListener::bind(("0.0.0.0", port))
        .map_err(|e| format!("Could not listen on port {port}: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Could not configure listener: {e}"))?;
    if let Ok(mut t) = c.token.lock() {
        *t = token.clone();
    }
    if let Ok(mut p) = c.port.lock() {
        *p = Some(port);
    }
    c.stop.store(false, Ordering::SeqCst);
    c.running.store(true, Ordering::SeqCst);
    let app_handle = app.clone();
    thread::spawn(move || {
        while !ctl().stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _addr)) => handle_client(stream, app_handle.clone()),
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(30))
                }
                Err(_) => thread::sleep(Duration::from_millis(60)),
            }
        }
    });
    Ok(RemoteAccessInfo {
        port,
        token: token.clone(),
        urls: build_urls(port, &token),
    })
}

#[tauri::command]
pub fn remote_access_stop() -> Result<(), String> {
    let c = ctl();
    c.stop.store(true, Ordering::SeqCst);
    c.running.store(false, Ordering::SeqCst);
    if let Ok(mut p) = c.port.lock() {
        *p = None;
    }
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
    fn authorization_requires_matching_header_or_query_token() {
        let req = |query: &str, headers: Vec<(String, String)>| ParsedRequest {
            method: "GET".to_string(),
            path: "/".to_string(),
            query: query.to_string(),
            headers,
            body: Vec::new(),
        };
        let token = "0123456789abcdef0123456789abcdef";
        assert!(authorized(
            &req("", vec![("x-remote-token".into(), token.into())]),
            token
        ));
        assert!(authorized(&req(&format!("token={token}"), vec![]), token));
        assert!(!authorized(&req("token=wrong", vec![]), token));
        assert!(!authorized(&req("", vec![]), token));
        assert!(!authorized(&req("token=", vec![]), ""));
    }
}
