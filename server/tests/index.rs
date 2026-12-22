use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use hub_marketplace::keys::verify_index;
use hub_marketplace::{router, test_state};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

async fn call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<serde_json::Value>,
) -> (StatusCode, Vec<u8>) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = if let Some(b) = body {
        req.header(header::CONTENT_TYPE, "application/json")
            .header("x-forwarded-for", "1.1.1.1")
            .body(Body::from(b.to_string()))
            .unwrap()
    } else {
        req.header("x-forwarded-for", "1.1.1.1").body(Body::empty()).unwrap()
    };
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, bytes)
}

async fn setup_approved_preset(app: &axum::Router) {
    let (_, body) = call(app, "POST", "/auth/register", None,
        Some(serde_json::json!({"email": "a@b.c", "password": "hunter22"}))).await;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let verify = v["verify_token"].as_str().unwrap().to_string();
    call(app, "GET", &format!("/auth/verify?token={verify}"), None, None).await;
    let (_, body) = call(app, "POST", "/auth/login", None,
        Some(serde_json::json!({"email": "a@b.c", "password": "hunter22"}))).await;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let t = v["token"].as_str().unwrap().to_string();
    // 0.9.0: publishing requires a claimed handle, and the index now carries
    // it as `authorHandle`.
    call(app, "POST", "/account/handle", Some(&t),
        Some(serde_json::json!({ "handle": "indexer" }))).await;
    let (st, _) = call(app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "preset",
        "manifest": serde_json::json!({"id":"cool-preset","name":"P","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "preset_json": "{\"baseVals\":{}}"
    }))).await;
    assert_eq!(st, StatusCode::OK);
    // Plus a pending visualizer that must NOT appear in the index.
    let (st, _) = call(app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "visualizer",
        "manifest": serde_json::json!({"id":"pending-viz","name":"V","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "code": "x()"
    }))).await;
    assert_eq!(st, StatusCode::OK);
}

fn extract_bundles_str(raw: &str) -> String {
    // The signature covers the exact "bundles" array substring.
    let start = raw.find("\"bundles\":").unwrap() + "\"bundles\":".len();
    let rest = &raw[start..];
    let end = rest.rfind(",\"pubkey\"").unwrap();
    rest[..end].to_string()
}

#[tokio::test]
async fn index_lists_only_approved_and_signature_verifies() {
    let app = router(test_state());
    setup_approved_preset(&app).await;

    let (st, body) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let raw = String::from_utf8(body).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let bundles = v["bundles"].as_array().unwrap();
    assert_eq!(bundles.len(), 1);
    assert_eq!(bundles[0]["id"], "cool-preset");
    assert_eq!(bundles[0]["author"], "a@b***");

    let bundles_str = extract_bundles_str(&raw);
    let sig = v["sig"].as_str().unwrap();
    let pubkey = v["pubkey"].as_str().unwrap();
    assert!(verify_index(&bundles_str, sig, pubkey), "signature must verify");

    // Tampered payload fails.
    let tampered = bundles_str.replace("cool-preset", "evil-preset");
    assert!(!verify_index(&tampered, sig, pubkey));
}

