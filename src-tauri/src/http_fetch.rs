use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::{redirect::Policy, Method, Url};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;
use tokio::sync::watch;
use url::Host;

/// Raw bytes encoded per frame. Base64 expands by 4/3 (~5.5KB for 4KB raw), which
/// stays safely under Tauri Channel's 8KB inline JSON eval threshold so frames are
/// delivered in order without the secondary fetch queue.
const MAX_STREAM_CHUNK_BYTES: usize = 4096;
const MAX_INLINE_FRAME_JSON_BYTES: usize = 8000;
const MAX_REQUEST_BODY_BYTES: usize = 64 * 1024 * 1024;
const MAX_REGISTERED_ORIGINS: usize = 128;
const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 120;

/// HTTPS origins always needed by built-in providers and update checks.
const BUILTIN_HTTPS_ORIGINS: &[&str] = &[
    "https://api.anthropic.com",
    "https://api.openai.com",
    "https://generativelanguage.googleapis.com",
    "https://api.deepseek.com",
    "https://openrouter.ai",
    "https://api.github.com",
];

#[derive(Debug, Default)]
struct ApiHttpInner {
    /// Extra origins explicitly configured by the user as provider base URLs.
    allowed_origins: Mutex<HashSet<String>>,
    cancels: Mutex<HashMap<String, watch::Sender<bool>>>,
}

#[derive(Clone, Debug, Default)]
pub struct ApiHttpState {
    inner: Arc<ApiHttpInner>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum ApiFetchEvent {
    #[serde(rename_all = "camelCase")]
    Head {
        status: u16,
        status_text: String,
        headers: Vec<(String, String)>,
    },
    Data {
        data: String,
    },
    End,
    Error {
        message: String,
    },
}

fn is_forbidden_special_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_link_local()
                || v4.is_unspecified()
                // Carrier-grade NAT 100.64.0.0/10 (shared address space).
                || (octets[0] == 100 && (64..128).contains(&octets[1]))
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_forbidden_special_ip(&IpAddr::V4(mapped));
            }
            v6.is_unicast_link_local() || v6.is_unspecified()
        }
    }
}

fn is_loopback_host(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(d)) => {
            d.eq_ignore_ascii_case("localhost") || d.eq_ignore_ascii_case("localhost.")
        }
        Some(Host::Ipv4(v4)) => v4.is_loopback(),
        Some(Host::Ipv6(v6)) => v6.is_loopback(),
        None => false,
    }
}

fn canonical_origin(url: &Url) -> Result<String, String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(format!(
            "Unsupported URL scheme `{}`: only http and https are allowed.",
            url.scheme()
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with embedded credentials are not allowed.".to_string());
    }
    if url.host().is_none() {
        return Err("URL must include a valid host.".to_string());
    }
    if let Some(Host::Ipv4(v4)) = url.host() {
        if is_forbidden_special_ip(&IpAddr::V4(v4)) {
            return Err(
                "Link-local / metadata and unspecified IP addresses are blocked.".to_string(),
            );
        }
    }
    if let Some(Host::Ipv6(v6)) = url.host() {
        if is_forbidden_special_ip(&IpAddr::V6(v6)) {
            return Err(
                "Link-local / metadata and unspecified IP addresses are blocked.".to_string(),
            );
        }
    }
    Ok(url.origin().ascii_serialization())
}

fn validate_and_normalize_origin(raw: &str) -> Result<String, String> {
    let parsed = Url::parse(raw.trim()).map_err(|e| format!("Invalid base URL `{raw}`: {e}"))?;
    canonical_origin(&parsed)
}

fn is_origin_permitted(state: &ApiHttpState, url: &Url) -> Result<bool, String> {
    let origin = canonical_origin(url)?;
    if BUILTIN_HTTPS_ORIGINS.contains(&origin.as_str()) {
        return Ok(true);
    }
    // Local model servers (Ollama, LM Studio, etc.) on loopback are always allowed.
    if is_loopback_host(url) {
        return Ok(true);
    }
    let allowed = state
        .inner
        .allowed_origins
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    Ok(allowed.contains(&origin))
}

pub(crate) fn validate_request_url(state: &ApiHttpState, raw_url: &str) -> Result<Url, String> {
    let parsed =
        Url::parse(raw_url).map_err(|e| format!("Invalid request URL `{raw_url}`: {e}"))?;
    canonical_origin(&parsed)?;
    if !is_origin_permitted(state, &parsed)? {
        return Err(format!(
            "Request origin `{}` is not allowed. Only built-in provider APIs, loopback servers, and base URLs explicitly configured in Settings are reachable.",
            parsed.origin().ascii_serialization()
        ));
    }
    Ok(parsed)
}

