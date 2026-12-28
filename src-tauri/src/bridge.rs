//! Localhost HTTP bridge for MCP stdio proxy.
//! Desktop app must be running; agents talk stdio → session.json → this bridge.

use inpost_core::check::TestResult;
use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use uuid::Uuid;

use crate::db::{mcp_dir, Db, Environment, HistoryEntry, HttpRequest, TreeOrderItem};
use crate::http_exec::{self, SendRequestInput, SendRequestResult};
use inpost_core::envsubst;
use inpost_core::script::{self, ScriptInput, ScriptOutput, ScriptRequest, ScriptResponse};

const LOG_CAP: usize = 200;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpLogEntry {
    pub at: i64,
    pub method: String,
    pub path: String,
    pub status: u16,
    pub detail: Option<String>,
}

pub struct BridgeState {
    pub bridge_url: String,
    pub port: u16,
    #[allow(dead_code)]
    pub token: String,
    logs: Mutex<VecDeque<McpLogEntry>>,
}

impl BridgeState {
    fn push_log(&self, method: String, path: String, status: u16, detail: Option<String>) {
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        if let Ok(mut q) = self.logs.lock() {
            q.push_back(McpLogEntry {
                at,
                method,
                path,
                status,
                detail,
            });
            while q.len() > LOG_CAP {
                q.pop_front();
            }
        }
    }

    pub fn logs(&self) -> Vec<McpLogEntry> {
        self.logs
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }
}

pub fn start(db: Arc<Db>, app: AppHandle) -> Result<Arc<BridgeState>, String> {
    let token = Uuid::new_v4().to_string();
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = server
        .server_addr()
        .to_ip()
        .ok_or_else(|| "expected IP listen addr".to_string())?
        .port();
    let bridge_url = format!("http://127.0.0.1:{port}");
    let auth = format!("Bearer {token}");
    let state = Arc::new(BridgeState {
        bridge_url: bridge_url.clone(),
        port,
        token: token.clone(),
        logs: Mutex::new(VecDeque::new()),
    });

    let db_thread = Arc::clone(&db);
    let auth_thread = auth.clone();
    let state_thread = Arc::clone(&state);
    thread::spawn(move || {
        for request in server.incoming_requests() {
            let _ = handle(&db_thread, &auth_thread, &state_thread, &app, request);
        }
    });

    write_session(&bridge_url, &token)?;
    state.push_log(
        "BOOT".into(),
        "/".into(),
        200,
        Some(format!("bridge listening on {bridge_url}")),
    );
    Ok(state)
}

fn write_session(bridge_url: &str, token: &str) -> Result<(), String> {
    let dir = mcp_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("session.json");
    let body = json!({
        "bridgeUrl": bridge_url,
        "token": token,
    });
    std::fs::write(path, serde_json::to_vec_pretty(&body).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

/// Copy bundled stdio.mjs next to session.json (refreshed each launch).
pub fn install_stdio_bundle(resource_stdio: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !resource_stdio.exists() {
        return Err(format!(
            "stdio.mjs source not found: {}",
            resource_stdio.display()
        ));
    }
    let dir = mcp_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create mcp dir: {e}"))?;
    let dest = dir.join("stdio.mjs");
    std::fs::copy(resource_stdio, &dest)
        .map_err(|e| format!("copy stdio.mjs: {e}"))?;
    Ok(dest)
}

fn unauthorized() -> Response<Cursor<Vec<u8>>> {
    Response::from_string(r#"{"error":"unauthorized"}"#)
        .with_status_code(StatusCode(401))
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap())
}

fn json_ok(v: impl serde::Serialize) -> Response<Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(&v).unwrap_or_else(|_| b"{}".to_vec());
    Response::from_data(body)
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap())
}

fn json_err(status: u16, msg: impl Into<String>) -> Response<Cursor<Vec<u8>>> {
    let body = json!({ "error": msg.into() });
    Response::from_string(body.to_string())
        .with_status_code(StatusCode(status))
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap())
}

fn read_body(request: &mut Request) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    request
        .as_reader()
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

fn check_auth(request: &Request, expected: &str) -> bool {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .map(|h| h.value.as_str() == expected)
        .unwrap_or(false)
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let q = url.split_once('?')?.1;
    q.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (k == key).then(|| v.to_string())
    })
}

