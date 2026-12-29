//! OpenAPI ↔ SQLite. Shared by Tauri commands and MCP bridge.

use std::collections::{HashMap, HashSet};

use inpost_core::openapi::{self, ApiCollection, ApiFolder, ApiRequest};
use serde::Serialize;
use uuid::Uuid;

use crate::db::{Collection, Db, Environment, Folder, HttpRequest, SAMPLE_BASE_URL};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiImportResult {
    pub collection: Collection,
    pub request_count: usize,
    pub base_url: Option<String>,
    /// Variables the requests use that have no value yet.
    pub empty_vars: Vec<String>,
    /// What the user should know about the file.
    pub notes: Vec<String>,
}

pub fn import_into_db(
    db: &Db,
    spec: &str,
    workspace_id: &str,
) -> Result<OpenApiImportResult, String> {
    let imported = openapi::import_openapi(spec)?;
    let api = &imported.collection;
    let collection = db.create_collection(api.name.clone(), workspace_id.to_string())?;
    if let Err(e) = fill_collection(db, &collection.id, api) {
        // No half-made collection.
        let _ = db.delete_collection(&collection.id);
        return Err(e);
    }
    let mut notes = imported.notes;
    let empty_vars = add_variables(db, workspace_id, api, &imported.vars, &mut notes)?;
    Ok(OpenApiImportResult {
        request_count: api.requests.len(),
        base_url: imported.vars.into_iter().find(|(k, _)| k == "baseUrl").map(|(_, v)| v),
        collection: Collection { description: api.description.clone(), ..collection },
        empty_vars,
        notes,
    })
}

fn fill_collection(db: &Db, collection_id: &str, api: &ApiCollection) -> Result<(), String> {
    if !api.description.trim().is_empty() {
        db.set_collection_description(collection_id, api.description.clone())?;
    }
    db.set_parent_auth("collection", collection_id, &api.auth_type, &api.auth_json)?;

    // Tag name → folder id. Create from root `tags` first (preserves order + parents).
    let mut folder_ids: HashMap<String, String> = HashMap::new();
    create_folders_from_tags(db, collection_id, &api.folders, &mut folder_ids)?;

    for r in &api.requests {
        let folder_id = match &r.folder {
            Some(tag) => Some(ensure_folder(db, collection_id, tag, &mut folder_ids)?),
            None => None,
        };
        db.upsert_request(HttpRequest {
            id: Uuid::new_v4().to_string(),
            collection_id: collection_id.to_string(),
            folder_id,
            name: r.name.clone(),
            description: r.description.clone(),
            method: r.method.clone(),
            url: r.url.clone(),
            headers_json: r.headers_json.clone(),
            body: r.body.clone(),
            body_type: r.body_type.clone(),
            body_pairs_json: r.body_pairs_json.clone(),
            auth_type: r.auth_type.clone(),
            auth_json: r.auth_json.clone(),
            path_vars_json: r.path_vars_json.clone(),
            query_json: r.query_json.clone(),
            extractors_json: r.extractors_json.clone(),
            tests_json: r.tests_json.clone(),
            pre_request_script: r.pre_request_script.clone(),
            post_response_script: r.post_response_script.clone(),
            sort_order: 0,
        })?;
    }
    Ok(())
}

fn env_vars(env: &Environment) -> HashMap<String, String> {
    serde_json::from_str(&env.vars_json).unwrap_or_default()
}

