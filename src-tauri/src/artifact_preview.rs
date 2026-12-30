use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::http::{header, Response, StatusCode};
use tauri::State;

/// Artifacts can be large (dashboards, self-contained demos), but bound memory
/// usage so a runaway model response cannot exhaust the desktop process.
const MAX_ARTIFACT_BYTES: usize = 8_000_000;

/// Dedicated CSP for the `artifact:` custom protocol. The main window CSP
/// (`script-src 'self'`, plus Tauri's injected hashes) cannot be relaxed for a
/// `srcDoc` iframe, so previews are served from their own origin with inline
/// scripts explicitly allowed. Everything else is locked down: ZERO network
/// access (including images, media, fonts, and workers — prevents `<img>`
/// exfiltration beacons carrying workspace secrets), no embedding, no plugins,
/// no forms, opaque sandboxed origin.
pub(crate) const ARTIFACT_CSP: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/// Injects an equivalent `<meta http-equiv="Content-Security-Policy">` into HTML
/// for non-Tauri browser preview (`srcDoc` iframes do not receive the custom
/// protocol response header). Multiple CSP policies are intersected per W3C
/// CSP3 §8.1, so weaker meta tags must not suppress injection. Idempotent when
/// the exact meta tag is already at the insertion slot.
pub(crate) fn inject_csp_meta(html: &str, csp: &str) -> String {
    let meta = format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{csp}\">");
    let lower = html.to_ascii_lowercase();
    let insert_at = if let Some(head_pos) = lower.find("<head>") {
        head_pos + "<head>".len()
    } else if let Some(html_pos) = lower.find("<html") {
        html[html_pos..]
            .find('>')
            .map(|close| html_pos + close + 1)
            .unwrap_or(0)
    } else {
        0
    };
    if lower[insert_at..].starts_with(&meta.to_ascii_lowercase()) {
        return html.to_string();
    }
    format!("{}{}{}", &html[..insert_at], meta, &html[insert_at..])
}

#[derive(Default)]
struct ArtifactState {
    seq: u64,
    entries: HashMap<String, String>,
}

/// In-memory store for the single active HTML/SVG artifact preview.
#[derive(Clone, Default)]
pub struct ArtifactStore {
    inner: Arc<Mutex<ArtifactState>>,
}

impl ArtifactStore {
    fn publish(&self, html: String) -> String {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.seq = state.seq.wrapping_add(1);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let token = format!("{:x}-{:x}", nanos, state.seq);
        // Only the currently displayed artifact is ever needed; dropping older
        // entries prevents unbounded growth as the user browses artifacts.
        state.entries.clear();
        state.entries.insert(token.clone(), html);
        token
    }

    fn get(&self, token: &str) -> Option<String> {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.entries.get(token).cloned()
    }
}

#[tauri::command]
pub fn publish_artifact_preview(
    store: State<'_, ArtifactStore>,
    html: String,
) -> Result<String, String> {
    if html.len() > MAX_ARTIFACT_BYTES {
        return Err(format!(
            "Artifact preview is too large ({} bytes; limit {} bytes).",
            html.len(),
            MAX_ARTIFACT_BYTES
        ));
    }
    Ok(store.publish(html))
}

fn text_response(status: StatusCode, body: &'static str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, ARTIFACT_CSP)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .body(body.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn handle_artifact_protocol(
    store: &ArtifactStore,
    request: &tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let token = request
        .uri()
        .path()
        .trim_start_matches('/')
        .split('?')
        .next()
        .unwrap_or("");

    let Some(html) = store.get(token) else {
        return text_response(
            StatusCode::NOT_FOUND,
            "Artifact preview is no longer available. Re-open the preview.",
        );
    };

    let body_html = inject_csp_meta(&html, ARTIFACT_CSP);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, ARTIFACT_CSP)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .body(body_html.into_bytes())
        .unwrap_or_else(|_| {
            text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to render artifact.",
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request_for(path: &str) -> tauri::http::Request<Vec<u8>> {
        tauri::http::Request::builder()
            .uri(path)
            .body(Vec::new())
            .unwrap()
    }

    #[test]
    fn serves_published_artifact_with_dedicated_csp() {
        let store = ArtifactStore::default();
        let first = store.publish("<html><body><script>1</script></body></html>".into());
        let response = handle_artifact_protocol(&store, &request_for(&format!("/{first}")));
        assert_eq!(response.status(), StatusCode::OK);
        let csp = response
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(csp.contains("script-src 'unsafe-inline'"));
        assert!(csp.contains("connect-src 'none'"));
        assert!(!csp.contains("https:"));
        assert!(csp.contains("img-src data: blob:"));
        assert!(csp.contains("media-src data: blob:"));
        let body = String::from_utf8(response.into_body()).unwrap();
        assert!(body.contains("<meta http-equiv=\"Content-Security-Policy\""));
        assert!(body.contains("<script>1</script>"));
    }

    #[test]
    fn only_latest_artifact_is_served_and_unknown_tokens_404() {
        let store = ArtifactStore::default();
        let first = store.publish("first".into());
        let second = store.publish("second".into());
        assert!(first != second);
        assert_eq!(
            handle_artifact_protocol(&store, &request_for(&format!("/{first}"))).status(),
            StatusCode::NOT_FOUND
        );
        let ok = handle_artifact_protocol(&store, &request_for(&format!("/{second}?v=1")));
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(
            String::from_utf8(ok.into_body()).unwrap(),
            format!(
                "<meta http-equiv=\"Content-Security-Policy\" content=\"{ARTIFACT_CSP}\">second"
            )
        );
        assert_eq!(
            handle_artifact_protocol(&store, &request_for("/missing")).status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn injects_strict_csp_even_when_permissive_meta_exists() {
        let permissive = "<html><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src * 'unsafe-inline'\"></head><body>ok</body></html>";
        let once = inject_csp_meta(permissive, ARTIFACT_CSP);
        let expected_meta =
            format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{ARTIFACT_CSP}\">");
        assert!(once.contains(&expected_meta));
        assert!(once.starts_with(&format!("<html><head>{expected_meta}")));
        assert_eq!(inject_csp_meta(&once, ARTIFACT_CSP), once);
        let commented = format!("<html><head><!-- {expected_meta} --></head></html>");
        assert!(inject_csp_meta(&commented, ARTIFACT_CSP)
            .starts_with(&format!("<html><head>{expected_meta}<!-- ")));
    }
}