#[tokio::test]
async fn download_matches_sha_and_increments_count() {
    let app = router(test_state());
    setup_approved_preset(&app).await;

    let (st, zip1) = call(&app, "GET", "/bundle/cool-preset/1.0.0", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let (_, idx) = call(&app, "GET", "/index.json", None, None).await;
    let v: serde_json::Value = serde_json::from_slice(&idx).unwrap();
    assert_eq!(v["bundles"][0]["downloads"], 1);
    assert_eq!(
        v["bundles"][0]["sha256"].as_str().unwrap(),
        hex::encode(Sha256::digest(&zip1))
    );

    // Pending bundle is not downloadable.
    let (st, _) = call(&app, "GET", "/bundle/pending-viz/1.0.0", None, None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

async fn make_user(app: &axum::Router, email: &str) -> String {
    let (_, body) = call(app, "POST", "/auth/register", None,
        Some(serde_json::json!({"email": email, "password": "hunter22"}))).await;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let verify = v["verify_token"].as_str().unwrap().to_string();
    call(app, "GET", &format!("/auth/verify?token={verify}"), None, None).await;
    let (_, body) = call(app, "POST", "/auth/login", None,
        Some(serde_json::json!({"email": email, "password": "hunter22"}))).await;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let token = v["token"].as_str().unwrap().to_string();
    // 0.9.0: publishing requires a claimed handle. From the WHOLE address,
    // since "a@b.c" has a one-character local part and the minimum is three.
    let slug: String = email.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let handle: String = format!("u{slug}").chars().take(24).collect();
    call(app, "POST", "/account/handle", Some(&token),
        Some(serde_json::json!({ "handle": handle }))).await;
    token
}

fn png_bytes() -> Vec<u8> {
    [vec![0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], vec![0u8; 16]].concat()
}

/// The index's `hasPreview` field must reflect whether a `preview` BLOB is
/// stored, and adding the field must not disturb the signed substring — the
/// signature still has to verify over the (now-larger) `bundles` array.
#[tokio::test]
async fn index_reports_has_preview_and_signature_still_verifies() {
    use base64::Engine;
    let app = router(test_state());
    let t = make_user(&app, "a@b.c").await;
    let preview_b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes());

    let (st, _) = call(&app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "preset",
        "manifest": serde_json::json!({"id":"with-preview","name":"P","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "preset_json": "{\"baseVals\":{}}",
        "preview": preview_b64,
    }))).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = call(&app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "preset",
        "manifest": serde_json::json!({"id":"without-preview","name":"P","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "preset_json": "{\"baseVals\":{}}",
    }))).await;
    assert_eq!(st, StatusCode::OK);

    let (st, body) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let raw = String::from_utf8(body).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let bundles = v["bundles"].as_array().unwrap();
    let with = bundles.iter().find(|b| b["id"] == "with-preview").unwrap();
    let without = bundles.iter().find(|b| b["id"] == "without-preview").unwrap();
    assert_eq!(with["hasPreview"], serde_json::json!(true));
    assert_eq!(without["hasPreview"], serde_json::json!(false));

    let bundles_str = extract_bundles_str(&raw);
    let sig = v["sig"].as_str().unwrap();
    let pubkey = v["pubkey"].as_str().unwrap();
    assert!(verify_index(&bundles_str, sig, pubkey), "signature must verify with hasPreview present");
}

/// An unapproved bundle's preview must not leak through the preview
/// endpoint, exactly like the zip download.
#[tokio::test]
async fn preview_endpoint_404s_for_unapproved_bundle() {
    use base64::Engine;
    let app = router(test_state());
    let t = make_user(&app, "a@b.c").await;
    let preview_b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes());

    let (st, _) = call(&app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "visualizer",
        "manifest": serde_json::json!({"id":"pending-with-preview","name":"V","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "code": "x()",
        "preview": preview_b64,
    }))).await;
    assert_eq!(st, StatusCode::OK);

    let (st, _) = call(&app, "GET", "/bundle/pending-with-preview/1.0.0/preview", None, None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

/// An approved bundle with no stored preview 404s; one with a preview
/// serves the raw bytes with a content type sniffed from the bytes.
#[tokio::test]
async fn preview_endpoint_404s_without_preview_and_serves_sniffed_mime_with_one() {
    use base64::Engine;
    let app = router(test_state());
    let t = make_user(&app, "a@b.c").await;
    let png = png_bytes();
    let preview_b64 = base64::engine::general_purpose::STANDARD.encode(&png);

    let (st, _) = call(&app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "preset",
        "manifest": serde_json::json!({"id":"preview-preset","name":"P","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "preset_json": "{\"baseVals\":{}}",
        "preview": preview_b64,
    }))).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = call(&app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
        "kind": "preset",
        "manifest": serde_json::json!({"id":"no-preview-preset","name":"P","version":"1.0.0","api":1,"permissions":[]}).to_string(),
        "preset_json": "{\"baseVals\":{}}",
    }))).await;
    assert_eq!(st, StatusCode::OK);

    // No preview stored -> 404, even though the bundle itself is approved.
    let (st, _) = call(&app, "GET", "/bundle/no-preview-preset/1.0.0/preview", None, None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Preview stored -> 200 with a mime type sniffed from the bytes.
    let req = Request::builder()
        .method("GET")
        .uri("/bundle/preview-preset/1.0.0/preview")
        .header("x-forwarded-for", "1.1.1.1")
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers().get(header::CONTENT_TYPE).unwrap(), "image/png");
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    assert_eq!(bytes, png);
}

