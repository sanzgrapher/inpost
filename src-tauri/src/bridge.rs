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
use crate::http_exec::{self, SendRequestInput};
use inpost_core::envsubst;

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

fn resolve_env_maps(
    db: &Db,
    workspace_id: &str,
    environment_id: Option<&str>,
) -> Result<(String, HashMap<String, String>, HashMap<String, String>), String> {
    let envs = db.list_environments(Some(workspace_id.to_string()))?;
    let mut active = HashMap::new();
    let mut global = HashMap::new();
    let mut env_id = String::new();
    for e in &envs {
        let map: HashMap<String, String> =
            serde_json::from_str(&e.vars_json).unwrap_or_default();
        if e.is_global {
            global = map;
        } else if environment_id.map(|id| id == e.id).unwrap_or(e.is_active) {
            active = map;
            env_id = e.id.clone();
        }
    }
    if env_id.is_empty() {
        return Err(match environment_id {
            Some(id) => format!("environment not found: {id}"),
            None => "no active environment".into(),
        });
    }
    Ok((env_id, active, global))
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
    let (env_id, mut active, global) =
        resolve_env_maps(db, &workspace_id, environment_id)?;
    for (k, v) in vars_override {
        if !k.trim().is_empty() {
            active.insert(k.clone(), v.clone());
        }
    }
    let (result, extracted, tests) = execute_and_record(db, &req, &workspace_id, &env_id, &mut active, &global)?;
    match result {
        Ok(r) => Ok(json!({
            "status": r.status,
            "statusText": r.status_text,
            "headers": r.headers,
            "body": r.body,
            "bodyPretty": r.body_pretty,
            "sizeBytes": r.size_bytes,
            "elapsedMs": r.elapsed_ms,
            "resolvedUrl": r.resolved_url,
            "sentHeaders": r.sent_headers,
            "extracted": extracted,
            "tests": tests,
        })),
        Err(e) => Err(e),
    }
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
    let (env_id, mut active, global) =
        resolve_env_maps(db, &workspace_id, environment_id)?;
    for (k, v) in vars_override {
        if !k.trim().is_empty() {
            active.insert(k.clone(), v.clone());
        }
    }
    let mut steps = Vec::new();
    let mut all_extracted = HashMap::new();
    let mut stopped_early = false;
    for req in reqs {
        let (result, extracted, tests) =
            execute_and_record(db, &req, &workspace_id, &env_id, &mut active, &global)?;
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

fn execute_and_record(
    db: &Db,
    req: &HttpRequest,
    workspace_id: &str,
    environment_id: &str,
    active: &mut HashMap<String, String>,
    global: &HashMap<String, String>,
) -> Result<
    (
        Result<http_exec::SendRequestResult, String>,
        HashMap<String, String>,
        Vec<TestResult>,
    ),
    String,
> {
    let headers = inpost_core::httputil::parse_kv_pairs(&req.headers_json);
    let (body_pairs, body_files) = inpost_core::httputil::form_rows(&req.body_pairs_json);
    let path_vars = inpost_core::httputil::parse_kv_pairs(&req.path_vars_json);
    let query_pairs = inpost_core::httputil::parse_kv_pairs(&req.query_json);
    let url = inpost_core::httputil::apply_query_pairs(&req.url, &query_pairs);
    let auth = db.effective_auth(
        &req.auth_type,
        &req.auth_json,
        &req.collection_id,
        req.folder_id.as_deref(),
    )?;
    let result = http_exec::send(SendRequestInput {
        method: req.method.clone(),
        url,
        headers,
        body: if req.body.is_empty() {
            None
        } else {
            Some(req.body.clone())
        },
        body_type: req.body_type.clone(),
        body_pairs,
        body_files,
        auth_type: auth.auth_type,
        auth_json: auth.auth_json,
        path_vars,
        active_vars: active.clone(),
        global_vars: global.clone(),
    }, db.trust_system_certs()?);

    let mut extracted = HashMap::new();
    let mut tests = Vec::new();
    if let Ok(ref r) = result {
        // Before extractors, so `{{id}}` is the value that was sent, not the one just received.
        tests = r.run_tests(&req.tests_json, active, global);
        let written = inpost_core::extract::apply_extractors(
            &r.body,
            &req.extractors_json,
            active,
        )?;
        if !written.is_empty() {
            extracted = written.iter().cloned().collect();
            let _ = db.merge_environment_vars(environment_id, &extracted);
        }
    }

    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let sub = |s: &str| envsubst::substitute(s, active, global);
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
            None => sub_pairs(&req.headers_json),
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
                "authType": req.auth_type,
                "authJson": sub(&req.auth_json),
                "pathVars": sub_pairs(&req.path_vars_json),
            })
            .to_string(),
        )
    };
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
            url: req.url.clone(),
            status: None,
            status_text: None,
            elapsed_ms: Some(0),
            size_bytes: Some(0),
            error: Some(e.clone()),
            body: None,
            body_pretty: None,
            headers_json: None,
            request_json: request_json(&req.url, None),
            example_name: None,
            created_at,
        },
    };
    let _ = db.insert_history(entry);
    Ok((result, extracted, tests))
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
}