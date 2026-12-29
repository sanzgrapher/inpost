//! `curl …` command ⇄ request. Covers what "Copy as cURL" in browsers / Postman / docs emits.

use crate::httputil::KvRow;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlImport {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    /// `none` | `json` | `text` | `urlencoded` | `multipart` (form rows in `form`).
    pub body_type: String,
    pub body: String,
    pub form: Vec<KvRow>,
    /// Set when the command carries its own credentials; `None` = leave the request's auth alone.
    pub auth_type: Option<String>,
    pub auth_json: String,
}

/// POSIX-ish word splitting: '…', "…", $'…', backslash escapes and `\`-newline continuations.
/// ponytail: no `$VAR`/subshell expansion and no Windows `^` escapes — those import literally.
fn tokenize(cmd: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut it = cmd.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            c if c.is_whitespace() => {
                if in_word {
                    out.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            '\\' => match it.next() {
                Some('\n') => {}
                Some('\r') => {
                    if it.peek() == Some(&'\n') {
                        it.next();
                    }
                }
                Some(n) => {
                    cur.push(n);
                    in_word = true;
                }
                None => {}
            },
            '\'' => {
                in_word = true;
                loop {
                    match it.next() {
                        Some('\'') => break,
                        Some(n) => cur.push(n),
                        None => return Err("unterminated ' quote".into()),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match it.next() {
                        Some('"') => break,
                        Some('\\') => match it.next() {
                            Some(n @ ('"' | '\\' | '$' | '`')) => cur.push(n),
                            Some('\n') => {}
                            Some(n) => {
                                cur.push('\\');
                                cur.push(n);
                            }
                            None => return Err("unterminated \" quote".into()),
                        },
                        Some(n) => cur.push(n),
                        None => return Err("unterminated \" quote".into()),
                    }
                }
            }
            '$' if it.peek() == Some(&'\'') => {
                it.next();
                in_word = true;
                loop {
                    match it.next() {
                        Some('\'') => break,
                        Some('\\') => match it.next() {
                            Some('n') => cur.push('\n'),
                            Some('r') => cur.push('\r'),
                            Some('t') => cur.push('\t'),
                            Some(n) => cur.push(n),
                            None => return Err("unterminated $' quote".into()),
                        },
                        Some(n) => cur.push(n),
                        None => return Err("unterminated $' quote".into()),
                    }
                }
            }
            c => {
                cur.push(c);
                in_word = true;
            }
        }
    }
    if in_word {
        out.push(cur);
    }
    Ok(out)
}

pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    let hex = |c: u8| (c as char).to_digit(16);
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => match (hex(b[i + 1]), hex(b[i + 2])) {
                (Some(h), Some(l)) => {
                    out.push((h * 16 + l) as u8);
                    i += 2;
                }
                _ => out.push(b'%'),
            },
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn split_header(h: &str) -> Option<(String, String)> {
    let (k, v) = h.split_once(':')?;
    let k = k.trim();
    (!k.is_empty()).then(|| (k.to_string(), v.trim().to_string()))
}

/// Long/short options that take a value we don't use — skipped with their argument.
const IGNORED_WITH_VALUE: &[&str] = &[
    "-o", "--output", "-m", "--max-time", "--connect-timeout", "-w", "--write-out", "-x",
    "--proxy", "--retry", "-c", "--cookie-jar", "--cacert", "--cert", "-E", "--key", "-r",
    "--range", "--resolve", "-K", "--config", "--limit-rate", "-U", "--proxy-user",
];

pub fn parse_curl(cmd: &str) -> Result<CurlImport, String> {
    let tokens = tokenize(cmd.trim())?;
    let mut args = tokens.into_iter();
    match args.next() {
        Some(t) if t == "curl" || t.ends_with("/curl") || t.eq_ignore_ascii_case("curl.exe") => {}
        _ => return Err("not a curl command".into()),
    }
    let mut method: Option<String> = None;
    let mut url = String::new();
    let mut headers: Vec<(String, String)> = Vec::new();
    let mut data: Vec<String> = Vec::new();
    let mut form: Vec<KvRow> = Vec::new();
    let (mut get, mut head) = (false, false);
    let mut auth: Option<(String, String)> = None;

    while let Some(tok) = args.next() {
        // `-XPOST`, `-H'k: v'`, `-sSL` → normalise short clusters to (flag, attached value).
        let (flag, attached): (String, Option<String>) = if tok.starts_with("--") {
            match tok.split_once('=') {
                Some((f, v)) if f != "--" => (f.to_string(), Some(v.to_string())),
                _ => (tok.clone(), None),
            }
        } else if tok.starts_with('-') && tok.len() > 2 {
            let c = &tok[1..2];
            if "XHdFuAbe".contains(c) {
                (format!("-{c}"), Some(tok[2..].to_string()))
            } else {
                get |= tok.contains('G');
                head |= tok.contains('I');
                continue;
            }
        } else {
            (tok.clone(), None)
        };
        let mut value = |name: &str| -> Result<String, String> {
            match attached.clone() {
                Some(v) => Ok(v),
                None => args.next().ok_or_else(|| format!("{name} needs a value")),
            }
        };
        match flag.as_str() {
            "-X" | "--request" => method = Some(value(&flag)?.to_uppercase()),
            "-H" | "--header" => {
                if let Some(h) = split_header(&value(&flag)?) {
                    headers.push(h);
                }
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" | "--json" => {
                if flag == "--json" {
                    headers.push(("Content-Type".into(), "application/json".into()));
                }
                data.push(value(&flag)?)
            }
            "--data-urlencode" => {
                let v = value(&flag)?;
                data.push(match v.split_once('=') {
                    Some((k, c)) => format!("{k}={}", crate::httputil::query_encode_preserve_vars(c)),
                    None => crate::httputil::query_encode_preserve_vars(&v),
                });
            }
            "-F" | "--form" | "--form-string" => {
                let v = value(&flag)?;
                let (k, val) = v.split_once('=').unwrap_or((v.as_str(), ""));
                let file = flag != "--form-string" && val.starts_with('@');
                // `@path;type=…` — keep the path only.
                let val = if file { val[1..].split(';').next().unwrap_or("") } else { val };
                form.push(KvRow {
                    key: k.trim().to_string(),
                    value: val.to_string(),
                    enabled: true,
                    kind: file.then(|| "file".to_string()),
                    description: None,
                });
            }
            "-u" | "--user" => {
                let v = value(&flag)?;
                let (u, p) = v.split_once(':').unwrap_or((v.as_str(), ""));
                auth = Some(("basic".into(), serde_json::json!({"username": u, "password": p}).to_string()));
            }
            "--oauth2-bearer" => {
                auth = Some(("bearer".into(), serde_json::json!({"token": value(&flag)?}).to_string()))
            }
            "-A" | "--user-agent" => headers.push(("User-Agent".into(), value(&flag)?)),
            "-b" | "--cookie" => headers.push(("Cookie".into(), value(&flag)?)),
            "-e" | "--referer" => headers.push(("Referer".into(), value(&flag)?)),
            "--url" => url = value(&flag)?,
            "-G" | "--get" => get = true,
            "-I" | "--head" => head = true,
            f if IGNORED_WITH_VALUE.contains(&f) => {
                value(f)?;
            }
            f if f.starts_with('-') => {}
            _ if url.is_empty() => url = tok,
            _ => {}
        }
    }
    if url.is_empty() {
        return Err("no URL in curl command".into());
    }

    let ct = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        .map(|(_, v)| v.to_ascii_lowercase())
        .unwrap_or_default();
    let mut body = data.join("&");
    if get && !body.is_empty() {
        url.push(if url.contains('?') { '&' } else { '?' });
        url.push_str(&body);
        body.clear();
    }
    let body_type = if !form.is_empty() {
        "multipart"
    } else if body.is_empty() {
        "none"
    } else if ct.contains("json") || body.trim_start().starts_with(['{', '[']) {
        "json"
    } else if ct.contains("x-www-form-urlencoded")
        || (ct.is_empty() && body.contains('=') && !body.contains(char::is_whitespace))
    {
        "urlencoded"
    } else {
        "text"
    };
    if body_type == "urlencoded" {
        form = body
            .split('&')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let (k, v) = p.split_once('=').unwrap_or((p, ""));
                KvRow { key: percent_decode(k), value: percent_decode(v), enabled: true, kind: None, description: None }
            })
            .collect();
        body.clear();
    }
    // The body editor owns these; a pasted multipart boundary would be wrong on resend.
    if matches!(body_type, "urlencoded" | "multipart") {
        headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-type"));
    }
    let method = method.unwrap_or_else(|| {
        if head {
            "HEAD"
        } else if body_type != "none" {
            "POST"
        } else {
            "GET"
        }
        .into()
    });
    let has_auth_header = headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("authorization"));
    let (auth_type, auth_json) = match auth {
        Some((t, j)) => (Some(t), j),
        // Explicit header wins; stop an inherited auth from overwriting it.
        None if has_auth_header => (Some("none".into()), "{}".into()),
        None => (None, "{}".into()),
    };
    Ok(CurlImport { method, url, headers, body_type: body_type.into(), body, form, auth_type, auth_json })
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// One flag per line. `form` = multipart `(text parts, file parts)`, emitted as `-F`.
pub fn to_curl(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&str>,
    form: Option<(&[(String, String)], &[(String, String)])>,
) -> String {
    let mut parts = vec![format!("curl {}", sh_quote(url))];
    if method != "GET" {
        parts.push(format!("-X {method}"));
    }
    for (k, v) in headers {
        if form.is_some() && k.eq_ignore_ascii_case("content-type") {
            continue;
        }
        parts.push(format!("-H {}", sh_quote(&format!("{k}: {v}"))));
    }
    if let Some((texts, files)) = form {
        for (k, v) in texts {
            parts.push(format!("--form-string {}", sh_quote(&format!("{k}={v}"))));
        }
        for (k, p) in files {
            parts.push(format!("-F {}", sh_quote(&format!("{k}=@{p}"))));
        }
    } else if let Some(b) = body.filter(|b| !b.is_empty()) {
        parts.push(format!("--data-raw {}", sh_quote(b)));
    }
    parts.join(" \\\n  ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chrome_style_import() {
        let c = parse_curl(
            "curl 'https://api.x.io/v1/items?q=1' \\\n  -H 'accept: application/json' \\\n  -H $'x-note: it\\'s' \\\n  --data-raw '{\"a\":1}' \\\n  --compressed",
        )
        .unwrap();
        assert_eq!(c.method, "POST");
        assert_eq!(c.url, "https://api.x.io/v1/items?q=1");
        assert_eq!(c.headers[1], ("x-note".into(), "it's".into()));
        assert_eq!((c.body_type.as_str(), c.body.as_str()), ("json", "{\"a\":1}"));
        assert_eq!(c.auth_type, None);
    }

    #[test]
    fn forms_auth_and_flags() {
        let c = parse_curl("curl -sSL -XPUT -u ada:pw https://h/x -d 'a=1&b=two%20words'").unwrap();
        assert_eq!(c.method, "PUT");
        assert_eq!(c.body_type, "urlencoded");
        assert_eq!(c.form[1].value, "two words");
        assert_eq!(c.auth_type.as_deref(), Some("basic"));

        let m = parse_curl("curl https://h/up -F note=hi -F 'doc=@/tmp/a b.txt;type=text/plain' -H 'Content-Type: multipart/form-data; boundary=x'").unwrap();
        assert_eq!(m.body_type, "multipart");
        assert_eq!(m.form[1].value, "/tmp/a b.txt");
        assert_eq!(m.form[1].kind.as_deref(), Some("file"));
        assert!(m.headers.is_empty());

        let g = parse_curl("curl -G https://h/s -d q=rust -H 'Authorization: Bearer t'").unwrap();
        assert_eq!((g.method.as_str(), g.url.as_str()), ("GET", "https://h/s?q=rust"));
        assert_eq!(g.auth_type.as_deref(), Some("none"));

        assert!(parse_curl("wget https://h").is_err());
        assert!(parse_curl("curl -H 'x: y'").is_err());
    }

    #[test]
    fn round_trip() {
        let h = vec![("X-Q".to_string(), "it's \"ok\"".to_string())];
        let out = to_curl("PATCH", "https://h/a?b=1", &h, Some("{\"n\":\"o'k\"}"), None);
        let back = parse_curl(&out).unwrap();
        assert_eq!(back.method, "PATCH");
        assert_eq!(back.url, "https://h/a?b=1");
        assert_eq!(back.headers, h);
        assert_eq!(back.body, "{\"n\":\"o'k\"}");

        let texts = vec![("note".to_string(), "@not-a-file".to_string())];
        let files = vec![("doc".to_string(), "/tmp/x.txt".to_string())];
        let mp = parse_curl(&to_curl("POST", "https://h", &[], None, Some((&texts, &files)))).unwrap();
        assert_eq!(mp.form[0].value, "@not-a-file");
        assert_eq!(mp.form[0].kind, None);
        assert_eq!(mp.form[1].kind.as_deref(), Some("file"));
    }
}
