//! Response tests: rows of `key` = what to look at, `value` = what to expect.
//!
//! key: `status` · `time` (ms) · `body` · `header <Name>` · JSONPath (`$.data.id`)
//! value: `200` / `= x` · `!= x` · `< n` `<= n` `> n` `>= n` · `contains x` · `exists` · `missing`
//! (empty = exists; `status` also takes `2xx`). `{{vars}}` in the value are filled in.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::envsubst::substitute;
use crate::extract::json_path_get;
use crate::httputil::kv_rows;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestResult {
    pub name: String,
    pub passed: bool,
    /// Why it failed; empty when passed.
    pub message: String,
}

pub struct Response<'a> {
    pub status: u16,
    pub elapsed_ms: u64,
    pub headers: &'a [(String, String)],
    pub body: &'a str,
}

/// Every enabled row gives a result: one that can't be evaluated fails, never vanishes.
pub fn run_tests(
    tests_json: &str,
    res: &Response,
    active: &HashMap<String, String>,
    global: &HashMap<String, String>,
) -> Vec<TestResult> {
    let rows = match kv_rows(tests_json) {
        Ok(rows) => rows,
        Err(e) => {
            return vec![TestResult {
                name: "tests".into(),
                passed: false,
                message: e,
            }]
        }
    };
    rows.iter()
        .filter(|r| r.enabled && !(r.key.trim().is_empty() && r.value.trim().is_empty()))
        .map(|r| {
            let key = r.key.trim();
            let want = substitute(r.value.trim(), active, global);
            let want = if want.is_empty() { "exists" } else { want.as_str() };
            let outcome = lookup(key, res).and_then(|got| compare(key, got, want));
            TestResult {
                name: format!("{key} {want}"),
                passed: outcome.is_ok(),
                message: outcome.err().unwrap_or_default(),
            }
        })
        .collect()
}

