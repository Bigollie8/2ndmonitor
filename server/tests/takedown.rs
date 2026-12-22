//! Taking published work off the shelf: by bundle, and by suspending whoever
//! made it.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use hub_marketplace::{router, test_state};
use serde_json::{json, Value};
use tower::ServiceExt;

const ADMIN: &str = "test-admin";

async fn raw(
    app: &axum::Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Vec<u8>) {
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
    (status, res.into_body().collect().await.unwrap().to_bytes().to_vec())
}

async fn call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let (st, b) = raw(app, method, uri, token, body).await;
    (st, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn account(app: &axum::Router, handle: &str) -> String {
    let creds = json!({ "email": format!("{handle}@x.y"), "password": "hunter22222" });
    let (_, body) = call(app, "POST", "/auth/register", None, Some(creds.clone())).await;
    let verify = body["verify_token"].as_str().unwrap().to_string();
    call(app, "GET", &format!("/auth/verify?token={verify}"), None, None).await;
    let (_, body) = call(app, "POST", "/auth/login", None, Some(creds)).await;
    let token = body["token"].as_str().unwrap().to_string();
    call(app, "POST", "/account/handle", Some(&token), Some(json!({ "handle": handle }))).await;
    token
}

async fn publish(app: &axum::Router, token: &str, id: &str, version: &str) -> (StatusCode, Value) {
    let png = [vec![0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], vec![0u8; 16]].concat();
    use base64::Engine;
    call(app, "POST", "/submissions", Some(token), Some(json!({
        "kind": "preset",
        "manifest": json!({"id": id, "name": "P", "version": version, "api": 1, "permissions": []}).to_string(),
        "preset_json": "{\"baseVals\":{\"zoom\":1}}",
        "preview": base64::engine::general_purpose::STANDARD.encode(png),
    }))).await
}

async fn moderate(app: &axum::Router, body: Value) -> StatusCode {
    call(app, "POST", "/admin/moderate", Some(ADMIN), Some(body)).await.0
}

/// "id@version" for everything in the signed index.
async fn shelf(app: &axum::Router) -> Vec<String> {
    let (st, idx) = call(app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);
    idx["bundles"].as_array().unwrap().iter()
        .map(|b| format!("{}@{}", b["id"].as_str().unwrap(), b["version"].as_str().unwrap()))
        .collect()
}

#[tokio::test]
async fn a_removed_bundle_leaves_the_index_and_stops_downloading() {
    let app = router(test_state());
    let t = account(&app, "maker").await;
    publish(&app, &t, "bad", "1.0.0").await;
    publish(&app, &t, "good", "1.0.0").await;

    assert_eq!(moderate(&app, json!({ "action": "hide-bundle", "id": "bad", "reason": "malware" })).await, StatusCode::OK);
    assert_eq!(shelf(&app).await, ["good@1.0.0"]);
    for uri in ["/bundle/bad/1.0.0", "/bundle/bad/1.0.0/preview"] {
        assert_eq!(raw(&app, "GET", uri, None, None).await.0, StatusCode::NOT_FOUND, "{uri}");
    }

    // Again: nothing left to remove, so it must not claim to have done it.
    assert_eq!(moderate(&app, json!({ "action": "hide-bundle", "id": "bad" })).await, StatusCode::NOT_FOUND);

    assert_eq!(moderate(&app, json!({ "action": "unhide-bundle", "id": "bad" })).await, StatusCode::OK);
    assert_eq!(shelf(&app).await, ["bad@1.0.0", "good@1.0.0"]);
    assert_eq!(raw(&app, "GET", "/bundle/bad/1.0.0", None, None).await.0, StatusCode::OK);
}

#[tokio::test]
async fn pulling_one_version_leaves_the_others_and_undo_restores_only_what_it_moved() {
    let app = router(test_state());
    let t = account(&app, "maker").await;
    for v in ["1.0.0", "1.1.0", "1.2.0"] {
        publish(&app, &t, "multi", v).await;
    }
    moderate(&app, json!({ "action": "hide-bundle", "id": "multi", "version": "1.2.0" })).await;
    assert_eq!(shelf(&app).await, ["multi@1.0.0", "multi@1.1.0"]);

    moderate(&app, json!({ "action": "hide-bundle", "id": "multi" })).await;
    assert!(shelf(&app).await.is_empty());

    // Undo the second takedown: 1.2.0 was already down and stays down.
    let (_, log) = call(&app, "GET", "/admin/audit", Some(ADMIN), None).await;
    let entry = &log["entries"][0];
    assert_eq!(entry["action"], "hide-bundle");
    assert_eq!(entry["undoable"], true);
    let (st, _) = call(&app, "POST", "/admin/undo", Some(ADMIN), Some(json!({ "id": entry["id"] }))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(shelf(&app).await, ["multi@1.0.0", "multi@1.1.0"]);
}

#[tokio::test]
async fn a_removed_id_cannot_republish_itself_as_the_next_version() {
    let app = router(test_state());
    let t = account(&app, "maker").await;
    publish(&app, &t, "bad", "1.0.0").await;
    moderate(&app, json!({ "action": "hide-bundle", "id": "bad" })).await;

    let (st, body) = publish(&app, &t, "bad", "1.0.1").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["status"], "pending", "the next version waits for a person");
    assert!(shelf(&app).await.is_empty());

    // And a person can let the fixed version through, payload intact.
    let (st, _) = call(&app, "POST", "/admin/decide", Some(ADMIN),
        Some(json!({ "id": "bad", "version": "1.0.1", "approve": true }))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(shelf(&app).await, ["bad@1.0.1"]);
    let (_, zip) = raw(&app, "GET", "/bundle/bad/1.0.1", None, None).await;
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(zip)).unwrap();
    let mut got = String::new();
    std::io::Read::read_to_string(&mut z.by_name("preset.json").unwrap(), &mut got).unwrap();
    assert_eq!(got, "{\"baseVals\":{\"zoom\":1}}");
}

#[tokio::test]
async fn suspending_an_author_hides_their_work_until_they_are_let_back_in() {
    let app = router(test_state());
    let bad = account(&app, "badactor").await;
    let fan = account(&app, "fan").await;
    publish(&app, &bad, "theirs", "1.0.0").await;
    publish(&app, &fan, "mine", "1.0.0").await;
    call(&app, "POST", "/follows", Some(&fan), Some(json!({ "handle": "badactor" }))).await;
    let (_, feed) = call(&app, "GET", "/feed", Some(&fan), None).await;
    assert_eq!(feed["ids"], json!(["theirs"]));

    moderate(&app, json!({ "action": "suspend", "handle": "badactor" })).await;
    assert_eq!(shelf(&app).await, ["mine@1.0.0"]);
    for uri in ["/bundle/theirs/1.0.0", "/bundle/theirs/1.0.0/preview"] {
        assert_eq!(raw(&app, "GET", uri, None, None).await.0, StatusCode::NOT_FOUND, "{uri}");
    }
    let (_, feed) = call(&app, "GET", "/feed", Some(&fan), None).await;
    assert_eq!(feed["ids"], json!([]));

    // They cannot carry on from the inside either.
    assert_eq!(publish(&app, &bad, "another", "1.0.0").await.0, StatusCode::FORBIDDEN);
    let (st, _) = call(&app, "POST", "/ratings", Some(&bad), Some(json!({ "id": "mine", "stars": 1 }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = call(&app, "POST", "/reviews", Some(&bad), Some(json!({ "id": "mine", "body": "awful" }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    moderate(&app, json!({ "action": "unsuspend", "handle": "badactor" })).await;
    assert_eq!(shelf(&app).await, ["mine@1.0.0", "theirs@1.0.0"]);
    assert_eq!(raw(&app, "GET", "/bundle/theirs/1.0.0", None, None).await.0, StatusCode::OK);
}

#[tokio::test]
async fn an_ordinary_account_cannot_take_a_bundle_down() {
    let app = router(test_state());
    let t = account(&app, "maker").await;
    let other = account(&app, "other").await;
    publish(&app, &t, "good", "1.0.0").await;
    let (st, _) = call(&app, "POST", "/admin/moderate", Some(&other),
        Some(json!({ "action": "hide-bundle", "id": "good" }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert_eq!(shelf(&app).await, ["good@1.0.0"]);
}
