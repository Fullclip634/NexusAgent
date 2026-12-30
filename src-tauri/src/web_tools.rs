//! Built-in web tools for direct API providers: a keyless DuckDuckGo search
//! and a page fetcher that runs in the Rust process (not the webview), so CORS
//! and the API provider origin allowlist in `http_fetch` are not involved.

use serde::Serialize;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use url::Url;

const DEFAULT_FETCH_CHARS: usize = 8_000;
const MAX_FETCH_CHARS: usize = 40_000;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DDG_HTML_ENDPOINT: &str = "https://html.duckduckgo.com/html/";
const DDG_LITE_ENDPOINT: &str = "https://lite.duckduckgo.com/lite/";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchResult {
    pub status: u16,
    pub final_url: String,
    pub content_type: Option<String>,
    pub title: Option<String>,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchHit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn find_ci(haystack: &str, needle_lower: &str) -> Option<usize> {
    let hay = haystack.as_bytes();
    let nee = needle_lower.as_bytes();
    if nee.is_empty() || hay.len() < nee.len() {
        return None;
    }
    let first = nee[0];
    let mut i = 0;
    while i + nee.len() <= hay.len() {
        if hay[i].to_ascii_lowercase() == first
            && hay[i..i + nee.len()]
                .iter()
                .zip(nee)
                .all(|(a, b)| a.to_ascii_lowercase() == *b)
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn remove_tag_blocks(html: &str, tag: &str) -> String {
    let open = format!("<{tag}");
    let close = format!("</{tag}");
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    loop {
        let Some(start) = find_ci(rest, &open) else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..start]);
        let after_open = &rest[start..];
        let Some(close_rel) = find_ci(after_open, &close) else {
            return out;
        };
        let close_end = after_open[close_rel..]
            .find('>')
            .map(|i| close_rel + i + 1)
            .unwrap_or(after_open.len());
        rest = &after_open[close_end..];
    }
}

/// Strips HTML tags/comments/scripts and decodes common entities into readable
/// plain text, keeping paragraph breaks.
pub fn html_to_text(html: &str) -> String {
    let mut cleaned = html.to_string();
    // Comments.
    while let Some(start) = cleaned.find("<!--") {
        let Some(end_rel) = cleaned[start + 4..].find("-->") else {
            break;
        };
        let end = start + 4 + end_rel + 3;
        cleaned.replace_range(start..end, " ");
    }
    for tag in ["script", "style", "noscript", "svg", "template", "head"] {
        cleaned = remove_tag_blocks(&cleaned, tag);
    }

    let mut out = String::with_capacity(cleaned.len());
    let bytes = cleaned.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if let Some(rel) = cleaned[i..].find('>') {
                let end = i + rel;
                let inner = &cleaned[i + 1..end];
                let trimmed = inner.trim();
                let closing = trimmed.starts_with('/');
                let body = trimmed.trim_start_matches('/').trim_start();
                let name: String = body
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric())
                    .collect::<String>()
                    .to_ascii_lowercase();
                match name.as_str() {
                    "script" | "style" => {}
                    "li" if !closing => {
                        out.push('\n');
                        out.push_str("- ");
                    }
                    "td" | "th" => out.push(' '),
                    "br" | "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
                    | "hr" | "section" | "article" | "header" | "footer" | "blockquote" | "pre"
                    | "ul" | "ol" | "table" => out.push('\n'),
                    _ => {}
                }
                i = end + 1;
                continue;
            }
        }
        // Copy one whole UTF-8 character.
        let ch = cleaned[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }

    let decoded = decode_entities(&out);
    let mut lines: Vec<String> = Vec::new();
    for line in decoded.lines() {
        let normalized = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if normalized.is_empty() {
            if !lines.last().map(|l| l.is_empty()).unwrap_or(true) {
                lines.push(String::new());
            }
        } else {
            lines.push(normalized);
        }
    }
    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines.join("\n").trim().to_string()
}

