//! OpenAPI 3.x import/export — JSON or YAML.
//!
//! Import takes any recognisable OpenAPI 3 file, as Postman, Bruno, Insomnia and Hoppscotch
//! do: what is not valid is worked around and reported in `Imported::notes`.
//! Export always writes valid OpenAPI 3.0.3, which every tool reads.
//!
//! Official OpenAPI fields we map:
//! - `info.title` / `info.description` → collection
//! - operation `summary` → request name (display); `operationId` is machine id only
//! - operation `tags` + root `tags` → folders (OpenAPI's grouping primitive)
//! - `security` + `components.securitySchemes` → auth (the type only; OpenAPI holds no secrets)
//! - `parameters` → query, path variables, headers; `servers` → base URL
//! - `responses` content types → `Accept`; `requestBody` content type → `Content-Type`
//!
//! Braces: `{id}` is OpenAPI's path parameter, `{{name}}` is an environment variable of an API
//! client and not OpenAPI at all, but common in files. A `{{name}}` path segment is exported as
//! `{name}` with the example `{{name}}`, which import turns back.
//!
//! What OpenAPI has no field for goes in the extension `x-inpost`, which other tools ignore:
//! - document: `order` (operationIds), `requests` (a second request with the same method and
//!   path, or an unknown method), `auth`
//! - tag: `parent`, `name`; operation: `tests`, `extractors`, `preRequestScript`,
//!   `postResponseScript`, `auth` (only values that are a variable, such as `{{staffToken}}`),
//!   `contentType` (without a body), `path` (when written under one with other parameter names)

use std::collections::{HashMap, HashSet};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::httputil::{kv_rows, scalar_text, KvRow};
use crate::openapi_validate::{is_harmless, path_shape, problems, shorten, template_names};

/// One request, both ways: every field that goes out must come back in.
#[derive(Debug, Clone, PartialEq)]
pub struct ApiRequest {
    pub name: String,
    pub description: String,
    pub method: String,
    pub url: String,
    pub headers_json: String,
    pub query_json: String,
    pub path_vars_json: String,
    pub body: String,
    pub body_type: String,
    pub body_pairs_json: String,
    /// `inherit` = same as the collection. On export the caller resolves folder auth.
    pub auth_type: String,
    pub auth_json: String,
    pub extractors_json: String,
    pub tests_json: String,
    pub pre_request_script: String,
    pub post_response_script: String,
    /// `ApiFolder::tag` (None = collection root).
    pub folder: Option<String>,
}