/// `Ok(None)` = not in the response; `Err` = the check itself can't be done.
fn lookup(key: &str, res: &Response) -> Result<Option<Value>, String> {
    let (word, rest) = key.split_once(char::is_whitespace).unwrap_or((key, ""));
    match (word.to_ascii_lowercase().as_str(), rest.trim()) {
        ("status", "") => Ok(Some(res.status.into())),
        ("time", "") => Ok(Some(res.elapsed_ms.into())),
        ("body", "") => Ok((!res.body.is_empty()).then(|| res.body.into())),
        ("header", name) if !name.is_empty() => {
            let all: Vec<&str> = res
                .headers
                .iter()
                .filter(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.as_str())
                .collect();
            Ok((!all.is_empty()).then(|| all.join(", ").into()))
        }
        _ if key.starts_with('$') => {
            let root = serde_json::from_str(res.body.trim())
                .map_err(|_| "response body is not JSON".to_string())?;
            match json_path_get(&root, key) {
                // A wildcard that matched nothing.
                Ok(Value::Array(a)) if a.is_empty() && key.contains('*') => Ok(None),
                Ok(v) => Ok(Some(v)),
                Err(e) if e.starts_with("path not found") => Ok(None),
                Err(e) => Err(e),
            }
        }
        _ => Err("unknown check: use status, time, body, header <Name> or a $.path".into()),
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn compare(key: &str, got: Option<Value>, want: &str) -> Result<(), String> {
    let Some(got) = got else {
        return if want == "missing" {
            Ok(())
        } else {
            Err("not in the response".into())
        };
    };
    let got_text = text(&got);
    let pass = if want == "exists" {
        true
    } else if want == "missing" {
        false
    } else if let Some(x) = want.strip_prefix("contains ") {
        got_text.contains(x.trim())
    } else if let Some(x) = want.strip_prefix("!=") {
        !same(&got, &got_text, x.trim())
    } else if let Some(x) = want.strip_prefix("<=") {
        num(&got_text)? <= num(x)?
    } else if let Some(x) = want.strip_prefix(">=") {
        num(&got_text)? >= num(x)?
    } else if let Some(x) = want.strip_prefix('<') {
        num(&got_text)? < num(x)?
    } else if let Some(x) = want.strip_prefix('>') {
        num(&got_text)? > num(x)?
    } else {
        let x = want.trim_start_matches('=').trim();
        let class = x.to_ascii_lowercase();
        if key.eq_ignore_ascii_case("status") && class.len() == 3 && class.ends_with("xx") {
            got_text[..1] == class[..1]
        } else {
            same(&got, &got_text, x)
        }
    };
    if pass {
        return Ok(());
    }
    let short: String = got_text.chars().take(200).collect();
    let dots = if short.len() < got_text.len() { "…" } else { "" };
    Err(format!("got {short}{dots}"))
}

/// Exact text; decimals also compare as numbers (`1.50` = `1.5`). Integers stay exact, so long ids are safe.
fn same(got: &Value, got_text: &str, want: &str) -> bool {
    got_text == want
        || match (got, serde_json::from_str::<Value>(want)) {
            (Value::Number(a), Ok(Value::Number(b))) if a.is_f64() || b.is_f64() => {
                a.as_f64() == b.as_f64()
            }
            // Objects and arrays: ignore spacing and key order.
            (Value::Object(_) | Value::Array(_), Ok(b)) => *got == b,
            _ => false,
        }
}

fn num(s: &str) -> Result<f64, String> {
    let s = s.trim();
    s.parse().map_err(|_| {
        let short: String = s.chars().take(60).collect();
        format!("{short:?} is not a number")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(key: &str, want: &str) -> TestResult {
        let headers = [("Content-Type".to_string(), "application/json".to_string())];
        let res = Response {
            status: 201,
            elapsed_ms: 120,
            headers: &headers,
            body: r#"{"id":9007199254740993,"price":1.5,"name":"नमस्ते","none":null,"items":[{"id":1},{"id":2}],"empty":[]}"#,
        };
        let vars = HashMap::from([("name".to_string(), "नमस्ते".to_string())]);
        let rows = serde_json::json!([{ "key": key, "value": want }]).to_string();
        run_tests(&rows, &res, &vars, &HashMap::new()).remove(0)
    }

    #[test]
    fn passing_checks() {
        for (k, v) in [
            ("status", "201"),
            ("Status", "2xx"),
            ("status", "< 400"),
            ("time", "<= 120"),
            ("header content-type", "contains json"),
            ("header X-Nope", "missing"),
            ("body", "contains price"),
            ("$.id", "9007199254740993"),
            ("$.id", ""),
            ("$.price", "= 1.50"),
            ("$.name", "{{name}}"),
            ("$.none", "null"),
            ("$.items[1].id", "!= 1"),
            ("$.items[*].id", "[1, 2]"),
            ("$.empty[*].id", "missing"),
            ("$.nope", "missing"),
        ] {
            let r = check(k, v);
            assert!(r.passed, "{r:?}");
        }
    }

    #[test]
    fn failing_checks_say_why() {
        for (k, v, why) in [
            ("status", "200", "got 201"),
            ("status", "4xx", "got 201"),
            ("$.id", "9007199254740992", "got 9007199254740993"),
            ("$.nope", "!= 5", "not in the response"),
            ("$.empty[*].id", "exists", "not in the response"),
            ("$.id", "missing", "got 9007199254740993"),
            ("$.name", "> 3", "is not a number"),
            ("$..id", "missing", "not supported"),
            ("statuz", "200", "unknown check"),
        ] {
            let r = check(k, v);
            assert!(!r.passed && r.message.contains(why), "{r:?}");
        }
    }

    #[test]
    fn rows_are_never_silently_dropped() {
        let res = Response { status: 500, elapsed_ms: 1, headers: &[], body: "<html>" };
        let none = HashMap::new();
        let run = |rows: &str| run_tests(rows, &res, &none, &none);
        assert!(!run("not json")[0].passed);
        assert_eq!(run(r#"[{"key":"$.a","value":"missing"}]"#)[0].message, "response body is not JSON");
        assert!(run(r#"[{"key":"status","value":"200","enabled":false},{"key":"","value":""}]"#).is_empty());
    }
}
