//! Signing out, exporting and deleting an account.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use hub_marketplace::state::AppState;
use hub_marketplace::{router, test_state};
use rusqlite::types::ValueRef;
use serde_json::{json, Value};
use tower::ServiceExt;

const ADMIN: &str = "test-admin";
const PASSWORD: &str = "hunter22222";

async fn call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = match body {
        Some(b) => req
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string()))
            .unwrap(),
        None => req.body(Body::empty()).unwrap(),
    };
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// Like `call`, and it has to work.
async fn ok(app: &axum::Router, method: &str, uri: &str, token: &str, body: Value) -> Value {
    let (st, b) = call(app, method, uri, Some(token), Some(body.clone())).await;
    assert_eq!(st, StatusCode::OK, "{method} {uri} {body}: {b}");
    b
}

async fn sign_in(app: &axum::Router, handle: &str) -> String {
    let (st, b) = call(app, "POST", "/auth/login", None,
        Some(json!({ "email": format!("{handle}@secret.test"), "password": PASSWORD }))).await;
    assert_eq!(st, StatusCode::OK);
    b["token"].as_str().unwrap().to_string()
}

async fn account(app: &axum::Router, handle: &str) -> String {
    let (_, body) = call(app, "POST", "/auth/register", None,
        Some(json!({ "email": format!("{handle}@secret.test"), "password": PASSWORD }))).await;
    let verify = body["verify_token"].as_str().unwrap().to_string();
    call(app, "GET", &format!("/auth/verify?token={verify}"), None, None).await;
    let token = sign_in(app, handle).await;
    ok(app, "POST", "/account/handle", &token, json!({ "handle": handle })).await;
    token
}

async fn signed_in(app: &axum::Router, token: &str) -> bool {
    call(app, "GET", "/auth/whoami", Some(token), None).await.0 == StatusCode::OK
}

fn preset(id: &str, version: &str) -> Value {
    json!({ "kind": "preset", "preset_json": "{}", "manifest":
        json!({ "id": id, "name": "P", "version": version, "api": 1, "permissions": [] }).to_string() })
}

fn tables(state: &AppState) -> Vec<String> {
    state.db.lock()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").unwrap()
        .query_map([], |r| r.get(0)).unwrap()
        .collect::<Result<_, _>>().unwrap()
}

/// "table.column: value" for every value in the database, as text.
fn everything(state: &AppState) -> Vec<String> {
    let names = tables(state);
    let db = state.db.lock();
    let mut out = Vec::new();
    for t in names {
        let mut stmt = db.prepare(&format!("SELECT * FROM {t}")).unwrap();
        let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let mut rows = stmt.query([]).unwrap();
        while let Some(r) = rows.next().unwrap() {
            for (i, c) in cols.iter().enumerate() {
                let v = match r.get_ref(i).unwrap() {
                    ValueRef::Text(b) | ValueRef::Blob(b) => String::from_utf8_lossy(b).to_lowercase(),
                    ValueRef::Integer(n) => n.to_string(),
                    _ => continue,
                };
                out.push(format!("{t}.{c}: {v}"));
            }
        }
    }
    out
}

#[tokio::test]
async fn signing_out_ends_the_session_on_the_server() {
    let app = router(test_state());
    let first = account(&app, "leaver").await;
    let second = sign_in(&app, "leaver").await;
    let third = sign_in(&app, "leaver").await;

    ok(&app, "POST", "/auth/logout", &first, json!({})).await;
    assert!(!signed_in(&app, &first).await);
    assert!(signed_in(&app, &second).await, "other devices stay signed in");
    ok(&app, "POST", "/auth/logout", &first, json!({})).await;

    ok(&app, "POST", "/auth/logout-all", &second, json!({})).await;
    assert!(!signed_in(&app, &second).await && !signed_in(&app, &third).await);
}

#[tokio::test]
async fn a_copy_of_the_database_is_not_a_set_of_logins() {
    let state = test_state();
    let app = router(state.clone());
    let token = account(&app, "someone").await;
    assert!(signed_in(&app, &token).await);
    assert!(!everything(&state).iter().any(|v| v.contains(&token)));
    let stored: String = state.db.lock()
        .query_row("SELECT token FROM tokens", [], |r| r.get(0)).unwrap();
    assert!(!signed_in(&app, &stored).await, "what is stored must not work as a token");
}