impl Default for ApiRequest {
    fn default() -> Self {
        let (rows, text) = (|| "[]".to_string(), String::new);
        ApiRequest {
            name: text(),
            description: text(),
            method: "GET".into(),
            url: text(),
            headers_json: rows(),
            query_json: rows(),
            path_vars_json: rows(),
            body: text(),
            body_type: "none".into(),
            body_pairs_json: rows(),
            auth_type: "inherit".into(),
            auth_json: "{}".into(),
            extractors_json: rows(),
            tests_json: rows(),
            pre_request_script: text(),
            post_response_script: text(),
            folder: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApiFolder {
    /// Unique in the document.
    pub tag: String,
    /// Shown name; differs from `tag` when two folders share a name.
    pub name: String,
    /// Tag of the parent folder.
    pub parent: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApiCollection {
    pub name: String,
    pub description: String,
    pub auth_type: String,
    pub auth_json: String,
    pub folders: Vec<ApiFolder>,
    pub requests: Vec<ApiRequest>,
}

#[derive(Debug, Clone)]
pub struct Imported {
    pub collection: ApiCollection,
    /// Environment values from the file (`baseUrl`, server variables).
    pub vars: Vec<(String, String)>,
    /// What the user should know about the file.
    pub notes: Vec<String>,
}

pub(crate) const METHODS: &[&str] =
    &["get", "post", "put", "patch", "delete", "head", "options", "trace"];

/// OpenAPI says header parameters with these names are ignored; they have their own fields.
const RESERVED_HEADERS: &[&str] = &["accept", "content-type", "authorization"];

const EXT: &str = "x-inpost";

fn parse_spec(text: &str) -> Result<Value, String> {
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err("empty OpenAPI document".into());
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Ok(v);
    }
    serde_yaml::from_str::<Value>(trimmed)
        .or_else(|e| {
            // Limits such as `maximum: 18446744073709552000` do not fit a JSON integer.
            // ponytail: line-based, so it also touches such a line inside a text block.
            let long = Regex::new(r"(?m)([:\-,\[]\s+)(-?\d{19,})(\s*(?:[,\]}#].*)?)$").expect("static regex");
            let text = long.replace_all(trimmed, |c: &regex::Captures| {
                let fits = c[2].parse::<i64>().is_ok() || c[2].parse::<u64>().is_ok();
                format!("{}{}{}{}", &c[1], &c[2], if fits { "" } else { ".0" }, &c[3])
            });
            serde_yaml::from_str::<Value>(&text).map_err(|_| e)
        })
        .map_err(|e| format!("invalid OpenAPI JSON/YAML: {e}"))
}

/// Follow a local `$ref`. Other files are never loaded, so a `$ref` to one is an error.
pub(crate) fn deref<'a>(doc: &'a Value, v: &'a Value) -> Result<&'a Value, String> {
    let mut cur = v;
    // Depth cap guards against a `$ref` cycle.
    for _ in 0..32 {
        let Some(r) = cur.get("$ref").and_then(Value::as_str) else {
            return Ok(cur);
        };
        let pointer = r
            .strip_prefix('#')
            .ok_or_else(|| format!("$ref \"{r}\" points outside this file; bundle the spec into one file first"))?;
        cur = doc
            .pointer(&crate::curl::percent_decode(&pointer.replace('+', "%2B")))
            .ok_or_else(|| format!("$ref \"{r}\" does not exist"))?;
    }
    Err("$ref goes in a circle".into())
}

/// Like `deref`, but a broken reference is just empty. `problems` reports it.
fn follow<'a>(doc: &'a Value, v: &'a Value) -> &'a Value {
    deref(doc, v).unwrap_or(&Value::Null)
}

/// Path item parameters plus the operation's own, which win on the same `in` + `name`.
/// The second list says which references are broken.
pub(crate) fn merged_params<'a>(
    doc: &'a Value,
    item: &'a Value,
    op: &'a Value,
) -> (Vec<&'a Value>, Vec<String>) {
    let mut out: Vec<&Value> = Vec::new();
    let mut bad = Vec::new();
    for holder in [item, op] {
        for p in holder.get("parameters").and_then(Value::as_array).into_iter().flatten() {
            match deref(doc, p) {
                Err(e) => bad.push(e),
                Ok(p) => match out.iter_mut().find(|o| o["in"] == p["in"] && o["name"] == p["name"]) {
                    Some(slot) => *slot = p,
                    None => out.push(p),
                },
            }
        }
    }
    (out, bad)
}

/// Environment variables only allow letters, digits and `_`.
fn var_ref(name: &str) -> String {
    format!("{{{{{}}}}}", ident(name))
}

fn ident(name: &str) -> String {
    let s: String =
        name.trim().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
    if s.starts_with(|c: char| c.is_ascii_digit()) {
        format!("_{s}")
    } else {
        s
    }
}

/// Variables that the requests use and nothing in the collection sets, in order of use.
pub fn used_vars(col: &ApiCollection) -> Vec<String> {
    let re = Regex::new(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}").expect("static regex");
    let mut out: Vec<String> = Vec::new();
    let mut add = |text: &str| {
        for c in re.captures_iter(text) {
            if !out.iter().any(|v| *v == c[1]) {
                out.push(c[1].to_string());
            }
        }
    };
    add(&col.auth_json);
    for r in &col.requests {
        for text in [
            &r.url,
            &r.headers_json,
            &r.query_json,
            &r.path_vars_json,
            &r.body,
            &r.body_pairs_json,
            &r.auth_json,
        ] {
            add(text);
        }
    }
    let set_by_a_request = |v: &String| {
        col.requests.iter().any(|r| {
            let scripts = [&r.pre_request_script, &r.post_response_script];
            kv_rows(&r.extractors_json).unwrap_or_default().iter().any(|e| e.key == *v)
                || scripts.iter().any(|s| ['"', '\'', '`'].iter().any(|q| s.contains(&format!("{q}{v}{q}"))))
        })
    };
    out.retain(|v| !set_by_a_request(v));
    out
}

/// Display name: prefer `summary` (human title), then `operationId`, then METHOD path.
fn op_name(method: &str, path: &str, op: &Value) -> String {
    if let Some(sum) = op.get("summary").and_then(|v| v.as_str()) {
        if !sum.is_empty() {
            return sum.to_string();
        }
    }
    if let Some(id) = op.get("operationId").and_then(|v| v.as_str()) {
        if !id.is_empty() {
            return id.to_string();
        }
    }
    format!("{} {}", method.to_uppercase(), path)
}

fn op_description(op: &Value) -> String {
    op.get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn op_folder(op: &Value) -> Option<String> {
    op.get("tags")
        .and_then(|t| t.as_array())
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn folders_from_tags(spec: &Value) -> Vec<ApiFolder> {
    let mut out: Vec<ApiFolder> = Vec::new();
    for t in spec.get("tags").and_then(Value::as_array).into_iter().flatten() {
        let Some(tag) = text_of(t, "name").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
            continue;
        };
        if out.iter().any(|f| f.tag == tag) {
            continue;
        }
        let ext = &t[EXT];
        let parent = text_of(ext, "parent")
            .or_else(|| text_of(t, "parent")) // OpenAPI 3.2
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && *s != tag);
        out.push(ApiFolder { name: text_of(ext, "name").unwrap_or_else(|| tag.clone()), tag, parent });
    }
    out
}

fn row(key: &str, value: String, enabled: bool, description: Option<String>) -> KvRow {
    KvRow { key: key.into(), value, enabled, kind: None, description }
}

fn rows_json(rows: &[KvRow]) -> String {
    serde_json::to_string(rows).unwrap_or_else(|_| "[]".into())
}

fn text_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Example value of a parameter or media type.
fn example_of(doc: &Value, holder: &Value) -> Option<Value> {
    for key in ["example", "const", "default"] {
        if let Some(v) = holder.get(key).filter(|v| !v.is_null()) {
            return Some(v.clone());
        }
    }
    match holder.get("examples") {
        // Example Objects (parameter, media type)
        Some(Value::Object(m)) => {
            let ex = follow(doc, m.values().next().unwrap_or(&Value::Null));
            let v = ["value", "dataValue", "serializedValue"].iter().find_map(|k| ex.get(k));
            if v.is_some() {
                return v.cloned();
            }
        }
        // JSON Schema examples (3.1+)
        Some(Value::Array(a)) if !a.is_empty() => return Some(a[0].clone()),
        _ => {}
    }
    example_of(doc, follow(doc, holder.get("schema")?))
}

/// A body to start from when the file has a schema but no example.
/// `budget` stops recursive and very wide schemas.
fn sample(doc: &Value, schema: &Value, depth: usize, budget: &mut usize) -> Value {
    let schema = follow(doc, schema);
    if let Some(v) = example_of(doc, schema) {
        return v;
    }
    if let Some(v) = schema.get("enum").and_then(|e| e.get(0)) {
        return v.clone();
    }
    if depth == 0 || *budget == 0 {
        return Value::Null;
    }
    *budget -= 1;
    let kind = match schema.get("type") {
        // 3.1: ["string", "null"]
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).find(|t| *t != "null").unwrap_or(""),
        t => t.and_then(Value::as_str).unwrap_or(""),
    };
    let (props, _) = properties(doc, schema, 8);
    if !props.is_empty() || kind == "object" {
        let mut out = Map::new();
        for (k, p) in props {
            if follow(doc, p).get("readOnly") != Some(&Value::Bool(true)) {
                out.insert(k, sample(doc, p, depth - 1, budget));
            }
        }
        return Value::Object(out);
    }
    for key in ["allOf", "oneOf", "anyOf"] {
        let options = schema.get(key).and_then(Value::as_array);
        if let Some(first) = options.and_then(|o| o.iter().find(|s| s["type"] != "null")) {
            return sample(doc, first, depth - 1, budget);
        }
    }
    match kind {
        "array" => match schema.get("items") {
            Some(i) => match sample(doc, i, depth - 1, budget) {
                Value::Null => json!([]),
                v => json!([v]),
            },
            None => json!([]),
        },
        "integer" | "number" => schema.get("minimum").filter(|m| m.is_number()).cloned().unwrap_or(json!(0)),
        "boolean" => json!(false),
        "string" => json!(match schema.get("format").and_then(Value::as_str) {
            Some("date-time") => "2026-01-01T00:00:00Z",
            Some("date") => "2026-01-01",
            Some("email") => "user@example.com",
            Some("uuid") => "00000000-0000-4000-8000-000000000000",
            Some("uri") | Some("url") => "https://example.com",
            _ => "string",
        }),
        _ => Value::Null,
    }
}

/// Properties and required names of an object schema, `allOf` parts and the first
/// `oneOf`/`anyOf` option included.
fn properties<'a>(doc: &'a Value, schema: &'a Value, depth: usize) -> (Vec<(String, &'a Value)>, Vec<String>) {
    let schema = follow(doc, schema);
    let mut props: Vec<(String, &Value)> = Vec::new();
    let mut required: Vec<String> = Vec::new();
    if depth == 0 {
        return (props, required);
    }
    let list = |key: &str| schema.get(key).and_then(Value::as_array).into_iter().flatten();
    let parts = list("allOf").chain(list("oneOf").take(1)).chain(list("anyOf").take(1));
    for part in parts {
        let (p, r) = properties(doc, part, depth - 1);
        props.extend(p);
        required.extend(r);
    }
    for (k, v) in schema.get("properties").and_then(Value::as_object).into_iter().flatten() {
        props.push((k.clone(), v));
    }
    required.extend(list("required").filter_map(Value::as_str).map(str::to_string));
    // The last definition wins, at the place of the first.
    let mut out: Vec<(String, &Value)> = Vec::new();
    for (k, v) in props {
        match out.iter_mut().find(|(o, _)| *o == k) {
            Some(slot) => slot.1 = v,
            None => out.push((k, v)),
        }
    }
    (out, required)
}

