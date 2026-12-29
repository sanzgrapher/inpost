//! OpenAPI check: the official JSON Schema for the document's version (`schemas/`, from
//! spec.openapis.org), plus the MUST rules that a JSON Schema cannot express.
//! Export must pass it. Import only shows what it finds, as other API clients do.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use jsonschema::Validator;
use regex::Regex;
use serde_json::Value;

use crate::openapi::{deref, merged_params, METHODS};

const MAX_SHOWN: usize = 5;

// Compiled once: that takes much longer than checking a file.
static V30: LazyLock<Validator> = LazyLock::new(|| compile(include_str!("../schemas/openapi-3.0.json")));
static V31: LazyLock<Validator> = LazyLock::new(|| compile(include_str!("../schemas/openapi-3.1.json")));
static V32: LazyLock<Validator> = LazyLock::new(|| compile(include_str!("../schemas/openapi-3.2.json")));

fn compile(schema: &str) -> Validator {
    let schema: Value = serde_json::from_str(schema).expect("bundled schema is JSON");
    jsonschema::validator_for(&schema).expect("bundled schema compiles")
}

/// Rules that Inpost does not need: import gives the same requests either way.
/// Matches the texts written below and those of the schema.
pub fn is_harmless(problem: &str) -> bool {
    [
        " is not declared as a path parameter",
        "is used more than once",
        "only the parameter names differ",
        "which is not in its variables",
        "\"responses\" is a required property",
        "\"version\" is a required property",
    ]
    .iter()
    .any(|t| problem.ends_with(t))
        // A path key without the slash in front.
        || problem.starts_with("/paths: Additional properties")
}

/// Everything that makes `doc` invalid; empty for a valid OpenAPI 3.0, 3.1 or 3.2 document.
pub fn problems(doc: &Value) -> Vec<String> {
    let version = doc.get("openapi").and_then(Value::as_str).unwrap_or("");
    let validator = match version.split('.').take(2).collect::<Vec<_>>().join(".").as_str() {
        "3.0" => &*V30,
        "3.1" => &*V31,
        "3.2" => &*V32,
        _ => return vec![format!("OpenAPI version \"{version}\" is not 3.0, 3.1 or 3.2")],
    };
    let mut errors: Vec<String> = validator
        .iter_errors(doc)
        .map(|e| {
            let at = e.instance_path().to_string();
            // The message can quote the whole failing object.
            let msg = e.to_string();
            let short: String = msg.chars().take(160).collect();
            let dots = if short.len() < msg.len() { "…" } else { "" };
            format!("{}: {short}{dots}", if at.is_empty() { "/" } else { &at })
        })
        .collect();
    errors.extend(rule_errors(doc));
    errors
}

/// First few items as a list, so a broken file does not fill the screen.
pub fn shorten(mut items: Vec<String>) -> Vec<String> {
    let more = items.len().saturating_sub(MAX_SHOWN);
    items.truncate(MAX_SHOWN);
    if more > 0 {
        items.push(format!("and {more} more"));
    }
    items
}

/// `{name}` expressions of a path or server URL.
pub(crate) fn template_names(s: &str) -> Vec<String> {
    let re = Regex::new(r"\{([^{}]*)\}").expect("static regex");
    re.captures_iter(s).map(|c| c[1].to_string()).collect()
}

/// Path with parameter names removed: `/a/{id}` and `/a/{name}` are the same path.
pub(crate) fn path_shape(path: &str) -> String {
    let re = Regex::new(r"\{[^{}]*\}").expect("static regex");
    re.replace_all(path, "{}").into_owned()
}

fn rule_errors(doc: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    let mut op_ids: HashSet<&str> = HashSet::new();
    let mut shapes: HashMap<String, &str> = HashMap::new();
    let schemes = doc.pointer("/components/securitySchemes");

    server_errors(doc, "/", &mut errors);
    security_errors(doc, schemes, "/", &mut errors);
    let empty = serde_json::Map::new();
    for (path, item) in doc.get("paths").and_then(Value::as_object).unwrap_or(&empty) {
        if !path.starts_with('/') {
            continue; // `x-` extension
        }
        if let Some(other) = shapes.insert(path_shape(path), path) {
            errors.push(format!("{path}: same path as {other}, only the parameter names differ"));
        }
        let item = match deref(doc, item) {
            Ok(v) => v,
            Err(e) => {
                errors.push(format!("{path}: {e}"));
                continue;
            }
        };
        server_errors(item, path, &mut errors);
        for method in METHODS {
            let Some(op) = item.get(*method) else { continue };
            let at = format!("{} {path}", method.to_uppercase());
            server_errors(op, &at, &mut errors);
            security_errors(op, schemes, &at, &mut errors);
            if let Some(id) = op.get("operationId").and_then(Value::as_str) {
                if !op_ids.insert(id) {
                    errors.push(format!("{at}: operationId \"{id}\" is used more than once"));
                }
            }
            if let Some(Err(e)) = op.get("requestBody").map(|b| deref(doc, b)) {
                errors.push(format!("{at}: {e}"));
            }
            let (params, bad_refs) = merged_params(doc, item, op);
            errors.extend(bad_refs.into_iter().map(|e| format!("{at}: {e}")));
            for name in template_names(path) {
                if !params.iter().any(|p| p["in"] == "path" && p["name"] == name.as_str()) {
                    errors.push(format!("{at}: {{{name}}} is not declared as a path parameter"));
                }
            }
        }
    }
    errors
}

fn server_errors(holder: &Value, at: &str, errors: &mut Vec<String>) {
    for s in holder.get("servers").and_then(Value::as_array).into_iter().flatten() {
        let url = s.get("url").and_then(Value::as_str).unwrap_or("");
        for name in template_names(url) {
            if s.get("variables").and_then(|v| v.get(&name)).is_none() {
                errors.push(format!("{at}: server URL {url} uses {{{name}}}, which is not in its variables"));
            }
        }
    }
}

fn security_errors(holder: &Value, schemes: Option<&Value>, at: &str, errors: &mut Vec<String>) {
    for req in holder.get("security").and_then(Value::as_array).into_iter().flatten() {
        for name in req.as_object().into_iter().flat_map(|m| m.keys()) {
            // OpenAPI 3.2 also allows a URI here.
            if !name.contains(['/', '#']) && schemes.and_then(|s| s.get(name)).is_none() {
                errors.push(format!("{at}: security scheme \"{name}\" is not in components.securitySchemes"));
            }
        }
    }
}
