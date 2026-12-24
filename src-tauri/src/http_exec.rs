//! HTTP execution. Blocking reqwest — fine for Phase 0 single-flight sends.

use std::collections::HashMap;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use inpost_core::envsubst;
use inpost_core::httputil;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequestInput {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default = "default_body_type")]
    pub body_type: String,
    #[serde(default)]
    pub body_pairs: Vec<(String, String)>,
    /// Multipart file parts: `(field, filesystem path)`; read at send time.
    #[serde(default)]
    pub body_files: Vec<(String, String)>,
    #[serde(default = "default_auth_none")]
    pub auth_type: String,
    #[serde(default = "default_auth_json")]
    pub auth_json: String,
    #[serde(default)]
    pub path_vars: Vec<(String, String)>,
    pub active_vars: HashMap<String, String>,
    pub global_vars: HashMap<String, String>,
}

fn default_body_type() -> String {
    "json".into()
}
fn default_auth_none() -> String {
    "none".into()
}
fn default_auth_json() -> String {
    "{}".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequestResult {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub body_pretty: Option<String>,
    /// Bytes on the wire (body may be base64, see `is_base64_body`).
    #[serde(default)]
    pub size_bytes: u64,
    pub elapsed_ms: u64,
    pub resolved_url: String,
    #[serde(default)]
    pub sent_headers: Vec<(String, String)>,
}

impl SendRequestResult {
    pub fn run_tests(
        &self,
        tests_json: &str,
        active: &HashMap<String, String>,
        global: &HashMap<String, String>,
    ) -> Vec<inpost_core::check::TestResult> {
        let res = inpost_core::check::Response {
            status: self.status,
            elapsed_ms: self.elapsed_ms,
            headers: &self.headers,
            body: &self.body,
        };
        inpost_core::check::run_tests(tests_json, &res, active, global)
    }
}

/// The request exactly as it goes on the wire (env, auth, body and default headers applied).
struct Prepared {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    pairs: Vec<(String, String)>,
    files: Vec<(String, String)>,
}

/// `read_files = false` skips encoding multipart (cURL export emits `-F` instead of reading disk).
fn prepare(input: &SendRequestInput, read_files: bool) -> Result<Prepared, String> {
    let method = input.method.to_uppercase();

    let mut headers = input.headers.clone();
    let path_vars: Vec<(String, String)> = input
        .path_vars
        .iter()
        .map(|(k, v)| {
            (
                k.clone(),
                envsubst::substitute(v, &input.active_vars, &input.global_vars),
            )
        })
        .collect();
    let url_with_path = httputil::apply_path_vars(&input.url, &path_vars);
    let auth_json = envsubst::substitute(&input.auth_json, &input.active_vars, &input.global_vars);
    let url_with_auth =
        httputil::apply_auth(&input.auth_type, &auth_json, &url_with_path, &mut headers);

    // Substitute env in auth-derived headers too.
    for (k, v) in headers.iter_mut() {
        *k = envsubst::substitute(k, &input.active_vars, &input.global_vars);
        *v = envsubst::substitute(v, &input.active_vars, &input.global_vars);
    }

    let pairs: Vec<(String, String)> = input
        .body_pairs
        .iter()
        .map(|(k, v)| {
            (
                envsubst::substitute(k, &input.active_vars, &input.global_vars),
                envsubst::substitute(v, &input.active_vars, &input.global_vars),
            )
        })
        .collect();
    let files: Vec<(String, String)> = input
        .body_files
        .iter()
        .map(|(k, p)| {
            (
                envsubst::substitute(k, &input.active_vars, &input.global_vars),
                envsubst::substitute(p, &input.active_vars, &input.global_vars),
            )
        })
        .collect();
    let raw_body = input.body.as_deref().unwrap_or("");
    let body_sub = envsubst::substitute(raw_body, &input.active_vars, &input.global_vars);
    // HEAD can't carry a body; GET can (Postman/Insomnia send it too).
    let (wire_body, ct_override) = if method == "HEAD"
        || (!read_files && input.body_type == "multipart")
    {
        (None, None)
    } else {
        httputil::resolve_body(&input.body_type, &body_sub, &pairs, &files)?
    };
    let has = |h: &[(String, String)], name: &str| h.iter().any(|(k, _)| k.eq_ignore_ascii_case(name));
    let default_ct = match input.body_type.as_str() {
        "json" => Some("application/json"),
        "text" => Some("text/plain"),
        _ => None,
    };
    if let Some(ref ct) = ct_override {
        httputil::set_content_type(&mut headers, Some(ct));
    } else if let (Some(ct), true) = (default_ct, wire_body.is_some()) {
        if !has(&headers, "content-type") {
            headers.push(("Content-Type".into(), ct.into()));
        }
    }
    // reqwest adds the same default; setting it here keeps `sent_headers` honest.
    if !has(&headers, "accept") {
        headers.push(("Accept".into(), "*/*".into()));
    }
    // Some APIs (GitHub) reject requests without one.
    if !has(&headers, "user-agent") {
        headers.push(("User-Agent".into(), format!("Inpost/{}", env!("CARGO_PKG_VERSION"))));
    }
    headers.retain(|(k, _)| !k.trim().is_empty());

    let url = envsubst::substitute(&url_with_auth, &input.active_vars, &input.global_vars);
    Ok(Prepared { method, url, headers, body: wire_body, pairs, files })
}

pub fn to_curl(input: SendRequestInput) -> Result<String, String> {
    let p = prepare(&input, false)?;
    let ua = format!("Inpost/{}", env!("CARGO_PKG_VERSION"));
    // Drop our own defaults so the command stays what the user wrote.
    let headers: Vec<_> = p
        .headers
        .into_iter()
        .filter(|(k, v)| {
            !(k.eq_ignore_ascii_case("accept") && v == "*/*"
                || k.eq_ignore_ascii_case("user-agent") && *v == ua)
        })
        .collect();
    let multipart = input.body_type == "multipart" && p.method != "HEAD";
    let body = p.body.as_deref().map(String::from_utf8_lossy);
    Ok(inpost_core::curl::to_curl(
        &p.method,
        &p.url,
        &headers,
        body.as_deref(),
        multipart.then_some((p.pairs.as_slice(), p.files.as_slice())),
    ))
}

/// reqwest's own message stops at "error sending request"; the reason is in the source chain.
fn send_error(e: reqwest::Error, system_certs: bool) -> String {
    let mut msg = e.to_string();
    let mut src = std::error::Error::source(&e);
    while let Some(s) = src {
        let s_text = s.to_string();
        if !msg.contains(&s_text) {
            msg.push_str(": ");
            msg.push_str(&s_text);
        }
        src = s.source();
    }
    if msg.contains("UnknownIssuer") {
        msg.push_str(if system_certs {
            ". The server's certificate isn't trusted on this computer: install its CA certificate in the system trust store, then send again."
        } else {
            ". The server's certificate isn't from a public authority: if its CA is installed on this computer, turn on Settings → General → Trust system certificates."
        });
    }
    msg
}

/// `system_certs`: also trust CAs installed on this computer (mkcert, company CAs),
/// on top of the bundled public ones.
pub fn send(input: SendRequestInput, system_certs: bool) -> Result<SendRequestResult, String> {
    let Prepared { method, url, headers, body: wire_body, .. } = prepare(&input, true)?;

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .tls_built_in_native_certs(system_certs)
        .build()
        .map_err(|e| e.to_string())?;

    let mut builder = match method.as_str() {
        "GET" => client.get(&url),
        "POST" => client.post(&url),
        "PUT" => client.put(&url),
        "PATCH" => client.patch(&url),
        "DELETE" => client.delete(&url),
        "HEAD" => client.head(&url),
        "OPTIONS" => client.request(reqwest::Method::OPTIONS, &url),
        other => return Err(format!("unsupported method: {other}")),
    };

    for (k, v) in &headers {
        let name = reqwest::header::HeaderName::from_bytes(k.trim().as_bytes()).map_err(|_| {
            format!("Invalid header name \"{k}\": use letters, digits and !#$%&'*+-.^_`|~ only (no spaces or braces)")
        })?;
        let value = reqwest::header::HeaderValue::from_str(v).map_err(|_| {
            format!("Invalid value for header \"{k}\": line breaks and control characters aren't allowed")
        })?;
        builder = builder.header(name, value);
    }

    if let Some(body) = wire_body {
        builder = builder.body(body);
    }

    let started = Instant::now();
    let response = builder.send().map_err(|e| send_error(e, system_certs))?;
    let elapsed_ms = started.elapsed().as_millis() as u64;

    let status = response.status().as_u16();
    let status_text = response
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();
    let sent_headers = headers;
    let headers: Vec<(String, String)> = response
        .headers()
        .iter()
        .map(|(k, v)| {
            (
                k.to_string(),
                v.to_str().unwrap_or("").to_string(),
            )
        })
        .collect();
    // Images travel (IPC, history, MCP) as base64 since text() would mangle them;
    // readers tell from Content-Type, see `is_base64_body`.
    let ct = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        .map(|(_, v)| v.as_str())
        .unwrap_or("");
    let (body, size_bytes) = if is_base64_body(ct) {
        use base64::Engine;
        let bytes = response.bytes().map_err(|e| e.to_string())?;
        (base64::engine::general_purpose::STANDARD.encode(&bytes), bytes.len() as u64)
    } else {
        let text = response.text().map_err(|e| e.to_string())?;
        let n = text.len() as u64;
        (text, n)
    };
    let body_pretty = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| serde_json::to_string_pretty(&v).ok());

    Ok(SendRequestResult {
        status,
        status_text,
        headers,
        body,
        body_pretty,
        size_bytes,
        elapsed_ms,
        resolved_url: url,
        sent_headers,
    })
}