#[derive(Default)]
struct Rows {
    headers: Vec<KvRow>,
    query: Vec<KvRow>,
    path: Vec<KvRow>,
    /// `Accept`, `Content-Type`, `Authorization` written as parameters: used only when the
    /// file does not say it the official way.
    reserved: Vec<KvRow>,
    /// Path parameters that stand for an environment variable (example `{{name}}`).
    path_env: Vec<String>,
}

fn rows_from_params(doc: &Value, params: &[&Value]) -> Rows {
    let mut out = Rows::default();
    let mut cookies: Vec<String> = Vec::new();
    for p in params {
        let (Some(name), Some(loc)) = (text_of(p, "name"), text_of(p, "in")) else {
            continue;
        };
        let required = p.get("required").and_then(Value::as_bool).unwrap_or(false);
        let note = text_of(p, "description");
        let example = example_of(doc, p).or_else(|| {
            // `content` instead of `schema`
            example_of(doc, p.get("content")?.as_object()?.values().next()?)
        });
        // An optional parameter without a value is listed, but not sent.
        let enabled = required || example.is_some();
        let text = match &example {
            Some(Value::Array(items)) => items.iter().map(scalar_text).collect::<Vec<_>>().join(","),
            Some(v) => scalar_text(v),
            None => String::new(),
        };
        // Headers such as an app key are the same for every request: one variable to fill in.
        let shared = if example.is_none() && required { var_ref(&name) } else { text.clone() };
        let explode = p.get("explode") != Some(&Value::Bool(false));
        match loc.as_str() {
            "query" => match &example {
                // Arrays repeat the key, objects give one key per property.
                Some(Value::Array(items)) if explode && !items.is_empty() => {
                    out.query.extend(items.iter().map(|v| row(&name, scalar_text(v), true, note.clone())));
                }
                Some(Value::Object(m)) if p["style"] == "deepObject" => {
                    out.query.extend(
                        m.iter().map(|(k, v)| row(&format!("{name}[{k}]"), scalar_text(v), true, note.clone())),
                    );
                }
                Some(Value::Object(m)) if explode && p.get("content").is_none() => {
                    out.query.extend(m.iter().map(|(k, v)| row(k, scalar_text(v), true, note.clone())));
                }
                Some(Value::Array(items)) if items.is_empty() => {
                    out.query.push(row(&name, text, required, note));
                }
                _ => out.query.push(row(&name, text, enabled, note)),
            },
            "path" if text == format!("{{{{{name}}}}}") => out.path_env.push(name),
            "path" => out.path.push(row(&name, text, true, note)),
            "header" if RESERVED_HEADERS.contains(&name.to_ascii_lowercase().as_str()) => {
                if !text.is_empty() {
                    out.reserved.push(row(&name, text, true, note));
                }
            }
            "header" => out.headers.push(row(&name, shared, enabled, note)),
            "cookie" if enabled => cookies.push(format!("{name}={shared}")),
            _ => {}
        }
    }
    if !cookies.is_empty() {
        out.headers.push(row("Cookie", cookies.join("; "), true, None));
    }
    out
}

/// Content types of the first success response → `Accept`.
fn accept_from_op(doc: &Value, op: &Value) -> Option<String> {
    let (_, res) = op.get("responses")?.as_object()?.iter().find(|(k, _)| k.starts_with('2'))?;
    let content = deref(doc, res).ok()?.get("content")?.as_object()?;
    let types: Vec<&str> = content.keys().map(String::as_str).collect();
    (!types.is_empty()).then(|| types.join(", "))
}

fn is_json_media(m: &str) -> bool {
    let m = m.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    m == "application/json" || m.ends_with("+json")
}

struct Body {
    text: String,
    kind: &'static str,
    pairs: Vec<KvRow>,
    content_type: Option<String>,
}

fn body_from_op(doc: &Value, op: &Value) -> Body {
    let mut out = Body { text: String::new(), kind: "none", pairs: Vec::new(), content_type: None };
    let content = op.get("requestBody").map(|b| follow(doc, b)).and_then(|b| b.get("content"));
    let Some(content) = content.and_then(Value::as_object) else {
        return out;
    };
    let find = |f: &dyn Fn(&str) -> bool| content.iter().find(|(k, _)| f(k));
    let Some((media, spec)) = find(&is_json_media)
        .or_else(|| find(&|k| k.starts_with("application/x-www-form-urlencoded")))
        .or_else(|| find(&|k| k.starts_with("multipart/form-data")))
        .or_else(|| content.iter().next())
    else {
        return out;
    };
    let spec = follow(doc, spec);
    if media.starts_with("application/x-www-form-urlencoded") {
        out.kind = "urlencoded";
        out.pairs = form_rows_from(doc, spec);
        return out;
    }
    if media.starts_with("multipart/form-data") {
        out.kind = "multipart";
        out.pairs = form_rows_from(doc, spec);
        return out;
    }
    let example = example_of(doc, spec);
    if is_json_media(media) || media.contains('*') {
        out.kind = "json";
        out.content_type = Some(if media.contains('*') { "application/json".into() } else { media.clone() });
        let schema = spec.get("schema");
        let is_string = schema.is_some_and(|s| follow(doc, s)["type"] == "string");
        let value = example.or_else(|| Some(sample(doc, schema?, 8, &mut 500)).filter(|v| !v.is_null()));
        out.text = match &value {
            // Already written out, for example because unquoted `{{vars}}` make it invalid JSON.
            Some(Value::String(s)) if !is_string => s.clone(),
            Some(v) => serde_json::to_string_pretty(v).unwrap_or_default(),
            None => String::new(),
        };
    } else {
        out.kind = "text";
        out.content_type = Some(media.clone());
        out.text = example.as_ref().map(scalar_text).unwrap_or_default();
    }
    out
}

fn form_rows_from(doc: &Value, media: &Value) -> Vec<KvRow> {
    let empty = Map::new();
    let example = example_of(doc, media);
    let example = example.as_ref().and_then(Value::as_object).unwrap_or(&empty);
    let (props, required) = properties(doc, media.get("schema").unwrap_or(&Value::Null), 8);
    let extra = example.keys().filter(|k| !props.iter().any(|(p, _)| p == *k));
    let mut rows = Vec::new();
    for (key, prop) in props.iter().map(|(k, p)| (k, *p)).chain(extra.map(|k| (k, &Value::Null))) {
        let prop = follow(doc, prop);
        let item = prop.get("items").map_or(prop, |i| follow(doc, i));
        let note = text_of(prop, "description");
        let needed = required.contains(key);
        if item["format"] == "binary" || item.get("contentMediaType").is_some() {
            // The file itself is chosen by the user.
            let mut r = row(key, String::new(), needed, note);
            r.kind = Some("file".into());
            rows.push(r);
            continue;
        }
        match example.get(key).cloned().or_else(|| example_of(doc, prop)) {
            Some(Value::Array(items)) if !items.is_empty() => {
                rows.extend(items.iter().map(|v| row(key, scalar_text(v), true, note.clone())));
            }
            Some(Value::Array(_)) | None => rows.push(row(key, String::new(), needed, note)),
            Some(v) => rows.push(row(key, scalar_text(&v), true, note)),
        }
    }
    rows
}

