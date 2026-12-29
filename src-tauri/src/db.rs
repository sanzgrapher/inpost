//! Local SQLite — source of truth. No account, no sync required.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub struct Db(pub Mutex<Connection>);

/// `baseUrl` of a new workspace, until the user or an import sets a real one.
pub const SAMPLE_BASE_URL: &str = "https://httpbin.org";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub collection_id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    pub id: String,
    pub collection_id: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub method: String,
    pub url: String,
    pub headers_json: String,
    pub body: String,
    #[serde(default = "default_body_type")]
    pub body_type: String,
    #[serde(default = "default_empty_array")]
    pub body_pairs_json: String,
    #[serde(default = "default_auth_type")]
    pub auth_type: String,
    #[serde(default = "default_empty_object")]
    pub auth_json: String,
    #[serde(default = "default_empty_array")]
    pub path_vars_json: String,
    /// Query params with enabled flags; `url` keeps enabled-only for the wire.
    #[serde(default = "default_empty_array")]
    pub query_json: String,
    /// Post-response extractors: `[{"key":"bookingId","value":"$.data.id","enabled":true}]`.
    /// After a successful JSON response, enabled rows write `key` into the active env from JSONPath `value`.
    #[serde(default = "default_empty_array")]
    pub extractors_json: String,
    /// Response tests: `[{"key":"status","value":"200","enabled":true}]` (see `inpost_core::check`).
    #[serde(default = "default_empty_array")]
    pub tests_json: String,
    /// JavaScript run before sending / after the response (see `inpost_core::script`).
    #[serde(default)]
    pub pre_request_script: String,
    #[serde(default)]
    pub post_response_script: String,
    #[serde(default)]
    pub sort_order: i64,
}

fn default_body_type() -> String {
    "none".into()
}
fn default_auth_type() -> String {
    "none".into()
}
fn default_empty_array() -> String {
    "[]".into()
}
fn default_empty_object() -> String {
    "{}".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub workspace_id: String,
    pub is_global: bool,
    pub is_active: bool,
    pub vars_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub workspace_id: String,
    #[serde(default)]
    pub request_id: Option<String>,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub status: Option<i64>,
    #[serde(default)]
    pub status_text: Option<String>,
    #[serde(default)]
    pub elapsed_ms: Option<i64>,
    #[serde(default)]
    pub size_bytes: Option<i64>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub body_pretty: Option<String>,
    #[serde(default)]
    pub headers_json: Option<String>,
    /// Snapshot of the request that produced this response (headers/body/auth/…).
    #[serde(default)]
    pub request_json: Option<String>,
    /// Set on saved response examples (copies of a run); None for ordinary history.
    #[serde(default)]
    pub example_name: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeOrderItem {
    /// "folder" | "request"
    pub kind: String,
    pub id: String,
}

/// Debug builds (`tauri dev`) get their own identity, so they never touch an installed
/// Inpost's database, MCP session or webview storage. Release must match tauri.conf.json.
pub const APP_ID: &str = if cfg!(debug_assertions) {
    "com.inpost.desktop.dev"
} else {
    "com.inpost.desktop"
};

pub fn data_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(APP_ID)
}

pub fn mcp_dir() -> PathBuf {
    data_dir().join("mcp")
}

pub fn open() -> Result<Db, String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("inpost.db");
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    migrate(&conn)?;
    Ok(Db(Mutex::new(conn)))
}

fn has_column(conn: &Connection, table: &str, col: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for name in rows {
        if name.map_err(|e| e.to_string())? == col {
            return Ok(true);
        }
    }
    Ok(false)
}