fn parse_limit(url: &str, default: i64) -> i64 {
    query_param(url, "limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(default)
}

fn handle(
    db: &Arc<Db>,
    auth: &str,
    state: &BridgeState,
    app: &AppHandle,
    mut request: Request,
) -> Result<(), ()> {
    let method = request.method().clone();
    let url = request.url().to_string();
    let path = url.split('?').next().unwrap_or(&url).to_string();
    let method_s = format!("{method:?}");

    if !check_auth(&request, auth) {
        state.push_log(method_s, path, 401, Some("unauthorized".into()));
        let _ = request.respond(unauthorized());
        return Ok(());
    }

    let response = match (&method, path.as_str()) {
        (&Method::Get, "/v1/health") => json_ok(json!({ "ok": true })),
        (&Method::Get, "/v1/workspaces") => match db.list_workspaces() {
            Ok(v) => json_ok(v),
            Err(e) => json_err(500, e),
        },
        (&Method::Post, "/v1/workspaces") => {
            #[derive(Deserialize)]
            struct Body {
                name: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.create_workspace(b.name) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(500, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/workspaces/") && p.ends_with("/history") => {
            let id = p
                .trim_start_matches("/v1/workspaces/")
                .trim_end_matches("/history");
            match db.list_workspace_history(id.to_string(), parse_limit(&url, 100)) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/history/") => {
            let id = p.trim_start_matches("/v1/history/");
            match db.get_history(id) {
                Ok(Some(v)) => json_ok(v),
                Ok(None) => json_err(404, "not found"),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/requests/") && p.ends_with("/examples") => {
            let id = p
                .trim_start_matches("/v1/requests/")
                .trim_end_matches("/examples");
            match db.list_examples(id) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Post, "/v1/examples") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                history_id: String,
                name: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.save_example(&b.history_id, &b.name) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(400, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Delete, p) if p.starts_with("/v1/examples/") => {
            match db.delete_example(p.trim_start_matches("/v1/examples/")) {
                Ok(()) => json_ok(json!({ "ok": true })),
                Err(e) => json_err(404, e),
            }
        }
        (&Method::Get, "/v1/collections") => {
            let wid = query_param(&url, "workspaceId");
            match db.list_collections(wid) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Post, "/v1/collections") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                name: String,
                workspace_id: String,
                #[serde(default)]
                description: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.create_collection(b.name, b.workspace_id) {
                    Ok(v) => {
                        if b.description.trim().is_empty() {
                            json_ok(v)
                        } else {
                            match db.set_collection_description(&v.id, b.description) {
                                Ok(updated) => json_ok(updated),
                                Err(e) => json_err(500, e),
                            }
                        }
                    }
                    Err(e) => json_err(500, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Patch, p)
            if p.starts_with("/v1/collections/")
                && !p.ends_with("/requests")
                && !p.ends_with("/folders") =>
        {
            let id = p.trim_start_matches("/v1/collections/");
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                description: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.set_collection_description(id, b.description) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(500, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/collections/") && p.ends_with("/requests") => {
            let id = p
                .trim_start_matches("/v1/collections/")
                .trim_end_matches("/requests");
            match db.list_requests(id.to_string()) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/collections/") && p.ends_with("/folders") => {
            let id = p
                .trim_start_matches("/v1/collections/")
                .trim_end_matches("/folders");
            match db.list_folders(id.to_string()) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Post, "/v1/folders") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                collection_id: String,
                parent_id: Option<String>,
                name: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.create_folder(b.collection_id, b.parent_id, b.name) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(500, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Delete, p) if p.starts_with("/v1/folders/") => {
            let id = p.trim_start_matches("/v1/folders/");
            match db.delete_folder(id) {
                Ok(()) => json_ok(json!({ "ok": true })),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Patch, p) if p.starts_with("/v1/folders/") => {
            let id = p.trim_start_matches("/v1/folders/");
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                name: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.rename_folder(id, b.name) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(500, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Put, "/v1/parent-auth") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                kind: String,
                id: String,
                auth_type: String,
                auth_json: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.set_parent_auth(&b.kind, &b.id, &b.auth_type, &b.auth_json) {
                    Ok(()) => json_ok(json!({ "ok": true })),
                    Err(e) => json_err(400, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Post, "/v1/reorder") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                collection_id: String,
                parent_id: Option<String>,
                ordered: Vec<TreeOrderItem>,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(b) => match db.reorder_siblings(b.collection_id, b.parent_id, b.ordered) {
                    Ok(()) => json_ok(json!({ "ok": true })),
                    Err(e) => json_err(400, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/requests/") && p.ends_with("/history") => {
            let id = p
                .trim_start_matches("/v1/requests/")
                .trim_end_matches("/history");
            match db.list_request_history(id.to_string(), parse_limit(&url, 50)) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Get, p) if p.starts_with("/v1/requests/") => {
            let id = p.trim_start_matches("/v1/requests/");
            match db.get_request(id) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(404, e),
            }
        }
        (&Method::Post, "/v1/requests") => match read_body(&mut request).and_then(|b| {
            serde_json::from_slice::<HttpRequest>(&b).map_err(|e| e.to_string())
        }) {
            Ok(mut req) => {
                if req.id.is_empty() {
                    req.id = Uuid::new_v4().to_string();
                }
                match db.upsert_request(req) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(400, e),
                }
            }
            Err(e) => json_err(400, e),
        },
        (&Method::Put, p) if p.starts_with("/v1/requests/") => {
            let id = p.trim_start_matches("/v1/requests/").to_string();
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<HttpRequest>(&b).map_err(|e| e.to_string())
            }) {
                Ok(mut req) => {
                    req.id = id;
                    match db.upsert_request(req) {
                        Ok(v) => json_ok(v),
                        Err(e) => json_err(400, e),
                    }
                }
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Delete, p) if p.starts_with("/v1/requests/") => {
            let id = p.trim_start_matches("/v1/requests/");
            match db.delete_request(id) {
                Ok(()) => json_ok(json!({ "ok": true })),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Get, "/v1/environments") => {
            let wid = query_param(&url, "workspaceId");
            match db.list_environments(wid) {
                Ok(v) => json_ok(v),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Post, "/v1/environments") => match read_body(&mut request).and_then(|b| {
            serde_json::from_slice::<Environment>(&b).map_err(|e| e.to_string())
        }) {
            Ok(mut env) => {
                if env.id.is_empty() {
                    env.id = Uuid::new_v4().to_string();
                }
                match db.upsert_environment(env) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(500, e),
                }
            }
            Err(e) => json_err(400, e),
        }
        (&Method::Post, p) if p.starts_with("/v1/environments/") && p.ends_with("/vars") => {
            // Merge keys into varsJson without replacing the whole map.
            let id = p
                .trim_start_matches("/v1/environments/")
                .trim_end_matches("/vars");
            #[derive(Deserialize)]
            struct Body {
                vars: HashMap<String, String>,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(body) => match db.merge_environment_vars(id, &body.vars) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(400, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Put, p) if p.starts_with("/v1/environments/") => {
            let id = p.trim_start_matches("/v1/environments/").to_string();
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Environment>(&b).map_err(|e| e.to_string())
            }) {
                Ok(mut env) => {
                    env.id = id;
                    match db.upsert_environment(env) {
                        Ok(v) => json_ok(v),
                        Err(e) => json_err(500, e),
                    }
                }
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Delete, p) if p.starts_with("/v1/environments/") => {
            let id = p.trim_start_matches("/v1/environments/");
            match db.delete_environment(id) {
                Ok(()) => json_ok(json!({ "ok": true })),
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Post, p) if p.starts_with("/v1/environments/") && p.ends_with("/activate") => {
            let id = p
                .trim_start_matches("/v1/environments/")
                .trim_end_matches("/activate");
            match db.set_active_environment(id.to_string()) {
                Ok(()) => json_ok(json!({ "ok": true })),
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Get, "/v1/environments/active") => {
            let wid = query_param(&url, "workspaceId");
            match db.list_environments(wid) {
                Ok(envs) => {
                    let active = envs.into_iter().find(|e| e.is_active && !e.is_global);
                    json_ok(active)
                }
                Err(e) => json_err(500, e),
            }
        }
        (&Method::Post, "/v1/run") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                request_id: String,
                environment_id: Option<String>,
                /// One-shot overrides merged into the chosen env for this call only (not persisted).
                /// Extractors still write through to the saved environment afterward.
                #[serde(default)]
                vars: HashMap<String, String>,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(body) => match run_request(
                    db,
                    &body.request_id,
                    body.environment_id.as_deref(),
                    &body.vars,
                ) {
                    Ok(v) => json_ok(v),
                    Err(e) => json_err(400, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Post, "/v1/run-folder") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                folder_id: String,
                environment_id: Option<String>,
                #[serde(default)]
                vars: HashMap<String, String>,
                #[serde(default = "default_true")]
                stop_on_error: bool,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(body) => {
                    match run_sequence(
                        db,
                        RunScope::Folder(&body.folder_id),
                        body.environment_id.as_deref(),
                        &body.vars,
                        body.stop_on_error,
                    ) {
                        Ok(v) => json_ok(v),
                        Err(e) => json_err(400, e),
                    }
                }
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Post, "/v1/run-collection") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                collection_id: String,
                environment_id: Option<String>,
                #[serde(default)]
                vars: HashMap<String, String>,
                #[serde(default = "default_true")]
                stop_on_error: bool,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(body) => {
                    match run_sequence(
                        db,
                        RunScope::Collection(&body.collection_id),
                        body.environment_id.as_deref(),
                        &body.vars,
                        body.stop_on_error,
                    ) {
                        Ok(v) => json_ok(v),
                        Err(e) => json_err(400, e),
                    }
                }
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Post, "/v1/openapi/import") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                spec: String,
                workspace_id: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(body) => {
                    match crate::openapi_ops::import_into_db(db, &body.spec, &body.workspace_id) {
                        Ok(v) => json_ok(v),
                        Err(e) => json_err(400, e),
                    }
                }
                Err(e) => json_err(400, e),
            }
        }
        (&Method::Post, "/v1/openapi/export") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body {
                collection_id: String,
            }
            match read_body(&mut request).and_then(|b| {
                serde_json::from_slice::<Body>(&b).map_err(|e| e.to_string())
            }) {
                Ok(body) => match crate::openapi_ops::export_from_db(db, &body.collection_id) {
                    Ok(v) => json_ok(json!({ "spec": v })),
                    Err(e) => json_err(400, e),
                },
                Err(e) => json_err(400, e),
            }
        }
        _ => json_err(404, format!("not found: {:?} {path}", method)),
    };

    let status = response.status_code().0;
    let detail = if status >= 400 {
        Some(format!("{method_s} {path}"))
    } else {
        None
    };
    state.push_log(method_s, path.clone(), status, detail);
    let _ = request.respond(response);
    if status < 400
        && method != Method::Get
        && path != "/v1/run"
        && path != "/v1/run-folder"
        && path != "/v1/run-collection"
    {
        let _ = app.emit("bridge-changed", json!({ "method": format!("{method:?}"), "path": path }));
    }
    Ok(())
}

fn default_true() -> bool {
    true
}

enum RunScope<'a> {
    Folder(&'a str),
    Collection(&'a str),
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStepResult {
    pub request_id: String,
    pub name: String,
    pub ok: bool,
    pub status: Option<u16>,
    pub status_text: Option<String>,
    pub elapsed_ms: Option<u64>,
    pub resolved_url: Option<String>,
    pub body: Option<String>,
    pub error: Option<String>,
    pub extracted: HashMap<String, String>,
    pub tests: Vec<TestResult>,
    pub console: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSequenceResult {
    pub steps: Vec<RunStepResult>,
    pub extracted: HashMap<String, String>,
    pub stopped_early: bool,
}

/// UI / Tauri entry — same path as MCP `run_folder`.
pub fn run_folder(
    db: &Db,
    folder_id: &str,
    environment_id: Option<&str>,
) -> Result<RunSequenceResult, String> {
    run_sequence(
        db,
        RunScope::Folder(folder_id),
        environment_id,
        &HashMap::new(),
        true,
    )
}

/// UI / Tauri entry — same path as MCP `run_collection`.
pub fn run_collection(
    db: &Db,
    collection_id: &str,
    environment_id: Option<&str>,
) -> Result<RunSequenceResult, String> {
    run_sequence(
        db,
        RunScope::Collection(collection_id),
        environment_id,
        &HashMap::new(),
        true,
    )
}

/// The variables a run reads, and the environments its changes are saved to.
struct RunVars {
    env_id: Option<String>,
    global_id: Option<String>,
    active: HashMap<String, String>,
    global: HashMap<String, String>,
}

impl RunVars {
    fn require_env(self) -> Result<Self, String> {
        match self.env_id {
            Some(_) => Ok(self),
            None => Err("no active environment".into()),
        }
    }

    fn override_with(&mut self, vars: &HashMap<String, String>) {
        for (k, v) in vars {
            if !k.trim().is_empty() {
                self.active.insert(k.clone(), v.clone());
            }
        }
    }
}

fn resolve_env_maps(
    db: &Db,
    workspace_id: &str,
    environment_id: Option<&str>,
) -> Result<RunVars, String> {
    let mut vars = RunVars {
        env_id: None,
        global_id: None,
        active: HashMap::new(),
        global: HashMap::new(),
    };
    for e in db.list_environments(Some(workspace_id.to_string()))? {
        let map: HashMap<String, String> =
            serde_json::from_str(&e.vars_json).unwrap_or_default();
        if e.is_global {
            vars.global = map;
            vars.global_id = Some(e.id);
        } else if environment_id.map(|id| id == e.id).unwrap_or(e.is_active) {
            vars.active = map;
            vars.env_id = Some(e.id);
        }
    }
    match environment_id {
        Some(id) if vars.env_id.is_none() => Err(format!("environment not found: {id}")),
        _ => Ok(vars),
    }
}

/// What the Send button gets back. A failed send still has its history entry.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendOutcome {
    result: Option<SendRequestResult>,
    error: Option<String>,
    extracted: HashMap<String, String>,
    tests: Vec<TestResult>,
    console: Vec<String>,
    history: Option<HistoryEntry>,
}

/// UI Send: same path as MCP `run_request`, but works without an active environment.
pub fn send_request(db: &Db, request_id: &str) -> Result<SendOutcome, String> {
    let req = db.get_request(request_id)?;
    let workspace_id = db
        .workspace_for_collection(&req.collection_id)?
        .ok_or_else(|| "request collection has no workspace".to_string())?;
    let mut vars = resolve_env_maps(db, &workspace_id, None)?;
    let run = execute_and_record(db, &req, &workspace_id, &mut vars)?;
    let (result, error) = match run.result {
        Ok(r) => (Some(r), None),
        Err(e) => (None, Some(e)),
    };
    Ok(SendOutcome {
        result,
        error,
        extracted: run.extracted,
        tests: run.tests,
        console: run.console,
        history: run.history,
    })
}

fn run_request(
    db: &Db,
    request_id: &str,
    environment_id: Option<&str>,
    vars_override: &HashMap<String, String>,
) -> Result<serde_json::Value, String> {
    let req = db.get_request(request_id)?;
    let workspace_id = db
        .workspace_for_collection(&req.collection_id)?
        .ok_or_else(|| "request collection has no workspace".to_string())?;
    let mut vars = resolve_env_maps(db, &workspace_id, environment_id)?.require_env()?;
    vars.override_with(vars_override);
    let run = execute_and_record(db, &req, &workspace_id, &mut vars)?;
    let r = run.result?;
    Ok(json!({
        "status": r.status,
        "statusText": r.status_text,
        "headers": r.headers,
        "body": r.body,
        "bodyPretty": r.body_pretty,
        "sizeBytes": r.size_bytes,
        "elapsedMs": r.elapsed_ms,
        "resolvedUrl": r.resolved_url,
        "sentHeaders": r.sent_headers,
        "extracted": run.extracted,
        "tests": run.tests,
        "console": run.console,
    }))
}

fn run_sequence(
    db: &Db,
    scope: RunScope<'_>,
    environment_id: Option<&str>,
    vars_override: &HashMap<String, String>,
    stop_on_error: bool,
) -> Result<RunSequenceResult, String> {
    let (collection_id, folder_id) = match scope {
        RunScope::Folder(fid) => {
            let folder = db.get_folder(fid)?;
            (folder.collection_id, Some(fid.to_string()))
        }
        RunScope::Collection(cid) => (cid.to_string(), None),
    };
    let reqs = db.list_run_order(&collection_id, folder_id.as_deref())?;
    if reqs.is_empty() {
        return Ok(RunSequenceResult {
            steps: Vec::new(),
            extracted: HashMap::new(),
            stopped_early: false,
        });
    }
    let workspace_id = db
        .workspace_for_collection(&collection_id)?
        .ok_or_else(|| "collection has no workspace".to_string())?;
    let mut vars = resolve_env_maps(db, &workspace_id, environment_id)?.require_env()?;
    vars.override_with(vars_override);
    let mut steps = Vec::new();
    let mut all_extracted = HashMap::new();
    let mut stopped_early = false;
    for req in reqs {
        let Execution { result, extracted, tests, console, .. } =
            execute_and_record(db, &req, &workspace_id, &mut vars)?;
        for (k, v) in &extracted {
            all_extracted.insert(k.clone(), v.clone());
        }
        let step = match result {
            Ok(r) => RunStepResult {
                request_id: req.id.clone(),
                name: req.name.clone(),
                ok: tests.iter().all(|t| t.passed),
                status: Some(r.status),
                status_text: Some(r.status_text),
                elapsed_ms: Some(r.elapsed_ms),
                resolved_url: Some(r.resolved_url),
                body: Some(r.body),
                error: None,
                extracted,
                tests,
                console,
            },
            Err(e) => RunStepResult {
                request_id: req.id.clone(),
                name: req.name.clone(),
                ok: false,
                status: None,
                status_text: None,
                elapsed_ms: None,
                resolved_url: None,
                body: None,
                error: Some(e),
                extracted,
                tests,
                console,
            },
        };
        let failed = !step.ok;
        steps.push(step);
        if failed && stop_on_error {
            stopped_early = true;
            break;
        }
    }
    Ok(RunSequenceResult {
        steps,
        extracted: all_extracted,
        stopped_early,
    })
}

struct Execution {
    result: Result<SendRequestResult, String>,
    /// Variables saved by Extract and by scripts.
    extracted: HashMap<String, String>,
    tests: Vec<TestResult>,
    console: Vec<String>,
    history: Option<HistoryEntry>,
}

/// Run one script and save the variables it changed.
fn run_script(
    db: &Db,
    source: &str,
    name: &str,
    vars: &mut RunVars,
    locals: &HashMap<String, String>,
    request: ScriptRequest,
    response: Option<ScriptResponse>,
) -> Result<ScriptOutput, String> {
    let mut out = script::run(
        source,
        name,
        &ScriptInput { active: &vars.active, globals: &vars.global, locals, request, response },
    )?;
    for (changes, map, env_id) in [
        (&out.environment, &mut vars.active, &vars.env_id),
        (&out.globals, &mut vars.global, &vars.global_id),
    ] {
        if changes.is_empty() {
            continue;
        }
        for (k, v) in changes {
            match v {
                Some(v) => map.insert(k.clone(), v.clone()),
                None => map.remove(k),
            };
        }
        let saved = match env_id {
            Some(id) => db.write_environment_vars(id, changes).map(|_| ()),
            None => Err("no active environment to save variables in".into()),
        };
        if let Err(e) = saved {
            out.error.get_or_insert(e);
        }
    }
    Ok(out)
}

/// Pre-request script → send → tests → Extract → post-response script → history.
fn execute_and_record(
    db: &Db,
    req: &HttpRequest,
    workspace_id: &str,
    vars: &mut RunVars,
) -> Result<Execution, String> {
    let mut req = req.clone();
    let mut headers = inpost_core::httputil::parse_kv_pairs(&req.headers_json);
    let (body_pairs, body_files) = inpost_core::httputil::form_rows(&req.body_pairs_json);
    let path_vars = inpost_core::httputil::parse_kv_pairs(&req.path_vars_json);
    let query_pairs = inpost_core::httputil::parse_kv_pairs(&req.query_json);
    req.url = inpost_core::httputil::apply_query_pairs(&req.url, &query_pairs);
    let auth = db.effective_auth(
        &req.auth_type,
        &req.auth_json,
        &req.collection_id,
        req.folder_id.as_deref(),
    )?;

    let mut extracted = HashMap::new();
    let mut tests = Vec::new();
    let mut console = Vec::new();
    let mut locals = HashMap::new();
    let mut stopped = None;
    let saved_vars = |out: &ScriptOutput| {
        out.environment
            .iter()
            .chain(&out.globals)
            .filter_map(|(k, v)| Some((k.clone(), v.clone()?)))
            .collect::<Vec<_>>()
    };

    if !req.pre_request_script.trim().is_empty() {
        let request = ScriptRequest {
            method: req.method.clone(),
            url: req.url.clone(),
            headers: headers.clone(),
            body_type: req.body_type.clone(),
            body: req.body.clone(),
        };
        let source = req.pre_request_script.clone();
        match run_script(db, &source, "pre-request script", vars, &locals, request, None) {
            Ok(out) => {
                extracted.extend(saved_vars(&out));
                tests.extend(out.tests);
                console.extend(out.console);
                match out.error {
                    Some(e) => stopped = Some(e),
                    None => {
                        locals = out.locals;
                        req.method = out.request.method;
                        req.url = out.request.url;
                        req.body_type = out.request.body_type;
                        req.body = out.request.body;
                        headers = out.request.headers;
                    }
                }
            }
            Err(e) => stopped = Some(e),
        }
    }

    // What the request is sent with; `vars` moves on when the response is processed.
    let mut sent_vars = vars.active.clone();
    sent_vars.extend(locals.clone());
    let sent_global = vars.global.clone();
    let sub = |s: &str| envsubst::substitute(s, &sent_vars, &sent_global);

    let result = match stopped {
        Some(e) => Err(format!("Not sent. Pre-request script: {e}")),
        None => http_exec::send(SendRequestInput {
            method: req.method.clone(),
            url: req.url.clone(),
            headers: headers.clone(),
            body: (!req.body.is_empty()).then(|| req.body.clone()),
            body_type: req.body_type.clone(),
            body_pairs,
            body_files,
            auth_type: auth.auth_type.clone(),
            auth_json: auth.auth_json.clone(),
            path_vars: path_vars.clone(),
            active_vars: sent_vars.clone(),
            global_vars: sent_global.clone(),
        }, db.trust_system_certs()?),
    }
    // The error is all that MCP, history and the response pane keep, so the script's output
    // goes with it.
    .map_err(|e| match console.is_empty() {
        true => e,
        false => format!("{e}\n\nConsole:\n{}", console.join("\n")),
    });

    if let Ok(ref r) = result {
        // Before extractors, so `{{id}}` is the value that was sent, not the one just received.
        tests.extend(r.run_tests(&req.tests_json, &sent_vars, &sent_global));
        let written = inpost_core::extract::apply_extractors(
            &r.body,
            &req.extractors_json,
            &mut vars.active,
        )?;
        if !written.is_empty() {
            let written: HashMap<String, String> = written.into_iter().collect();
            if let Some(id) = &vars.env_id {
                let _ = db.merge_environment_vars(id, &written);
            }
            extracted.extend(written);
        }
        if !req.post_response_script.trim().is_empty() {
            let request = ScriptRequest {
                method: req.method.clone(),
                url: r.resolved_url.clone(),
                headers: r.sent_headers.clone(),
                body_type: req.body_type.clone(),
                body: sub(&req.body),
            };
            let response = ScriptResponse {
                status: r.status,
                status_text: &r.status_text,
                headers: &r.headers,
                body: &r.body,
                elapsed_ms: r.elapsed_ms,
                size_bytes: r.size_bytes,
            };
            let source = &req.post_response_script;
            let error = match run_script(
                db, source, "post-response script", vars, &locals, request, Some(response),
            ) {
                Ok(out) => {
                    extracted.extend(saved_vars(&out));
                    tests.extend(out.tests);
                    console.extend(out.console);
                    out.error
                }
                Err(e) => Some(e),
            };
            // The response is good, so keep it; a failed test marks the run as failed.
            if let Some(message) = error {
                tests.push(TestResult { name: "Post-response script".into(), passed: false, message });
            }
        }
    }

    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let sub_pairs = |raw: &str| -> serde_json::Value {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) else {
            return serde_json::json!([]);
        };
        let Some(arr) = v.as_array() else {
            return v;
        };
        serde_json::Value::Array(
            arr.iter()
                .map(|row| {
                    if let Some(pair) = row.as_array() {
                        if pair.len() >= 2 {
                            let mut next = pair.clone();
                            next[0] =
                                serde_json::Value::String(sub(pair[0].as_str().unwrap_or("")));
                            next[1] =
                                serde_json::Value::String(sub(pair[1].as_str().unwrap_or("")));
                            return serde_json::Value::Array(next);
                        }
                    }
                    if let Some(obj) = row.as_object() {
                        let mut out = obj.clone();
                        if let Some(k) = obj.get("key").and_then(|x| x.as_str()) {
                            out.insert("key".into(), serde_json::Value::String(sub(k)));
                        }
                        if let Some(val) = obj.get("value").and_then(|x| x.as_str()) {
                            out.insert("value".into(), serde_json::Value::String(sub(val)));
                        }
                        return serde_json::Value::Object(out);
                    }
                    row.clone()
                })
                .collect(),
        )
    };
    let request_json = |resolved: &str, sent: Option<&Vec<(String, String)>>| {
        let headers = match sent {
            Some(h) => serde_json::Value::Array(
                h.iter()
                    .map(|(k, v)| serde_json::json!({ "key": k, "value": v, "enabled": true }))
                    .collect(),
            ),
            None => serde_json::Value::Array(
                headers
                    .iter()
                    .map(|(k, v)| json!({ "key": sub(k), "value": sub(v), "enabled": true }))
                    .collect(),
            ),
        };
        Some(
            serde_json::json!({
                "urlTemplate": req.url,
                "resolvedUrl": resolved,
                "headers": headers,
                "body": if req.body.is_empty() {
                    serde_json::Value::Null
                } else {
                    serde_json::Value::String(sub(&req.body))
                },
                "bodyType": req.body_type,
                "bodyPairs": sub_pairs(&req.body_pairs_json),
                "authType": auth.auth_type,
                "authJson": sub(&auth.auth_json),
                "pathVars": sub_pairs(&req.path_vars_json),
            })
            .to_string(),
        )
    };
    let path_vars: Vec<_> = path_vars.iter().map(|(k, v)| (k.clone(), sub(v))).collect();
    let failed_url = sub(&inpost_core::httputil::apply_path_vars(&req.url, &path_vars));
    let entry = match &result {
        Ok(r) => HistoryEntry {
            id: String::new(),
            workspace_id: workspace_id.to_string(),
            request_id: Some(req.id.clone()),
            method: req.method.clone(),
            url: r.resolved_url.clone(),
            status: Some(r.status as i64),
            status_text: Some(r.status_text.clone()),
            elapsed_ms: Some(r.elapsed_ms as i64),
            size_bytes: Some(r.size_bytes as i64),
            error: None,
            body: Some(r.body.clone()),
            body_pretty: r.body_pretty.clone(),
            headers_json: Some(serde_json::to_string(&r.headers).unwrap_or_else(|_| "[]".into())),
            request_json: request_json(&r.resolved_url, Some(&r.sent_headers)),
            example_name: None,
            created_at,
        },
        Err(e) => HistoryEntry {
            id: String::new(),
            workspace_id: workspace_id.to_string(),
            request_id: Some(req.id.clone()),
            method: req.method.clone(),
            url: failed_url.clone(),
            status: None,
            status_text: None,
            elapsed_ms: Some(0),
            size_bytes: Some(0),
            error: Some(e.clone()),
            body: None,
            body_pretty: None,
            headers_json: None,
            request_json: request_json(&failed_url, None),
            example_name: None,
            created_at,
        },
    };
    let history = db.insert_history(entry).ok();
    Ok(Execution { result, extracted, tests, console, history })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_stdio_bundle_errors_on_missing_source() {
        // Regression: install_stdio_bundle used to silently no-op when the
        // resource path didn't exist, leaving session.json present but stdio.mjs
        // missing on Windows installs. It must now surface the failure.
        let bogus = std::path::PathBuf::from("/this/path/does/not/exist/stdio.mjs");
        let err = install_stdio_bundle(&bogus).unwrap_err();
        assert!(
            err.contains("not found"),
            "expected 'not found' in error, got: {err}"
        );
    }

    /// Answers every request with what it received, as JSON.
    fn echo_server() -> String {
        let server = Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.server_addr());
        thread::spawn(move || {
            for mut r in server.incoming_requests() {
                let mut body = String::new();
                r.as_reader().read_to_string(&mut body).unwrap();
                let sign = r
                    .headers()
                    .iter()
                    .find(|h| h.field.equiv("X-Sign"))
                    .map(|h| h.value.to_string());
                let echo = json!({ "method": r.method().to_string(), "url": r.url(), "sign": sign, "body": body });
                let id = Header::from_bytes("X-Request-Id", "r-42").unwrap();
                r.respond(Response::from_string(echo.to_string()).with_header(id)).unwrap();
            }
        });
        url
    }

    struct Fixture {
        db: Db,
        workspace: String,
        collection: String,
        base: String,
    }

    impl Fixture {
        fn new() -> Self {
            let db = crate::db::tests::mem_db();
            let workspace = db.list_workspaces().unwrap()[0].id.clone();
            let collection = db.create_collection("C".into(), workspace.clone()).unwrap().id;
            Fixture { db, workspace, collection, base: echo_server() }
        }

        fn add(&self, name: &str, fields: serde_json::Value) -> HttpRequest {
            let mut row = json!({
                "id": Uuid::new_v4().to_string(), "collectionId": self.collection, "name": name,
                "method": "POST", "url": format!("{}/{name}", self.base), "headersJson": "[]", "body": "",
            });
            row.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            self.db.upsert_request(serde_json::from_value(row).unwrap()).unwrap()
        }

        fn vars(&self, global: bool) -> HashMap<String, String> {
            let vars = resolve_env_maps(&self.db, &self.workspace, None).unwrap();
            if global { vars.global } else { vars.active }
        }
    }

    #[test]
    fn scripts_run_the_same_in_send_and_in_a_sequence() {
        let f = Fixture::new();
        let first = f.add("first", json!({
            "url": format!("{}/first/:id", f.base),
            "pathVarsJson": r#"[{"key":"id","value":"{{once}}"}]"#,
            "queryJson": r#"[{"key":"flag","value":""}]"#,
            "bodyType": "json",
            "body": r#"{"n":"{{once}}"}"#,
            "extractorsJson": r#"[{"key":"method","value":"$.method"}]"#,
            "testsJson": r#"[{"key":"$.sign","value":"signed-7"}]"#,
            "preRequestScript": "pm.variables.set('once', 7); pm.request.headers.upsert('X-Sign', 'signed-{{once}}'); pm.globals.set('g', 1); console.log('pre')",
            "postResponseScript": "pm.environment.set('rid', pm.response.headers.get('X-Request-Id') + pm.environment.get('method')); console.log(pm.request.url); pm.test('body', () => pm.expect(JSON.parse(pm.request.body.raw).n).to.equal('7'))",
        }));
        f.add("second", json!({ "url": format!("{}/second?rid={{{{rid}}}}&once={{{{once}}}}", f.base) }));

        let sent = send_request(&f.db, &first.id).unwrap();
        assert_eq!(sent.error, None);
        assert!(sent.tests.len() == 2 && sent.tests.iter().all(|t| t.passed), "{:?}", sent.tests);
        let body: serde_json::Value = serde_json::from_str(&sent.result.unwrap().body).unwrap();
        assert_eq!(body["url"], "/first/7?flag");
        assert_eq!(body["body"], r#"{"n":"7"}"#);
        assert_eq!(sent.console, ["pre".to_string(), format!("{}/first/7?flag", f.base)]);
        assert_eq!(sent.extracted["rid"], "r-42POST");
        let snapshot = sent.history.unwrap().request_json.unwrap();
        assert!(snapshot.contains("signed-7"), "{snapshot}");
        assert_eq!(f.vars(false)["rid"], "r-42POST");
        assert_eq!(f.vars(true)["g"], "1");
        assert!(!f.vars(false).contains_key("once"));
        // The saved request is untouched.
        assert_eq!(f.db.get_request(&first.id).unwrap().headers_json, "[]");

        let run = run_collection(&f.db, &f.collection, None).unwrap();
        assert!(run.steps.len() == 2 && run.steps.iter().all(|s| s.ok));
        assert_eq!(run.steps[0].console.len(), 2);
        let second = run.steps[1].resolved_url.as_deref().unwrap();
        assert!(second.ends_with("/second?rid=r-42POST&once={{once}}"), "{second}");

        let mcp = run_request(&f.db, &first.id, None, &HashMap::new()).unwrap();
        assert_eq!(mcp["console"][0], "pre");
        assert_eq!(mcp["extracted"]["rid"], "r-42POST");
    }

    #[test]
    fn script_errors_stop_the_send_or_fail_the_run() {
        let f = Fixture::new();
        let pre = f.add("pre", json!({ "preRequestScript": "console.log('why');\npm.sendRequest('x')" }));
        let sent = send_request(&f.db, &pre.id).unwrap();
        assert!(sent.result.is_none());
        let error = sent.error.unwrap();
        assert!(error.starts_with("Not sent. Pre-request script: Error: inpost.sendRequest"), "{error}");
        assert!(error.contains("(line 2)") && error.ends_with("Console:\nwhy"), "{error}");
        assert_eq!(sent.history.unwrap().error, Some(error));
        f.db.delete_request(&pre.id).unwrap();

        // Nothing listens on port 1: the script worked, the send did not.
        let down = f.add("down", json!({ "url": "http://127.0.0.1:1", "preRequestScript": "console.log('why')" }));
        let sent = send_request(&f.db, &down.id).unwrap();
        let error = sent.error.unwrap();
        assert!(!error.starts_with("Not sent") && error.ends_with("\n\nConsole:\nwhy"), "{error}");
        assert_eq!(sent.history.unwrap().error, Some(error));
        f.db.delete_request(&down.id).unwrap();

        f.add("post", json!({ "postResponseScript": "nope()" }));
        f.add("never", json!({}));
        let run = run_collection(&f.db, &f.collection, None).unwrap();
        assert!(run.stopped_early && run.steps.len() == 1 && !run.steps[0].ok);
        assert_eq!(run.steps[0].status, Some(200));
        assert!(run.steps[0].tests[0].message.contains("nope is not defined"));
    }

    #[test]
    fn send_works_without_an_active_environment() {
        let f = Fixture::new();
        for e in f.db.list_environments(Some(f.workspace.clone())).unwrap() {
            if !e.is_global {
                f.db.upsert_environment(Environment { is_active: false, ..e }).unwrap();
            }
        }
        let r = f.add("r", json!({ "postResponseScript": "pm.environment.set('a', 1)" }));
        let sent = send_request(&f.db, &r.id).unwrap();
        assert_eq!(sent.result.unwrap().status, 200);
        assert_eq!(sent.tests[0].message, "no active environment to save variables in");
        assert!(run_request(&f.db, &r.id, None, &HashMap::new()).is_err());
    }
}