/// Auth as import fills it in: the type, and a variable for each secret.
fn placeholder_auth(kind: &str, key: &str, loc: &str) -> Value {
    match kind {
        "bearer" => json!({ "token": "{{token}}" }),
        "basic" => json!({ "username": "{{username}}", "password": "{{password}}" }),
        "apikey" => json!({ "key": key, "value": var_ref(key), "in": loc }),
        _ => json!({}),
    }
}

/// `security` of the document or an operation → `(auth_type, auth_json)`; `None` when absent.
/// Inpost keeps one auth per request, so further API keys of the same requirement become rows.
fn auth_from(doc: &Value, holder: &Value, rows: &mut Rows, notes: &mut Vec<String>) -> Option<(String, String)> {
    let reqs = holder.get("security")?.as_array()?;
    let mut auth: Option<(&str, Value)> = None;
    // Entries are alternatives; `{}` means "also works without auth".
    let names = reqs.iter().filter_map(Value::as_object).find(|m| !m.is_empty());
    for name in names.into_iter().flat_map(|m| m.keys()) {
        let Some(scheme) = doc.pointer("/components/securitySchemes").and_then(|s| s.get(name)) else {
            continue; // reported by `problems`
        };
        let scheme = follow(doc, scheme);
        let kind = text_of(scheme, "type").unwrap_or_default().to_ascii_lowercase();
        let http = text_of(scheme, "scheme").unwrap_or_default().to_ascii_lowercase();
        let key = text_of(scheme, "name").unwrap_or_default();
        let (kind, value) = match (kind.as_str(), http.as_str()) {
            // OAuth 2 and OpenID Connect send their access token as a bearer token.
            ("http", "bearer") | ("oauth2" | "openidconnect" | "bearer", _) => {
                ("bearer", placeholder_auth("bearer", "", ""))
            }
            ("http", "basic") | ("basic", _) => ("basic", placeholder_auth("basic", "", "")),
            ("apikey", _) if scheme["in"] == "cookie" => (
                "apikey",
                json!({ "key": "Cookie", "value": format!("{key}={}", var_ref(&key)), "in": "header" }),
            ),
            ("apikey", _) if !key.is_empty() => {
                let loc = if scheme["in"] == "query" { "query" } else { "header" };
                ("apikey", placeholder_auth("apikey", &key, loc))
            }
            _ => {
                let note = format!("Inpost cannot send the auth \"{name}\"; those requests have no auth");
                if !notes.contains(&note) {
                    notes.push(note);
                }
                continue;
            }
        };
        if auth.is_none() {
            auth = Some((kind, value));
        } else if kind == "apikey" {
            let extra = row(&scalar_text(&value["key"]), scalar_text(&value["value"]), true, None);
            let list = if value["in"] == "query" { &mut rows.query } else { &mut rows.headers };
            if !list.iter().any(|r| r.key == extra.key) {
                list.push(extra);
            }
        }
    }
    let (kind, mut value) = auth.unwrap_or(("none", json!({})));
    for (k, v) in holder[EXT]["auth"].as_object().into_iter().flatten() {
        if value.get(k).is_some() && v.is_string() {
            value[k] = v.clone();
        }
    }
    Some((kind.into(), value.to_string()))
}

/// Where requests go: the text in front of the path, and values for its variables.
struct Server {
    prefix: String,
    vars: Vec<(String, String)>,
}

fn decode_braces(s: &str) -> String {
    s.replace("%7B", "{").replace("%7b", "{").replace("%7D", "}").replace("%7d", "}")
}

/// `keep_vars`: write server variables as `{{name}}` instead of filling in their defaults.
fn server_from(server: Option<&Value>, keep_vars: bool, notes: &mut Vec<String>) -> Server {
    let single = Regex::new(r"\{+\s*([^{}]+?)\s*\}+").expect("static regex");
    let mut vars = Vec::new();
    let mut url = decode_braces(server.and_then(|s| s["url"].as_str()).unwrap_or("").trim());
    let defaults = server.and_then(|s| s["variables"].as_object());
    for (name, v) in defaults.into_iter().flatten() {
        let default = scalar_text(&v["default"]);
        if default.is_empty() {
            continue;
        }
        if keep_vars {
            vars.push((ident(name), default));
        } else {
            url = url.replace(&format!("{{{name}}}"), &default);
        }
    }
    let url = url.trim_end_matches('/');
    if url.contains('{') {
        let prefix = single
            .replace_all(url, |c: &regex::Captures| var_ref(&c[1]))
            .into_owned();
        return Server { prefix, vars };
    }
    let full = if url.is_empty() {
        None
    } else if url.contains("://") {
        Some(url.to_string())
    } else if let Some(host) = url.strip_prefix("//") {
        Some(format!("https://{host}"))
    } else if url.starts_with(['/', '.']) {
        let note = format!("The file gives no host, only \"{url}\". Set baseUrl to the host");
        if !notes.contains(&note) {
            notes.push(note);
        }
        let path = url.trim_start_matches('.').trim_end_matches('/');
        return Server { prefix: format!("{{{{baseUrl}}}}{path}"), vars };
    } else {
        let local = url.starts_with("localhost") || url.starts_with("127.") || url.starts_with("0.0.0.0");
        Some(format!("{}://{url}", if local { "http" } else { "https" }))
    };
    match full {
        Some(u) if keep_vars => Server { prefix: u, vars },
        full => {
            vars.extend(full.map(|u| ("baseUrl".to_string(), u)));
            Server { prefix: "{{baseUrl}}".into(), vars }
        }
    }
}

/// `{{baseUrl}}`, `{{base_url}}`, `{{apiUrl}}`, `{{host}}` … at the start of a path.
fn is_base_var(name: &str) -> bool {
    let n: String = name.to_ascii_lowercase().chars().filter(char::is_ascii_alphanumeric).collect();
    ["url", "uri", "host", "server", "domain", "endpoint"].iter().any(|end| n.ends_with(end))
}