/// Attribution rides the SIGNED payload: a card can link to a creator with no
/// second fetch, and the link cannot be altered in transit.
#[tokio::test]
async fn the_index_carries_the_author_handle() {
    let app = router(test_state());
    setup_approved_preset(&app).await;

    let (st, body) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let b = v["bundles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "cool-preset")
        .expect("the approved preset is in the index");
    assert_eq!(b["authorHandle"], "indexer");
}

/// Null rather than an empty string: an author who has not claimed a handle
/// has no handle, and "" would render as a link to nowhere.
#[tokio::test]
async fn an_author_with_no_handle_yields_null() {
    let state = test_state();
    {
        let db = state.db.lock();
        db.execute(
            "INSERT INTO users (id, email, pass_hash, verified, created_at) VALUES (9,'nohandle@x','h',1,0)",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO bundles (id, version, kind, name, author_id, status, manifest, sha256, size, created_at)
             VALUES ('orphan','1.0.0','visualizer','Orphan',9,'approved','{}','deadbeef',10,100)",
            [],
        )
        .unwrap();
    }
    let app = router(state);

    let (st, body) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let b = v["bundles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "orphan")
        .expect("the bundle is still listed");
    assert!(b["authorHandle"].is_null(), "no handle means null, not an empty string");
}

/// The public read-only surface is fetched directly by browsers — the studio
/// site's /market/ shelf among them — so it carries open CORS. This is signed
/// public data; authored and admin endpoints stay same-origin-only.
#[tokio::test]
async fn public_read_endpoints_carry_open_cors() {
    let app = router(test_state());
    setup_approved_preset(&app).await;

    for uri in ["/index.json", "/bundle/cool-preset/1.0.0"] {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .header("x-forwarded-for", "1.1.1.1")
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK, "{uri}");
        assert_eq!(
            res.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .map(|v| v.to_str().unwrap()),
            Some("*"),
            "{uri} must allow cross-origin reads"
        );
    }
}

/// The site signs in and posts (ratings, reviews, favourites) from the
/// browser, cross-origin: those requests preflight. Per-handler headers
/// cannot answer OPTIONS — the CORS layer must.
#[tokio::test]
async fn preflight_and_authed_calls_carry_cors() {
    let app = router(test_state());

    let req = Request::builder()
        .method("OPTIONS")
        .uri("/auth/login")
        .header("origin", "http://localhost:8080")
        .header("access-control-request-method", "POST")
        .header("access-control-request-headers", "content-type, authorization")
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert!(res.status().is_success(), "preflight must succeed, got {}", res.status());
    let allow_origin = res.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN);
    assert_eq!(allow_origin.map(|v| v.to_str().unwrap()), Some("*"));
    let allow_headers = res.headers().get(header::ACCESS_CONTROL_ALLOW_HEADERS)
        .map(|v| v.to_str().unwrap().to_lowercase()).unwrap_or_default();
    assert!(allow_headers.contains("authorization"), "authorization must be allowed, got {allow_headers}");
    assert!(allow_headers.contains("content-type"), "content-type must be allowed, got {allow_headers}");

    // A plain authed GET carries the header too (the layer covers everything).
    let req = Request::builder()
        .method("GET")
        .uri("/auth/whoami")
        .header("origin", "http://localhost:8080")
        .header("x-forwarded-for", "1.1.1.1")
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(
        res.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).map(|v| v.to_str().unwrap()),
        Some("*"),
        "even a 401 response must carry CORS so the browser can read the status"
    );
}

// ── a catalog with rows missing must never be signed ────────────────────────

#[tokio::test]
async fn an_unreadable_row_fails_the_index_instead_of_shortening_it() {
    let state = test_state();
    let app = router(state.clone());
    setup_approved_preset(&app).await;
    let (st, _) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);

    // A BLOB where text belongs: the row is there but cannot be read.
    state.db.lock().execute(
        "INSERT INTO bundles (id, version, kind, name, author_id, status, manifest, created_at)
         VALUES ('broken', '1.0.0', 'preset', x'ff00', 1, 'approved', '{}', 1)", []).unwrap();
    let (st, _) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
}

