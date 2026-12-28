//! Request scripts: JavaScript in an embedded QuickJS engine. Scripts get the `inpost` object
//! from `script.js` (alias `pm`) and nothing else: no files, network, timers or modules.

use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use hmac::{Hmac, KeyInit, Mac};
use rquickjs::context::EvalOptions;
use rquickjs::{CatchResultExt, CaughtError, Context, Ctx, Exception, Function, Object, Runtime};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::check::TestResult;

const TIME_LIMIT: Duration = Duration::from_secs(5);
const MEMORY_LIMIT: usize = 256 * 1024 * 1024;

type Vars = HashMap<String, String>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body_type: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptResponse<'a> {
    pub status: u16,
    pub status_text: &'a str,
    pub headers: &'a [(String, String)],
    pub body: &'a str,
    pub elapsed_ms: u64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptInput<'a> {
    pub active: &'a Vars,
    pub globals: &'a Vars,
    /// Set by `inpost.variables.set`: they win over the environments and are never saved.
    pub locals: &'a Vars,
    /// Editable when there is no response yet.
    pub request: ScriptRequest,
    pub response: Option<ScriptResponse<'a>>,
}

#[derive(Debug, Default, Deserialize)]
pub struct ScriptOutput {
    /// Environment changes; `None` = removed.
    pub environment: HashMap<String, Option<String>>,
    pub globals: HashMap<String, Option<String>>,
    pub locals: Vars,
    pub request: ScriptRequest,
    pub tests: Vec<TestResult>,
    pub console: Vec<String>,
    /// Why the script stopped. What it did before that is still reported above.
    #[serde(skip)]
    pub error: Option<String>,
}

/// `Err` = the engine itself failed. A failing script is `Ok` with `error` set.
pub fn run(script: &str, name: &str, input: &ScriptInput) -> Result<ScriptOutput, String> {
    let engine = |e: rquickjs::Error| format!("script engine: {e}");
    let input = serde_json::to_string(input).map_err(|e| e.to_string())?;
    let rt = Runtime::new().map_err(engine)?;
    rt.set_memory_limit(MEMORY_LIMIT);
    rt.set_max_stack_size(512 * 1024);
    let deadline = Rc::new(Cell::new(Instant::now() + TIME_LIMIT));
    let limit = deadline.clone();
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > limit.get())));
    let ctx = Context::full(&rt).map_err(engine)?;

    ctx.with(|ctx| {
        let mut api = EvalOptions::default();
        api.filename = Some("inpost-api".into());
        let finish: Function = ctx
            .eval_with_options::<Function, _>(include_str!("script.js"), api)
            .and_then(|start| start.call((input, native(&ctx)?)))
            .catch(&ctx)
            .map_err(|e| format!("script engine: {e}"))?;

        let mut options = EvalOptions::default();
        options.strict = false;
        options.filename = Some(name.to_string());
        let result = ctx.eval_with_options::<(), _>(script, options).catch(&ctx);
        let timed_out = Instant::now() > deadline.get();
        let error = result.err().map(|e| {
            if timed_out {
                format!("stopped after {} seconds", TIME_LIMIT.as_secs())
            } else {
                describe(e, name)
            }
        });

        // Collecting the results runs JavaScript too, so a stopped script needs a moment more.
        deadline.set(Instant::now() + Duration::from_secs(1));
        let collected = finish.call::<_, String>(()).catch(&ctx).map_err(|e| e.to_string());
        match (collected, error) {
            (Ok(json), error) => {
                let mut out: ScriptOutput =
                    serde_json::from_str(&json).map_err(|e| format!("script result: {e}"))?;
                out.error = error;
                Ok(out)
            }
            (Err(_), Some(error)) => Ok(ScriptOutput { error: Some(error), ..Default::default() }),
            (Err(e), None) => Err(format!("script result: {e}")),
        }
    })
}

/// `TypeError: x is not a function (line 3)`
fn describe(e: CaughtError, name: &str) -> String {
    let CaughtError::Exception(ex) = e else {
        return match e {
            CaughtError::Value(v) => match v.as_string().and_then(|s| s.to_string().ok()) {
                Some(s) => s,
                None => "the script threw a value that is not an Error".into(),
            },
            other => other.to_string(),
        };
    };
    let kind: String = ex.get("name").unwrap_or_else(|_| "Error".into());
    let message = ex.message().unwrap_or_default();
    // Frames look like `at fn (name:3:7)`; the innermost one in the user's script is the useful one.
    let line = ex.stack().and_then(|stack| {
        let rest = stack.split_once(&format!("{name}:"))?.1;
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        (!digits.is_empty()).then_some(digits)
    });
    match line {
        Some(line) => format!("{kind}: {message} (line {line})"),
        None => format!("{kind}: {message}"),
    }
}

