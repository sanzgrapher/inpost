//! Every case goes through `cycle`: import → export → import, five times. The collection must
//! not change on the way, and each exported file must be valid OpenAPI.

use super::*;

const ROUNDS: usize = 5;

fn doc(rest: &str) -> String {
    format!(r#"{{"openapi":"3.0.3","info":{{"title":"T","version":"1"}},{rest}}}"#)
}

/// One GET /x with extra operation fields.
fn op(fields: &str) -> String {
    doc(&format!(r#""paths":{{"/x":{{"post":{{{fields},"responses":{{"200":{{"description":"OK"}}}}}}}}}}"#))
}

fn export(col: &ApiCollection, vars: &[(String, String)]) -> String {
    let out = export_openapi(col, &vars.iter().cloned().collect()).unwrap_or_else(|e| panic!("export: {e}"));
    let v: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(problems(&v), Vec::<String>::new());
    out
}

fn cycle(spec: &str) -> Imported {
    let first = import_openapi(spec).unwrap_or_else(|e| panic!("{e}\n{spec}"));
    same_after_rounds(&first.collection, &first.vars);
    first
}

fn same_after_rounds(col: &ApiCollection, vars: &[(String, String)]) {
    let mut now = (col.clone(), vars.to_vec());
    let mut file = String::new();
    for round in 1..=ROUNDS {
        let out = export(&now.0, &now.1);
        if round > 1 {
            assert_eq!(file, out, "exported file changed in round {round}");
        }
        let again = import_openapi(&out).unwrap();
        assert_eq!(*col, again.collection, "collection changed in round {round}\n{out}");
        now = (again.collection, again.vars);
        file = out;
    }
}

fn on(rows: &str) -> Vec<(String, String)> {
    crate::httputil::parse_kv_pairs(rows)
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn only(i: &Imported) -> &ApiRequest {
    assert_eq!(i.collection.requests.len(), 1);
    &i.collection.requests[0]
}

fn named<'a>(i: &'a Imported, name: &str) -> &'a ApiRequest {
    i.collection.requests.iter().find(|r| r.name == name).unwrap_or_else(|| panic!("no {name}"))
}

// ---------- URLs and braces ----------

#[test]
fn braces_and_urls_in_every_common_spelling() {
    let ok = r#""get":{"responses":{"200":{"description":"OK"}}}"#;
    let declared = r#""get":{"parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"string"}}],"responses":{"200":{"description":"OK"}}}"#;
    for (path, item, url) in [
        ("/users", ok, "{{baseUrl}}/users"),
        ("/users/{id}", declared, "{{baseUrl}}/users/{id}"),
        ("/users/{id}", ok, "{{baseUrl}}/users/{id}"),
        ("/users/:id", ok, "{{baseUrl}}/users/{id}"),
        ("/users/{{id}}", ok, "{{baseUrl}}/users/{{id}}"),
        ("/users/{{ id }}", ok, "{{baseUrl}}/users/{{id}}"),
        ("/users/{{id}}", declared, "{{baseUrl}}/users/{id}"),
        ("/users/{user-id}/x", ok, "{{baseUrl}}/users/{user_id}/x"),
        ("/{{baseUrl}}/users", ok, "{{baseUrl}}/users"),
        ("{{baseUrl}}/users", ok, "{{baseUrl}}/users"),
        ("/{{baseUrl}}", ok, "{{baseUrl}}/"),
        ("/%7B%7BbaseUrl%7D%7D/users", ok, "{{baseUrl}}/users"),
        ("/{{base_url}}/users", ok, "{{base_url}}/users"),
        ("/{{host}}/users/{{id}}", ok, "{{host}}/users/{{id}}"),
        ("/{{tenant}}/users", ok, "{{baseUrl}}/{{tenant}}/users"),
        ("/https://api.example.com/users", ok, "https://api.example.com/users"),
        ("https://api.example.com/users", ok, "https://api.example.com/users"),
        ("/files/{name}.{ext}", ok, "{{baseUrl}}/files/{name}.{ext}"),
        ("/files/{{name}}.{{ext}}", ok, "{{baseUrl}}/files/{{name}}.{{ext}}"),
        ("/items/7:publish", ok, "{{baseUrl}}/items/7:publish"),
        ("users", ok, "{{baseUrl}}/users"),
        ("/", ok, "{{baseUrl}}/"),
    ] {
        let i = cycle(&doc(&format!(r#""paths":{{"{path}":{{{item}}}}}"#)));
        assert_eq!(only(&i).url, url, "{path}");
    }
}

#[test]
fn query_string_in_a_path_becomes_parameters() {
    let i = cycle(&doc(
        r#""paths":{"/venues?page=1&q=a%20b&per_page":{"get":{"responses":{"200":{"description":"OK"}}}}}"#,
    ));
    assert_eq!(only(&i).url, "{{baseUrl}}/venues");
    assert_eq!(on(&only(&i).query_json), pairs(&[("page", "1"), ("q", "a b"), ("per_page", "")]));
}

#[test]
fn servers_in_every_common_spelling() {
    let paths = r#""paths":{"/x":{"get":{"responses":{"200":{"description":"OK"}}}}}"#;
    for (servers, url, base) in [
        (r#"[]"#, "{{baseUrl}}/x", None),
        (r#"[{"url":"/"}]"#, "{{baseUrl}}/x", None),
        (r#"[{"url":"https://a.com/v1/"}]"#, "{{baseUrl}}/x", Some("https://a.com/v1")),
        (r#"[{"url":"https://a.com"},{"url":"https://b.com"}]"#, "{{baseUrl}}/x", Some("https://a.com")),
        (r#"[{"url":"//a.com"}]"#, "{{baseUrl}}/x", Some("https://a.com")),
        (r#"[{"url":"a.com/v1"}]"#, "{{baseUrl}}/x", Some("https://a.com/v1")),
        (r#"[{"url":"localhost:8000"}]"#, "{{baseUrl}}/x", Some("http://localhost:8000")),
        (r#"[{"url":"/api/v3"}]"#, "{{baseUrl}}/api/v3/x", None),
        (r#"[{"url":"{{baseUrl}}"}]"#, "{{baseUrl}}/x", None),
        (r#"[{"url":"{{host}}/v1"}]"#, "{{host}}/v1/x", None),
        (r#"[{"url":"{baseUrl}"}]"#, "{{baseUrl}}/x", None),
        (r#"[{"url":"https://{region}.a.com"}]"#, "https://{{region}}.a.com/x", None),
        (
            r#"[{"url":"https://{env}.a.com","variables":{"env":{"default":"api"}}}]"#,
            "{{baseUrl}}/x",
            Some("https://api.a.com"),
        ),
    ] {
        let i = cycle(&doc(&format!(r#""servers":{servers},{paths}"#)));
        assert_eq!(only(&i).url, url, "{servers}");
        let got = i.vars.iter().find(|(k, _)| k == "baseUrl").map(|(_, v)| v.as_str());
        assert_eq!(got, base, "{servers}");
    }
}

#[test]
fn own_server_of_an_operation_or_path() {
    let i = cycle(&doc(
        r#""servers":[{"url":"https://a.com"}],"paths":{
        "/same":{"get":{"summary":"same","servers":[{"url":"https://a.com"}],"responses":{"200":{"description":"OK"}}}},
        "/op":{"get":{"summary":"op","servers":[{"url":"https://files.a.com"}],"responses":{"200":{"description":"OK"}}}},
        "/item":{"servers":[{"url":"https://{r}.a.com","variables":{"r":{"default":"eu"}}}],
          "get":{"summary":"item","responses":{"200":{"description":"OK"}}}}}"#,
    ));
    assert_eq!(named(&i, "same").url, "{{baseUrl}}/same");
    assert_eq!(named(&i, "op").url, "https://files.a.com/op");
    assert_eq!(named(&i, "item").url, "https://{{r}}.a.com/item");
    assert!(i.vars.contains(&("r".into(), "eu".into())));
}

// ---------- Auth ----------

#[test]
fn every_auth_type() {
    for (scheme, kind, json) in [
        (r#"{"type":"http","scheme":"bearer","bearerFormat":"JWT"}"#, "bearer", r#"{"token":"{{token}}"}"#),
        (r#"{"type":"http","scheme":"Bearer"}"#, "bearer", r#"{"token":"{{token}}"}"#),
        (r#"{"type":"http","scheme":"basic"}"#, "basic", r#"{"username":"{{username}}","password":"{{password}}"}"#),
        (r#"{"type":"apiKey","in":"header","name":"X-API-Key"}"#, "apikey", r#"{"key":"X-API-Key","value":"{{X_API_Key}}","in":"header"}"#),
        (r#"{"type":"apiKey","in":"query","name":"key"}"#, "apikey", r#"{"key":"key","value":"{{key}}","in":"query"}"#),
        (r#"{"type":"apiKey","in":"cookie","name":"sid"}"#, "apikey", r#"{"key":"Cookie","value":"sid={{sid}}","in":"header"}"#),
        (r#"{"type":"oauth2","flows":{"clientCredentials":{"tokenUrl":"https://a.com/t","scopes":{}}}}"#, "bearer", r#"{"token":"{{token}}"}"#),
        (r#"{"type":"openIdConnect","openIdConnectUrl":"https://a.com/o"}"#, "bearer", r#"{"token":"{{token}}"}"#),
        (r#"{"type":"http","scheme":"digest"}"#, "none", "{}"),
    ] {
        let parts = format!(r#""components":{{"securitySchemes":{{"a":{scheme}}}}}"#);
        let ok = r#""responses":{"200":{"description":"OK"}}"#;
        // On the document
        let i = cycle(&doc(&format!(r#""security":[{{"a":[]}}],{parts},"paths":{{"/x":{{"get":{{{ok}}}}}}}"#)));
        assert_eq!((i.collection.auth_type.as_str(), i.collection.auth_json.as_str()), (kind, json), "{scheme}");
        assert_eq!(only(&i).auth_type, "inherit");
        // On one request
        let i = import_openapi(&doc(&format!(r#"{parts},"paths":{{"/x":{{"get":{{"security":[{{"a":[]}}],{ok}}}}}}}"#))).unwrap();
        assert_eq!((only(&i).auth_type.as_str(), only(&i).auth_json.as_str()), (kind, json), "{scheme}");
        assert_eq!(i.notes.iter().any(|n| n.contains("cannot send")), kind == "none");
    }
}

#[test]
fn auth_of_the_document_can_be_switched_off_or_replaced() {
    let i = cycle(&doc(
        r#""security":[{"b":[]}],"components":{"securitySchemes":{"b":{"type":"http","scheme":"bearer"},
        "k":{"type":"apiKey","in":"header","name":"X-Key"},"q":{"type":"apiKey","in":"query","name":"app"}}},"paths":{
        "/a":{"get":{"summary":"inherits","responses":{"200":{"description":"OK"}}}},
        "/b":{"get":{"summary":"public","security":[],"responses":{"200":{"description":"OK"}}}},
        "/c":{"get":{"summary":"key","security":[{"k":[]}],"responses":{"200":{"description":"OK"}}}},
        "/d":{"get":{"summary":"optional","security":[{},{"k":[]}],"responses":{"200":{"description":"OK"}}}},
        "/e":{"get":{"summary":"both","security":[{"b":[],"q":[]}],"responses":{"200":{"description":"OK"}}}}}"#,
    ));
    let kind = |n: &str| named(&i, n).auth_type.as_str();
    assert_eq!([kind("inherits"), kind("public"), kind("key"), kind("optional")], ["inherit", "none", "apikey", "apikey"]);
    // One auth per request, so the second key is a normal query row.
    assert_eq!(on(&named(&i, "both").query_json), pairs(&[("app", "{{app}}")]));
}

#[test]
fn secrets_and_local_paths_are_never_exported() {
    let auth = |kind: &str, json: &str| ApiRequest {
        name: kind.into(),
        url: "{{baseUrl}}/x".into(),
        auth_type: kind.into(),
        auth_json: json.into(),
        ..Default::default()
    };
    let mut typed = auth("inherit", "{}");
    typed.headers_json = r#"[["Authorization","Bearer s3cret"]]"#.into();
    let mut digest = typed.clone();
    digest.headers_json = r#"[["Authorization","Custom s3cret"]]"#.into();
    let mut file = auth("none", "{}");
    file.body_type = "multipart".into();
    file.body_pairs_json = r#"[{"key":"f","value":"/home/me/s3cret.png","enabled":true,"type":"file"}]"#.into();
    let col = ApiCollection {
        name: "S".into(),
        description: String::new(),
        auth_type: "bearer".into(),
        auth_json: r#"{"token":"s3cret"}"#.into(),
        folders: vec![],
        requests: vec![
            auth("bearer", r#"{"token":"s3cret{{x}}"}"#),
            auth("basic", r#"{"username":"s3cret","password":"s3cret"}"#),
            auth("apikey", r#"{"key":"X-Key","value":"s3cret","in":"header"}"#),
            typed,
            digest,
            file,
        ],
    };
    let out = export(&col, &pairs(&[("baseUrl", "https://a.com"), ("password", "s3cret")]));
    assert!(!out.contains("s3cret"), "{out}");
    let again = import_openapi(&out).unwrap();
    assert_eq!(again.collection.requests.iter().map(|r| r.auth_type.as_str()).collect::<Vec<_>>(),
        ["bearer", "basic", "apikey", "bearer", "apikey", "none"]);
}

// ---------- Parameters ----------

#[test]
fn query_parameters_in_every_common_shape() {
    for (param, rows, sent) in [
        (r#""schema":{"type":"string"}"#, vec![("q", "")], vec![]),
        (r#""required":true,"schema":{"type":"string"}"#, vec![("q", "")], vec![("q", "")]),
        (r#""example":"a b&c","schema":{"type":"string"}"#, vec![("q", "a b&c")], vec![("q", "a b&c")]),
        (r#""examples":{"one":{"value":"x"}},"schema":{"type":"string"}"#, vec![("q", "x")], vec![("q", "x")]),
        (r#""schema":{"type":"integer","default":20}"#, vec![("q", "20")], vec![("q", "20")]),
        (r#""schema":{"type":"boolean","example":false}"#, vec![("q", "false")], vec![("q", "false")]),
        (r#""example":["a","b"],"schema":{"type":"array","items":{"type":"string"}}"#, vec![("q", "a"), ("q", "b")], vec![("q", "a"), ("q", "b")]),
        (r#""explode":false,"example":["a","b"],"schema":{"type":"array","items":{}}"#, vec![("q", "a,b")], vec![("q", "a,b")]),
        (r#""example":[],"schema":{"type":"array","items":{}}"#, vec![("q", "")], vec![]),
        (r#""style":"deepObject","explode":true,"example":{"a":1},"schema":{"type":"object"}"#, vec![("q[a]", "1")], vec![("q[a]", "1")]),
        (r#""content":{"application/json":{"example":{"a":1}}}"#, vec![("q", "{\"a\":1}")], vec![("q", "{\"a\":1}")]),
        (r#""example":"{{page}}","schema":{"type":"string"}"#, vec![("q", "{{page}}")], vec![("q", "{{page}}")]),
    ] {
        let i = cycle(&op(&format!(r#""parameters":[{{"name":"q","in":"query",{param}}}]"#)));
        let all = kv_rows(&only(&i).query_json).unwrap();
        assert_eq!(all.into_iter().map(|r| (r.key, r.value)).collect::<Vec<_>>(), pairs(&rows), "{param}");
        assert_eq!(on(&only(&i).query_json), pairs(&sent), "{param}");
    }
}

#[test]
fn headers_cookies_and_shared_parameters() {
    let i = cycle(&doc(
        r##""components":{"parameters":{"Lang":{"name":"Accept-Language","in":"header","description":"Language","example":"en","schema":{"type":"string"}}}},
        "paths":{"/x":{"parameters":[{"$ref":"#/components/parameters/Lang"},{"name":"v","in":"query","example":1,"schema":{}}],
        "get":{"parameters":[
          {"name":"v","in":"query","example":2,"schema":{"type":"integer"}},
          {"name":"X-App-Key","in":"header","required":true,"schema":{"type":"string"}},
          {"name":"X-Opt","in":"header","schema":{"type":"string"}},
          {"name":"sid","in":"cookie","required":true,"schema":{"type":"string"}},
          {"name":"theme","in":"cookie","example":"dark","schema":{"type":"string"}}],
        "responses":{"200":{"description":"OK","content":{"application/json":{}}}}}}}"##,
    ));
    let r = only(&i);
    assert_eq!(
        on(&r.headers_json),
        pairs(&[
            ("Accept", "application/json"),
            ("Accept-Language", "en"),
            ("X-App-Key", "{{X_App_Key}}"),
            ("Cookie", "sid={{sid}}; theme=dark"),
        ])
    );
    assert!(r.headers_json.contains("X-Opt") && r.headers_json.contains("Language"));
    assert_eq!(on(&r.query_json), pairs(&[("v", "2")]));
}

#[test]
fn reserved_headers_written_as_parameters_are_kept() {
    let i = cycle(&op(
        r#""parameters":[{"name":"Accept","in":"header","schema":{"type":"string","default":"application/json"}},
        {"name":"Content-Type","in":"header","schema":{"type":"string","default":"wrong/type"}}],
        "requestBody":{"content":{"application/json":{"example":{"a":1}}}}"#,
    ));
    assert_eq!(
        on(&only(&i).headers_json),
        pairs(&[("Accept", "application/json"), ("Content-Type", "application/json")])
    );
}

#[test]
fn content_type_without_a_body_is_kept() {
    let i = cycle(&op(r#""parameters":[{"name":"Content-Type","in":"header","schema":{"default":"application/json"}}]"#));
    assert_eq!(on(&only(&i).headers_json), pairs(&[("Content-Type", "application/json")]));
}

// ---------- Bodies ----------

#[test]
fn bodies_in_every_common_shape() {
    for (content, kind, text) in [
        (r#""application/json":{"example":{"b":1,"a":[true,null]}}"#, "json", "{\n  \"b\": 1,\n  \"a\": [\n    true,\n    null\n  ]\n}"),
        (r#""application/json":{"examples":{"x":{"value":{"a":1}}}}"#, "json", "{\n  \"a\": 1\n}"),
        (r#""application/json":{"example":"{\"id\": {{id}}}"}"#, "json", "{\"id\": {{id}}}"),
        (r#""application/json":{"example":"hi","schema":{"type":"string"}}"#, "json", "\"hi\""),
        (r#""application/json; charset=utf-8":{"example":[1]}"#, "json", "[\n  1\n]"),
        (r#""application/vnd.api+json":{"example":{}}"#, "json", "{}"),
        (r#""*/*":{"example":{"a":1}}"#, "json", "{\n  \"a\": 1\n}"),
        (r#""application/json":{}"#, "json", ""),
        (r#""application/json":{"examples":{"x":{"value":null}}}"#, "json", "null"),
        (r#""text/plain":{"example":"line 1\nline \"2\""}"#, "text", "line 1\nline \"2\""),
        (r#""application/xml":{"example":"<a/>"}"#, "text", "<a/>"),
        (r#""application/xml":{"example":"<a/>"},"application/json":{"example":1}"#, "json", "1"),
        (r#""application/octet-stream":{"schema":{"type":"string","format":"binary"}}"#, "text", ""),
    ] {
        let i = cycle(&op(&format!(r#""requestBody":{{"content":{{{content}}}}}"#)));
        assert_eq!((only(&i).body_type.as_str(), only(&i).body.as_str()), (kind, text), "{content}");
    }
}

#[test]
fn body_is_made_from_the_schema_when_there_is_no_example() {
    let i = cycle(&doc(
        r##""components":{"schemas":{
          "Base":{"type":"object","properties":{"id":{"type":"integer","readOnly":true},"name":{"type":"string"}}},
          "Node":{"type":"object","properties":{"v":{"type":"integer","minimum":3},"next":{"$ref":"#/components/schemas/Node"}}},
          "User":{"allOf":[{"$ref":"#/components/schemas/Base"},{"type":"object","properties":{
            "email":{"type":"string","format":"email"},"role":{"type":"string","enum":["admin","user"]},
            "tags":{"type":"array","items":{"type":"string","example":"vip"}},"ok":{"type":"boolean","default":true},
            "pet":{"oneOf":[{"type":"object","properties":{"bark":{"type":"boolean"}}},{"type":"string"}]}}}]}}},
        "paths":{"/user":{"post":{"summary":"user","requestBody":{"content":{"application/json":{"schema":{"$ref":"#/components/schemas/User"}}}},
          "responses":{"200":{"description":"OK"}}}},
        "/node":{"post":{"summary":"node","requestBody":{"content":{"application/json":{"schema":{"$ref":"#/components/schemas/Node"}}}},
          "responses":{"200":{"description":"OK"}}}}}"##,
    ));
    let user: Value = serde_json::from_str(&named(&i, "user").body).unwrap();
    assert_eq!(
        user,
        json!({"name":"string","email":"user@example.com","role":"admin","tags":["vip"],"ok":true,"pet":{"bark":false}})
    );
    assert!(named(&i, "node").body.contains("\"v\": 3"));
}

#[test]
fn forms_and_file_uploads() {
    for media in ["multipart/form-data", "application/x-www-form-urlencoded"] {
        let i = cycle(&doc(&format!(
            r##""components":{{"schemas":{{"F":{{"type":"object","required":["a"],"properties":{{
              "a":{{"type":"string","description":"First"}},"b":{{"type":"string","example":"2"}},"c":{{"type":"string"}},
              "tags":{{"type":"array","items":{{"type":"string"}},"example":["x","y"]}}}}}}}}}},
            "paths":{{"/x":{{"post":{{"requestBody":{{"content":{{"{media}":{{"schema":{{"$ref":"#/components/schemas/F"}}}}}}}},
              "responses":{{"200":{{"description":"OK"}}}}}}}}}}"##
        )));
        let r = only(&i);
        assert_eq!(on(&r.body_pairs_json), pairs(&[("a", ""), ("b", "2"), ("tags", "x"), ("tags", "y")]), "{media}");
        assert!(r.body_pairs_json.contains("First") && r.body_pairs_json.contains("\"c\""));
    }
    let i = cycle(&op(
        r#""requestBody":{"content":{"multipart/form-data":{"schema":{"type":"object","required":["photo"],"properties":{
        "photo":{"type":"string","format":"binary"},"docs":{"type":"array","items":{"type":"string","format":"binary"}},"note":{"type":"string"}}}}}}"#,
    ));
    let rows = kv_rows(&only(&i).body_pairs_json).unwrap();
    let files: Vec<_> = rows.iter().filter(|r| r.kind.as_deref() == Some("file")).map(|r| (r.key.as_str(), r.enabled)).collect();
    assert_eq!(files, [("photo", true), ("docs", false)]);
}

// ---------- Structure ----------

#[test]
fn names_folders_order_and_docs() {
    let i = cycle(&doc(
        r#""tags":[{"name":"Zoo"},{"name":"Empty"},{"name":"Zoo"}],"paths":{
        "/z":{"put":{"summary":"Put first","tags":["Zoo"],"description":"**Bold**\n\n- a","responses":{"200":{"description":"OK"}}},
              "get":{"operationId":"getZ","tags":["Late"],"responses":{"200":{"description":"OK"}}}},
        "/a":{"get":{"responses":{"200":{"description":"OK"}}},"x-note":1},"x-paths":{"any":1}}"#,
    ));
    let c = &i.collection;
    assert_eq!(c.requests.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Put first", "getZ", "GET /a"]);
    assert_eq!(c.requests[0].description, "**Bold**\n\n- a");
    assert_eq!(c.folders.iter().map(|f| f.tag.as_str()).collect::<Vec<_>>(), ["Zoo", "Empty"]);
    assert_eq!(c.requests[1].folder.as_deref(), Some("Late"));
}

#[test]
fn openapi_32_nested_tags_stay_nested_in_a_303_file() {
    let i = cycle(
        r#"{"openapi":"3.2.0","info":{"title":"N","version":"1"},"tags":[{"name":"Child","parent":"Top"},{"name":"Top"}],
        "paths":{"/x":{"get":{"tags":["Child"],"responses":{"200":{"description":"OK"}}}}}}"#,
    );
    assert_eq!(i.collection.folders[0].parent.as_deref(), Some("Top"));
    let out: Value = serde_json::from_str(&export(&i.collection, &[])).unwrap();
    assert_eq!(out["openapi"], "3.0.3");
}

/// What OpenAPI has no field for: repeated requests, order, tests, scripts, saved values.
#[test]
fn flows_survive_through_x_inpost() {
    let r = |name: &str, method: &str, url: &str| ApiRequest {
        name: name.into(),
        method: method.into(),
        url: url.into(),
        ..Default::default()
    };
    let mut login = r("Login", "POST", "{{baseUrl}}/login");
    login.auth_type = "none".into();
    login.extractors_json = rows_json(&[row("token", "$.data.token".into(), true, None)]);
    login.tests_json = rows_json(&[row("status", "200".into(), true, None), row("$.ok", "true".into(), false, None)]);
    login.pre_request_script = "console.log('hi')\n".into();
    login.post_response_script = "pm.test(\"x\", () => {})".into();
    let mut bad = r("Bad login", "POST", "{{baseUrl}}/login");
    bad.auth_type = "bearer".into();
    bad.auth_json = r#"{"token":"{{staffToken}}"}"#.into();
    let col = ApiCollection {
        name: "Flows".into(),
        description: "How to run".into(),
        auth_type: "bearer".into(),
        auth_json: r#"{"token":"{{playerToken}}"}"#.into(),
        folders: vec![
            ApiFolder { tag: "A / Steps".into(), name: "Steps".into(), parent: Some("A".into()) },
            ApiFolder { tag: "A".into(), name: "A".into(), parent: None },
        ],
        requests: vec![
            r("Zebra", "GET", "{{baseUrl}}/z/{{id}}"),
            login,
            r("Slots", "GET", "{{baseUrl}}/a"),
            bad,
            r("Login", "POST", "{{baseUrl}}/login"),
            r("Clear cache", "PURGE", "{{baseUrl}}/a"),
            r("Zebra", "DELETE", "{{baseUrl}}/z/{{id}}"),
            r("Другой", "GET", "https://{{fileHost}}/b"),
        ],
    };
    same_after_rounds(&col, &pairs(&[("baseUrl", "https://a.com")]));
    let i = import_openapi(&export(&col, &[])).unwrap();
    assert!(i.notes.iter().any(|n| n.contains("scripts")), "{:?}", i.notes);
    // `token` is saved by the login step, so the user is not asked for it.
    assert_eq!(used_vars(&i.collection), ["playerToken", "baseUrl", "id", "staffToken", "fileHost"]);
}

#[test]
fn same_path_with_other_parameter_names() {
    let r = |method: &str, url: &str| ApiRequest { name: method.into(), method: method.into(), url: url.into(), ..Default::default() };
    let col = ApiCollection {
        name: "P".into(),
        description: String::new(),
        auth_type: "none".into(),
        auth_json: "{}".into(),
        folders: vec![],
        requests: vec![r("GET", "{{baseUrl}}/u/{id}"), r("PUT", "{{baseUrl}}/u/:name"), r("GET", "{{baseUrl}}/u/{other}")],
    };
    let i = cycle(&export(&col, &[]));
    let urls: Vec<_> = i.collection.requests.iter().map(|r| r.url.as_str()).collect();
    assert_eq!(urls, ["{{baseUrl}}/u/{id}", "{{baseUrl}}/u/{name}", "{{baseUrl}}/u/{other}"]);
}

#[test]
fn odd_user_input_still_exports_valid_files() {
    let r = |url: &str| ApiRequest { name: "same".into(), url: url.into(), body_type: "json".into(), ..Default::default() };
    let mut requests: Vec<ApiRequest> = [
        "", "/", "{{baseUrl}}", "{{ baseUrl }}/a?x={{y}}&x=2#frag", "https://a.com", "a.com/x", "localhost:3000/{id}/{id}",
        "{{baseUrl}}/a b/ü/{}", "{{proto}}://{{host}}:{{port}}/x", "{{baseUrl}}/{{$guid}}", "http://[::1]:80/x", "???", "{{", "}}/{x",
    ]
    .iter()
    .map(|u| r(u))
    .collect();
    let mut odd = r("{{baseUrl}}/odd");
    odd.method = "".into();
    odd.body = "{ broken, // json\n".into();
    odd.headers_json = r#"[["Content-Type","{{ct}}"],["Accept","text/html;q=0.9, */*"],["x-a","1"],["X-A","2"],["","v"]]"#.into();
    odd.query_json = "not json".into();
    odd.auth_type = "apikey".into();
    odd.name = "   ".into();
    requests.push(odd);
    let col = ApiCollection {
        name: "".into(), description: "".into(), auth_type: "inherit".into(), auth_json: "".into(), folders: vec![], requests,
    };
    let i = cycle(&export(&col, &[]));
    assert_eq!(i.collection.requests.len(), col.requests.len());
}

// ---------- Files as they come ----------

/// The files of OpenAI and DigitalOcean have these.
#[test]
fn yaml_numbers_too_large_for_json() {
    let i = cycle(
        "openapi: 3.1.0\ninfo: {title: Big, version: '1'}\npaths:\n  /x:\n    get:\n      parameters:\n        - name: seed\n          in: query\n          schema:\n            type: integer\n            minimum: -9223372036854776000\n            maximum: 18446744073709552000\n            default: 9223372036854775807\n      responses:\n        '200': {description: OK}\n",
    );
    assert_eq!(on(&only(&i).query_json), pairs(&[("seed", "9223372036854775807")]));
}

#[test]
fn yaml_and_versions() {
    let yaml = |v: &str| format!(
        "openapi: {v}\ninfo:\n  title: Y\n  version: '1'\npaths:\n  /health:\n    get:\n      operationId: health\n      responses:\n        200:\n          description: OK\n        default: &e\n          description: Err\n"
    );
    for v in ["3.0.0", "3.0.4", "3.1.0", "3.1.1", "3.2.0"] {
        let i = cycle(&yaml(v));
        assert!(i.notes.is_empty(), "{v}: {:?}", i.notes);
    }
    // `3.1` is a number in YAML, and 3.9 does not exist: still imported.
    for v in ["3.1", "3.9.0"] {
        assert_eq!(only(&cycle(&yaml(v))).name, "health");
    }
    cycle(&format!("\u{feff}{}", op(r#""summary":"with BOM""#)));
}

#[test]
fn invalid_files_are_imported_with_a_note() {
    for (spec, note) in [
        (r#"{"openapi":"3.0.3","paths":{"/x":{"get":{}}}}"#.to_string(), "info"),
        (op(r#""security":[{"nope":[]}]"#), "nope"),
        (op(r##""parameters":[{"$ref":"#/components/parameters/Gone"}]"##), "Gone"),
        (op(r#""parameters":[{"$ref":"other.yaml"}]"#), "outside this file"),
        (op(r#""parameters":"wrong","requestBody":7,"tags":"x","servers":{}"#), "parameters"),
    ] {
        let i = cycle(&spec);
        assert!(i.notes.iter().any(|n| n.contains(note)), "{spec}\n{:?}", i.notes);
    }
}

/// Problems that Inpost handles are one line, not a list the user has to read.
#[test]
fn handled_problems_are_not_listed() {
    let no_responses = r#""get":{"operationId":"a"},"put":{"operationId":"a"}"#;
    for (spec, note) in [
        (doc(&format!(r#""paths":{{"/{{{{baseUrl}}}}/x/{{{{id}}}}":{{{no_responses}}}}}"#)), "{{variables}}"),
        (doc(&format!(r#""servers":[{{"url":"{{{{baseUrl}}}}"}}],"paths":{{"/x/:id":{{{no_responses}}}}}"#)), "{{variables}}"),
        (doc(&format!(r#""paths":{{"/x/{{a}}":{{{no_responses}}},"y":{{"get":{{}}}}}}"#)), "rules that Inpost does not need"),
    ] {
        let i = cycle(&spec);
        assert_eq!(i.notes.len(), 1, "{:?}", i.notes);
        assert!(i.notes[0].contains(note), "{:?}", i.notes);
    }
}

#[test]
fn other_files_are_refused_with_a_reason() {
    for (text, why) in [
        ("", "empty"),
        ("just text", "Not an OpenAPI file"),
        ("{ \"openapi\": ", "invalid"),
        ("[]", "Not an OpenAPI file"),
        (r#"{"info":{"name":"Postman"},"item":[]}"#, "Not an OpenAPI file"),
        (r#"{"swagger":"2.0","paths":{}}"#, "Swagger 2.0"),
        (r#"{"openapi":"4.0.0","paths":{}}"#, "not supported"),
        (r#"{"openapi":"3.0.3"}"#, "no paths"),
        (r#"{"openapi":"3.0.3","paths":{}}"#, "no requests"),
    ] {
        let e = import_openapi(text).expect_err(text);
        assert!(e.contains(why), "{text} → {e}");
    }
}