#[tokio::test]
async fn an_empty_index_is_refused_when_approved_bundles_exist() {
    let state = test_state();
    let app = router(state.clone());
    // Genuinely empty is a fine answer.
    let (st, _) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);

    setup_approved_preset(&app).await;
    // Everything approved belongs to somebody suspended: also a fine answer.
    state.db.lock().execute("UPDATE users SET suspended = 1", []).unwrap();
    let (st, _) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);

    // The author rows are gone: that is damage, not an empty store.
    // (With a WHERE: SQLite empties a whole table without reporting any row,
    // so the cached index would answer until it is a minute old.)
    state.db.lock().execute("DELETE FROM users WHERE id > 0", []).unwrap();
    let (st, _) = call(&app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
}

// ── the index must stay small enough for the app to load ────────────────────

/// `n` approved presets by `author`, each about 4 KB in the index.
fn fill(state: &hub_marketplace::state::AppState, author: i64, n: usize) {
    let db = state.db.lock();
    for i in 0..n {
        db.execute(
            "INSERT INTO bundles (id, version, kind, name, author_id, status, manifest, description, created_at)
             VALUES (?1, '1.0.0', 'preset', 'F', ?2, 'approved', '{}', ?3, 1)",
            rusqlite::params![format!("fill-{author}-{i}"), author, "d".repeat(4000)],
        )
        .unwrap();
    }
}

async fn publish_as(app: &axum::Router, token: &str, id: &str, kind: &str) -> (StatusCode, serde_json::Value) {
    let manifest = serde_json::json!({
        "id": id, "name": "P", "version": "1.0.0", "api": 1, "permissions": [], "description": "d".repeat(3500)
    }).to_string();
    let (st, b) = call(app, "POST", "/submissions", Some(token), Some(serde_json::json!({
        "kind": kind, "manifest": manifest, "preset_json": "{}", "code": "v()"
    }))).await;
    (st, serde_json::from_slice(&b).unwrap_or(serde_json::json!(null)))
}

async fn index_size(app: &axum::Router) -> usize {
    let (st, body) = call(app, "GET", "/index.json", None, None).await;
    assert_eq!(st, StatusCode::OK);
    body.len()
}

#[tokio::test]
async fn publishing_stops_before_the_index_outgrows_what_the_app_accepts() {
    let state = test_state();
    let app = router(state.clone());
    let t = make_user(&app, "late@x.y").await;
    // Somebody else (or several somebodies) got it nearly full.
    state.db.lock().execute(
        "INSERT INTO users (id, email, pass_hash, created_at) VALUES (99, 'full@x.y', 'x', 0)", []).unwrap();
    fill(&state, 99, 215);
    let before = index_size(&app).await;

    // A visualizer waits for a person, so it can still be handed in.
    let (st, _) = publish_as(&app, &t, "queued", "visualizer").await;
    assert_eq!(st, StatusCode::OK);

    let mut refused = false;
    for i in 0..9 {
        let (st, _) = publish_as(&app, &t, &format!("more-{i}"), "preset").await;
        if st == StatusCode::INSUFFICIENT_STORAGE {
            refused = true;
            break;
        }
        assert_eq!(st, StatusCode::OK);
    }
    assert!(refused, "nothing stopped the index growing from {before}");
    assert!(index_size(&app).await < 1_048_576);

    // Approval is the other door onto the shelf.
    let (st, _) = call(&app, "POST", "/admin/decide", Some("test-admin"),
        Some(serde_json::json!({ "id": "queued", "version": "1.0.0", "approve": true }))).await;
    assert_eq!(st, StatusCode::INSUFFICIENT_STORAGE);
    let status: String = state.db.lock()
        .query_row("SELECT status FROM bundles WHERE id = 'queued'", [], |r| r.get(0)).unwrap();
    assert_eq!(status, "pending", "a refused approval must not half-apply");
}