#[tauri::command]
pub fn set_allowed_api_origins(
    origins: Vec<String>,
    state: State<'_, ApiHttpState>,
) -> Result<(), String> {
    let next = normalize_origin_list(origins)?;
    let mut guard = state
        .inner
        .allowed_origins
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *guard = next;
    Ok(())
}

fn normalize_origin_list(origins: Vec<String>) -> Result<HashSet<String>, String> {
    if origins.len() > MAX_REGISTERED_ORIGINS * 2 {
        return Err("Too many base URLs supplied.".to_string());
    }
    let mut next = HashSet::new();
    for raw in origins {
        if raw.trim().is_empty() {
            continue;
        }
        if raw.len() > 2048 {
            return Err("Base URL exceeds length limit.".to_string());
        }
        next.insert(validate_and_normalize_origin(&raw)?);
        if next.len() > MAX_REGISTERED_ORIGINS {
            return Err(format!(
                "At most {MAX_REGISTERED_ORIGINS} custom provider origins are supported."
            ));
        }
    }
    Ok(next)
}

/// Flattens reqwest's error chain so TLS and proxy causes (unknown issuer,
/// proxy handshake, DNS) reach the UI instead of a generic send error.
fn describe_request_error(err: &reqwest::Error) -> String {
    let mut parts = vec![format!("HTTP request failed: {err}")];
    let mut source = std::error::Error::source(err);
    while let Some(cause) = source {
        let text = cause.to_string();
        if !parts.iter().any(|part| part.contains(&text)) {
            parts.push(text);
        }
        source = cause.source();
    }
    parts.join(" — ")
}

fn http_client(connect_timeout_ms: u64) -> Result<reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    // Default shared client (30s connect timeout); custom connect timeouts get a
    // dedicated client so per-request settings are respected without mutating globals.
    let build = |ms: u64| {
        reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_millis(ms.clamp(1_000, 120_000)))
            .user_agent(concat!("NexusAgent/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
    };
    if (29_000..=31_000).contains(&connect_timeout_ms) {
        return CLIENT.get_or_init(|| build(30_000)).clone();
    }
    build(connect_timeout_ms)
}

fn is_forbidden_request_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "content-length"
            | "connection"
            | "keep-alive"
            | "proxy-connection"
            | "transfer-encoding"
            | "upgrade"
            | "origin"
            | "referer"
            | "accept-encoding"
            | "cookie"
            | "cookie2"
    )
}

pub struct ApiFetchParams {
    pub request_id: String,
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<Vec<(String, String)>>,
    pub body_base64: Option<String>,
    pub connect_timeout_ms: Option<u64>,
    pub idle_timeout_secs: Option<u64>,
}

fn is_terminal_event(ev: &ApiFetchEvent) -> bool {
    matches!(ev, ApiFetchEvent::End | ApiFetchEvent::Error { .. })
}