pub fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(semi_rel) = after[..after.len().min(12)].find(';') else {
            out.push('&');
            rest = &rest[pos + 1..];
            continue;
        };
        let entity = &after[1..semi_rel];
        let replacement: Option<String> = match entity.to_ascii_lowercase().as_str() {
            "amp" => Some("&".into()),
            "lt" => Some("<".into()),
            "gt" => Some(">".into()),
            "quot" => Some("\"".into()),
            "apos" | "#39" => Some("'".into()),
            "nbsp" => Some(" ".into()),
            "mdash" => Some("—".into()),
            "ndash" => Some("–".into()),
            "hellip" => Some("…".into()),
            "rsquo" => Some("’".into()),
            "lsquo" => Some("‘".into()),
            "ldquo" => Some("“".into()),
            "rdquo" => Some("”".into()),
            "middot" => Some("·".into()),
            "copy" => Some("©".into()),
            "reg" => Some("®".into()),
            other if other.starts_with("#x") => u32::from_str_radix(&other[2..], 16)
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string()),
            other if other.starts_with('#') => other[1..]
                .parse::<u32>()
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string()),
            _ => None,
        };
        match replacement {
            Some(text) => {
                out.push_str(&text);
                rest = &after[semi_rel + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[pos + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

pub fn extract_title(html: &str) -> Option<String> {
    let lower_start = find_ci(html, "<title")?;
    let open_end = html[lower_start..].find('>')? + lower_start;
    let close_rel = find_ci(&html[open_end + 1..], "</title>")?;
    let raw = &html[open_end + 1..open_end + 1 + close_rel];
    let title = decode_entities(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if title.is_empty() {
        None
    } else {
        Some(title.chars().take(200).collect())
    }
}

fn find_attr(attrs: &str, name: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let mut from = 0usize;
    while let Some(pos) = lower[from..].find(name) {
        let start = from + pos;
        let boundary_ok = start == 0
            || attrs.as_bytes()[start - 1].is_ascii_whitespace()
            || attrs.as_bytes()[start - 1] == b'<';
        if boundary_ok {
            let after = attrs[start + name.len()..].trim_start();
            if let Some(rest) = after.strip_prefix('=') {
                let rest = rest.trim_start();
                let quote = rest.chars().next();
                if let Some(q @ ('"' | '\'')) = quote {
                    let value = &rest[1..];
                    if let Some(end) = value.find(q) {
                        return Some(value[..end].to_string());
                    }
                }
            }
        }
        from = start + name.len();
    }
    None
}

fn decode_ddg_url(href: &str) -> String {
    let raw = decode_entities(href.trim());
    let absolute = if raw.starts_with("//") {
        format!("https:{raw}")
    } else {
        raw.clone()
    };
    if let Ok(url) = Url::parse(&absolute) {
        let is_ddg = url
            .host_str()
            .map(|h| h.eq_ignore_ascii_case("duckduckgo.com") || h.ends_with(".duckduckgo.com"))
            .unwrap_or(false);
        if is_ddg {
            for (key, value) in url.query_pairs() {
                if key == "uddg" {
                    return value.to_string();
                }
            }
        }
        return absolute;
    }
    raw
}

/// Parses DuckDuckGo result pages. Supports both the HTML endpoint
/// (`class="result__a"` + `result__snippet`) and the lite endpoint
/// (`class="result-link"` + `result-snippet`).
pub fn parse_search_results(html: &str, limit: usize) -> Vec<WebSearchHit> {
    let mut hits: Vec<WebSearchHit> = Vec::new();
    if limit == 0 {
        return hits;
    }
    let mut pos = 0usize;
    while hits.len() < limit {
        let Some(rel) = find_ci(&html[pos..], "<a ") else {
            break;
        };
        let start = pos + rel;
        let Some(tag_end_rel) = html[start..].find('>') else {
            break;
        };
        let tag_end = start + tag_end_rel;
        let attrs = &html[start + 2..tag_end];
        let class = find_attr(attrs, "class")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let is_result_link = class.contains("result__a") || class.contains("result-link");
        let Some(close_rel) = find_ci(&html[tag_end + 1..], "</a>") else {
            break;
        };
        let inner = &html[tag_end + 1..tag_end + 1 + close_rel];
        let after = tag_end + 1 + close_rel + 4;
        if !is_result_link {
            pos = start + 2;
            continue;
        }
        let href = find_attr(attrs, "href")
            .map(|h| decode_ddg_url(&h))
            .unwrap_or_default();
        let title = html_to_text(inner).replace('\n', " ");
        if href.is_empty() || title.is_empty() {
            pos = after;
            continue;
        }
        // Snippet lives in the next result-snippet cell/anchor after the link.
        let window_end = (after + 4000).min(html.len());
        let window = &html[after..window_end];
        let class_pos =
            find_ci(window, "result-snippet").or_else(|| find_ci(window, "result__snippet"));
        let mut snippet = String::new();
        let mut next_pos = after;
        if let Some(class_rel) = class_pos {
            let abs = after + class_rel;
            let cell_start = html[abs..].find('>').map(|i| abs + i + 1).unwrap_or(abs);
            let cell_rel_end = find_ci(&html[cell_start..], "</td>")
                .or_else(|| find_ci(&html[cell_start..], "</a>"))
                .unwrap_or(0);
            let cell = &html[cell_start..cell_start + cell_rel_end];
            snippet = html_to_text(cell).replace('\n', " ");
            next_pos = cell_start + cell_rel_end;
        }
        hits.push(WebSearchHit {
            title: title.chars().take(200).collect(),
            url: href,
            snippet: snippet.chars().take(400).collect(),
        });
        pos = next_pos.max(after);
    }
    hits
}

/// True for loopback, private, carrier-grade NAT, link-local, unspecified and
/// multicast addresses (including IPv4-mapped IPv6). `web_fetch_url` refuses
/// hosts that resolve to any of these so a page cannot probe the local machine,
/// the LAN or cloud metadata endpoints.
fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            let reserved_doc_or_benchmark = (o[0] == 192 && o[1] == 0 && o[2] == 2)
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
                || (o[0] == 198 && o[1] == 51 && o[2] == 100)
                || (o[0] == 203 && o[1] == 0 && o[2] == 113);
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                // 0.0.0.0/8 ("this network") and carrier-grade NAT 100.64.0.0/10.
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1]))
                || reserved_doc_or_benchmark
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(mapped));
            }
            let segments = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (segments[0] & 0xfe00) == 0xfc00
                || (segments[0] & 0xffc0) == 0xfe80
        }
    }
}