#[tokio::test]
async fn one_account_cannot_fill_the_store_for_everybody_else() {
    let state = test_state();
    let app = router(state.clone());
    let greedy = make_user(&app, "greedy@x.y").await;
    let other = make_user(&app, "other@x.y").await;
    let id: i64 = state.db.lock()
        .query_row("SELECT id FROM users WHERE email = 'greedy@x.y'", [], |r| r.get(0)).unwrap();
    fill(&state, id, 31);

    let (st, _) = publish_as(&app, &greedy, "one-more", "preset").await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = publish_as(&app, &other, "theirs", "preset").await;
    assert_eq!(st, StatusCode::OK);

    // Staff publish the first-party catalogue from one account.
    state.db.lock().execute("UPDATE users SET role = 'admin' WHERE id = ?1", [id]).unwrap();
    let (st, _) = publish_as(&app, &greedy, "one-more", "preset").await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn an_enormous_name_or_manifest_is_refused() {
    let app = router(test_state());
    let t = make_user(&app, "big@x.y").await;
    for extra in [
        serde_json::json!({ "name": "n".repeat(1_100_000) }),
        serde_json::json!({ "name": "n".repeat(81) }),
        serde_json::json!({ "junk": "j".repeat(40_000) }),
        serde_json::json!({ "description": "\u{0001}".repeat(100) }),
    ] {
        let mut m = serde_json::json!({ "id": "big", "name": "P", "version": "1.0.0", "api": 1, "permissions": [] });
        m.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        let (st, _) = call(&app, "POST", "/submissions", Some(&t), Some(serde_json::json!({
            "kind": "preset", "manifest": m.to_string(), "preset_json": "{}"
        }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }
}

/// The other ways into the index: a longer name on everything somebody has
/// published, and staff putting work back.
#[tokio::test]
async fn nothing_but_publishing_can_overfill_the_index_either() {
    let state = test_state();
    let app = router(state.clone());
    let t = make_user(&app, "namer@x.y").await;
    let id: i64 = {
        let db = state.db.lock();
        db.execute("INSERT INTO users (id, email, pass_hash, created_at) VALUES (99, 'full@x.y', 'x', 0)", []).unwrap();
        db.execute(
            "INSERT INTO users (id, email, pass_hash, handle, suspended, created_at)
             VALUES (98, 'gone@x.y', 'x', 'gone', 1, 0)", []).unwrap();
        db.query_row("SELECT id FROM users WHERE email = 'namer@x.y'", [], |r| r.get(0)).unwrap()
    };
    fill(&state, 98, 5);
    fill(&state, id, 25);
    // Top the index up to just under the budget, whatever an entry weighs.
    let budget = 1_048_576 / 10 * 9;
    let start = index_size(&app).await;
    fill(&state, 99, 1);
    let each = index_size(&app).await - start;
    state.db.lock().execute("DELETE FROM bundles WHERE author_id = 99", []).unwrap();
    fill(&state, 99, (budget - start) / each);
    let spare = budget - index_size(&app).await;
    state.db.lock().execute(
        "UPDATE bundles SET summary = ?1 WHERE id = 'fill-99-0'", ["s".repeat(spare)]).unwrap();
    state.db.lock().execute(
        "INSERT INTO bundles (id, version, kind, name, author_id, status, manifest, description, created_at)
         VALUES ('pulled', '1.0.0', 'preset', 'F', 99, 'removed', '{}', ?1, 1)", ["d".repeat(4000)]).unwrap();
    let before = index_size(&app).await;

    let patch = |body: serde_json::Value| call(&app, "PATCH", "/account", Some(&t), Some(body));
    let (st, _) = patch(serde_json::json!({ "displayName": "\u{1F600}".repeat(40), "bio": "new" })).await;
    assert_eq!(st, StatusCode::INSUFFICIENT_STORAGE);
    let saved: (Option<String>, Option<String>) = state.db.lock()
        .query_row("SELECT display_name, bio FROM users WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(saved.0, None);
    assert_ne!(saved.1.as_deref(), Some("new"), "a refused change must not half-apply");

    for action in [
        serde_json::json!({ "action": "unhide-bundle", "id": "pulled" }),
        serde_json::json!({ "action": "unsuspend", "handle": "gone" }),
    ] {
        let (st, _) = call(&app, "POST", "/admin/moderate", Some("test-admin"), Some(action.clone())).await;
        assert_eq!(st, StatusCode::INSUFFICIENT_STORAGE, "{action}");
    }
    assert_eq!(index_size(&app).await, before);

    // What adds nothing still works in a full store.
    let (st, _) = patch(serde_json::json!({ "displayName": "Al", "bio": "new" })).await;
    assert_eq!(st, StatusCode::OK);
}

async fn get(app: &axum::Router, uri: &str, headers: &[(header::HeaderName, &str)]) -> axum::response::Response {
    let mut req = Request::builder().uri(uri);
    for (name, value) in headers {
        req = req.header(name, *value);
    }
    app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap()
}

fn etag(res: &axum::response::Response) -> String {
    res.headers()[header::ETAG].to_str().unwrap().to_string()
}

#[tokio::test]
async fn an_unchanged_index_is_not_sent_again() {
    let app = router(test_state());
    setup_approved_preset(&app).await;
    let first = etag(&get(&app, "/index.json", &[]).await);
    let again = get(&app, "/index.json", &[(header::IF_NONE_MATCH, &first)]).await;
    assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
    assert!(again.into_body().collect().await.unwrap().to_bytes().is_empty());
}

/// Every route that changes what the index says has to show at once, whether
/// or not its author knew there was a cache. Two that live far from it.
#[tokio::test]
async fn a_cached_index_never_hides_a_change() {
    let state = test_state();
    let app = router(state.clone());
    setup_approved_preset(&app).await;
    let before = etag(&get(&app, "/index.json", &[]).await);

    state.db.lock().execute("UPDATE users SET display_name = 'New Name'", []).unwrap();
    let res = get(&app, "/index.json", &[(header::IF_NONE_MATCH, &before)]).await;
    assert_eq!(res.status(), StatusCode::OK);
    let renamed = etag(&res);
    assert_ne!(renamed, before);

    let (st, _) = call(&app, "POST", "/admin/moderate", Some("test-admin"), Some(serde_json::json!({
        "action": "suspend", "handle": "indexer",
    }))).await;
    assert_eq!(st, StatusCode::OK);
    let (_, body) = call(&app, "GET", "/index.json", None, None).await;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(v["bundles"].as_array().unwrap().is_empty(), "a suspended author's work must be gone at once");
}

/// Otherwise every install would make every app download the catalogue again.
#[tokio::test]
async fn a_download_does_not_by_itself_change_the_index() {
    let state = test_state();
    let app = router(state.clone());
    setup_approved_preset(&app).await;
    let before = etag(&get(&app, "/index.json", &[]).await);
    get(&app, "/bundle/cool-preset/1.0.0", &[]).await;
    get(&app, "/bundle/cool-preset/1.0.0", &[]).await;
    assert_eq!(etag(&get(&app, "/index.json", &[]).await), before);

    // The minute-by-minute housekeeping.
    state.index.save_downloads(&state.db.lock());
    let (_, body) = call(&app, "GET", "/index.json", None, None).await;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["bundles"][0]["downloads"], 2);
}

#[tokio::test]
async fn a_compressed_index_is_the_same_index() {
    let app = router(test_state());
    setup_approved_preset(&app).await;
    let plain = get(&app, "/index.json", &[]).await;
    assert!(!plain.headers().contains_key(header::CONTENT_ENCODING));
    let plain = plain.into_body().collect().await.unwrap().to_bytes();
    let packed = get(&app, "/index.json", &[(header::ACCEPT_ENCODING, "gzip")]).await;
    assert_eq!(packed.headers()[header::CONTENT_ENCODING], "gzip");
    let packed = packed.into_body().collect().await.unwrap().to_bytes();
    let mut unpacked = Vec::new();
    std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(&packed[..]), &mut unpacked).unwrap();
    assert_eq!(unpacked, plain);
}

/// A bundle never changes, but it can be withdrawn, and having a copy already
/// must not be a way around that.
#[tokio::test]
async fn a_bundle_is_revalidated_and_a_withdrawn_one_is_gone() {
    let state = test_state();
    let app = router(state.clone());
    setup_approved_preset(&app).await;
    let res = get(&app, "/bundle/cool-preset/1.0.0", &[]).await;
    assert_eq!(res.headers()[header::CACHE_CONTROL], "no-cache");
    let tag = etag(&res);
    let same = [(header::IF_NONE_MATCH, tag.as_str())];
    assert_eq!(get(&app, "/bundle/cool-preset/1.0.0", &same).await.status(), StatusCode::NOT_MODIFIED);
    state.db.lock().execute("UPDATE bundles SET status = 'removed'", []).unwrap();
    assert_eq!(get(&app, "/bundle/cool-preset/1.0.0", &same).await.status(), StatusCode::NOT_FOUND);
}