/// Path key of a file → `(own base, path, query)`. Files from API clients can have a base
/// variable, a full URL or a query string here.
fn split_path_key(key: &str) -> (Option<String>, String, Vec<KvRow>) {
    let key = decode_braces(key.trim());
    let inner = key.trim_start_matches('/');
    let first_var = Regex::new(r"^\{\{\s*([^{}]+?)\s*\}\}([/?#]|$)").expect("static regex");
    let own_base = first_var.captures(inner).is_some_and(|c| is_base_var(&c[1]));
    if own_base || inner.starts_with("http://") || inner.starts_with("https://") {
        let parts = split_url(inner);
        return (Some(parts.base), parts.path, parts.query);
    }
    let parts = split_url(&format!("/{inner}"));
    (None, parts.path, parts.query)
}

/// Braces and `:name` of a path → Inpost's `{name}` (path variable) and `{{name}}`
/// (environment). Adds a row for each path variable that the file does not declare.
fn import_path(path: &str, rows: &mut Rows) -> String {
    let colon = Regex::new(r"/:([A-Za-z_][A-Za-z0-9_]*)").expect("static regex");
    let path = colon.replace_all(path, "/{$1}");
    let braces = Regex::new(r"\{(\{?)\s*([^{}]*?)\s*\}\}?").expect("static regex");
    let declared: HashSet<String> = rows.path.iter().map(|r| r.key.clone()).collect();
    let mut order: Vec<String> = Vec::new();
    let out = braces
        .replace_all(&path, |c: &regex::Captures| {
            let name = &c[2];
            let env = rows.path_env.iter().any(|n| n == name) || (!c[1].is_empty() && !declared.contains(name));
            if env {
                return format!("{{{{{name}}}}}");
            }
            if !order.iter().any(|n| n == name) {
                order.push(name.to_string());
            }
            format!("{{{}}}", ident(name))
        })
        .into_owned();
    rows.path = order
        .iter()
        .map(|name| {
            let found = rows.path.iter().find(|r| r.key == *name).cloned();
            let mut r = found.unwrap_or_else(|| row(name, String::new(), true, None));
            r.key = ident(name);
            r
        })
        .collect();
    out
}

/// Import an OpenAPI 3.x document. Fails only when the text is not one.
pub fn import_openapi(text: &str) -> Result<Imported, String> {
    let mut spec = parse_spec(text)?;
    if spec.get("swagger").is_some() {
        return Err("This is a Swagger 2.0 file. Convert it to OpenAPI 3 first.".into());
    }
    // YAML reads `openapi: 3.1` as a number.
    let version = spec.get("openapi").map(scalar_text).unwrap_or_default();
    if version.is_empty() {
        return Err("Not an OpenAPI file: the \"openapi\" version field is missing.".into());
    }
    if version.split('.').next() != Some("3") {
        return Err(format!("OpenAPI {version} is not supported. Use OpenAPI 3."));
    }
    spec["openapi"] = json!(version);
    let spec = &spec;
    let Some(paths) = spec.get("paths").and_then(Value::as_object) else {
        return Err("This OpenAPI file has no paths.".into());
    };

    let mut notes: Vec<String> = Vec::new();
    let (harmless, invalid): (Vec<String>, Vec<String>) = problems(spec).into_iter().partition(|p| is_harmless(p));
    let mut root_rows = Rows::default();
    let (auth_type, auth_json) = auth_from(spec, spec, &mut root_rows, &mut notes)
        .unwrap_or_else(|| ("none".into(), "{}".into()));
    let root_server = spec.get("servers").and_then(|s| s.get(0));
    let root = server_from(root_server, false, &mut notes);
    let mut vars: Vec<(String, String)> = root.vars.clone();

    // (operationId, request)
    let mut found: Vec<(String, ApiRequest)> = Vec::new();
    let mut read = |key: &str, item: &Value, method: &str, op: &Value| {
        let mut rows = rows_from_params(spec, &merged_params(spec, item, op).0);
        let mut key = key.to_string();
        // Exported under a path that only has other parameter names: take its own back.
        if let Some(own) = text_of(&op[EXT], "path").filter(|p| path_shape(p) == path_shape(&key)) {
            let names: Vec<_> = template_names(&key).into_iter().zip(template_names(&own)).collect();
            for r in std::mem::take(&mut rows.path) {
                let name = names.iter().find(|(k, _)| *k == r.key).map_or(r.key.clone(), |(_, n)| n.clone());
                if r.value == format!("{{{{{name}}}}}") {
                    rows.path_env.push(name);
                } else {
                    rows.path.push(KvRow { key: name, ..r });
                }
            }
            key = own;
        }
        let key = key.as_str();
        let own_auth = auth_from(spec, op, &mut rows, &mut notes);
        let has_auth = own_auth.is_some() || auth_type != "none";
        let (auth_type, auth_json) = own_auth.unwrap_or_else(|| {
            rows.headers.extend(root_rows.headers.iter().cloned());
            rows.query.extend(root_rows.query.iter().cloned());
            ("inherit".into(), "{}".into())
        });
        let body = body_from_op(spec, op);
        let mut first = Vec::new();
        for (name, value) in [
            ("Accept", accept_from_op(spec, op)),
            ("Content-Type", body.content_type.clone().or_else(|| text_of(&op[EXT], "contentType"))),
            ("Authorization", None),
        ] {
            if let Some(v) = value {
                first.push(row(name, v, true, None));
                continue;
            }
            // The real content type of a form has a boundary, so it is never written by hand.
            let skip = (name == "Authorization" && has_auth) || (name == "Content-Type" && matches!(body.kind, "urlencoded" | "multipart"));
            let written = rows.reserved.iter().find(|r| r.key.eq_ignore_ascii_case(name));
            first.extend(written.filter(|_| !skip).cloned());
        }
        first.append(&mut rows.headers);
        rows.headers = first;

        let (own_base, path, query) = split_path_key(key);
        for q in query {
            if !rows.query.iter().any(|r| r.key == q.key) {
                rows.query.push(q);
            }
        }
        // An operation or path can have its own server.
        let own_server = [op, item].into_iter().find_map(|h| h.get("servers")?.get(0));
        let base = match (own_base, own_server) {
            (Some(b), _) => {
                // `/{{host}}/x` with a server in the file: that is the value of `host`.
                let name = b.trim_matches(['{', '}']).to_string();
                let value = root.vars.iter().find(|(k, _)| k == "baseUrl").map(|(_, v)| v.clone());
                if let Some(v) = value.filter(|_| b.starts_with("{{") && !vars.iter().any(|(k, _)| *k == name)) {
                    vars.push((name, v));
                }
                b
            }
            (None, Some(s)) if root_server.map(|r| &r["url"]) != Some(&s["url"]) => {
                let own = server_from(Some(s), true, &mut notes);
                for (k, v) in own.vars {
                    if !vars.iter().any(|(o, _)| *o == k) {
                        vars.push((k, v));
                    }
                }
                own.prefix
            }
            _ => root.prefix.clone(),
        };
        let path = import_path(&path, &mut rows);
        let ext = &op[EXT];
        let ext_rows = |key: &str| match &ext[key] {
            v @ Value::Array(_) if kv_rows(&v.to_string()).is_ok() => v.to_string(),
            _ => "[]".to_string(),
        };
        let script = |key: &str| ext[key].as_str().unwrap_or("").to_string();
        found.push((
            text_of(op, "operationId").unwrap_or_default(),
            ApiRequest {
                name: op_name(method, key, op),
                description: op_description(op),
                method: method.to_uppercase(),
                url: format!("{base}{path}"),
                headers_json: rows_json(&rows.headers),
                query_json: rows_json(&rows.query),
                path_vars_json: rows_json(&rows.path),
                body: body.text,
                body_type: body.kind.into(),
                body_pairs_json: rows_json(&body.pairs),
                auth_type,
                auth_json,
                extractors_json: ext_rows("extractors"),
                tests_json: ext_rows("tests"),
                pre_request_script: script("preRequestScript"),
                post_response_script: script("postResponseScript"),
                folder: op_folder(op),
            },
        ));
    };
    for (key, item) in paths.iter().filter(|(k, _)| !k.starts_with("x-")) {
        let item = follow(spec, item);
        for (method, op) in item.as_object().into_iter().flatten() {
            if METHODS.contains(&method.to_lowercase().as_str()) && op.is_object() {
                read(key, item, method, op);
            }
        }
    }
    for r in spec[EXT]["requests"].as_array().into_iter().flatten() {
        if let (Some(path), Some(method)) = (text_of(r, "path"), text_of(r, "method")) {
            read(&path, &Value::Null, &method, &r["operation"]);
        }
    }
    if found.is_empty() {
        return Err("This OpenAPI file has no requests in its paths.".into());
    }
    if let Some(order) = spec[EXT]["order"].as_array() {
        found.sort_by_key(|(id, _)| order.iter().position(|o| o == id.as_str()).unwrap_or(order.len()));
    }
    let requests: Vec<ApiRequest> = found.into_iter().map(|(_, r)| r).collect();

    let scripts = requests
        .iter()
        .filter(|r| !(r.pre_request_script.is_empty() && r.post_response_script.is_empty()))
        .count();
    if scripts > 0 {
        notes.push(format!("{scripts} of the requests have scripts that run when you send them"));
    }
    let has_vars = |s: &str| decode_braces(s).contains("{{");
    if paths.keys().any(|k| has_vars(k)) || root_server.is_some_and(|s| has_vars(s["url"].as_str().unwrap_or(""))) {
        notes.push(
            "The file has {{variables}} in its addresses, which is not standard OpenAPI. Inpost converted them, so there is nothing to fix".into(),
        );
    } else if !harmless.is_empty() {
        notes.push("The file breaks a few OpenAPI rules that Inpost does not need, so there is nothing to fix".into());
    }
    if !invalid.is_empty() {
        notes.push(format!(
            "Some parts of the file are not valid OpenAPI {version} and may be missing. Check these:\n- {}",
            shorten(invalid).join("\n- ")
        ));
    }
    Ok(Imported {
        collection: ApiCollection {
            name: text_of(&spec["info"], "title").unwrap_or_else(|| "Imported API".into()),
            description: text_of(&spec["info"], "description").unwrap_or_default(),
            auth_type,
            auth_json,
            folders: folders_from_tags(spec),
            requests,
        },
        vars,
        notes,
    })
}