pub(crate) async fn run_scoped_fetch<F>(
    state: &ApiHttpState,
    params: ApiFetchParams,
    mut emit: F,
) -> Result<(), String>
where
    F: FnMut(&ApiFetchEvent) -> Result<(), ()>,
{
    let parsed = validate_request_url(state, &params.url)?;
    let method_str = params
        .method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase();
    if method_str.is_empty()
        || method_str.len() > 16
        || !method_str.bytes().all(|b| b.is_ascii_uppercase())
    {
        return Err("Invalid HTTP method.".to_string());
    }
    let method = Method::from_bytes(method_str.as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {e}"))?;

    let body_bytes = match params.body_base64.as_deref().filter(|s| !s.is_empty()) {
        Some(b64) => {
            let decoded = B64
                .decode(b64)
                .map_err(|e| format!("Invalid base64 request body: {e}"))?;
            if decoded.len() > MAX_REQUEST_BODY_BYTES {
                return Err("Request body exceeds the 64MB limit.".to_string());
            }
            Some(decoded)
        }
        None => None,
    };

    let client = http_client(params.connect_timeout_ms.unwrap_or(30_000))?;
    let request_host = parsed.host_str().unwrap_or("the provider").to_string();
    let mut req = client.request(method, parsed);
    for (k, v) in params.headers.unwrap_or_default() {
        if is_forbidden_request_header(&k) || k.trim().is_empty() {
            continue;
        }
        let name = reqwest::header::HeaderName::from_bytes(k.trim().as_bytes())
            .map_err(|_| format!("Invalid HTTP header name: {k}"))?;
        let value = reqwest::header::HeaderValue::from_str(&v)
            .map_err(|_| format!("Invalid HTTP header value for `{k}`"))?;
        req = req.header(name, value);
    }
    if let Some(bytes) = body_bytes {
        req = req.body(bytes);
    }

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    {
        let mut map = state
            .inner
            .cancels
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = map.insert(params.request_id.clone(), cancel_tx) {
            let _ = prev.send(true);
        }
    }
    struct CancelCleanup<'a> {
        state: &'a ApiHttpState,
        request_id: &'a str,
    }
    impl Drop for CancelCleanup<'_> {
        fn drop(&mut self) {
            if let Ok(mut map) = self.state.inner.cancels.lock() {
                map.remove(self.request_id);
            }
        }
    }
    let _cleanup = CancelCleanup {
        state,
        request_id: &params.request_id,
    };

    let send_cancel = async {
        loop {
            if *cancel_rx.borrow() {
                break;
            }
            if cancel_rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    };

    // `connect_timeout` only bounds connection establishment; a DNS lookup that
    // never returns or a peer that accepts the socket and never sends response
    // headers used to hang the request indefinitely (the webview showed only a
    // generic 120 s stall). Bound the whole request-head phase so the failure is
    // named and attributed to the host.
    const HEAD_TIMEOUT: Duration = Duration::from_secs(90);
    let response = tokio::select! {
        r = async {
            match tokio::time::timeout(HEAD_TIMEOUT, req.send()).await {
                Ok(result) => result.map_err(|e| describe_request_error(&e)),
                Err(_) => Err(format!(
                    "No response from {request_host} within {}s — the request did not complete. Check your internet connection, VPN/proxy or firewall settings, then try again.",
                    HEAD_TIMEOUT.as_secs()
                )),
            }
        } => {
            if let Err(msg) = &r {
                let _ = emit(&ApiFetchEvent::Error { message: msg.clone() });
            }
            r?
        }
        _ = send_cancel => {
            return Ok(());
        }
    };

    let status = response.status();
    let headers: Vec<(String, String)> = response
        .headers()
        .iter()
        .map(|(k, v)| (k.as_str().to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let head = ApiFetchEvent::Head {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
    };
    if emit(&head).is_err() {
        return Ok(());
    }

    let idle = Duration::from_secs(
        params
            .idle_timeout_secs
            .unwrap_or(DEFAULT_IDLE_TIMEOUT_SECS)
            .clamp(5, 600),
    );
    let mut response = response;
    loop {
        tokio::select! {
            _ = cancel_rx.changed() => {
                return Ok(());
            }
            chunk_res = tokio::time::timeout(idle, response.chunk()) => {
                let ev = match chunk_res {
                    Err(_) => ApiFetchEvent::Error {
                        message: format!(
                            "Model stream stalled: no data received for {}s (idle timeout).",
                            idle.as_secs()
                        ),
                    },
                    Ok(Ok(Some(bytes))) => {
                        for part in bytes.chunks(MAX_STREAM_CHUNK_BYTES) {
                            let ev = ApiFetchEvent::Data { data: B64.encode(part) };
                            if emit(&ev).is_err() {
                                return Ok(());
                            }
                        }
                        continue;
                    }
                    Ok(Ok(None)) => ApiFetchEvent::End,
                    Ok(Err(e)) => ApiFetchEvent::Error {
                        message: format!("Stream read error: {e}"),
                    },
                };
                let done = is_terminal_event(&ev);
                let _ = emit(&ev);
                if done {
                    break;
                }
            }
        }
    }
    Ok(())
}

fn send_channel_event(channel: &Channel<InvokeResponseBody>, ev: &ApiFetchEvent) -> Result<(), ()> {
    let json = serde_json::to_string(ev).map_err(|_| ())?;
    debug_assert!(json.len() < MAX_INLINE_FRAME_JSON_BYTES);
    channel.send(InvokeResponseBody::Json(json)).map_err(|_| ())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn api_http_fetch(
    request_id: String,
    url: String,
    method: Option<String>,
    headers: Option<Vec<(String, String)>>,
    body_base64: Option<String>,
    connect_timeout_ms: Option<u64>,
    idle_timeout_secs: Option<u64>,
    on_event: Channel<InvokeResponseBody>,
    state: State<'_, ApiHttpState>,
) -> Result<(), String> {
    run_scoped_fetch(
        state.inner(),
        ApiFetchParams {
            request_id,
            url,
            method,
            headers,
            body_base64,
            connect_timeout_ms,
            idle_timeout_secs,
        },
        |ev| send_channel_event(&on_event, ev),
    )
    .await
}

#[tauri::command]
pub async fn cancel_api_http_fetch(
    request_id: String,
    state: State<'_, ApiHttpState>,
) -> Result<(), String> {
    let tx = {
        let map = state
            .inner
            .cancels
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.get(&request_id).cloned()
    };
    if let Some(tx) = tx {
        let _ = tx.send(true);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn url_policy_allows_only_builtin_loopback_and_registered_origins() {
        let state = ApiHttpState::default();
        assert!(validate_request_url(&state, "https://api.openai.com/v1/chat/completions").is_ok());
        assert!(validate_request_url(&state, "https://api.anthropic.com/v1/messages").is_ok());
        assert!(
            validate_request_url(&state, "https://api.github.com/repos/x/y/releases/latest")
                .is_ok()
        );
        assert!(validate_request_url(&state, "http://localhost:11434/v1/models").is_ok());
        assert!(validate_request_url(&state, "http://127.0.0.1:8080/v1/models").is_ok());
        assert!(validate_request_url(&state, "http://[::1]:11434/v1/models").is_ok());

        // Wildcard https://* and LAN plain HTTP are NOT implicitly allowed.
        for bad in [
            "https://evil.example.com/exfil",
            "http://evil.example.com/v1",
            "http://192.168.1.1:8080/admin",
            "http://10.0.0.5/v1",
            "http://172.16.0.2:11434/v1",
            "http://169.254.169.254/latest/meta-data/iam",
            "http://100.64.0.1/v1",
            "http://100.127.255.254/v1",
            "https://[::ffff:169.254.169.254]/latest/meta-data/iam",
            "https://[::ffff:100.64.0.1]/v1",
            "https://[fe80::1]/",
            "ftp://api.openai.com/x",
            "file:///etc/passwd",
            "https://user:pass@api.openai.com/v1",
        ] {
            assert!(
                validate_request_url(&state, bad).is_err(),
                "expected denied: {bad}"
            );
        }

        // Explicit user-configured base URLs (HTTPS anywhere, HTTP on explicit host) work.
        let origins = normalize_origin_list(vec![
            "https://openrouter.ai/api/v1".to_string(),
            "http://192.168.1.50:11434/v1".to_string(),
            "https://llm.corp.internal/v1/".to_string(),
        ])
        .unwrap();
        *state.inner.allowed_origins.lock().unwrap() = origins;
        assert!(
            validate_request_url(&state, "https://openrouter.ai/api/v1/chat/completions").is_ok()
        );
        assert!(
            validate_request_url(&state, "http://192.168.1.50:11434/v1/chat/completions").is_ok()
        );
        assert!(validate_request_url(&state, "https://llm.corp.internal/v1/models").is_ok());
        // Different origin on same host (port or scheme mismatch) is not permitted.
        assert!(validate_request_url(&state, "https://192.168.1.50:11434/v1").is_err());
        assert!(validate_request_url(&state, "http://openrouter.ai/api/v1").is_err());

        // Link-local metadata origins can never be registered.
        assert!(normalize_origin_list(vec!["http://169.254.169.254".into()]).is_err());
        assert!(normalize_origin_list(vec!["ws://example.com".into()]).is_err());
    }

    const RESPONSE_302: &[u8] = b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

    #[tokio::test]
    async fn scoped_fetch_streams_sse_and_blocks_unregistered_and_redirected_targets() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let redirect_connections = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let redirect_connections_server = redirect_connections.clone();
        let port = listener.local_addr().unwrap().port();
        let server_done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let server_done_flag = server_done.clone();
        let server = std::thread::spawn(move || {
            // Connection 1: SSE stream.
            let (mut s1, _) = listener.accept().unwrap();
            let mut buf = [0u8; 2048];
            let n = s1.read(&mut buf).unwrap();
            let req1 = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req1.starts_with("POST /v1/stream HTTP/1.1"), "{req1}");
            assert!(req1.contains("authorization: Bearer test-key"), "{req1}");
            assert!(
                !req1.contains("origin:"),
                "must not forward browser Origin: {req1}"
            );
            let body = b"data: first\n\ndata: second\n\n";
            write!(
                s1,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .unwrap();
            for part in body.chunks(5) {
                s1.write_all(part).unwrap();
                s1.flush().unwrap();
                std::thread::sleep(Duration::from_millis(5));
            }
            drop(s1);

            // Connection 2+: redirect attempts (must NOT be followed).
            //
            // This loop is deliberately forgiving: it keeps serving 302s until a
            // generous deadline instead of answering exactly one connection and
            // bailing out on the first unexpected error. A single-shot server made
            // the test fail whenever the client's second connection raced the
            // server's shutdown — the flake seen on Windows CI, where the client
            // then waited out its idle timeout and `unwrap()` panicked.
            listener.set_nonblocking(true).unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(20);
            while !server_done_flag.load(std::sync::atomic::Ordering::Relaxed)
                && std::time::Instant::now() < deadline
            {
                match listener.accept() {
                    Ok((mut s2, _)) => {
                        // On Windows an accepted socket inherits the listener's
                        // non-blocking flag, so a read/write would return
                        // WouldBlock and the client would see an empty response.
                        let _ = s2.set_nonblocking(false);
                        let _ = s2.set_read_timeout(Some(Duration::from_secs(2)));
                        let _ = s2.read(&mut buf);
                        // Answering is the point of this server: a failure here
                        // must surface, not be swallowed into a silent retry.
                        s2.write_all(RESPONSE_302)
                            .expect("server must answer the redirect");
                        s2.flush().expect("server must flush the redirect");
                        redirect_connections_server
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    // Transient accept errors (e.g. a connection reset between
                    // accept and read) must not end the loop; the client retries.
                    Err(_) => std::thread::sleep(Duration::from_millis(20)),
                }
            }
        });

        let state = ApiHttpState::default();
        let mut events: Vec<ApiFetchEvent> = Vec::new();
        run_scoped_fetch(
            &state,
            ApiFetchParams {
                request_id: "req-stream-1".into(),
                url: format!("http://127.0.0.1:{port}/v1/stream"),
                method: Some("POST".into()),
                headers: Some(vec![
                    ("Authorization".into(), "Bearer test-key".into()),
                    ("Content-Type".into(), "application/json".into()),
                ]),
                body_base64: Some(B64.encode(b"{}")),
                connect_timeout_ms: Some(5_000),
                idle_timeout_secs: Some(10),
            },
            |ev| {
                events.push(ev.clone());
                Ok(())
            },
        )
        .await
        .unwrap();

        assert!(matches!(
            events.first(),
            Some(ApiFetchEvent::Head { status: 200, .. })
        ));
        assert!(matches!(events.last(), Some(ApiFetchEvent::End)));
        let mut assembled = Vec::new();
        for ev in &events {
            if let ApiFetchEvent::Data { data } = ev {
                assembled.extend_from_slice(&B64.decode(data).unwrap());
            }
        }
        assert_eq!(assembled, b"data: first\n\ndata: second\n\n");

        // Unregistered host fails before emitting any network request.
        let mut blocked: Vec<ApiFetchEvent> = Vec::new();
        let err = run_scoped_fetch(
            &state,
            ApiFetchParams {
                request_id: "req-evil".into(),
                url: "https://evil.example.com/v1".into(),
                method: None,
                headers: None,
                body_base64: None,
                connect_timeout_ms: None,
                idle_timeout_secs: None,
            },
            |ev| {
                blocked.push(ev.clone());
                Ok(())
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("not allowed"), "{err}");
        assert!(blocked.is_empty());

        // Redirects are returned as 302, never followed to link-local metadata.
        // The server answers every connection it accepts, so a lost connection is
        // retried instead of failing the test on a transport hiccup.
        let mut redir_events: Vec<ApiFetchEvent> = Vec::new();
        for attempt in 1..=3 {
            redir_events.clear();
            let outcome = run_scoped_fetch(
                &state,
                ApiFetchParams {
                    request_id: format!("req-redir-{attempt}"),
                    url: format!("http://127.0.0.1:{port}/redirect"),
                    method: Some("GET".into()),
                    headers: None,
                    body_base64: None,
                    connect_timeout_ms: Some(5_000),
                    idle_timeout_secs: Some(5),
                },
                |ev| {
                    redir_events.push(ev.clone());
                    Ok(())
                },
            )
            .await;
            match outcome {
                Ok(()) => break,
                Err(err) => {
                    if attempt == 3 {
                        panic!("redirect fetch failed after 3 attempts: {err}");
                    }
                }
            }
        }
        assert!(matches!(
            redir_events.first(),
            Some(ApiFetchEvent::Head { status: 302, .. })
        ));

        // The retry is a safety net, not the expected path: one attempt must
        // normally be enough, and no attempt may be followed to the metadata URL.
        let served = redirect_connections.load(std::sync::atomic::Ordering::Relaxed);
        assert!(
            (1..=3).contains(&served),
            "expected 1-3 redirect connections, got {served}"
        );

        server_done.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = server.join();
    }
}