fn host_literal_blocked(host: &str) -> bool {
    let lower = host
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.parse::<IpAddr>().map(is_blocked_ip).unwrap_or(false)
}

/// Rejects local/private targets before every request and redirect hop.
async fn resolve_public_target(url: &Url) -> Result<(String, Vec<SocketAddr>), String> {
    let Some(host) = url.host_str() else {
        return Err("The URL has no host.".to_string());
    };
    if host_literal_blocked(host) {
        return Err(
            "Refusing to fetch a local, private-network or metadata address. Use a public http(s) URL."
                .to_string(),
        );
    }
    let port = url
        .port_or_known_default()
        .unwrap_or(if url.scheme() == "https" { 443 } else { 80 });
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("Could not resolve host {host}: {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("Could not resolve host {host}."));
    }
    if addrs.iter().any(|addr| is_blocked_ip(addr.ip())) {
        return Err(
            "Refusing to fetch a host that resolves to a local or private address.".to_string(),
        );
    }
    Ok((host.to_string(), addrs))
}

#[cfg(test)]
async fn ensure_public_target(url: &Url) -> Result<(), String> {
    resolve_public_target(url).await.map(|_| ())
}

fn build_client() -> Result<reqwest::Client, String> {
    // Redirects are followed manually in `web_fetch_url` so each hop is checked
    // by `ensure_public_target` before it is requested.
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))
}

/// Builds a client whose DNS answer is pinned to the already-validated addresses
/// for this hop, preventing DNS rebinding between validation and the request.
fn build_pinned_client(host: &str, addrs: &[SocketAddr]) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT);
    if host.parse::<IpAddr>().is_err() {
        builder = builder.resolve_to_addrs(host, addrs);
    }
    builder
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))
}