fn seed_workspace_envs(conn: &Connection, workspace_id: &str) -> Result<(), String> {
    let gid = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO environments (id, name, workspace_id, is_global, is_active, vars_json)
         VALUES (?1, ?2, ?3, 1, 0, ?4)",
        params![gid, "Global", workspace_id, "{}"],
    )
    .map_err(|e| e.to_string())?;
    let aid = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO environments (id, name, workspace_id, is_global, is_active, vars_json)
         VALUES (?1, ?2, ?3, 0, 1, ?4)",
        params![
            aid,
            "Local",
            workspace_id,
            format!(r#"{{"baseUrl":"{SAMPLE_BASE_URL}"}}"#)
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS collections (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS requests (
          id TEXT PRIMARY KEY,
          collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          method TEXT NOT NULL,
          url TEXT NOT NULL,
          headers_json TEXT NOT NULL DEFAULT '[]',
          body TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS environments (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          is_global INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 0,
          vars_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS folders (
          id TEXT PRIMARY KEY,
          collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
          parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS workspaces (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS request_history (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          request_id TEXT,
          method TEXT NOT NULL,
          url TEXT NOT NULL,
          status INTEGER,
          status_text TEXT,
          elapsed_ms INTEGER,
          size_bytes INTEGER,
          error TEXT,
          body TEXT,
          body_pretty TEXT,
          created_at INTEGER NOT NULL
        );
        ",
    )
    .map_err(|e| e.to_string())?;

    // Older DBs created before request_history existed.
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS request_history (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          request_id TEXT,
          method TEXT NOT NULL,
          url TEXT NOT NULL,
          status INTEGER,
          status_text TEXT,
          elapsed_ms INTEGER,
          size_bytes INTEGER,
          error TEXT,
          body TEXT,
          body_pretty TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_history_workspace
          ON request_history(workspace_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_history_request
          ON request_history(request_id, created_at DESC);
        ",
    )
    .map_err(|e| e.to_string())?;

    if !has_column(conn, "collections", "workspace_id")? {
        conn.execute_batch(
            "ALTER TABLE collections ADD COLUMN workspace_id TEXT REFERENCES workspaces(id);",
        )
        .map_err(|e| e.to_string())?;
    }

    let wn: i64 = conn
        .query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let default_ws = if wn == 0 {
        let wid = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO workspaces (id, name) VALUES (?1, ?2)",
            params![wid, "Personal"],
        )
        .map_err(|e| e.to_string())?;
        wid
    } else {
        conn.query_row(
            "SELECT id FROM workspaces ORDER BY name LIMIT 1",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?
    };
    conn.execute(
        "UPDATE collections SET workspace_id = ?1 WHERE workspace_id IS NULL OR workspace_id = ''",
        params![default_ws],
    )
    .map_err(|e| e.to_string())?;

    if !has_column(conn, "environments", "workspace_id")? {
        conn.execute_batch(
            "ALTER TABLE environments ADD COLUMN workspace_id TEXT REFERENCES workspaces(id);",
        )
        .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "UPDATE environments SET workspace_id = ?1 WHERE workspace_id IS NULL OR workspace_id = ''",
        params![default_ws],
    )
    .map_err(|e| e.to_string())?;

    if !has_column(conn, "requests", "folder_id")? {
        conn.execute_batch(
            "
            ALTER TABLE requests ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
            ALTER TABLE requests ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
            ",
        )
        .map_err(|e| e.to_string())?;
        // Preserve name order as initial sort_order per collection.
        let cids: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT id FROM collections")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        for cid in cids {
            let ids: Vec<String> = {
                let mut stmt = conn
                    .prepare(
                        "SELECT id FROM requests WHERE collection_id = ?1 ORDER BY name",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![cid], |r| r.get(0))
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?
            };
            for (i, id) in ids.iter().enumerate() {
                conn.execute(
                    "UPDATE requests SET sort_order = ?1 WHERE id = ?2",
                    params![i as i64, id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }

    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM collections", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if n == 0 {
        let cid = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO collections (id, name, workspace_id) VALUES (?1, ?2, ?3)",
            params![cid, "Default", default_ws],
        )
        .map_err(|e| e.to_string())?;
        let rid = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO requests (id, collection_id, folder_id, name, method, url, headers_json, body, sort_order)
             VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, 0)",
            params![
                rid,
                cid,
                "Example GET",
                "GET",
                "{{baseUrl}}/get",
                "[]",
                ""
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    // Seed Global + Local for any workspace that has no environments (fresh DB
    // or workspaces created before envs were workspace-scoped).
    {
        let ws_ids: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT id FROM workspaces")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        for wid in ws_ids {
            let en: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM environments WHERE workspace_id = ?1",
                    params![wid],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if en == 0 {
                seed_workspace_envs(conn, &wid)?;
            }
        }
    }

    if !has_column(conn, "requests", "body_type")? {
        conn.execute_batch(
            "
            ALTER TABLE requests ADD COLUMN body_type TEXT NOT NULL DEFAULT 'none';
            ALTER TABLE requests ADD COLUMN body_pairs_json TEXT NOT NULL DEFAULT '[]';
            ALTER TABLE requests ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'none';
            ALTER TABLE requests ADD COLUMN auth_json TEXT NOT NULL DEFAULT '{}';
            ALTER TABLE requests ADD COLUMN path_vars_json TEXT NOT NULL DEFAULT '[]';
            UPDATE requests SET body_type = 'json' WHERE TRIM(body) != '';
            ",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "request_history", "headers_json")? {
        conn.execute_batch(
            "ALTER TABLE request_history ADD COLUMN headers_json TEXT;",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "request_history", "request_json")? {
        conn.execute_batch(
            "ALTER TABLE request_history ADD COLUMN request_json TEXT;",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "request_history", "example_name")? {
        conn.execute_batch("ALTER TABLE request_history ADD COLUMN example_name TEXT;")
            .map_err(|e| e.to_string())?;
    }
    // Examples belong to their request (history outlives it); also fires on the collection cascade.
    conn.execute_batch(
        "CREATE TRIGGER IF NOT EXISTS delete_request_examples AFTER DELETE ON requests BEGIN
           DELETE FROM request_history WHERE request_id = OLD.id AND example_name IS NOT NULL;
         END;",
    )
    .map_err(|e| e.to_string())?;
    if !has_column(conn, "requests", "description")? {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN description TEXT NOT NULL DEFAULT '';",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "collections", "description")? {
        conn.execute_batch(
            "ALTER TABLE collections ADD COLUMN description TEXT NOT NULL DEFAULT '';",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "requests", "query_json")? {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN query_json TEXT NOT NULL DEFAULT '[]';",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "requests", "extractors_json")? {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN extractors_json TEXT NOT NULL DEFAULT '[]';",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "requests", "tests_json")? {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN tests_json TEXT NOT NULL DEFAULT '[]';",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "requests", "pre_request_script")? {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN pre_request_script TEXT NOT NULL DEFAULT '';
             ALTER TABLE requests ADD COLUMN post_response_script TEXT NOT NULL DEFAULT '';",
        )
        .map_err(|e| e.to_string())?;
    }
    // Parent auth: folders inherit by default, collections are the root (none).
    if !has_column(conn, "folders", "auth_type")? {
        conn.execute_batch(
            "ALTER TABLE folders ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'inherit';
             ALTER TABLE folders ADD COLUMN auth_json TEXT NOT NULL DEFAULT '{}';",
        )
        .map_err(|e| e.to_string())?;
    }
    if !has_column(conn, "collections", "auth_type")? {
        conn.execute_batch(
            "ALTER TABLE collections ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'none';
             ALTER TABLE collections ADD COLUMN auth_json TEXT NOT NULL DEFAULT '{}';",
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn parent_auth_table(kind: &str) -> Result<&'static str, String> {
    match kind {
        "collection" => Ok("collections"),
        "folder" => Ok("folders"),
        _ => Err(format!("kind must be collection or folder (got {kind:?})")),
    }
}

/// Auth that actually goes on the wire, plus where it came from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveAuth {
    pub auth_type: String,
    pub auth_json: String,
    /// Name of the folder/collection the auth came from (empty when the request owns it).
    pub source: String,
    /// `folder` | `collection` | `` (request's own auth).
    pub source_kind: String,
    pub source_id: String,
}

fn collect_run_order(
    folders: &[Folder],
    requests: &[HttpRequest],
    parent_id: Option<&str>,
    out: &mut Vec<HttpRequest>,
) {
    #[derive(Clone)]
    enum Sib {
        Folder(String, i64, String),
        Request(usize, i64, String),
    }
    let mut sibs: Vec<Sib> = Vec::new();
    for f in folders {
        if f.parent_id.as_deref() == parent_id {
            sibs.push(Sib::Folder(f.id.clone(), f.sort_order, f.name.clone()));
        }
    }
    for (i, r) in requests.iter().enumerate() {
        if r.folder_id.as_deref() == parent_id {
            sibs.push(Sib::Request(i, r.sort_order, r.name.clone()));
        }
    }
    sibs.sort_by(|a, b| {
        let (sa, na) = match a {
            Sib::Folder(_, s, n) | Sib::Request(_, s, n) => (*s, n.as_str()),
        };
        let (sb, nb) = match b {
            Sib::Folder(_, s, n) | Sib::Request(_, s, n) => (*s, n.as_str()),
        };
        sa.cmp(&sb).then_with(|| na.cmp(nb))
    });
    for s in sibs {
        match s {
            Sib::Folder(id, _, _) => collect_run_order(folders, requests, Some(&id), out),
            Sib::Request(i, _, _) => out.push(requests[i].clone()),
        }
    }
}

fn parent_map(conn: &Connection, collection_id: &str) -> Result<HashMap<String, Option<String>>, String> {
    let mut stmt = conn
        .prepare("SELECT id, parent_id FROM folders WHERE collection_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![collection_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    for row in rows {
        let (id, parent) = row.map_err(|e| e.to_string())?;
        map.insert(id, parent);
    }
    Ok(map)
}

fn sibling_names(
    conn: &Connection,
    collection_id: &str,
    parent_id: Option<&str>,
    exclude_folder: Option<&str>,
    exclude_request: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, name FROM folders
                 WHERE collection_id = ?1 AND (
                   (?2 IS NULL AND parent_id IS NULL) OR parent_id = ?2
                 )",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![collection_id, parent_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, name) = row.map_err(|e| e.to_string())?;
            if exclude_folder == Some(id.as_str()) {
                continue;
            }
            names.push(name);
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, name FROM requests
                 WHERE collection_id = ?1 AND (
                   (?2 IS NULL AND folder_id IS NULL) OR folder_id = ?2
                 )",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![collection_id, parent_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, name) = row.map_err(|e| e.to_string())?;
            if exclude_request == Some(id.as_str()) {
                continue;
            }
            names.push(name);
        }
    }
    Ok(names)
}

fn next_sort_order(
    conn: &Connection,
    collection_id: &str,
    parent_id: Option<&str>,
) -> Result<i64, String> {
    let folder_max: Option<i64> = conn
        .query_row(
            "SELECT MAX(sort_order) FROM folders
             WHERE collection_id = ?1 AND (
               (?2 IS NULL AND parent_id IS NULL) OR parent_id = ?2
             )",
            params![collection_id, parent_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let req_max: Option<i64> = conn
        .query_row(
            "SELECT MAX(sort_order) FROM requests
             WHERE collection_id = ?1 AND (
               (?2 IS NULL AND folder_id IS NULL) OR folder_id = ?2
             )",
            params![collection_id, parent_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(folder_max.unwrap_or(-1).max(req_max.unwrap_or(-1)) + 1)
}

impl Db {
    /// On unless turned off in Settings; lives here (not localStorage) so MCP runs obey it too.
    pub fn trust_system_certs(&self) -> Result<bool, String> {
        self.flag("trustSystemCerts", true)
    }

    /// Closing the window leaves the app (and MCP) running in the tray. Off unless turned on.
    pub fn keep_running(&self) -> Result<bool, String> {
        self.flag("keepRunning", false)
    }

    pub fn set_keep_running(&self, on: bool) -> Result<(), String> {
        self.set_flag("keepRunning", on)
    }

    fn flag(&self, key: &str, default: bool) -> Result<bool, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COALESCE((SELECT value = '1' FROM settings WHERE key = ?1), ?2)",
            params![key, default],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    }

    pub fn set_trust_system_certs(&self, on: bool) -> Result<(), String> {
        self.set_flag("trustSystemCerts", on)
    }

    fn set_flag(&self, key: &str, on: bool) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            params![key, if on { "1" } else { "0" }],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_workspaces(&self) -> Result<Vec<Workspace>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name FROM workspaces ORDER BY name")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Workspace {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn create_workspace(&self, name: String) -> Result<Workspace, String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let taken: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT name FROM workspaces")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let name = inpost_core::tree::unique_sibling_name(&name, &taken);
        conn.execute(
            "INSERT INTO workspaces (id, name) VALUES (?1, ?2)",
            params![id, name],
        )
        .map_err(|e| e.to_string())?;
        seed_workspace_envs(&conn, &id)?;
        Ok(Workspace { id, name })
    }

    pub fn rename_workspace(&self, id: &str, name: String) -> Result<Workspace, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM workspaces WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("workspace not found".into());
        }
        let taken: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT name FROM workspaces WHERE id != ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![id], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let name = inpost_core::tree::unique_sibling_name(&name, &taken);
        conn.execute(
            "UPDATE workspaces SET name = ?1 WHERE id = ?2",
            params![name, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(Workspace {
            id: id.to_string(),
            name,
        })
    }

    /// Deletes a workspace and its collections / folders / requests / history / environments.
    /// Refuses when it would leave zero workspaces.
    pub fn delete_workspace(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if count <= 1 {
            return Err("cannot delete the last workspace".into());
        }
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM workspaces WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("workspace not found".into());
        }
        // FK cascade is not enabled; clean children explicitly.
        conn.execute(
            "DELETE FROM requests WHERE collection_id IN \
             (SELECT id FROM collections WHERE workspace_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM folders WHERE collection_id IN \
             (SELECT id FROM collections WHERE workspace_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM collections WHERE workspace_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM request_history WHERE workspace_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM environments WHERE workspace_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        let n = conn
            .execute("DELETE FROM workspaces WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("workspace not found".into());
        }
        Ok(())
    }

    pub fn list_collections(&self, workspace_id: Option<String>) -> Result<Vec<Collection>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let sql = if workspace_id.is_some() {
            "SELECT id, name, workspace_id, description FROM collections WHERE workspace_id = ?1 ORDER BY name"
        } else {
            "SELECT id, name, workspace_id, description FROM collections ORDER BY name"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let map_row = |r: &rusqlite::Row<'_>| {
            Ok(Collection {
                id: r.get(0)?,
                name: r.get(1)?,
                workspace_id: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                description: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
            })
        };
        let rows = if let Some(wid) = workspace_id {
            stmt.query_map(params![wid], map_row)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        } else {
            stmt.query_map([], map_row)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        Ok(rows)
    }

    pub fn create_collection(
        &self,
        name: String,
        workspace_id: String,
    ) -> Result<Collection, String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let ok: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM workspaces WHERE id = ?1",
                params![workspace_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !ok {
            return Err("workspace not found".into());
        }
        conn.execute(
            "INSERT INTO collections (id, name, workspace_id) VALUES (?1, ?2, ?3)",
            params![id, name, workspace_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(Collection {
            id,
            name,
            workspace_id,
            description: String::new(),
        })
    }

    pub fn rename_collection(&self, id: &str, name: String) -> Result<Collection, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute(
                "UPDATE collections SET name = ?1 WHERE id = ?2",
                params![name, id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("collection not found".into());
        }
        let (workspace_id, description): (String, String) = conn
            .query_row(
                "SELECT workspace_id, description FROM collections WHERE id = ?1",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                        r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    ))
                },
            )
            .map_err(|e| e.to_string())?;
        Ok(Collection {
            id: id.to_string(),
            name,
            workspace_id,
            description,
        })
    }

    pub fn set_collection_description(
        &self,
        id: &str,
        description: String,
    ) -> Result<Collection, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute(
                "UPDATE collections SET description = ?1 WHERE id = ?2",
                params![description, id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("collection not found".into());
        }
        let (name, workspace_id): (String, String) = conn
            .query_row(
                "SELECT name, workspace_id FROM collections WHERE id = ?1",
                params![id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    ))
                },
            )
            .map_err(|e| e.to_string())?;
        Ok(Collection {
            id: id.to_string(),
            name,
            workspace_id,
            description,
        })
    }

    pub fn delete_collection(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute("DELETE FROM collections WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("collection not found".into());
        }
        Ok(())
    }

    /// `kind` = `collection` | `folder` → `(auth_type, auth_json)`.
    pub fn parent_auth(&self, kind: &str, id: &str) -> Result<(String, String), String> {
        let table = parent_auth_table(kind)?;
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            &format!("SELECT auth_type, auth_json FROM {table} WHERE id = ?1"),
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| format!("{kind} not found"))
    }

    pub fn set_parent_auth(
        &self,
        kind: &str,
        id: &str,
        auth_type: &str,
        auth_json: &str,
    ) -> Result<(), String> {
        let table = parent_auth_table(kind)?;
        if !matches!(auth_type, "inherit" | "none" | "bearer" | "basic" | "apikey") {
            return Err(format!("unknown authType {auth_type:?}"));
        }
        serde_json::from_str::<serde_json::Value>(auth_json)
            .map_err(|e| format!("authJson is not JSON: {e}"))?;
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute(
                &format!("UPDATE {table} SET auth_type = ?1, auth_json = ?2 WHERE id = ?3"),
                params![auth_type, auth_json, id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("{kind} not found"));
        }
        Ok(())
    }

    /// Resolve `inherit`: nearest folder up the chain with its own auth, else the collection.
    /// A collection set to `inherit` (or missing) means no auth.
    pub fn effective_auth(
        &self,
        auth_type: &str,
        auth_json: &str,
        collection_id: &str,
        folder_id: Option<&str>,
    ) -> Result<EffectiveAuth, String> {
        if auth_type != "inherit" {
            return Ok(EffectiveAuth {
                auth_type: auth_type.into(),
                auth_json: auth_json.into(),
                source: String::new(),
                source_kind: String::new(),
                source_id: String::new(),
            });
        }
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let mut fid = folder_id.map(str::to_string);
        // Depth cap guards against a corrupted parent cycle.
        for _ in 0..64 {
            let Some(id) = fid else { break };
            let row: Option<(Option<String>, String, String, String)> = conn
                .query_row(
                    "SELECT parent_id, name, auth_type, auth_json FROM folders WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .ok();
            let Some((parent, name, t, j)) = row else { break };
            if t != "inherit" {
                return Ok(EffectiveAuth {
                    auth_type: t,
                    auth_json: j,
                    source: name,
                    source_kind: "folder".into(),
                    source_id: id,
                });
            }
            fid = parent;
        }
        let (name, t, j): (String, String, String) = conn
            .query_row(
                "SELECT name, auth_type, auth_json FROM collections WHERE id = ?1",
                params![collection_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or_default();
        let (auth_type, auth_json) = if t.is_empty() || t == "inherit" {
            ("none".into(), "{}".into())
        } else {
            (t, j)
        };
        Ok(EffectiveAuth {
            auth_type,
            auth_json,
            source: name,
            source_kind: "collection".into(),
            source_id: collection_id.into(),
        })
    }

    pub fn get_folder(&self, id: &str) -> Result<Folder, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, collection_id, parent_id, name, sort_order FROM folders WHERE id = ?1",
            params![id],
            |r| {
                Ok(Folder {
                    id: r.get(0)?,
                    collection_id: r.get(1)?,
                    parent_id: r.get(2)?,
                    name: r.get(3)?,
                    sort_order: r.get(4)?,
                })
            },
        )
        .map_err(|_| "folder not found".to_string())
    }

    pub fn list_folders(&self, collection_id: String) -> Result<Vec<Folder>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, collection_id, parent_id, name, sort_order
                 FROM folders WHERE collection_id = ?1
                 ORDER BY sort_order, name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![collection_id], |r| {
                Ok(Folder {
                    id: r.get(0)?,
                    collection_id: r.get(1)?,
                    parent_id: r.get(2)?,
                    name: r.get(3)?,
                    sort_order: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn create_folder(
        &self,
        collection_id: String,
        parent_id: Option<String>,
        name: String,
    ) -> Result<Folder, String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        if let Some(ref pid) = parent_id {
            let ok: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM folders WHERE id = ?1 AND collection_id = ?2",
                    params![pid, collection_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !ok {
                return Err("parent folder not found".into());
            }
        }
        let taken = sibling_names(
            &conn,
            &collection_id,
            parent_id.as_deref(),
            None,
            None,
        )?;
        let name = inpost_core::tree::unique_sibling_name(&name, &taken);
        let sort_order = next_sort_order(&conn, &collection_id, parent_id.as_deref())?;
        conn.execute(
            "INSERT INTO folders (id, collection_id, parent_id, name, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, collection_id, parent_id, name, sort_order],
        )
        .map_err(|e| e.to_string())?;
        Ok(Folder {
            id,
            collection_id,
            parent_id,
            name,
            sort_order,
        })
    }

    pub fn rename_folder(&self, id: &str, name: String) -> Result<Folder, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let (collection_id, parent_id, sort_order): (String, Option<String>, i64) = conn
            .query_row(
                "SELECT collection_id, parent_id, sort_order FROM folders WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| "folder not found".to_string())?;
        let taken = sibling_names(
            &conn,
            &collection_id,
            parent_id.as_deref(),
            Some(id),
            None,
        )?;
        let name = inpost_core::tree::unique_sibling_name(&name, &taken);
        conn.execute(
            "UPDATE folders SET name = ?1 WHERE id = ?2",
            params![name, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(Folder {
            id: id.to_string(),
            collection_id,
            parent_id,
            name,
            sort_order,
        })
    }

    pub fn delete_folder(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let parent_id: Option<String> = conn
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|_| "folder not found".to_string())?;
        // Promote children to this folder's parent, then delete.
        conn.execute(
            "UPDATE folders SET parent_id = ?1 WHERE parent_id = ?2",
            params![parent_id, id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE requests SET folder_id = ?1 WHERE folder_id = ?2",
            params![parent_id, id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM folders WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_requests(&self, collection_id: String) -> Result<Vec<HttpRequest>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, collection_id, folder_id, name, method, url, headers_json, body, sort_order,
                        body_type, body_pairs_json, auth_type, auth_json, path_vars_json, query_json, description,
                        extractors_json, tests_json, pre_request_script, post_response_script
                 FROM requests WHERE collection_id = ?1
                 ORDER BY sort_order, name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![collection_id], |r| Self::map_request(r))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    fn map_request(r: &rusqlite::Row<'_>) -> rusqlite::Result<HttpRequest> {
        Ok(HttpRequest {
            id: r.get(0)?,
            collection_id: r.get(1)?,
            folder_id: r.get(2)?,
            name: r.get(3)?,
            method: r.get(4)?,
            url: r.get(5)?,
            headers_json: r.get(6)?,
            body: r.get(7)?,
            sort_order: r.get(8)?,
            body_type: r.get(9)?,
            body_pairs_json: r.get(10)?,
            auth_type: r.get(11)?,
            auth_json: r.get(12)?,
            path_vars_json: r.get(13)?,
            query_json: r.get::<_, Option<String>>(14)?.unwrap_or_else(|| "[]".into()),
            description: r.get::<_, Option<String>>(15)?.unwrap_or_default(),
            extractors_json: r
                .get::<_, Option<String>>(16)?
                .unwrap_or_else(|| "[]".into()),
            tests_json: r.get(17)?,
            pre_request_script: r.get(18)?,
            post_response_script: r.get(19)?,
        })
    }

    pub fn upsert_request(&self, mut req: HttpRequest) -> Result<HttpRequest, String> {
        use inpost_core::httputil::normalize_pairs;
        req.headers_json =
            normalize_pairs(&req.headers_json).map_err(|e| format!("headersJson: {e}"))?;
        req.body_pairs_json =
            normalize_pairs(&req.body_pairs_json).map_err(|e| format!("bodyPairsJson: {e}"))?;
        req.path_vars_json =
            normalize_pairs(&req.path_vars_json).map_err(|e| format!("pathVarsJson: {e}"))?;
        req.query_json =
            normalize_pairs(&req.query_json).map_err(|e| format!("queryJson: {e}"))?;
        req.extractors_json =
            normalize_pairs(&req.extractors_json).map_err(|e| format!("extractorsJson: {e}"))?;
        req.tests_json =
            normalize_pairs(&req.tests_json).map_err(|e| format!("testsJson: {e}"))?;
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let existing: Option<(Option<String>, i64)> = conn
            .query_row(
                "SELECT folder_id, sort_order FROM requests WHERE id = ?1",
                params![req.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((fid, so)) = existing {
            // Content saves / MCP updates must not wipe tree placement.
            req.folder_id = fid;
            req.sort_order = so;
        } else {
            if let Some(ref fid) = req.folder_id {
                let ok: bool = conn
                    .query_row(
                        "SELECT COUNT(*) > 0 FROM folders WHERE id = ?1 AND collection_id = ?2",
                        params![fid, req.collection_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !ok {
                    return Err("folder not found".into());
                }
            }
            req.sort_order =
                next_sort_order(&conn, &req.collection_id, req.folder_id.as_deref())?;
        }

        let taken = sibling_names(
            &conn,
            &req.collection_id,
            req.folder_id.as_deref(),
            None,
            Some(&req.id),
        )?;
        req.name = inpost_core::tree::unique_sibling_name(&req.name, &taken);

        conn.execute(
            "INSERT INTO requests (id, collection_id, folder_id, name, method, url, headers_json, body, sort_order,
                                  body_type, body_pairs_json, auth_type, auth_json, path_vars_json, query_json, description,
                                  extractors_json, tests_json, pre_request_script, post_response_script)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
             ON CONFLICT(id) DO UPDATE SET
               collection_id=excluded.collection_id,
               name=excluded.name,
               method=excluded.method,
               url=excluded.url,
               headers_json=excluded.headers_json,
               body=excluded.body,
               body_type=excluded.body_type,
               body_pairs_json=excluded.body_pairs_json,
               auth_type=excluded.auth_type,
               auth_json=excluded.auth_json,
               path_vars_json=excluded.path_vars_json,
               query_json=excluded.query_json,
               description=excluded.description,
               extractors_json=excluded.extractors_json,
               tests_json=excluded.tests_json,
               pre_request_script=excluded.pre_request_script,
               post_response_script=excluded.post_response_script",
            params![
                req.id,
                req.collection_id,
                req.folder_id,
                req.name,
                req.method,
                req.url,
                req.headers_json,
                req.body,
                req.sort_order,
                req.body_type,
                req.body_pairs_json,
                req.auth_type,
                req.auth_json,
                req.path_vars_json,
                req.query_json,
                req.description,
                req.extractors_json,
                req.tests_json,
                req.pre_request_script,
                req.post_response_script,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(req)
    }

    pub fn workspace_for_collection(&self, collection_id: &str) -> Result<Option<String>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT workspace_id FROM collections WHERE id = ?1",
            params![collection_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .map_err(|e| e.to_string())
    }

    pub fn get_request(&self, id: &str) -> Result<HttpRequest, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, collection_id, folder_id, name, method, url, headers_json, body, sort_order,
                    body_type, body_pairs_json, auth_type, auth_json, path_vars_json, query_json, description,
                    extractors_json, tests_json, pre_request_script, post_response_script
             FROM requests WHERE id = ?1",
            params![id],
            Self::map_request,
        )
        .map_err(|e| e.to_string())
    }

    /// Save script variable changes: `Some` sets a key, `None` removes it.
    pub fn write_environment_vars(
        &self,
        environment_id: &str,
        changes: &HashMap<String, Option<String>>,
    ) -> Result<Environment, String> {
        let mut env = self.get_environment(environment_id)?;
        let mut map: HashMap<String, String> =
            serde_json::from_str(&env.vars_json).map_err(|e| format!("environment {}: {e}", env.name))?;
        for (k, v) in changes {
            match v {
                Some(v) => map.insert(k.clone(), v.clone()),
                None => map.remove(k),
            };
        }
        env.vars_json = serde_json::to_string(&map).map_err(|e| e.to_string())?;
        self.upsert_environment(env)
    }

    /// Merge `vars` into an environment's `vars_json` (add/replace keys; never removes others).
    pub fn merge_environment_vars(
        &self,
        environment_id: &str,
        vars: &HashMap<String, String>,
    ) -> Result<Environment, String> {
        let mut env = self.get_environment(environment_id)?;
        let mut map: HashMap<String, String> =
            serde_json::from_str(&env.vars_json).unwrap_or_default();
        for (k, v) in vars {
            if k.trim().is_empty() {
                continue;
            }
            map.insert(k.clone(), v.clone());
        }
        env.vars_json = serde_json::to_string(&map).map_err(|e| e.to_string())?;
        self.upsert_environment(env)
    }

    /// Requests under `folder_id` (None = collection root), depth-first, sibling `sort_order`.
    /// Nested folders are visited in order between request siblings — same as the sidebar tree.
    pub fn list_run_order(
        &self,
        collection_id: &str,
        folder_id: Option<&str>,
    ) -> Result<Vec<HttpRequest>, String> {
        let folders = self.list_folders(collection_id.to_string())?;
        let requests = self.list_requests(collection_id.to_string())?;
        if let Some(fid) = folder_id {
            if !folders.iter().any(|f| f.id == fid) {
                return Err("folder not found".into());
            }
            if folders
                .iter()
                .find(|f| f.id == fid)
                .map(|f| f.collection_id.as_str())
                != Some(collection_id)
            {
                return Err("folder not in collection".into());
            }
        }
        let mut out = Vec::new();
        collect_run_order(&folders, &requests, folder_id, &mut out);
        Ok(out)
    }

    pub fn delete_request(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM requests WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Set parent + sort_order for each item in `ordered` (siblings under `parent_id`).
    pub fn reorder_siblings(
        &self,
        collection_id: String,
        parent_id: Option<String>,
        ordered: Vec<TreeOrderItem>,
    ) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let parents = parent_map(&conn, &collection_id)?;

        if let Some(ref pid) = parent_id {
            if !parents.contains_key(pid) {
                return Err("parent folder not found".into());
            }
        }

        for (i, item) in ordered.iter().enumerate() {
            let sort_order = i as i64;
            match item.kind.as_str() {
                "folder" => {
                    if let Some(ref pid) = parent_id {
                        if inpost_core::tree::would_create_cycle(&item.id, pid, &parents) {
                            return Err("cannot move folder into its descendant".into());
                        }
                    }
                    let n = conn
                        .execute(
                            "UPDATE folders SET parent_id = ?1, sort_order = ?2
                             WHERE id = ?3 AND collection_id = ?4",
                            params![parent_id, sort_order, item.id, collection_id],
                        )
                        .map_err(|e| e.to_string())?;
                    if n == 0 {
                        return Err(format!("folder not found: {}", item.id));
                    }
                }
                "request" => {
                    let n = conn
                        .execute(
                            "UPDATE requests SET folder_id = ?1, sort_order = ?2
                             WHERE id = ?3 AND collection_id = ?4",
                            params![parent_id, sort_order, item.id, collection_id],
                        )
                        .map_err(|e| e.to_string())?;
                    if n == 0 {
                        return Err(format!("request not found: {}", item.id));
                    }
                }
                other => return Err(format!("unknown kind: {other}")),
            }
        }
        Ok(())
    }

    pub fn get_environment(&self, id: &str) -> Result<Environment, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, name, workspace_id, is_global, is_active, vars_json FROM environments WHERE id = ?1",
            params![id],
            |r| {
                Ok(Environment {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    workspace_id: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    is_global: r.get::<_, i64>(3)? != 0,
                    is_active: r.get::<_, i64>(4)? != 0,
                    vars_json: r.get(5)?,
                })
            },
        )
        .map_err(|_| "environment not found".to_string())
    }

    pub fn list_environments(
        &self,
        workspace_id: Option<String>,
    ) -> Result<Vec<Environment>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let sql = if workspace_id.is_some() {
            "SELECT id, name, workspace_id, is_global, is_active, vars_json FROM environments \
             WHERE workspace_id = ?1 ORDER BY is_global DESC, name"
        } else {
            "SELECT id, name, workspace_id, is_global, is_active, vars_json FROM environments \
             ORDER BY is_global DESC, name"
        };
        let map_row = |r: &rusqlite::Row| -> rusqlite::Result<Environment> {
            Ok(Environment {
                id: r.get(0)?,
                name: r.get(1)?,
                workspace_id: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                is_global: r.get::<_, i64>(3)? != 0,
                is_active: r.get::<_, i64>(4)? != 0,
                vars_json: r.get(5)?,
            })
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = if let Some(wid) = workspace_id {
            stmt.query_map(params![wid], map_row)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
        } else {
            stmt.query_map([], map_row)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
        };
        rows.map_err(|e| e.to_string())
    }

    pub fn set_active_environment(&self, id: String) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let workspace_id: String = conn
            .query_row(
                "SELECT workspace_id FROM environments WHERE id = ?1 AND is_global = 0",
                params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .map_err(|_| "environment not found".to_string())?
            .unwrap_or_default();
        if workspace_id.is_empty() {
            return Err("environment has no workspace".into());
        }
        conn.execute(
            "UPDATE environments SET is_active = 0 WHERE workspace_id = ?1 AND is_global = 0",
            params![workspace_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE environments SET is_active = 1 WHERE id = ?1 AND is_global = 0",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_environment(&self, env: Environment) -> Result<Environment, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        if env.workspace_id.is_empty() {
            return Err("workspaceId is required".into());
        }
        if env.is_active && !env.is_global {
            conn.execute(
                "UPDATE environments SET is_active = 0 WHERE workspace_id = ?1 AND is_global = 0",
                params![env.workspace_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO environments (id, name, workspace_id, is_global, is_active, vars_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name,
               workspace_id=excluded.workspace_id,
               is_global=excluded.is_global,
               is_active=excluded.is_active,
               vars_json=excluded.vars_json",
            params![
                env.id,
                env.name,
                env.workspace_id,
                env.is_global as i64,
                env.is_active as i64,
                env.vars_json
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(env)
    }

    pub fn delete_environment(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let (is_global, was_active, workspace_id): (i64, i64, String) = conn
            .query_row(
                "SELECT is_global, is_active, workspace_id FROM environments WHERE id = ?1",
                params![id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    ))
                },
            )
            .map_err(|_| "environment not found".to_string())?;
        if is_global != 0 {
            return Err("cannot delete the global environment".into());
        }
        conn.execute("DELETE FROM environments WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        if was_active != 0 && !workspace_id.is_empty() {
            let _ = conn.execute(
                "UPDATE environments SET is_active = 1
                 WHERE id = (
                   SELECT id FROM environments
                   WHERE workspace_id = ?1 AND is_global = 0
                   ORDER BY name LIMIT 1
                 )",
                params![workspace_id],
            );
        }
        Ok(())
    }

    pub fn insert_history(&self, mut entry: HistoryEntry) -> Result<HistoryEntry, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        if entry.id.is_empty() {
            entry.id = Uuid::new_v4().to_string();
        }
        // ponytail: cap stored bodies at 256 KiB; upgrade = blob/file offload
        const MAX: usize = 256 * 1024;
        fn cap(b: &mut String) -> bool {
            let over = b.len() > MAX;
            if over {
                // truncate() panics inside a multi-byte character.
                b.truncate(b.floor_char_boundary(MAX));
                b.push_str("\n…[truncated]");
            }
            over
        }
        entry.body.as_mut().map(cap);
        entry.body_pretty.as_mut().map(cap);
        if let Some(ref mut snap) = entry.request_json {
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(snap) {
                if let Some(serde_json::Value::String(b)) = v.get_mut("body") {
                    if cap(b) {
                        *snap = v.to_string();
                    }
                }
            }
        }
        conn.execute(
            "INSERT INTO request_history
             (id, workspace_id, request_id, method, url, status, status_text,
              elapsed_ms, size_bytes, error, body, body_pretty, created_at, headers_json, request_json, example_name)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![
                entry.id,
                entry.workspace_id,
                entry.request_id,
                entry.method,
                entry.url,
                entry.status,
                entry.status_text,
                entry.elapsed_ms,
                entry.size_bytes,
                entry.error,
                entry.body,
                entry.body_pretty,
                entry.created_at,
                entry.headers_json,
                entry.request_json,
                entry.example_name,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(entry)
    }

    fn map_history(r: &rusqlite::Row<'_>) -> rusqlite::Result<HistoryEntry> {
        Ok(HistoryEntry {
            id: r.get(0)?,
            workspace_id: r.get(1)?,
            request_id: r.get(2)?,
            method: r.get(3)?,
            url: r.get(4)?,
            status: r.get(5)?,
            status_text: r.get(6)?,
            elapsed_ms: r.get(7)?,
            size_bytes: r.get(8)?,
            error: r.get(9)?,
            body: r.get(10)?,
            body_pretty: r.get(11)?,
            created_at: r.get(12)?,
            headers_json: r.get(13)?,
            request_json: r.get(14)?,
            example_name: r.get(15)?,
        })
    }

    const HISTORY_COLS: &'static str = "id, workspace_id, request_id, method, url, status, status_text,
                        elapsed_ms, size_bytes, error, body, body_pretty, created_at, headers_json, request_json, example_name";

    pub fn get_history(&self, id: &str) -> Result<Option<HistoryEntry>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT {} FROM request_history WHERE id = ?1",
            Self::HISTORY_COLS.replace('\n', " ")
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(params![id], Self::map_history)
            .map_err(|e| e.to_string())?;
        rows.next().transpose().map_err(|e| e.to_string())
    }

    pub fn list_workspace_history(
        &self,
        workspace_id: String,
        limit: i64,
    ) -> Result<Vec<HistoryEntry>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let lim = limit.clamp(1, 200);
        let sql = format!(
            "SELECT {} FROM request_history WHERE workspace_id = ?1 AND example_name IS NULL ORDER BY created_at DESC LIMIT ?2",
            Self::HISTORY_COLS.replace('\n', " ")
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![workspace_id, lim], Self::map_history)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn list_request_history(
        &self,
        request_id: String,
        limit: i64,
    ) -> Result<Vec<HistoryEntry>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let lim = limit.clamp(1, 100);
        let sql = format!(
            "SELECT {} FROM request_history WHERE request_id = ?1 AND example_name IS NULL ORDER BY created_at DESC LIMIT ?2",
            Self::HISTORY_COLS.replace('\n', " ")
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![request_id, lim], Self::map_history)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn delete_history(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM request_history WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_request_history(&self, request_id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM request_history WHERE request_id = ?1 AND example_name IS NULL",
            params![request_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Copy a run into a named example of the same request; clearing history leaves it alone.
    pub fn save_example(&self, history_id: &str, name: &str) -> Result<HistoryEntry, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("example name is empty".into());
        }
        let mut entry = self.get_history(history_id)?.ok_or("history entry not found")?;
        if entry.error.is_some() {
            return Err("this run has no response to save".into());
        }
        let request_id = entry.request_id.clone().ok_or("this run has no saved request")?;
        self.get_request(&request_id)?;
        entry.id = Uuid::new_v4().to_string();
        entry.example_name = Some(name.to_string());
        self.insert_history(entry)
    }

    pub fn list_examples(&self, request_id: &str) -> Result<Vec<HistoryEntry>, String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT {} FROM request_history WHERE request_id = ?1 AND example_name IS NOT NULL
             ORDER BY example_name COLLATE NOCASE, created_at",
            Self::HISTORY_COLS.replace('\n', " ")
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![request_id], Self::map_history)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// Deletes examples only, so an id mix-up can't remove history.
    pub fn delete_example(&self, id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute(
                "DELETE FROM request_history WHERE id = ?1 AND example_name IS NOT NULL",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("example not found".into());
        }
        Ok(())
    }

    pub fn clear_workspace_history(&self, workspace_id: &str) -> Result<(), String> {
        let conn = self.0.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM request_history WHERE workspace_id = ?1 AND example_name IS NULL",
            params![workspace_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn mem_db() -> Db {
        let conn = Connection::open_in_memory().expect("mem");
        migrate(&conn).expect("migrate");
        Db(Mutex::new(conn))
    }

    #[test]
    fn trust_system_certs_defaults_on_and_persists() {
        let db = mem_db();
        assert!(db.trust_system_certs().unwrap());
        db.set_trust_system_certs(false).unwrap();
        assert!(!db.trust_system_certs().unwrap());
        db.set_trust_system_certs(true).unwrap();
        assert!(db.trust_system_certs().unwrap());
        assert!(!db.keep_running().unwrap());
        db.set_keep_running(true).unwrap();
        assert!(db.keep_running().unwrap());
    }

    #[test]
    fn delete_workspace_cascades_and_keeps_one() {
        let db = mem_db();
        let ws1 = db.list_workspaces().unwrap()[0].id.clone();
        let ws2 = db.create_workspace("Scratch".into()).unwrap();
        let col = db
            .create_collection("C".into(), ws2.id.clone())
            .unwrap();
        let folder = db
            .create_folder(col.id.clone(), None, "F".into())
            .unwrap();
        db.upsert_request(HttpRequest {
            id: Uuid::new_v4().to_string(),
            collection_id: col.id.clone(),
            folder_id: Some(folder.id.clone()),
            name: "R".into(),
            description: String::new(),
            method: "GET".into(),
            url: "https://example.com".into(),
            headers_json: "[]".into(),
            body: String::new(),
            body_type: "none".into(),
            body_pairs_json: "[]".into(),
            auth_type: "none".into(),
            auth_json: "{}".into(),
            path_vars_json: "{}".into(),
            query_json: "[]".into(),
            extractors_json: "[]".into(),
            tests_json: r#"[{"key":"status","value":"200"}]"#.into(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            sort_order: 0,
        })
        .unwrap();
        db.insert_history(HistoryEntry {
            id: Uuid::new_v4().to_string(),
            workspace_id: ws2.id.clone(),
            request_id: None,
            method: "GET".into(),
            url: "https://example.com".into(),
            status: Some(200),
            status_text: Some("OK".into()),
            elapsed_ms: Some(1),
            size_bytes: Some(0),
            error: None,
            body: None,
            body_pretty: None,
            headers_json: None,
            request_json: None,
            example_name: None,
            created_at: 1,
        })
        .unwrap();

        assert!(!db
            .list_environments(Some(ws2.id.clone()))
            .unwrap()
            .is_empty());
        db.delete_workspace(&ws2.id).unwrap();
        assert_eq!(db.list_workspaces().unwrap().len(), 1);
        assert!(db.list_collections(Some(ws2.id.clone())).unwrap().is_empty());
        assert!(db
            .list_workspace_history(ws2.id.clone(), 10)
            .unwrap()
            .is_empty());
        assert!(db
            .list_environments(Some(ws2.id.clone()))
            .unwrap()
            .is_empty());
        assert_eq!(
            db.delete_workspace(&ws1).unwrap_err(),
            "cannot delete the last workspace"
        );
    }

    #[test]
    fn inherit_auth_walks_folders_then_collection() {
        let db = mem_db();
        let ws = db.list_workspaces().unwrap()[0].id.clone();
        let col = db.create_collection("API".into(), ws).unwrap();
        let outer = db.create_folder(col.id.clone(), None, "Outer".into()).unwrap();
        let inner = db
            .create_folder(col.id.clone(), Some(outer.id.clone()), "Inner".into())
            .unwrap();
        let eff = |fid: Option<&str>| db.effective_auth("inherit", "{}", &col.id, fid).unwrap();

        assert_eq!(eff(Some(&inner.id)).auth_type, "none");

        db.set_parent_auth("collection", &col.id, "bearer", r#"{"token":"c"}"#).unwrap();
        let e = eff(Some(&inner.id));
        assert_eq!((e.auth_type.as_str(), e.source.as_str()), ("bearer", "API"));

        db.set_parent_auth("folder", &outer.id, "apikey", r#"{"key":"k"}"#).unwrap();
        let e = eff(Some(&inner.id));
        assert_eq!((e.auth_type.as_str(), e.source.as_str()), ("apikey", "Outer"));
        assert_eq!(eff(None).auth_type, "bearer");

        let own = db.effective_auth("basic", "{}", &col.id, Some(&inner.id)).unwrap();
        assert_eq!((own.auth_type.as_str(), own.source.as_str()), ("basic", ""));
        assert!(db.set_parent_auth("folder", &outer.id, "nope", "{}").is_err());
        assert!(db.set_parent_auth("request", &outer.id, "none", "{}").is_err());
    }

    #[test]
    fn environments_are_workspace_scoped() {
        let db = mem_db();
        let ws1 = db.list_workspaces().unwrap()[0].id.clone();
        let ws2 = db.create_workspace("Other".into()).unwrap();

        let a = db.list_environments(Some(ws1.clone())).unwrap();
        let b = db.list_environments(Some(ws2.id.clone())).unwrap();
        assert!(a.iter().any(|e| e.is_global));
        assert!(b.iter().any(|e| e.is_global));
        assert!(a.iter().all(|e| e.workspace_id == ws1));
        assert!(b.iter().all(|e| e.workspace_id == ws2.id));
        assert!(a.iter().all(|e| !b.iter().any(|x| x.id == e.id)));

        let a_active = a.iter().find(|e| e.is_active && !e.is_global).unwrap();
        let b_local = b.iter().find(|e| !e.is_global).unwrap();
        // Activate a non-active env in A (create Prod, activate it) — B's active stays.
        let prod = db
            .upsert_environment(Environment {
                id: Uuid::new_v4().to_string(),
                name: "Prod".into(),
                workspace_id: ws1.clone(),
                is_global: false,
                is_active: true,
                vars_json: "{}".into(),
            })
            .unwrap();
        assert!(prod.is_active);
        let a_after = db.list_environments(Some(ws1.clone())).unwrap();
        assert_eq!(
            a_after
                .iter()
                .filter(|e| e.is_active && !e.is_global)
                .count(),
            1
        );
        assert!(!a_after
            .iter()
            .find(|e| e.id == a_active.id)
            .unwrap()
            .is_active);
        let b_after = db.list_environments(Some(ws2.id.clone())).unwrap();
        assert!(b_after
            .iter()
            .find(|e| e.id == b_local.id)
            .unwrap()
            .is_active);

        db.set_active_environment(a_active.id.clone()).unwrap();
        assert!(db
            .list_environments(Some(ws2.id.clone()))
            .unwrap()
            .iter()
            .find(|e| e.id == b_local.id)
            .unwrap()
            .is_active);
    }

    #[test]
    fn delete_environment_guards_global_and_reactivates() {
        let db = mem_db();
        let ws = db.list_workspaces().unwrap()[0].id.clone();
        let envs = db.list_environments(Some(ws.clone())).unwrap();
        let global = envs.iter().find(|e| e.is_global).unwrap();
        let local = envs.iter().find(|e| !e.is_global).unwrap();
        assert!(db.delete_environment(&global.id).is_err());
        assert!(db.delete_environment("nope").is_err());

        let prod = db
            .upsert_environment(Environment {
                id: Uuid::new_v4().to_string(),
                name: "Prod".into(),
                workspace_id: ws.clone(),
                is_global: false,
                is_active: true,
                vars_json: "{}".into(),
            })
            .unwrap();
        db.delete_environment(&prod.id).unwrap();
        let after = db.list_environments(Some(ws)).unwrap();
        assert!(after.iter().all(|e| e.id != prod.id));
        assert!(after.iter().find(|e| e.id == local.id).unwrap().is_active);
    }

    fn hist(workspace_id: String, created_at: i64) -> HistoryEntry {
        HistoryEntry {
            id: Uuid::new_v4().to_string(),
            workspace_id,
            request_id: None,
            method: "GET".into(),
            url: "https://example.com".into(),
            status: Some(200),
            status_text: Some("OK".into()),
            elapsed_ms: Some(1),
            size_bytes: Some(0),
            error: None,
            body: None,
            body_pretty: None,
            headers_json: None,
            request_json: None,
            example_name: None,
            created_at,
        }
    }

    #[test]
    fn examples_outlive_history_but_not_their_request() {
        let db = mem_db();
        let ws = db.list_workspaces().unwrap()[0].id.clone();
        let col = db.create_collection("C".into(), ws.clone()).unwrap();
        let folder = db.create_folder(col.id.clone(), None, "F".into()).unwrap();
        let req: HttpRequest = serde_json::from_value(serde_json::json!({
            "id": "r1", "collectionId": col.id, "folderId": folder.id, "name": "R",
            "method": "GET", "url": "https://example.com", "headersJson": "[]", "body": ""
        }))
        .unwrap();
        db.upsert_request(req.clone()).unwrap();
        // 3-byte characters: 256 KiB falls inside one.
        let run = db
            .insert_history(HistoryEntry {
                request_id: Some("r1".into()),
                body: Some("न".repeat(100_000)),
                ..hist(ws.clone(), 1)
            })
            .unwrap();
        assert!(run.body.unwrap().ends_with("[truncated]"));

        assert!(db.save_example(&run.id, "  ").is_err());
        let ex = db.save_example(&run.id, " Happy path ").unwrap();
        assert_eq!(ex.example_name.as_deref(), Some("Happy path"));
        assert_ne!(ex.id, run.id);
        assert_eq!(db.list_request_history("r1".into(), 10).unwrap().len(), 1);
        assert!(db.delete_example(&run.id).is_err(), "history rows are not examples");

        db.clear_request_history("r1").unwrap();
        db.clear_workspace_history(&ws).unwrap();
        assert!(db.list_workspace_history(ws, 10).unwrap().is_empty());
        db.upsert_request(req).unwrap(); // saving the request keeps them
        assert_eq!(db.list_examples("r1").unwrap().len(), 1);

        db.delete_folder(&folder.id).unwrap(); // moves the request up, doesn't delete it
        assert_eq!(db.list_examples("r1").unwrap().len(), 1);
        db.delete_collection(&col.id).unwrap(); // cascades to the request
        assert!(db.get_history(&ex.id).unwrap().is_none());
    }

    #[test]
    fn clear_workspace_history_only_that_workspace() {
        let db = mem_db();
        let ws1 = db.list_workspaces().unwrap()[0].id.clone();
        let ws2 = db.create_workspace("Other".into()).unwrap().id;
        db.insert_history(hist(ws1.clone(), 1)).unwrap();
        db.insert_history(hist(ws1.clone(), 2)).unwrap();
        db.insert_history(hist(ws2.clone(), 3)).unwrap();
        db.clear_workspace_history(&ws1).unwrap();
        assert!(db.list_workspace_history(ws1, 10).unwrap().is_empty());
        assert_eq!(db.list_workspace_history(ws2, 10).unwrap().len(), 1);
    }

    #[test]
    fn query_json_keeps_disabled_params() {
        let db = mem_db();
        let ws = db.list_workspaces().unwrap()[0].id.clone();
        let col = db.create_collection("C".into(), ws).unwrap();
        let id = Uuid::new_v4().to_string();
        let q = r#"[{"key":"a","value":"1","enabled":true},{"key":"dbg","value":"1","enabled":false}]"#;
        db.upsert_request(HttpRequest {
            id: id.clone(),
            collection_id: col.id,
            folder_id: None,
            name: "R".into(),
            description: String::new(),
            method: "GET".into(),
            url: "https://example.com?a=1".into(),
            headers_json: "[]".into(),
            body: String::new(),
            body_type: "none".into(),
            body_pairs_json: "[]".into(),
            auth_type: "none".into(),
            auth_json: "{}".into(),
            path_vars_json: "[]".into(),
            query_json: q.into(),
            extractors_json: "[]".into(),
            tests_json: r#"[{"key":"status","value":"200"}]"#.into(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            sort_order: 0,
        })
        .unwrap();
        let got = db.get_request(&id).unwrap();
        assert!(got.query_json.contains(r#""dbg""#));
        assert!(got.tests_json.contains(r#""status""#));
        assert!(got.query_json.contains(r#""enabled":false"#));
        assert_eq!(got.url, "https://example.com?a=1");
    }

    #[test]
    fn merge_environment_vars_keeps_other_keys() {
        let db = mem_db();
        let ws = db.list_workspaces().unwrap()[0].id.clone();
        let envs = db.list_environments(Some(ws)).unwrap();
        let mut local = envs.into_iter().find(|e| !e.is_global).unwrap();
        local.vars_json = r#"{"a":"1","b":"2"}"#.into();
        db.upsert_environment(local.clone()).unwrap();
        let mut patch = HashMap::new();
        patch.insert("b".into(), "9".into());
        patch.insert("c".into(), "3".into());
        let got = db.merge_environment_vars(&local.id, &patch).unwrap();
        let map: HashMap<String, String> = serde_json::from_str(&got.vars_json).unwrap();
        assert_eq!(map.get("a").map(String::as_str), Some("1"));
        assert_eq!(map.get("b").map(String::as_str), Some("9"));
        assert_eq!(map.get("c").map(String::as_str), Some("3"));
    }

    #[test]
    fn list_run_order_dfs_by_sort() {
        let db = mem_db();
        let ws = db.list_workspaces().unwrap()[0].id.clone();
        let col = db.create_collection("C".into(), ws).unwrap();
        let f = db.create_folder(col.id.clone(), None, "F".into()).unwrap();
        let mk = |name: &str, folder: Option<String>, extractors: &str| {
            db.upsert_request(HttpRequest {
                id: Uuid::new_v4().to_string(),
                collection_id: col.id.clone(),
                folder_id: folder,
                name: name.into(),
                description: String::new(),
                method: "GET".into(),
                url: format!("https://example.com/{name}"),
                headers_json: "[]".into(),
                body: String::new(),
                body_type: "none".into(),
                body_pairs_json: "[]".into(),
                auth_type: "none".into(),
                auth_json: "{}".into(),
                path_vars_json: "[]".into(),
                query_json: "[]".into(),
                extractors_json: extractors.into(),
                tests_json: "[]".into(),
                pre_request_script: String::new(),
                post_response_script: String::new(),
                sort_order: 0,
            })
            .unwrap()
        };
        let root = mk("root", None, "[]");
        let nested = mk("nested", Some(f.id.clone()), "[]");
        // Reorder: folder first, then root request
        db.reorder_siblings(
            col.id.clone(),
            None,
            vec![
                TreeOrderItem {
                    kind: "folder".into(),
                    id: f.id.clone(),
                },
                TreeOrderItem {
                    kind: "request".into(),
                    id: root.id.clone(),
                },
            ],
        )
        .unwrap();
        let all = db.list_run_order(&col.id, None).unwrap();
        assert_eq!(
            all.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
            vec!["nested", "root"]
        );
        let only_folder = db.list_run_order(&col.id, Some(&f.id)).unwrap();
        assert_eq!(only_folder.len(), 1);
        assert_eq!(only_folder[0].id, nested.id);
    }
}