/// Raster images (SVG is text). Mirrored by `isBase64Body` in src/reqMeta.ts.
fn is_base64_body(content_type: &str) -> bool {
    let ct = content_type.trim().to_ascii_lowercase();
    ct.starts_with("image/") && !ct.starts_with("image/svg")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn err_for(headers: &[(&str, &str)]) -> String {
        let mut vars = HashMap::new();
        vars.insert("hdr".to_string(), "X-From-Var".to_string());
        send(SendRequestInput {
            method: "GET".into(),
            url: "http://127.0.0.1:9/".into(),
            headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            body: None,
            body_type: "none".into(),
            body_pairs: vec![],
            body_files: vec![],
            auth_type: "none".into(),
            auth_json: "{}".into(),
            path_vars: vec![],
            active_vars: vars,
            global_vars: HashMap::new(),
        }, true)
        .unwrap_err()
    }

    #[test]
    fn bad_headers_name_the_culprit() {
        assert!(err_for(&[("X Bad", "v")]).contains("Invalid header name \"X Bad\""));
        assert!(err_for(&[("{{nope}}", "v")]).contains("Invalid header name \"{{nope}}\""));
        assert!(err_for(&[("X-Inject", "a\r\nX-Evil: 1")]).contains("Invalid value for header \"X-Inject\""));
        // Valid after substitution: fails only on the closed port, not on the header.
        assert!(!err_for(&[("{{hdr}}", "v")]).contains("Invalid header"));
    }

    #[test]
    fn only_raster_images_are_base64() {
        assert!(is_base64_body("image/png"));
        assert!(is_base64_body(" Image/JPEG; q=1"));
        assert!(!is_base64_body("image/svg+xml"));
        assert!(!is_base64_body("text/html; charset=utf-8"));
        assert!(!is_base64_body(""));
    }
}