/// Write a collection as valid OpenAPI 3.0.3 JSON. `vars` = environment values; only
/// `baseUrl` and the ones used in a request's host are written.
pub fn export_openapi(col: &ApiCollection, vars: &HashMap<String, String>) -> Result<String, String> {
    let mut paths: Map<String, Value> = Map::new();
    // `/a/{id}` and `/a/{name}` are one path in OpenAPI: shape → the path written first.
    let mut path_by_shape: HashMap<String, String> = HashMap::new();
    let mut taken: HashSet<(String, String)> = HashSet::new();
    let mut op_ids: HashSet<String> = HashSet::new();
    let mut order: Vec<String> = Vec::new();
    let mut extra: Vec<Value> = Vec::new();
    let mut schemes: Map<String, Value> = Map::new();
    let (root_security, root_auth) = security_for(&col.auth_type, &col.auth_json, &mut schemes);

    for req in &col.requests {
        let method = Some(req.method.trim().to_lowercase()).filter(|m| !m.is_empty()).unwrap_or_else(|| "get".into());
        let parts = split_url(&req.url);
        let (mut path, env_names) = export_path(&parts.path);
        let values = kv_rows(&req.path_vars_json).unwrap_or_default();
        let mut path_rows: Vec<KvRow> = template_names(&path)
            .into_iter()
            .map(|name| {
                let found = values.iter().find(|r| r.key == name);
                let mut r = found.cloned().unwrap_or_else(|| row(&name, String::new(), true, None));
                r.enabled = true;
                if env_names.contains(&name) {
                    r.value = format!("{{{{{name}}}}}");
                }
                r
            })
            .collect();
        let mut own_path = None;
        let shape = path_shape(&path);
        let fits = METHODS.contains(&method.as_str()) && taken.insert((method.clone(), shape.clone()));
        if fits {
            let known = path_by_shape.entry(shape).or_insert_with(|| path.clone());
            for (r, name) in path_rows.iter_mut().zip(template_names(known)) {
                r.key = name;
            }
            if path != *known {
                own_path = Some(std::mem::replace(&mut path, known.clone()));
            }
        }

        let mut op = Map::new();
        let id = Some(slug(&req.name)).filter(|s| !s.is_empty()).unwrap_or_else(|| "request".into());
        let mut unique = id.clone();
        let mut n = 2;
        while !op_ids.insert(unique.clone()) {
            unique = format!("{id}_{n}");
            n += 1;
        }
        op.insert("operationId".into(), json!(unique));
        order.push(unique);
        op.insert("summary".into(), json!(req.name));
        if !req.description.trim().is_empty() {
            op.insert("description".into(), json!(req.description));
        }
        if let Some(tag) = req.folder.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            op.insert("tags".into(), json!([tag]));
        }
        if parts.base != "{{baseUrl}}" && !parts.base.is_empty() {
            op.insert("servers".into(), json!([server_object(&parts.base, vars)]));
        }

        let all_headers = kv_rows(&req.headers_json).unwrap_or_default();
        let header = |name: &str| {
            all_headers
                .iter()
                .find(|r| r.enabled && r.key.eq_ignore_ascii_case(name) && !r.value.trim().is_empty())
                .map(|r| r.value.trim().to_string())
        };
        let mut query = kv_rows(&req.query_json).unwrap_or_default();
        for q in parts.query {
            if !query.iter().any(|r| r.key == q.key) {
                query.push(q);
            }
        }
        let mut params: Vec<Value> = Vec::new();
        let mut seen = HashSet::new();
        for r in path_rows.iter().filter(|r| seen.insert(r.key.clone())) {
            let mut p = param_object("path", &[r]);
            p["required"] = json!(true);
            if r.value.is_empty() {
                p.as_object_mut().map(|o| o.remove("example"));
            }
            params.push(p);
        }
        for group in group_rows(&query, false) {
            params.push(param_object("query", &group));
        }
        for group in group_rows(&all_headers, true) {
            if !RESERVED_HEADERS.contains(&group[0].key.to_ascii_lowercase().as_str()) {
                params.push(param_object("header", &group));
            }
        }
        if !params.is_empty() {
            op.insert("parameters".into(), Value::Array(params));
        }

        // OpenAPI has no Authorization parameter; a hand-written header is a security scheme.
        let written = header("authorization").filter(|_| matches!(req.auth_type.as_str(), "none" | "inherit" | ""));
        let own = match written {
            Some(v) => {
                let (kind, auth) = auth_from_header(&v);
                Some(security_for(kind, &auth.to_string(), &mut schemes))
            }
            None if req.auth_type == "inherit" => None,
            None => Some(security_for(&req.auth_type, &req.auth_json, &mut schemes)),
        };
        let mut ext = Map::new();
        if let Some(p) = own_path {
            ext.insert("path".into(), json!(p));
        }
        if let Some((security, auth)) = own {
            // `[]` = no auth, also when the document has one.
            op.insert("security".into(), json!(security));
            if !auth.is_empty() {
                ext.insert("auth".into(), Value::Object(auth));
            }
        }
        for (key, rows) in [("extractors", &req.extractors_json), ("tests", &req.tests_json)] {
            let rows = kv_rows(rows).unwrap_or_default();
            if !rows.is_empty() {
                ext.insert(key.into(), json!(rows));
            }
        }
        for (key, script) in [
            ("preRequestScript", &req.pre_request_script),
            ("postResponseScript", &req.post_response_script),
        ] {
            if !script.trim().is_empty() {
                ext.insert(key.into(), json!(script));
            }
        }
        match (request_body_for(req, header("content-type")), header("content-type")) {
            (Some(body), _) => {
                op.insert("requestBody".into(), body);
            }
            (None, Some(ct)) => {
                ext.insert("contentType".into(), json!(ct));
            }
            _ => {}
        }
        if !ext.is_empty() {
            op.insert(EXT.into(), Value::Object(ext));
        }

        let mut ok = json!({ "description": "OK" });
        if let Some(accept) = header("accept") {
            let content: Map<String, Value> = accept
                .split(',')
                .map(|t| t.split(';').next().unwrap_or("").trim())
                .filter(|t| !t.is_empty())
                .map(|t| (t.to_string(), json!({})))
                .collect();
            ok["content"] = Value::Object(content);
        }
        op.insert("responses".into(), json!({ "200": ok }));
        if fits {
            paths.entry(path).or_insert_with(|| json!({}))[method] = Value::Object(op);
        } else {
            extra.push(json!({ "method": method, "path": path, "operation": op }));
        }
    }

    let mut info = Map::new();
    info.insert("title".into(), json!(col.name));
    info.insert("version".into(), json!("1.0.0"));
    if !col.description.trim().is_empty() {
        info.insert("description".into(), json!(col.description));
    }

    let mut doc = Map::new();
    doc.insert("openapi".into(), json!("3.0.3"));
    doc.insert("info".into(), Value::Object(info));
    // Without a known base URL `servers` is left out, which OpenAPI reads as "/".
    let base = crate::envsubst::substitute("{{baseUrl}}", vars, &HashMap::new());
    if !base.trim().is_empty() && !base.contains(['{', '}']) {
        doc.insert("servers".into(), json!([{ "url": base.trim() }]));
    }
    if !root_security.is_empty() {
        doc.insert("security".into(), json!(root_security));
    }
    if !col.folders.is_empty() {
        let tags: Vec<Value> = col
            .folders
            .iter()
            .map(|f| {
                let mut ext = Map::new();
                if let Some(p) = &f.parent {
                    ext.insert("parent".into(), json!(p));
                }
                if f.name != f.tag {
                    ext.insert("name".into(), json!(f.name));
                }
                let mut t = json!({ "name": f.tag });
                if !ext.is_empty() {
                    t[EXT] = Value::Object(ext);
                }
                t
            })
            .collect();
        doc.insert("tags".into(), Value::Array(tags));
    }
    let written = paths.values().filter_map(Value::as_object).flat_map(|i| i.values());
    let natural: Vec<&Value> = written
        .chain(extra.iter().map(|e| &e["operation"]))
        .map(|op| &op["operationId"])
        .collect();
    let mut ext = Map::new();
    if natural.iter().zip(&order).any(|(a, b)| **a != **b) {
        ext.insert("order".into(), json!(order));
    }
    doc.insert("paths".into(), Value::Object(paths));
    if !schemes.is_empty() {
        doc.insert("components".into(), json!({ "securitySchemes": schemes }));
    }
    if !root_auth.is_empty() {
        ext.insert("auth".into(), Value::Object(root_auth));
    }
    if !extra.is_empty() {
        ext.insert("requests".into(), Value::Array(extra));
    }
    if !ext.is_empty() {
        doc.insert(EXT.into(), Value::Object(ext));
    }
    let doc = Value::Object(doc);
    let invalid = shorten(problems(&doc));
    if !invalid.is_empty() {
        return Err(format!("This collection does not fit OpenAPI:\n- {}", invalid.join("\n- ")));
    }
    serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())
}