fn encode(ctx: &Ctx, bytes: &[u8], encoding: &str) -> rquickjs::Result<String> {
    match encoding {
        "hex" => Ok(bytes.iter().map(|b| format!("{b:02x}")).collect()),
        "base64" => Ok(STANDARD.encode(bytes)),
        "base64url" => Ok(URL_SAFE_NO_PAD.encode(bytes)),
        _ => Err(Exception::throw_type(ctx, "encoding must be hex, base64 or base64url")),
    }
}

fn native<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<Object<'js>> {
    let o = Object::new(ctx.clone())?;
    o.set(
        "sha256",
        Function::new(ctx.clone(), |ctx: Ctx<'js>, text: String, encoding: String| {
            encode(&ctx, &Sha256::digest(text.as_bytes()), &encoding)
        })?,
    )?;
    o.set(
        "hmacSha256",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>, key: String, text: String, encoding: String| {
                let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes())
                    .expect("HMAC takes a key of any length");
                mac.update(text.as_bytes());
                encode(&ctx, &mac.finalize().into_bytes(), &encoding)
            },
        )?,
    )?;
    o.set(
        "base64Encode",
        Function::new(ctx.clone(), |text: String| STANDARD.encode(text))?,
    )?;
    o.set(
        "base64Decode",
        Function::new(ctx.clone(), |ctx: Ctx<'js>, text: String| {
            // Both alphabets, padding optional: JWT parts are base64url.
            let plain = text.trim().trim_end_matches('=').replace('+', "-").replace('/', "_");
            URL_SAFE_NO_PAD
                .decode(plain)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .ok_or_else(|| Exception::throw_type(&ctx, "not base64 text"))
        })?,
    )?;
    Ok(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_with(script: &str, body: Option<&str>) -> ScriptOutput {
        let active = HashMap::from([("secret".to_string(), "key".to_string())]);
        let globals = HashMap::from([("region".to_string(), "np".to_string())]);
        let headers = vec![("X-Request-Id".to_string(), "r-1".to_string())];
        run(
            script,
            "script",
            &ScriptInput {
                active: &active,
                globals: &globals,
                locals: &HashMap::new(),
                request: ScriptRequest {
                    method: "POST".into(),
                    url: "{{baseUrl}}/pay".into(),
                    headers: vec![("X-Old".into(), "1".into())],
                    body_type: "json".into(),
                    body: "{\"a\":1}".into(),
                },
                response: body.map(|body| ScriptResponse {
                    status: 201,
                    status_text: "Created",
                    headers: &headers,
                    body,
                    elapsed_ms: 12,
                    size_bytes: body.len() as u64,
                }),
            },
        )
        .unwrap()
    }

    fn ok(script: &str, body: Option<&str>) -> ScriptOutput {
        let out = run_with(script, body);
        assert_eq!(out.error, None, "{script}");
        out
    }

    fn error(script: &str, body: Option<&str>) -> String {
        run_with(script, body).error.expect(script)
    }

    #[test]
    fn pre_request_signs_and_edits() {
        let out = ok(
            r#"
            const body = inpost.request.body.raw;
            inpost.request.headers.upsert("x-old", "2");
            inpost.request.headers.add({ key: "X-Sign", value: inpost.crypto.hmacSha256(inpost.environment.get("secret"), "The quick brown fox jumps over the lazy dog") });
            pm.request.url = pm.request.url + "?r=" + pm.variables.get("region");
            pm.request.method = "PUT";
            pm.request.body.raw = JSON.stringify({ ...JSON.parse(body), b: 2 });
            pm.variables.set("once", 5);
            pm.globals.unset("region");
            console.log("sha", inpost.crypto.sha256("abc"), { n: 1 });
            "#,
            None,
        );
        // Published HMAC-SHA256 and SHA-256 test vectors.
        assert_eq!(
            out.request.headers,
            vec![
                ("x-old".into(), "2".into()),
                (
                    "X-Sign".to_string(),
                    "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8".to_string()
                ),
            ]
        );
        assert_eq!(
            out.console,
            ["sha ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad {\"n\":1}"]
        );
        assert_eq!(out.request.url, "{{baseUrl}}/pay?r=np");
        assert_eq!(out.request.method, "PUT");
        assert_eq!(out.request.body, r#"{"a":1,"b":2}"#);
        assert_eq!(out.locals["once"], "5");
        assert!(out.environment.is_empty());
        assert_eq!(out.globals["region"], None);
    }

    #[test]
    fn post_response_saves_and_tests() {
        let out = ok(
            r#"
            const data = pm.response.json();
            pm.environment.set("token", data.token);
            pm.environment.set("rid", pm.response.headers.get("x-request-id"));
            pm.test("status", () => pm.response.to.have.status(201));
            pm.test("shape", function () {
              pm.expect(data).to.have.property("token").that.is.a("string");
              pm.expect(data.items).to.be.an("array").and.to.have.lengthOf(2);
              pm.expect(data.items).to.eql([1, 2]);
              pm.expect(data.token).to.not.equal("nope");
              pm.expect(pm.response.responseTime).to.be.below(500);
            });
            pm.test("wrong", () => pm.expect(data.token).to.equal("x"));
            pm.test("typo", () => pm.expect(data.token).to.be.truthyish);
            pm.test("async", async () => { pm.expect(1).to.equal(2); });
            "#,
            Some(r#"{"token":"t1","items":[1,2]}"#),
        );
        assert_eq!(out.environment["token"].as_deref(), Some("t1"));
        assert_eq!(out.environment["rid"].as_deref(), Some("r-1"));
        let passed: Vec<_> = out.tests.iter().map(|t| (t.name.as_str(), t.passed)).collect();
        assert_eq!(
            passed,
            [("status", true), ("shape", true), ("wrong", false), ("typo", false), ("async", false)]
        );
        assert_eq!(out.tests[2].message, r#"expected "t1" to equal "x""#);
    }

    #[test]
    fn errors_say_what_and_where() {
        assert_eq!(
            error("\n\npm.sendRequest('x')", None),
            "Error: inpost.sendRequest isn't supported in Inpost scripts (line 3)"
        );
        assert!(error("let x = ;", None).starts_with("SyntaxError:"));
        assert!(error("pm.response.json()", None).contains("only available in the post-response"));
        assert!(error("pm.response.json()", Some("<p>")).contains("not JSON"));
        assert!(error("pm.request.url = 'x'", Some("{}")).contains("already sent"));
        assert!(error("pm.environment.set('id', undefined)", None).contains("undefined"));
        assert!(error("require('fs')", None).contains("require is not defined"));
        // What happened before the error is kept.
        let out = run_with("pm.environment.set('a', 1); console.log('hi'); throw new Error('no')", None);
        assert_eq!(out.environment["a"].as_deref(), Some("1"));
        assert_eq!(out.console, ["hi"]);
        assert_eq!(out.error.as_deref(), Some("Error: no (line 1)"));
    }

    // Separate tests so they wait out the time limit in parallel.
    fn stops(script: &str) -> ScriptOutput {
        let started = Instant::now();
        let out = run_with(script, None);
        assert_eq!(out.error.as_deref(), Some("stopped after 5 seconds"), "{script}");
        assert!(started.elapsed() < TIME_LIMIT * 3);
        out
    }

    #[test]
    fn endless_loop_stops() {
        assert_eq!(stops("console.log('start'); while (true) {}").console, ["start"]);
    }

    #[test]
    fn endless_loop_cannot_be_caught() {
        stops("try { while (true) {} } catch {}");
    }

    #[test]
    fn slow_regex_stops() {
        stops("/(a+)+$/.test('a'.repeat(40) + 'b')");
    }

    #[test]
    fn memory_and_recursion_are_limited() {
        error("const a = []; while (true) a.push('x'.repeat(1e6) + a.length)", None);
        error("(function f() { f() })()", None);
    }

    #[test]
    fn base64_round_trip() {
        let out = ok(
            "console.log(pm.base64.encode('नेपाल'), pm.base64.decode(pm.base64.encode('नेपाल')), pm.base64.decode('eyJhIjoxfQ'))",
            None,
        );
        assert_eq!(out.console, ["4KSo4KWH4KSq4KS+4KSy नेपाल {\"a\":1}"]);
    }
}