/// Put the variables that the collection needs in the active environment: values from the
/// file, and empty ones for the user to fill in. Never changes a value that is already set,
/// except the sample `baseUrl` of a new workspace.
/// Returns the names without a value.
fn add_variables(
    db: &Db,
    workspace_id: &str,
    api: &ApiCollection,
    values: &[(String, String)],
    notes: &mut Vec<String>,
) -> Result<Vec<String>, String> {
    let envs = db.list_environments(Some(workspace_id.to_string()))?;
    let global = envs.iter().find(|e| e.is_global);
    let globals = global.map(env_vars).unwrap_or_default();
    let Some(target) = envs.iter().find(|e| e.is_active && !e.is_global).or(global) else {
        return Ok(Vec::new());
    };
    let mut vars = env_vars(target);
    let mut empty = Vec::new();
    let mut changed = false;
    for name in openapi::used_vars(api) {
        let from_file = values.iter().find(|(k, _)| *k == name).map(|(_, v)| v.as_str());
        let current = vars.get(&name).filter(|v| !v.is_empty()).or_else(|| globals.get(&name));
        let sample = name == "baseUrl" && current.is_some_and(|v| v == SAMPLE_BASE_URL);
        match (current.filter(|v| !v.is_empty() && !(sample && from_file.is_some())), from_file) {
            (Some(have), Some(file)) if have.trim_end_matches('/') != file => notes.push(format!(
                "{name} is already {have} in your environment, so requests go there. The file says {file}"
            )),
            // First, because requests go to the wrong place until this is done.
            (Some(_), None) if sample => notes.insert(0, format!(
                "Set baseUrl to the address of your API. The file does not have it, and baseUrl is still the sample {SAMPLE_BASE_URL}"
            )),
            (Some(_), _) => {}
            (None, Some(file)) => {
                vars.insert(name, file.to_string());
                changed = true;
            }
            (None, None) => {
                changed |= vars.insert(name.clone(), String::new()).is_none();
                empty.push(name);
            }
        }
    }
    if changed {
        let vars_json = serde_json::to_string(&vars).map_err(|e| e.to_string())?;
        db.upsert_environment(Environment { vars_json, ..target.clone() })?;
    }
    Ok(empty)
}

fn create_folders_from_tags(
    db: &Db,
    collection_id: &str,
    tags: &[ApiFolder],
    folder_ids: &mut HashMap<String, String>,
) -> Result<(), String> {
    // Parents may appear after children in a bad spec — multi-pass until stuck.
    let mut pending: Vec<&ApiFolder> = tags.iter().collect();
    let mut guard = pending.len() + 1;
    while !pending.is_empty() && guard > 0 {
        guard -= 1;
        let mut next = Vec::new();
        for tag in &pending {
            if folder_ids.contains_key(&tag.tag) {
                continue;
            }
            let parent_id = match &tag.parent {
                None => None,
                Some(p) => match folder_ids.get(p) {
                    Some(id) => Some(id.clone()),
                    None => {
                        // Parent not created yet (or missing) — retry later; if never
                        // appears, create as root on last pass via ensure below.
                        next.push(*tag);
                        continue;
                    }
                },
            };
            let f = db.create_folder(collection_id.to_string(), parent_id, tag.name.clone())?;
            folder_ids.insert(tag.tag.clone(), f.id);
        }
        if next.len() == pending.len() {
            // No progress: create remaining as root (orphan parent names).
            for tag in next {
                if folder_ids.contains_key(&tag.tag) {
                    continue;
                }
                let f = db.create_folder(collection_id.to_string(), None, tag.name.clone())?;
                folder_ids.insert(tag.tag.clone(), f.id);
            }
            break;
        }
        pending = next;
    }
    Ok(())
}

fn ensure_folder(
    db: &Db,
    collection_id: &str,
    tag: &str,
    folder_ids: &mut HashMap<String, String>,
) -> Result<String, String> {
    if let Some(id) = folder_ids.get(tag) {
        return Ok(id.clone());
    }
    let f = db.create_folder(collection_id.to_string(), None, tag.to_string())?;
    folder_ids.insert(tag.to_string(), f.id.clone());
    Ok(f.id)
}