/// `Authorization: Bearer x` typed as a header → the auth it stands for.
fn auth_from_header(value: &str) -> (&'static str, Value) {
    let (scheme, rest) = value.split_once(' ').unwrap_or(("", value));
    match scheme.to_ascii_lowercase().as_str() {
        "bearer" => ("bearer", json!({ "token": rest.trim() })),
        "basic" => ("basic", json!({})),
        _ => ("apikey", json!({ "key": "Authorization", "value": value, "in": "header" })),
    }
}

/// Security requirement for an Inpost auth, adding its scheme, plus the values for
/// `x-inpost.auth`: only variable names, never a secret.
fn security_for(auth_type: &str, auth_json: &str, schemes: &mut Map<String, Value>) -> (Vec<Value>, Map<String, Value>) {
    let auth: Value = serde_json::from_str(auth_json).unwrap_or(Value::Null);
    let key = text_of(&auth, "key").unwrap_or_default();
    let loc = if auth["in"] == "query" { "query" } else { "header" };
    let (name, scheme) = match auth_type {
        "bearer" => ("bearerAuth", json!({ "type": "http", "scheme": "bearer" })),
        "basic" => ("basicAuth", json!({ "type": "http", "scheme": "basic" })),
        // Without a name nothing is sent either.
        "apikey" if !key.is_empty() => ("apiKeyAuth", json!({ "type": "apiKey", "in": loc, "name": key })),
        _ => return (Vec::new(), Map::new()),
    };
    let mut unique = name.to_string();
    let mut n = 2;
    while schemes.get(&unique).is_some_and(|s| *s != scheme) {
        unique = format!("{name}{n}");
        n += 1;
    }
    schemes.insert(unique.clone(), scheme);

    // `{{staffToken}}`, `Token {{x}}`, `session={{x}}`; anything else can hold a secret.
    let variable = Regex::new(r"^([A-Za-z]{1,12} |[A-Za-z_-]{1,40}=)?\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}$").expect("static regex");
    let usual = placeholder_auth(auth_type, &key, loc);
    let mut values = Map::new();
    for field in ["token", "username", "password", "value"] {
        if let Some(v) = text_of(&auth, field).filter(|v| variable.is_match(v)) {
            if usual[field] != v.as_str() {
                values.insert(field.into(), json!(v));
            }
        }
    }
    (vec![json!({ unique: [] })], values)
}

