mod bridge;
mod db;
mod http_exec;
mod openapi_ops;
mod titlebar;
mod tray;

use std::collections::HashMap;
use std::sync::Arc;

use db::{
    Collection, Db, Environment, Folder, HistoryEntry, HttpRequest, TreeOrderItem, Workspace,
};
use openapi_ops::OpenApiImportResult;
use tauri::Manager;

#[tauri::command]
fn list_workspaces(state: tauri::State<'_, Arc<Db>>) -> Result<Vec<Workspace>, String> {
    state.list_workspaces()
}

#[tauri::command]
fn create_workspace(
    state: tauri::State<'_, Arc<Db>>,
    name: String,
) -> Result<Workspace, String> {
    state.create_workspace(name)
}

#[tauri::command]
fn rename_workspace(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
    name: String,
) -> Result<Workspace, String> {
    state.rename_workspace(&id, name)
}

#[tauri::command]
fn delete_workspace(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<(), String> {
    state.delete_workspace(&id)
}

#[tauri::command]
fn list_collections(
    state: tauri::State<'_, Arc<Db>>,
    workspace_id: Option<String>,
) -> Result<Vec<Collection>, String> {
    state.list_collections(workspace_id)
}

#[tauri::command]
fn create_collection(
    state: tauri::State<'_, Arc<Db>>,
    name: String,
    workspace_id: String,
) -> Result<Collection, String> {
    state.create_collection(name, workspace_id)
}

#[tauri::command]
fn rename_collection(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
    name: String,
) -> Result<Collection, String> {
    state.rename_collection(&id, name)
}

#[tauri::command]
fn set_collection_description(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
    description: String,
) -> Result<Collection, String> {
    state.set_collection_description(&id, description)
}

#[tauri::command]
fn delete_collection(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<(), String> {
    state.delete_collection(&id)
}

#[tauri::command]
fn list_folders(
    state: tauri::State<'_, Arc<Db>>,
    collection_id: String,
) -> Result<Vec<Folder>, String> {
    state.list_folders(collection_id)
}

#[tauri::command]
fn create_folder(
    state: tauri::State<'_, Arc<Db>>,
    collection_id: String,
    parent_id: Option<String>,
    name: String,
) -> Result<Folder, String> {
    state.create_folder(collection_id, parent_id, name)
}

#[tauri::command]
fn delete_folder(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<(), String> {
    state.delete_folder(&id)
}

#[tauri::command]
fn rename_folder(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
    name: String,
) -> Result<Folder, String> {
    state.rename_folder(&id, name)
}

#[tauri::command]
fn reorder_siblings(
    state: tauri::State<'_, Arc<Db>>,
    collection_id: String,
    parent_id: Option<String>,
    ordered: Vec<TreeOrderItem>,
) -> Result<(), String> {
    state.reorder_siblings(collection_id, parent_id, ordered)
}

#[tauri::command]
fn list_requests(
    state: tauri::State<'_, Arc<Db>>,
    collection_id: String,
) -> Result<Vec<HttpRequest>, String> {
    state.list_requests(collection_id)
}

#[tauri::command]
fn get_request(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<HttpRequest, String> {
    state.get_request(&id)
}

#[tauri::command]
fn upsert_request(
    state: tauri::State<'_, Arc<Db>>,
    request: HttpRequest,
) -> Result<HttpRequest, String> {
    state.upsert_request(request)
}

#[tauri::command]
fn delete_request(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<(), String> {
    state.delete_request(&id)
}

#[tauri::command]
fn list_environments(
    state: tauri::State<'_, Arc<Db>>,
    workspace_id: Option<String>,
) -> Result<Vec<Environment>, String> {
    state.list_environments(workspace_id)
}

#[tauri::command]
fn set_active_environment(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
) -> Result<(), String> {
    state.set_active_environment(id)
}

#[tauri::command]
fn upsert_environment(
    state: tauri::State<'_, Arc<Db>>,
    environment: Environment,
) -> Result<Environment, String> {
    state.upsert_environment(environment)
}

#[tauri::command]
fn delete_environment(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
) -> Result<(), String> {
    state.delete_environment(&id)
}

/// Blocking work on the blocking pool, so the window keeps painting. `command(async)` is not
/// enough: the blocking HTTP client panics when it runs on an async worker.
async fn off_main<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn send_request(
    state: tauri::State<'_, Arc<Db>>,
    request_id: String,
) -> Result<bridge::SendOutcome, String> {
    let db = state.inner().clone();
    off_main(move || bridge::send_request(&db, &request_id)).await
}

/// What closing the window does right now, not just the saved choice (the tray can be unavailable).
#[tauri::command]
fn get_keep_running(app: tauri::AppHandle) -> bool {
    tray::is_on(&app)
}

#[tauri::command]
fn set_keep_running(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Db>>,
    on: bool,
) -> Result<(), String> {
    tray::set(&app, on)?;
    state.set_keep_running(on)
}

#[tauri::command]
fn get_trust_system_certs(state: tauri::State<'_, Arc<Db>>) -> Result<bool, String> {
    state.trust_system_certs()
}

#[tauri::command]
fn set_trust_system_certs(state: tauri::State<'_, Arc<Db>>, on: bool) -> Result<(), String> {
    state.set_trust_system_certs(on)
}

#[tauri::command]
fn resolve_env_maps(
    state: tauri::State<'_, Arc<Db>>,
    workspace_id: String,
) -> Result<(HashMap<String, String>, HashMap<String, String>), String> {
    let envs = state.list_environments(Some(workspace_id))?;
    let mut active = HashMap::new();
    let mut global = HashMap::new();
    for e in envs {
        let map: HashMap<String, String> =
            serde_json::from_str(&e.vars_json).unwrap_or_default();
        if e.is_global {
            global = map;
        } else if e.is_active {
            active = map;
        }
    }
    Ok((active, global))
}

#[tauri::command]
fn get_parent_auth(
    state: tauri::State<'_, Arc<Db>>,
    kind: String,
    id: String,
) -> Result<(String, String), String> {
    state.parent_auth(&kind, &id)
}

#[tauri::command]
fn set_parent_auth(
    state: tauri::State<'_, Arc<Db>>,
    kind: String,
    id: String,
    auth_type: String,
    auth_json: String,
) -> Result<(), String> {
    state.set_parent_auth(&kind, &id, &auth_type, &auth_json)
}

/// Resolve a request's `inherit` auth from its folder chain / collection.
#[tauri::command]
fn effective_auth(
    state: tauri::State<'_, Arc<Db>>,
    auth_type: String,
    auth_json: String,
    collection_id: String,
    folder_id: Option<String>,
) -> Result<db::EffectiveAuth, String> {
    state.effective_auth(&auth_type, &auth_json, &collection_id, folder_id.as_deref())
}

/// Response-pane filter: JSONPath over a JSON body → pretty JSON of the match.
#[tauri::command]
fn json_path_filter(body: String, path: String) -> Result<String, String> {
    let root: serde_json::Value =
        serde_json::from_str(body.trim()).map_err(|_| "response is not JSON".to_string())?;
    let v = inpost_core::extract::json_path_get(&root, &path)?;
    serde_json::to_string_pretty(&v).map_err(|e| e.to_string())
}

#[tauri::command]
fn request_as_curl(input: http_exec::SendRequestInput) -> Result<String, String> {
    http_exec::to_curl(input)
}

#[tauri::command]
fn parse_curl(command: String) -> Result<inpost_core::curl::CurlImport, String> {
    inpost_core::curl::parse_curl(&command)
}

#[tauri::command]
async fn run_folder(
    state: tauri::State<'_, Arc<Db>>,
    folder_id: String,
    environment_id: Option<String>,
) -> Result<bridge::RunSequenceResult, String> {
    let db = state.inner().clone();
    off_main(move || bridge::run_folder(&db, &folder_id, environment_id.as_deref())).await
}

#[tauri::command]
async fn run_collection(
    state: tauri::State<'_, Arc<Db>>,
    collection_id: String,
    environment_id: Option<String>,
) -> Result<bridge::RunSequenceResult, String> {
    let db = state.inner().clone();
    off_main(move || bridge::run_collection(&db, &collection_id, environment_id.as_deref())).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct McpStatus {
    running: bool,
    port: u16,
    bridge_url: String,
    stdio_path: String,
}

#[tauri::command]
fn mcp_stdio_path() -> Result<String, String> {
    Ok(db::mcp_dir().join("stdio.mjs").display().to_string())
}

#[tauri::command]
fn mcp_status(state: tauri::State<'_, Arc<bridge::BridgeState>>) -> Result<McpStatus, String> {
    Ok(McpStatus {
        running: true,
        port: state.port,
        bridge_url: state.bridge_url.clone(),
        stdio_path: db::mcp_dir().join("stdio.mjs").display().to_string(),
    })
}

#[tauri::command]
fn mcp_logs(
    state: tauri::State<'_, Arc<bridge::BridgeState>>,
) -> Result<Vec<bridge::McpLogEntry>, String> {
    Ok(state.logs())
}

#[tauri::command]
async fn import_openapi(
    state: tauri::State<'_, Arc<Db>>,
    spec: String,
    workspace_id: String,
) -> Result<OpenApiImportResult, String> {
    let db = state.inner().clone();
    off_main(move || openapi_ops::import_into_db(&db, &spec, &workspace_id)).await
}

#[derive(serde::Serialize)]
struct PickedFile {
    name: String,
    text: String,
}

/// Choose an OpenAPI file in the system's file dialog. `<input type="file">` would open the
/// web view's own dialog on Linux. `None` = cancelled.
#[tauri::command]
async fn pick_openapi_file(app: tauri::AppHandle) -> Result<Option<PickedFile>, String> {
    use tauri_plugin_dialog::DialogExt;
    off_main(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter("OpenAPI (JSON, YAML)", &["json", "yaml", "yml"])
            .blocking_pick_file();
        let Some(file) = picked else { return Ok(None) };
        let path = file.into_path().map_err(|e| e.to_string())?;
        let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        if size > 100 * 1024 * 1024 {
            return Err("File is larger than 100 MB.".into());
        }
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        Ok(Some(PickedFile {
            name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
            text: String::from_utf8(bytes).map_err(|_| "This is not a text file.".to_string())?,
        }))
    })
    .await
}

/// Export straight to the user's Downloads folder; returns the written path.
#[tauri::command]
fn export_openapi(
    state: tauri::State<'_, Arc<Db>>,
    collection_id: String,
    file_name: String,
) -> Result<String, String> {
    let spec = openapi_ops::export_from_db(&state, &collection_id)?;
    // Prefer XDG Downloads; create ~/Downloads when the dir is missing (common on bare WSL).
    let dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or("No Downloads folder found")?;
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    // Collection names are user input — keep only filesystem-safe chars.
    let stem: String = file_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || " ._-".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = stem.trim().trim_matches('.');
    let stem = if stem.is_empty() { "collection" } else { stem };
    let mut path = dir.join(format!("{stem}.openapi.json"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}).openapi.json"));
        n += 1;
    }
    std::fs::write(&path, spec).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Reveal a file in the system file manager.
///
/// Uses tauri-plugin-opener first (Explorer / Finder / FileManager1+portal).
/// Falls back for environments without a desktop portal — notably WSL, which
/// has no `org.freedesktop.portal.OpenURI` and must open Windows Explorer via
/// `explorer.exe` + `wslpath`.
#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("File not found: {path}"));
    }
    if tauri_plugin_opener::reveal_item_in_dir(&p).is_ok() {
        return Ok(());
    }
    reveal_path_fallback(&p)
}

fn reveal_path_fallback(path: &std::path::Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .args(["-R"])
            .arg(path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            return Ok(());
        }
        return Err("Could not reveal file in Finder".into());
    }
    #[cfg(target_os = "linux")]
    {
        if is_wsl() {
            let win = wsl_to_windows_path(path)?;
            // explorer.exe returns non-zero even on success; just spawn.
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{win}"))
                .spawn()
                .map_err(|e| format!("Could not open Windows Explorer: {e}"))?;
            return Ok(());
        }
        let dir = path.parent().unwrap_or(path);
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|_| {
                "Could not open the folder (no file manager / xdg-open).".to_string()
            })?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = path;
        Err("Reveal is not supported on this platform".into())
    }
}

/// WebKitGTK doesn't restart a crashed web process; the window just stays blank
/// (#4). Reload it, but give up after 3 crashes in a minute so a crash on load
/// can't loop forever.
#[cfg(target_os = "linux")]
fn reload_on_webkit_crash(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|wv| {
        use std::cell::RefCell;
        use std::time::{Duration, Instant};
        use webkit2gtk::{WebProcessTerminationReason, WebViewExt};
        let recent = RefCell::new(Vec::<Instant>::new());
        wv.inner().connect_web_process_terminated(move |view, reason| {
            if reason == WebProcessTerminationReason::TerminatedByApi {
                return;
            }
            let mut r = recent.borrow_mut();
            r.retain(|t| t.elapsed() < Duration::from_secs(60));
            if r.len() >= 3 {
                eprintln!("Inpost: WebKit web process keeps crashing ({reason:?}); not reloading again");
                return;
            }
            r.push(Instant::now());
            eprintln!("Inpost: WebKit web process terminated ({reason:?}); reloading");
            view.reload();
        });
    });
}