pub fn export_from_db(db: &Db, collection_id: &str) -> Result<String, String> {
    let cols = db.list_collections(None)?;
    let col = cols
        .into_iter()
        .find(|c| c.id == collection_id)
        .ok_or_else(|| "collection not found".to_string())?;
    let folders = db.list_folders(collection_id.to_string())?;
    let tag_by_id = folder_tag_names(&folders);
    let export_folders = export_folders_ordered(&folders, &tag_by_id);
    let reqs = db.list_requests(collection_id.to_string())?;
    let mut requests = Vec::with_capacity(reqs.len());
    for r in reqs {
        let auth =
            db.effective_auth(&r.auth_type, &r.auth_json, collection_id, r.folder_id.as_deref())?;
        // Folders cannot carry auth in OpenAPI, so theirs is written on each request.
        let from_collection = auth.source_kind == "collection";
        requests.push(ApiRequest {
            folder: r.folder_id.as_ref().and_then(|id| tag_by_id.get(id).cloned()),
            name: r.name,
            description: r.description,
            method: r.method,
            url: r.url,
            headers_json: r.headers_json,
            query_json: r.query_json,
            path_vars_json: r.path_vars_json,
            body: r.body,
            body_type: r.body_type,
            body_pairs_json: r.body_pairs_json,
            auth_type: if from_collection { "inherit".into() } else { auth.auth_type },
            auth_json: auth.auth_json,
            extractors_json: r.extractors_json,
            tests_json: r.tests_json,
            pre_request_script: r.pre_request_script,
            post_response_script: r.post_response_script,
        });
    }
    let (auth_type, auth_json) = db.parent_auth("collection", collection_id)?;
    // Active environment wins over global, as when sending.
    let mut vars: HashMap<String, String> = HashMap::new();
    let mut envs = db.list_environments(Some(col.workspace_id.clone()))?;
    envs.sort_by_key(|e| !e.is_global);
    for e in envs.iter().filter(|e| e.is_global || e.is_active) {
        vars.extend(env_vars(e));
    }
    openapi::export_openapi(
        &ApiCollection {
            name: col.name,
            description: col.description,
            auth_type,
            auth_json,
            folders: export_folders,
            requests,
        },
        &vars,
    )
}

/// OpenAPI tag names must be unique. Prefer folder.name; on collision use "Ancestors / Name".
fn folder_tag_names(folders: &[Folder]) -> HashMap<String, String> {
    let by_id: HashMap<&str, &Folder> = folders.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut name_count: HashMap<&str, usize> = HashMap::new();
    for f in folders {
        *name_count.entry(f.name.as_str()).or_insert(0) += 1;
    }
    let mut out = HashMap::new();
    for f in folders {
        let tag = if name_count.get(f.name.as_str()).copied().unwrap_or(0) > 1 {
            folder_path_name(f, &by_id)
        } else {
            f.name.clone()
        };
        out.insert(f.id.clone(), tag);
    }
    out
}

fn folder_path_name(f: &Folder, by_id: &HashMap<&str, &Folder>) -> String {
    let mut parts = vec![f.name.as_str()];
    let mut cur = f.parent_id.as_deref();
    let mut seen = HashSet::new();
    while let Some(pid) = cur {
        if !seen.insert(pid) {
            break;
        }
        let Some(p) = by_id.get(pid) else {
            break;
        };
        parts.push(p.name.as_str());
        cur = p.parent_id.as_deref();
    }
    parts.reverse();
    parts.join(" / ")
}