/// Rows with the same key together, in order; OpenAPI allows a parameter name only once.
fn group_rows(rows: &[KvRow], ignore_case: bool) -> Vec<Vec<&KvRow>> {
    let mut out: Vec<Vec<&KvRow>> = Vec::new();
    for r in rows.iter().filter(|r| !r.key.is_empty()) {
        let same = |g: &&mut Vec<&KvRow>| {
            g[0].key == r.key || (ignore_case && g[0].key.eq_ignore_ascii_case(&r.key))
        };
        match out.iter_mut().find(same) {
            Some(g) => g.push(r),
            None => out.push(vec![r]),
        }
    }
    out
}

/// Schema + example of a group; unticked rows give no example.
fn schema_and_example(rows: &[&KvRow]) -> (Value, Option<Value>) {
    let on: Vec<&str> = rows.iter().filter(|r| r.enabled).map(|r| r.value.as_str()).collect();
    match on.as_slice() {
        [] => (json!({ "type": "string" }), None),
        [one] => (json!({ "type": "string" }), Some(json!(one))),
        many => (json!({ "type": "array", "items": { "type": "string" } }), Some(json!(many))),
    }
}

fn param_object(loc: &str, rows: &[&KvRow]) -> Value {
    let (schema, example) = schema_and_example(rows);
    let mut p = json!({ "name": rows[0].key, "in": loc, "schema": schema });
    if let Some(d) = rows.iter().find_map(|r| r.description.as_ref()).filter(|d| !d.is_empty()) {
        p["description"] = json!(d);
    }
    if let Some(e) = example {
        p["example"] = e;
    }
    p
}

/// Build a `requestBody` object matching the request's body type, or `None`.
fn request_body_for(req: &ApiRequest, content_type: Option<String>) -> Option<Value> {
    // Empty/none type falls back to json when a raw body exists (legacy rows).
    let body_type = match req.body_type.as_str() {
        "" if req.body.trim().is_empty() => "none",
        "" => "json",
        t => t,
    };
    match body_type {
        "none" => None,
        "urlencoded" | "multipart" => {
            let rows = kv_rows(&req.body_pairs_json).unwrap_or_default();
            let mut props = Map::new();
            let mut example = Map::new();
            let mut required: Vec<&str> = Vec::new();
            for group in group_rows(&rows, false) {
                let key = group[0].key.as_str();
                let (mut schema, value) = schema_and_example(&group);
                if group[0].kind.as_deref() == Some("file") {
                    // The value is a path on this computer: not part of the API.
                    schema = json!({ "type": "string", "format": "binary" });
                    if value.is_some() {
                        required.push(key);
                    }
                } else if let Some(v) = value {
                    example.insert(key.into(), v);
                }
                if let Some(d) = group.iter().find_map(|r| r.description.as_ref()).filter(|d| !d.is_empty()) {
                    schema["description"] = json!(d);
                }
                props.insert(key.into(), schema);
            }
            let mut schema = json!({ "type": "object", "properties": props });
            if !required.is_empty() {
                schema["required"] = json!(required);
            }
            let mut media = json!({ "schema": schema });
            if !example.is_empty() {
                media["example"] = Value::Object(example);
            }
            let name = if body_type == "urlencoded" {
                "application/x-www-form-urlencoded"
            } else {
                "multipart/form-data"
            };
            Some(json!({ "content": { name: media } }))
        }
        "text" => {
            let media = content_type.unwrap_or_else(|| "text/plain".into());
            Some(json!({ "content": { media: { "example": req.body } } }))
        }
        _ => {
            let media = content_type.unwrap_or_else(|| "application/json".into());
            let mut spec = json!({});
            if !req.body.trim().is_empty() {
                let parsed = serde_json::from_str::<Value>(&req.body);
                if matches!(parsed, Ok(Value::String(_))) {
                    spec["schema"] = json!({ "type": "string" });
                }
                match parsed {
                    // `example: null` reads as "no example".
                    Ok(Value::Null) => spec["examples"] = json!({ "body": { "value": null } }),
                    Ok(v) => spec["example"] = v,
                    // Not JSON (comments, unquoted `{{vars}}`): the text itself.
                    Err(_) => spec["example"] = json!(req.body),
                }
            }
            Some(json!({ "content": { media: spec } }))
        }
    }
}

struct UrlParts {
    base: String,
    path: String,
    query: Vec<KvRow>,
}

fn split_url(url: &str) -> UrlParts {
    let spaces = Regex::new(r"\{\{\s*([^{}]*?)\s*\}\}").expect("static regex");
    let url = spaces.replace_all(url.trim(), "{{$1}}");
    let url = url.split('#').next().unwrap_or("");
    let (main, query) = url.split_once('?').unwrap_or((url, ""));
    let host = main.find("://").map_or(0, |i| i + 3);
    let slash = main[host..].find('/').map_or(main.len(), |i| host + i);
    UrlParts {
        base: main[..slash].to_string(),
        path: if slash == main.len() { "/".into() } else { main[slash..].to_string() },
        query: query
            .split('&')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let (k, v) = p.split_once('=').unwrap_or((p, ""));
                row(&crate::curl::percent_decode(k), crate::curl::percent_decode(v), true, None)
            })
            .collect(),
    }
}

/// `{{x}}` and `:x` → OpenAPI's `{x}`; also the names that were environment variables.
fn export_path(path: &str) -> (String, HashSet<String>) {
    let env = Regex::new(r"\{\{([^{}]*)\}\}").expect("static regex");
    let colon = Regex::new(r"/:([A-Za-z_][A-Za-z0-9_]*)").expect("static regex");
    let names = env.captures_iter(path).map(|c| c[1].to_string()).collect();
    let path = env.replace_all(path, "{$1}");
    (colon.replace_all(&path, "/{$1}").into_owned(), names)
}

/// Server Object for a host that is not `{{baseUrl}}`; its variables get their current values.
fn server_object(base: &str, vars: &HashMap<String, String>) -> Value {
    let url = base.replace("{{", "{").replace("}}", "}");
    let names = template_names(&url);
    if names.is_empty() {
        return json!({ "url": url });
    }
    let variables: Map<String, Value> = names
        .into_iter()
        .map(|n| {
            let default = vars.get(&n).cloned().unwrap_or_default();
            (n, json!({ "default": default }))
        })
        .collect();
    json!({ "url": url, "variables": variables })
}

fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    out.trim_matches('_').to_string()
}

#[cfg(test)]
#[path = "openapi_tests.rs"]
mod tests;