/// Every table, and why it is safe after a deletion. Adding a table to the
/// schema fails this until somebody decides, and `erase` does it.
#[test]
fn every_table_has_been_thought_about() {
    let emptied = [
        "audit", "blocks", "bundles", "comments", "favourites", "follows", "invites", "notifications",
        "ratings", "reports", "reviews", "shouts", "tokens", "topic_replies", "topics", "user_presets", "users",
    ];
    let nothing_personal = ["bundle_media", "collection_items", "collections"];
    let mut known: Vec<&str> = emptied.into_iter().chain(nothing_personal).collect();
    known.sort();
    assert_eq!(tables(&test_state()), known, "account.rs: decide what deleting an account does to it");
}

#[tokio::test]
async fn deleting_an_account_leaves_nothing_that_says_who_it_was() {
    let state = test_state();
    let app = router(state.clone());
    let me = account(&app, "firstname").await;
    let friend = account(&app, "friend").await;
    let png = { use base64::Engine; base64::engine::general_purpose::STANDARD
        .encode([vec![0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], b"zzmarker".to_vec()].concat()) };

    // Touch every table with something recognisable.
    ok(&app, "PATCH", "/account", &me, json!({ "displayName": "zzmarker", "bio": "zzmarker", "links": ["https://zzmarker.test"], "accent": "#123456" })).await;
    ok(&app, "POST", "/account/avatar", &me, json!({ "image": png })).await;
    ok(&app, "POST", "/submissions", &me, preset("mine", "1.0.0")).await;
    ok(&app, "POST", "/submissions", &friend, preset("theirs", "1.0.0")).await;
    ok(&app, "POST", "/account/presets", &me, json!({ "file": "zzmarker.json", "content": "enp6" })).await;
    ok(&app, "POST", "/comments", &me, json!({ "id": "theirs", "body": "zzmarker @friend" })).await;
    ok(&app, "POST", "/reviews", &me, json!({ "id": "theirs", "body": "zzmarker" })).await;
    ok(&app, "POST", "/ratings", &me, json!({ "id": "theirs", "stars": 4 })).await;
    ok(&app, "POST", "/favourites", &me, json!({ "id": "theirs" })).await;
    ok(&app, "POST", "/shouts", &me, json!({ "body": "zzmarker" })).await;
    let topic = ok(&app, "POST", "/topics", &me, json!({ "title": "zzmarker", "body": "zzmarker" })).await["id"].clone();
    ok(&app, "POST", "/topics/replies", &friend, json!({ "topicId": topic, "body": "a reply from a friend" })).await;
    ok(&app, "POST", "/topics/replies", &me, json!({ "topicId": topic, "body": "zzmarker" })).await;
    ok(&app, "POST", "/follows", &me, json!({ "handle": "friend" })).await;
    ok(&app, "POST", "/follows", &friend, json!({ "handle": "firstname" })).await;
    ok(&app, "POST", "/blocks", &me, json!({ "handle": "friend" })).await;
    ok(&app, "POST", "/reports", &me, json!({ "targetKind": "bundle", "targetId": "theirs", "reason": "zzmarker" })).await;
    ok(&app, "POST", "/reports", &friend, json!({ "targetKind": "creator", "targetId": "firstname", "reason": "about them" })).await;
    ok(&app, "POST", "/admin/moderate", ADMIN, json!({ "action": "set-role", "handle": "firstname", "role": "admin" })).await;
    ok(&app, "POST", "/admin/invites", &me, json!({ "note": "zzmarker" })).await;
    ok(&app, "POST", "/admin/moderate", &me, json!({ "action": "grant-badge", "handle": "friend", "badge": "creator" })).await;
    // A rename leaves the old name behind in all the snapshots above.
    ok(&app, "POST", "/admin/moderate", ADMIN, json!({ "action": "rename-handle", "handle": "firstname", "newHandle": "SecondName" })).await;

    let (st, _) = call(&app, "DELETE", "/account", Some(&me), Some(json!({ "password": "a guess" }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert!(signed_in(&app, &me).await, "a wrong password changes nothing");
    ok(&app, "DELETE", "/account", &me, json!({ "password": PASSWORD })).await;

    for trace in ["zzmarker", "firstname", "secondname", "123456"] {
        let left: Vec<String> = everything(&state).into_iter().filter(|v| v.contains(trace)).collect();
        assert!(left.is_empty(), "{trace} is still in {left:?}");
    }
    assert!(!signed_in(&app, &me).await);
    let (st, _) = call(&app, "POST", "/auth/login", None, Some(json!({ "email": "firstname@secret.test", "password": PASSWORD }))).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // The thread still reads, and the friend's words are untouched.
    let (_, r) = call(&app, "GET", &format!("/topics/replies?topicId={topic}"), None, None).await;
    let bodies: Vec<&str> = r["replies"].as_array().unwrap().iter().map(|r| r["body"].as_str().unwrap()).collect();
    assert_eq!(bodies, ["a reply from a friend", "[deleted]"]);

    // What they published stays, unnamed, and nobody else can take the id.
    let (_, idx) = call(&app, "GET", "/index.json", None, None).await;
    let mine = idx["bundles"].as_array().unwrap().iter().find(|b| b["id"] == "mine").unwrap().clone();
    assert_eq!((&mine["authorDisplay"], &mine["authorHandle"]), (&json!("Deleted user"), &Value::Null));
    let (st, _) = call(&app, "POST", "/submissions", Some(&friend), Some(preset("mine", "2.0.0"))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // The address is free again, and starts from nothing.
    let again = account(&app, "firstname").await;
    let (_, acc) = call(&app, "GET", "/account", Some(&again), None).await;
    assert_eq!((&acc["bio"], &acc["role"]), (&Value::Null, &json!("user")));
}

#[tokio::test]
async fn deleting_can_take_published_work_down_too() {
    let app = router(test_state());
    let me = account(&app, "leaver").await;
    ok(&app, "POST", "/submissions", &me, preset("mine", "1.0.0")).await;
    ok(&app, "DELETE", "/account", &me, json!({ "password": PASSWORD, "unpublish": true })).await;
    let (_, idx) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(idx["bundles"], json!([]));
}

#[tokio::test]
async fn deleting_a_suspended_account_does_not_put_its_work_back() {
    let app = router(test_state());
    let me = account(&app, "banned").await;
    ok(&app, "POST", "/submissions", &me, preset("bad", "1.0.0")).await;
    ok(&app, "POST", "/admin/moderate", ADMIN, json!({ "action": "suspend", "handle": "banned" })).await;
    ok(&app, "DELETE", "/account", &me, json!({ "password": PASSWORD })).await;
    let (_, idx) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(idx["bundles"], json!([]));
}

#[tokio::test]
async fn an_export_has_your_data_and_none_of_the_secrets() {
    let state = test_state();
    let app = router(state.clone());
    let me = account(&app, "curious").await;
    let other = account(&app, "other").await;
    ok(&app, "POST", "/submissions", &me, preset("mine", "1.0.0")).await;
    ok(&app, "POST", "/comments", &me, json!({ "id": "mine", "body": "my words" })).await;
    ok(&app, "POST", "/comments", &other, json!({ "id": "mine", "body": "their words" })).await;

    let (st, x) = call(&app, "GET", "/account/export", Some(&me), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(x["account"]["email"], "curious@secret.test");
    assert_eq!(x["bundles"][0]["id"], "mine");
    assert_eq!(x["comments"].as_array().unwrap().len(), 1);
    assert_eq!(x["comments"][0]["body"], "my words");
    let text = x.to_string();
    for secret in ["pass_hash", "$argon2", "sha256:", "other@secret.test"] {
        assert!(!text.contains(secret), "{secret}");
    }
    assert_eq!(call(&app, "GET", "/account/export", None, None).await.0, StatusCode::UNAUTHORIZED);
}