fn export_folders_ordered(
    folders: &[Folder],
    tag_by_id: &HashMap<String, String>,
) -> Vec<ApiFolder> {
    // Parents before children so import multi-pass is easy; stable by sort_order within level.
    let mut remaining: Vec<&Folder> = folders.iter().collect();
    remaining.sort_by_key(|f| f.sort_order);
    let mut done: HashSet<&str> = HashSet::new();
    let mut out = Vec::new();
    let mut guard = remaining.len() + 1;
    while out.len() < folders.len() && guard > 0 {
        guard -= 1;
        let mut progressed = false;
        for f in &remaining {
            if done.contains(f.id.as_str()) {
                continue;
            }
            let parent_ok = match &f.parent_id {
                None => true,
                Some(p) => done.contains(p.as_str()),
            };
            if !parent_ok {
                continue;
            }
            let tag = tag_by_id
                .get(&f.id)
                .cloned()
                .unwrap_or_else(|| f.name.clone());
            let parent = f
                .parent_id
                .as_ref()
                .and_then(|pid| tag_by_id.get(pid).cloned());
            out.push(ApiFolder { tag, name: f.name.clone(), parent });
            done.insert(f.id.as_str());
            progressed = true;
        }
        if !progressed {
            // Cycle / missing parent — dump the rest as roots.
            for f in &remaining {
                if done.contains(f.id.as_str()) {
                    continue;
                }
                let tag = tag_by_id
                    .get(&f.id)
                    .cloned()
                    .unwrap_or_else(|| f.name.clone());
                out.push(ApiFolder { tag, name: f.name.clone(), parent: None });
                done.insert(f.id.as_str());
            }
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(db: &Db, name: &str) -> String {
        db.create_workspace(name.into()).unwrap().id
    }

    fn active_vars(db: &Db, ws: &str) -> HashMap<String, String> {
        let envs = db.list_environments(Some(ws.into())).unwrap();
        env_vars(envs.iter().find(|e| e.is_active && !e.is_global).unwrap())
    }

    /// Everything a user sees of a collection, without ids.
    fn view(db: &Db, id: &str) -> Vec<String> {
        let folders = db.list_folders(id.into()).unwrap();
        let by_id: HashMap<&str, &Folder> = folders.iter().map(|f| (f.id.as_str(), f)).collect();
        let path = |fid: &Option<String>| {
            fid.as_deref().map(|f| folder_path_name(by_id[f], &by_id)).unwrap_or_default()
        };
        let mut out: Vec<String> = folders.iter().map(|f| path(&Some(f.id.clone()))).collect();
        out.sort();
        out.push(format!("{:?}", db.parent_auth("collection", id).unwrap()));
        let mut reqs = db.list_requests(id.into()).unwrap();
        reqs.sort_by_key(|r| (path(&r.folder_id), r.sort_order));
        for mut r in reqs {
            let place = path(&r.folder_id);
            (r.id, r.collection_id, r.folder_id) = Default::default();
            out.push(format!("{place} | {}", serde_json::to_string(&r).unwrap()));
        }
        out
    }

    /// A flow as users build it: the same login in two folders with the same child name,
    /// folder auth, saved values, tests, scripts, a file upload.
    fn build_flow(db: &Db, ws: &str) -> String {
        let col = db.create_collection("Flows".into(), ws.into()).unwrap();
        db.set_parent_auth("collection", &col.id, "bearer", r#"{"token":"{{playerToken}}"}"#).unwrap();
        let folder = |parent: Option<&str>, name: &str| {
            db.create_folder(col.id.clone(), parent.map(str::to_string), name.into()).unwrap().id
        };
        let booking = folder(None, "Staff booking");
        let retail = folder(None, "Staff retail");
        let login_a = folder(Some(&booking), "Login");
        let login_b = folder(Some(&retail), "Login");
        db.set_parent_auth("folder", &retail, "bearer", r#"{"token":"{{staffToken}}"}"#).unwrap();
        let add = |folder: &str, name: &str, method: &str, url: &str, edit: &dyn Fn(&mut HttpRequest)| {
            let mut r: HttpRequest = serde_json::from_value(serde_json::json!({
                "id": Uuid::new_v4().to_string(), "collectionId": col.id, "folderId": folder,
                "name": name, "method": method, "url": url, "headersJson": "[]", "body": "",
                "authType": "inherit", "bodyType": "none",
            }))
            .unwrap();
            edit(&mut r);
            db.upsert_request(r).unwrap();
        };
        for f in [&login_a, &login_b] {
            add(f, "Send code", "POST", "{{baseUrl}}/staff/login", &|r| {
                r.auth_type = "none".into();
                r.body_type = "json".into();
                r.body = "{\n  \"phone\": \"{{phone}}\",\n  \"agree\": true\n}".into();
                r.headers_json = r#"[["Content-Type","application/json"]]"#.into();
                r.extractors_json = r#"[["otp","$.data.otp"]]"#.into();
                r.tests_json = r#"[["status","200"]]"#.into();
                r.post_response_script = "inpost.environment.set(\"staffToken\", \"x\")".into();
            });
        }
        add(&booking, "Zebra first", "GET", "{{baseUrl}}/venues/{{courtId}}/slots/{date}", &|r| {
            r.path_vars_json = r#"[["date","2026-01-01"]]"#.into();
            r.query_json = r#"[{"key":"page","value":"1","enabled":true},{"key":"q","value":"","enabled":false}]"#.into();
        });
        add(&booking, "Apple second", "DELETE", "{{baseUrl}}/venues/{{courtId}}", &|_| {});
        add(&retail, "Photo", "POST", "{{filesHost}}/up", &|r| {
            r.body_type = "multipart".into();
            r.body_pairs_json = r#"[{"key":"title","value":"a","enabled":true}]"#.into();
        });
        col.id
    }

    #[test]
    fn flow_survives_many_exports_and_imports() {
        let db = crate::db::tests::mem_db();
        let ws = workspace(&db, "Flows");
        let mut id = build_flow(&db, &ws);
        // Folder auth moves to its requests on the first export, so compare from there.
        let mut first: Option<(Vec<String>, String)> = None;
        for round in 1..=5 {
            let file = export_from_db(&db, &id).unwrap();
            // A new workspace each time: another computer, with nothing set up.
            let other = workspace(&db, &format!("Round {round}"));
            let got = import_into_db(&db, &file, &other).unwrap();
            assert_eq!(got.request_count, 5, "round {round}");
            id = got.collection.id;
            let now = (view(&db, &id), file);
            match &first {
                None => first = Some(now),
                Some(f) => {
                    assert_eq!(f.0, now.0, "round {round}");
                }
            }
        }
        let text = first.unwrap().0.join("\n");
        for part in [
            "Staff booking / Login", "Staff retail / Login", "{{staffToken}}", "{{playerToken}}", "$.data.otp",
            "inpost.environment.set", "{{baseUrl}}/venues/{{courtId}}/slots/{date}", "2026-01-01", "{{filesHost}}/up",
        ] {
            assert!(text.contains(part), "lost {part}\n{text}");
        }
        assert!(text.find("Zebra first") < text.find("Apple second"), "order changed");
    }

    #[test]
    fn variables_are_added_but_never_overwritten() {
        let db = crate::db::tests::mem_db();
        let ws = workspace(&db, "Vars");
        let spec = |host: &str| {
            format!(
                r#"{{"openapi":"3.0.3","info":{{"title":"T","version":"1"}},"servers":[{{"url":"{host}"}}],
                "security":[{{"b":[]}}],"components":{{"securitySchemes":{{"b":{{"type":"http","scheme":"bearer"}}}}}},
                "paths":{{"/x":{{"get":{{"responses":{{"200":{{"description":"OK"}}}}}}}}}}}}"#
            )
        };
        let first = import_into_db(&db, &spec("https://one.example.com"), &ws).unwrap();
        assert_eq!(first.empty_vars, ["token"]);
        assert!(first.notes.is_empty(), "{:?}", first.notes);
        let vars = active_vars(&db, &ws);
        assert_eq!(vars["baseUrl"], "https://one.example.com");
        assert_eq!(vars["token"], "");

        let second = import_into_db(&db, &spec("https://two.example.com"), &ws).unwrap();
        assert_eq!(active_vars(&db, &ws)["baseUrl"], "https://one.example.com");
        assert!(second.notes[0].contains("https://two.example.com"), "{:?}", second.notes);
    }

    #[test]
    fn refused_file_leaves_nothing_behind() {
        let db = crate::db::tests::mem_db();
        let ws = workspace(&db, "Bad");
        let before = db.list_collections(None).unwrap().len();
        for bad in ["", "hello", r#"{"swagger":"2.0","paths":{}}"#, r#"{"openapi":"3.0.3","paths":{}}"#] {
            assert!(import_into_db(&db, bad, &ws).is_err(), "{bad}");
        }
        assert_eq!(db.list_collections(None).unwrap().len(), before);
    }
}