#[cfg(target_os = "linux")]
fn is_wsl() -> bool {
    std::fs::read_to_string("/proc/version")
        .map(|v| v.to_ascii_lowercase().contains("microsoft"))
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn wsl_to_windows_path(path: &std::path::Path) -> Result<String, String> {
    let out = std::process::Command::new("wslpath")
        .arg("-w")
        .arg(path)
        .output()
        .map_err(|e| format!("wslpath failed: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "wslpath failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[tauri::command]
fn list_workspace_history(
    state: tauri::State<'_, Arc<Db>>,
    workspace_id: String,
    limit: Option<i64>,
) -> Result<Vec<HistoryEntry>, String> {
    state.list_workspace_history(workspace_id, limit.unwrap_or(100))
}

#[tauri::command]
fn list_request_history(
    state: tauri::State<'_, Arc<Db>>,
    request_id: String,
    limit: Option<i64>,
) -> Result<Vec<HistoryEntry>, String> {
    state.list_request_history(request_id, limit.unwrap_or(50))
}

#[tauri::command]
fn get_history(
    state: tauri::State<'_, Arc<Db>>,
    id: String,
) -> Result<Option<HistoryEntry>, String> {
    state.get_history(&id)
}

#[tauri::command]
fn delete_history(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<(), String> {
    state.delete_history(&id)
}

#[tauri::command]
fn save_example(
    state: tauri::State<'_, Arc<Db>>,
    history_id: String,
    name: String,
) -> Result<HistoryEntry, String> {
    state.save_example(&history_id, &name)
}

#[tauri::command]
fn list_examples(
    state: tauri::State<'_, Arc<Db>>,
    request_id: String,
) -> Result<Vec<HistoryEntry>, String> {
    state.list_examples(&request_id)
}

#[tauri::command]
fn delete_example(state: tauri::State<'_, Arc<Db>>, id: String) -> Result<(), String> {
    state.delete_example(&id)
}

#[tauri::command]
fn clear_request_history(
    state: tauri::State<'_, Arc<Db>>,
    request_id: String,
) -> Result<(), String> {
    state.clear_request_history(&request_id)
}

#[tauri::command]
fn clear_workspace_history(
    state: tauri::State<'_, Arc<Db>>,
    workspace_id: String,
) -> Result<(), String> {
    state.clear_workspace_history(&workspace_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    if cfg!(debug_assertions) {
        let config = context.config_mut();
        config.identifier = db::APP_ID.into();
        for w in &mut config.app.windows {
            w.title.push_str(" Dev");
        }
    }
    tauri::Builder::default()
        // First, so a second launch shows the running app before touching its data or MCP session.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show_window(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|w, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if tray::is_on(w.app_handle()) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
            #[cfg(target_os = "linux")]
            if let tauri::WindowEvent::Focused(true) = event {
                titlebar::hide_hyprland_bar();
            }
        })
        .setup(|app| {
            #[cfg(target_os = "linux")]
            titlebar::hide_hyprland_bar();
            let db = Arc::new(db::open()?);
            let bridge = bridge::start(Arc::clone(&db), app.handle().clone())?;
            eprintln!(
                "Inpost MCP bridge at {} (stdio under {:?})",
                bridge.bridge_url,
                db::mcp_dir()
            );

            let resource = app
                .path()
                .resource_dir()
                .ok()
                .map(|rd| {
                    [
                        rd.join("resources").join("mcp").join("stdio.mjs"),
                        rd.join("mcp").join("stdio.mjs"),
                    ]
                });
            #[cfg(debug_assertions)]
            let dev: Option<std::path::PathBuf> = Some(
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../mcp/dist/stdio.mjs"),
            );
            #[cfg(not(debug_assertions))]
            let dev: Option<std::path::PathBuf> = None;
            let src = resource
                .and_then(|cands| cands.into_iter().find(|p| p.exists()))
                .or_else(|| dev.filter(|p| p.exists()))
                .ok_or_else(|| "stdio.mjs not found in bundled resources".to_string())?;
            if let Err(e) = bridge::install_stdio_bundle(&src) {
                eprintln!("Inpost: MCP stdio install failed: {e}");
            }

            if db.keep_running()? {
                if let Err(e) = tray::set(app.handle(), true) {
                    eprintln!("Inpost: {e}; closing the window will quit");
                }
            }
            app.manage(db);
            app.manage(bridge);
            #[cfg(target_os = "linux")]
            for w in app.webview_windows().values() {
                reload_on_webkit_crash(w);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            titlebar::window_buttons,
            titlebar::toggle_maximize,
            get_keep_running,
            set_keep_running,
            get_trust_system_certs,
            set_trust_system_certs,
            list_workspaces,
            create_workspace,
            rename_workspace,
            delete_workspace,
            list_collections,
            create_collection,
            rename_collection,
            set_collection_description,
            delete_collection,
            list_folders,
            create_folder,
            delete_folder,
            rename_folder,
            reorder_siblings,
            list_requests,
            get_request,
            upsert_request,
            delete_request,
            list_environments,
            set_active_environment,
            upsert_environment,
            delete_environment,
            send_request,
            resolve_env_maps,
            json_path_filter,
            request_as_curl,
            parse_curl,
            get_parent_auth,
            set_parent_auth,
            effective_auth,
            run_folder,
            run_collection,
            mcp_stdio_path,
            mcp_status,
            mcp_logs,
            import_openapi,
            pick_openapi_file,
            export_openapi,
            reveal_path,
            list_workspace_history,
            list_request_history,
            get_history,
            delete_history,
            save_example,
            list_examples,
            delete_example,
            clear_request_history,
            clear_workspace_history,
        ])
        .build(context)
        .expect("error while running tauri application")
        .run(|_app, _event| {
            // Dock icon click while the window is hidden.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                tray::show_window(_app);
            }
        });
}