async fn read_limited(mut response: reqwest::Response) -> Result<(Vec<u8>, bool), String> {
    let mut buf: Vec<u8> = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Failed to read response body: {e}"))?
    {
        if buf.len() + chunk.len() > MAX_BYTES {
            let take = MAX_BYTES.saturating_sub(buf.len());
            buf.extend_from_slice(&chunk[..take]);
            truncated = true;
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Ok((buf, truncated))
}

/// Fetches a public web page and returns readable text (HTML is stripped).
/// Only http(s) URLs are accepted; redirects are capped and re-checked.
#[tauri::command]
pub async fn web_fetch_url(
    url: String,
    max_chars: Option<usize>,
) -> Result<WebFetchResult, String> {
    let target = url.trim();
    if target.is_empty() {
        return Err("A URL is required.".to_string());
    }
    let parsed = Url::parse(target).map_err(|e| format!("Invalid URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// URLs can be fetched.".to_string());
    }
    let mut current = parsed;
    let mut hops = 0usize;
    let response = loop {
        let (host, addrs) = resolve_public_target(&current).await?;
        let client = build_pinned_client(&host, &addrs)?;
        let response = client
            .get(current.clone())
            .header(
                "Accept",
                "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5",
            )
            .send()
            .await
            .map_err(|e| format!("Could not fetch {current}: {e}"))?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hops >= MAX_REDIRECTS {
                return Err("Too many redirects.".to_string());
            }
            let Some(location) = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
            else {
                return Err("The page returned a redirect without a Location header.".to_string());
            };
            let next = current
                .join(location)
                .map_err(|e| format!("Invalid redirect URL: {e}"))?;
            if !matches!(next.scheme(), "http" | "https") {
                return Err("The page redirected to an unsupported URL scheme.".to_string());
            }
            current = next;
            hops += 1;
            continue;
        }
        break response;
    };
    let final_url = current;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .map(String::from);
    let (bytes, body_truncated) = read_limited(response).await?;
    let body = String::from_utf8_lossy(&bytes).to_string();
    let looks_html = content_type
        .as_deref()
        .map(|ct| ct.to_ascii_lowercase().contains("html"))
        .unwrap_or_else(|| body.trim_start().starts_with('<'));
    let title = if looks_html {
        extract_title(&body)
    } else {
        None
    };
    let text_all = if looks_html {
        html_to_text(&body)
    } else {
        body.trim().to_string()
    };
    let limit = max_chars
        .unwrap_or(DEFAULT_FETCH_CHARS)
        .clamp(500, MAX_FETCH_CHARS);
    let char_count = text_all.chars().count();
    let truncated = body_truncated || char_count > limit;
    let text = if char_count > limit {
        let mut cut: String = text_all.chars().take(limit).collect();
        cut.push_str("\n\n[... truncated ...]");
        cut
    } else {
        text_all
    };
    Ok(WebFetchResult {
        status,
        final_url: final_url.to_string(),
        content_type,
        title,
        text,
        truncated,
    })
}

/// Keyless web search backed by DuckDuckGo. Tries the HTML endpoint first and
/// falls back to the lite endpoint when the HTML one returns no results.
#[tauri::command]
pub async fn web_search_query(
    query: String,
    limit: Option<u32>,
) -> Result<Vec<WebSearchHit>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("A search query is required.".to_string());
    }
    let limit = limit.unwrap_or(5).clamp(1, 10) as usize;
    let client = build_client()?;

    for (endpoint, is_fallback) in [(DDG_HTML_ENDPOINT, false), (DDG_LITE_ENDPOINT, true)] {
        let response = match client
            .get(endpoint)
            .query(&[("q", q)])
            .header("Accept", "text/html,application/xhtml+xml")
            .send()
            .await
        {
            Ok(response) => response,
            Err(err) if !is_fallback => {
                return Err(format!("Web search request failed: {err}"));
            }
            Err(_) => continue,
        };
        if !response.status().is_success() {
            if is_fallback {
                continue;
            }
            return Err(format!(
                "Search backend returned HTTP {}.",
                response.status().as_u16()
            ));
        }
        let (bytes, _) = read_limited(response).await?;
        let html = String::from_utf8_lossy(&bytes);
        let hits = parse_search_results(&html, limit);
        if !hits.is_empty() || is_fallback {
            return Ok(hits);
        }
    }
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_to_text_strips_scripts_styles_and_decodes_entities() {
        let html = r#"<html><head><title>Hello &amp; Welcome</title><style>body{color:red}</style><script>alert("x < y")</script></head>
        <body><!-- comment --><h1>Title</h1><p>One <b>bold</b> word &amp; more.</p><ul><li>First</li><li>Second &lt;item&gt;</li></ul><p>End&nbsp;here &#39;quoted&#39; &#x2713;</p></body></html>"#;
        let text = html_to_text(html);
        assert!(!text.contains("alert"));
        assert!(!text.contains("color:red"));
        assert!(!text.contains("<b>"));
        assert!(!text.contains("<p>"));
        assert!(text.lines().any(|line| line == "Title"));
        assert!(text.contains("One bold word & more."));
        assert!(text.contains("- First"));
        assert!(text.contains("- Second <item>"));
        assert!(text.contains("End here 'quoted' ✓"));
        assert_eq!(extract_title(html).as_deref(), Some("Hello & Welcome"));
    }

    #[test]
    fn ddg_lite_results_are_parsed_and_redirect_urls_decoded() {
        let html = r#"
        <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Frust-lang.org%2F&amp;rut=abc" class='result-link'>Rust Programming Language</a>
        <td class='result-snippet'>A <b>language</b> empowering everyone.</td>
        <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.rs%2F&amp;rut=def" class='result-link'>Docs.rs</a>
        <td class='result-snippet'>API docs for Rust crates.</td>
        "#;
        let hits = parse_search_results(html, 5);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].title, "Rust Programming Language");
        assert_eq!(hits[0].url, "https://rust-lang.org/");
        assert_eq!(hits[0].snippet, "A language empowering everyone.");
        assert_eq!(hits[1].url, "https://docs.rs/");
    }

    #[test]
    fn blocks_loopback_private_link_local_and_mapped_ips() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.0.5",
            "169.254.169.254",
            "0.0.0.0",
            "0.1.2.3",
            "100.64.0.1",
            "192.0.2.10",
            "198.18.0.1",
            "198.19.255.1",
            "198.51.100.7",
            "203.0.113.9",
            "255.255.255.255",
            "::1",
            "fe80::1",
            "fc00::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(is_blocked_ip(ip.parse().unwrap()), "{ip} should be blocked");
        }
        for ip in [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ] {
            assert!(
                !is_blocked_ip(ip.parse().unwrap()),
                "{ip} should be allowed"
            );
        }
        assert!(host_literal_blocked("localhost"));
        assert!(host_literal_blocked("foo.localhost"));
        assert!(host_literal_blocked("127.0.0.1"));
        assert!(!host_literal_blocked("example.com"));
    }

    #[tokio::test]
    async fn web_fetch_refuses_local_and_private_targets() {
        for url in [
            "http://127.0.0.1/",
            "http://localhost:8080/",
            "http://[::1]/",
            "http://169.254.169.254/latest/meta-data/",
            "http://192.168.1.1/",
            "http://10.0.0.5/",
        ] {
            let parsed = Url::parse(url).unwrap();
            assert!(ensure_public_target(&parsed).await.is_err(), "{url}");
        }
    }

    #[test]
    fn ddg_html_results_are_parsed_and_limited() {
        let html = r#"
        <div class="result"><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.com/a">Example <b>A</b></a></h2>
        <a class="result__snippet" href="https://example.com/a">Snippet for A</a></div>
        <div class="result"><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.com/b">Example B</a></h2>
        <a class="result__snippet" href="https://example.com/b">Snippet for B</a></div>
        "#;
        let hits = parse_search_results(html, 1);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Example A");
        assert_eq!(hits[0].url, "https://example.com/a");
        assert_eq!(hits[0].snippet, "Snippet for A");
    }
}
