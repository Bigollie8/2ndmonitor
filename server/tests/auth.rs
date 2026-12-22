use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use hub_marketplace::{router, test_state};
use tower::ServiceExt;

async fn post_json(
    app: &axum::Router,
    uri: &str,
    body: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    post_json_ip(app, uri, body, "1.2.3.4").await
}

async fn post_json_ip(
    app: &axum::Router,
    uri: &str,
    body: serde_json::Value,
    ip: &str,
) -> (StatusCode, serde_json::Value) {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", ip)
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let v = if bytes.is_empty() {
        serde_json::json!(null)
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::json!(null))
    };
    (status, v)
}

async fn get(app: &axum::Router, uri: &str) -> (StatusCode, serde_json::Value) {
    let res = app
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let v = serde_json::from_slice(&bytes).unwrap_or(serde_json::json!(null));
    (status, v)
}

#[tokio::test]
async fn register_verify_login_happy_path() {
    let app = router(test_state());
    let (st, body) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    assert_eq!(st, StatusCode::OK);
    let verify = body["verify_token"].as_str().expect("dev mode returns verify_token").to_string();

    // Login before verify → 403
    let (st, _) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    let (st, _) = get(&app, &format!("/auth/verify?token={verify}")).await;
    assert_eq!(st, StatusCode::OK);

    let (st, body) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    assert_eq!(st, StatusCode::OK);
    assert!(body["token"].as_str().unwrap().len() >= 32);
}

#[tokio::test]
async fn wrong_password_401_and_duplicate_email_409() {
    let app = router(test_state());
    let (_, body) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    let verify = body["verify_token"].as_str().unwrap().to_string();
    get(&app, &format!("/auth/verify?token={verify}")).await;

    let (st, _) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "wrong-pass"})).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    let (st, _) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "a@b.c", "password": "whatever9"})).await;
    assert_eq!(st, StatusCode::CONFLICT);
}

#[tokio::test]
async fn short_password_rejected() {
    let app = router(test_state());
    let (st, _) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "a@b.c", "password": "short"})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn reset_flow_rotates_password_and_kills_sessions() {
    let app = router(test_state());
    let (_, body) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    let verify = body["verify_token"].as_str().unwrap().to_string();
    get(&app, &format!("/auth/verify?token={verify}")).await;
    let (_, body) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    let old_session = body["token"].as_str().unwrap().to_string();

    let (st, body) = post_json(&app, "/auth/request-reset",
        serde_json::json!({"email": "a@b.c"})).await;
    assert_eq!(st, StatusCode::OK);
    let reset = body["reset_token"].as_str().expect("dev mode returns reset_token").to_string();

    let (st, _) = post_json(&app, "/auth/reset",
        serde_json::json!({"token": reset, "password": "new-password-9"})).await;
    assert_eq!(st, StatusCode::OK);

    // Old password dead, new works.
    let (st, _) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "new-password-9"})).await;
    assert_eq!(st, StatusCode::OK);

    // Old session invalidated: whoami with old token fails.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/auth/whoami")
                .header(header::AUTHORIZATION, format!("Bearer {old_session}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn unknown_email_reset_does_not_enumerate() {
    let app = router(test_state());
    let (st, body) = post_json(&app, "/auth/request-reset",
        serde_json::json!({"email": "ghost@nowhere.x"})).await;
    assert_eq!(st, StatusCode::OK);
    assert!(body["reset_token"].is_null());
}

#[tokio::test]
async fn rate_limit_kicks_in_at_11th_hit() {
    let app = router(test_state());
    for i in 0..10 {
        let (st, _) = post_json_ip(&app, "/auth/register",
            serde_json::json!({"email": format!("u{i}@x.y"), "password": "hunter22"}),
            "9.9.9.9").await;
        assert_eq!(st, StatusCode::OK, "hit {i} should pass");
    }
    let (st, _) = post_json_ip(&app, "/auth/register",
        serde_json::json!({"email": "u11@x.y", "password": "hunter22"}), "9.9.9.9").await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
}

// ── Phase 1: mail delivery is required before an account can exist ──────────

use hub_marketplace::build_state;
use hub_marketplace::state::Config;

/// Production-shaped config: no relay, and dev email NOT opted into.
fn refusing_state() -> hub_marketplace::state::AppState {
    let mut cfg = Config::test();
    cfg.dev_email = false;
    let conn = rusqlite::Connection::open_in_memory().expect("memory db");
    build_state(cfg, conn, [7u8; 32])
}

#[tokio::test]
async fn registration_refuses_when_no_mail_can_be_sent() {
    let app = router(refusing_state());
    let (status, body) = post_json(
        &app,
        "/auth/register",
        serde_json::json!({ "email": "a@example.com", "password": "correct horse battery" }),
    )
    .await;

    assert_eq!(
        status,
        StatusCode::SERVICE_UNAVAILABLE,
        "with no relay and no dev opt-in, registering must fail rather than hand back a token"
    );
    assert!(
        body.get("verify_token").is_none(),
        "a refused registration must never leak a token"
    );
}

// The address must stay registerable afterwards. `users.email` is UNIQUE, so
// a half-created row would lock the address out permanently with a 409.
#[tokio::test]
async fn a_refused_registration_leaves_no_row_behind() {
    let state = refusing_state();
    let app = router(state.clone());
    let (status, _) = post_json(
        &app,
        "/auth/register",
        serde_json::json!({ "email": "rollback@example.com", "password": "correct horse battery" }),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);

    let count: i64 = state
        .db
        .lock()
        .query_row(
            "SELECT COUNT(*) FROM users WHERE email = ?1",
            ["rollback@example.com"],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0, "the user row must be rolled back, or the address is locked out for good");
}

#[tokio::test]
async fn dev_mode_still_returns_the_token_when_asked_for() {
    let app = router(test_state());
    let (status, body) = post_json(
        &app,
        "/auth/register",
        serde_json::json!({ "email": "b@example.com", "password": "correct horse battery" }),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert!(
        body.get("verify_token").is_some(),
        "Config::test() opts into dev email explicitly"
    );
}

// Checked before the account lookup so it cannot become an enumeration
// oracle: the same 503 for an address that exists and one that does not.
#[tokio::test]
async fn password_reset_refuses_identically_for_known_and_unknown_addresses() {
    let app = router(refusing_state());
    let (known, _) = post_json(
        &app,
        "/auth/request-reset",
        serde_json::json!({ "email": "b@example.com" }),
    )
    .await;
    let (unknown, _) = post_json(
        &app,
        "/auth/request-reset",
        serde_json::json!({ "email": "nobody@example.com" }),
    )
    .await;
    assert_eq!(known, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(unknown, known, "differing status would leak whether an account exists");
}

// ── the links in the emails open something that works ───────────────────────

async fn open_in_browser(app: &axum::Router, uri: &str) -> (StatusCode, axum::http::HeaderMap, String) {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(uri)
                .header(header::ACCEPT, "text/html,application/xhtml+xml,*/*;q=0.8")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (st, h) = (res.status(), res.headers().clone());
    let b = res.into_body().collect().await.unwrap().to_bytes();
    (st, h, String::from_utf8(b.to_vec()).unwrap())
}

/// The path a mail body links to, so these follow what is actually sent.
fn link_in(body: &str) -> String {
    let start = body.find("https://m.test").unwrap() + "https://m.test".len();
    body[start..].split_whitespace().next().unwrap().to_string()
}

#[tokio::test]
async fn the_link_in_the_reset_mail_opens_a_form() {
    let app = router(test_state());
    let (_, mail) = hub_marketplace::email::reset_body("https://m.test", "abc");
    let (st, h, html) = open_in_browser(&app, &link_in(&mail)).await;
    assert_eq!(st, StatusCode::OK);
    assert!(html.contains("<form"));
    assert!(!html.contains("abc"), "the token stays in the address, not the page");
    assert_eq!(h[header::REFERRER_POLICY], "no-referrer");
    assert!(h[header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("default-src 'none'"));
}

#[tokio::test]
async fn the_link_in_the_verification_mail_says_what_happened() {
    let app = router(test_state());
    let (_, body) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    let (_, mail) = hub_marketplace::email::verify_body("https://m.test", body["verify_token"].as_str().unwrap());
    let link = link_in(&mail);
    let (st, _, html) = open_in_browser(&app, &link).await;
    assert_eq!(st, StatusCode::OK);
    assert!(html.contains("confirmed"));
    let (st, _, html) = open_in_browser(&app, &link).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert!(html.contains("no longer works"));
}

#[tokio::test]
async fn an_emailed_reset_also_confirms_the_address() {
    let app = router(test_state());
    post_json(&app, "/auth/register", serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    let (_, body) = post_json(&app, "/auth/request-reset", serde_json::json!({"email": "a@b.c"})).await;
    let (st, _) = post_json(&app, "/auth/reset",
        serde_json::json!({"token": body["reset_token"], "password": "new-password-9"})).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = post_json(&app, "/auth/login",
        serde_json::json!({"email": "a@b.c", "password": "new-password-9"})).await;
    assert_eq!(st, StatusCode::OK, "they proved the inbox; asking again is a dead end");
}

#[tokio::test]
async fn a_verification_mail_can_be_sent_again_without_revealing_accounts() {
    let app = router(test_state());
    post_json(&app, "/auth/register", serde_json::json!({"email": "a@b.c", "password": "hunter22"})).await;
    let (st, body) = post_json(&app, "/auth/resend-verification", serde_json::json!({"email": "a@b.c"})).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = get(&app, &format!("/auth/verify?token={}", body["verify_token"].as_str().unwrap())).await;
    assert_eq!(st, StatusCode::OK);

    for email in ["a@b.c", "nobody@b.c", "not an address"] {
        let (st, body) = post_json(&app, "/auth/resend-verification", serde_json::json!({"email": email})).await;
        assert_eq!((st, body), (StatusCode::OK, serde_json::json!({"ok": true})), "{email}");
    }
}

#[tokio::test]
async fn one_inbox_is_not_flooded_from_many_addresses() {
    let state = test_state();
    let app = router(state.clone());
    let mut last = StatusCode::OK;
    for _ in 0..6 {
        // As if from somewhere new each time.
        state.limiter.lock().retain(|(_, route), _| route == "mail-reset");
        last = post_json(&app, "/auth/request-reset", serde_json::json!({"email": "ghost@b.c"})).await.0;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    // Using that up does not also stop the other kind of mail.
    let (st, _) = post_json(&app, "/auth/resend-verification", serde_json::json!({"email": "ghost@b.c"})).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn an_address_cannot_pass_for_an_erased_account() {
    let app = router(test_state());
    let (st, _) = post_json(&app, "/auth/register",
        serde_json::json!({"email": "Deleted:x@y.z", "password": "hunter22"})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn an_address_that_was_never_confirmed_can_be_registered_again_once_the_link_lapses() {
    let state = test_state();
    let app = router(state.clone());
    let mine = serde_json::json!({"email": "a@b.c", "password": "the-owner-1"});
    post_json(&app, "/auth/register", serde_json::json!({"email": "a@b.c", "password": "a-squatter"})).await;
    let (st, _) = post_json(&app, "/auth/register", mine.clone()).await;
    assert_eq!(st, StatusCode::CONFLICT, "the first link is still good");

    state.db.lock().execute("UPDATE tokens SET expires_at = 1", []).unwrap();
    let (st, body) = post_json(&app, "/auth/register", mine.clone()).await;
    assert_eq!(st, StatusCode::OK);
    get(&app, &format!("/auth/verify?token={}", body["verify_token"].as_str().unwrap())).await;
    let (st, _) = post_json(&app, "/auth/login", mine.clone()).await;
    assert_eq!(st, StatusCode::OK);

    // Confirmed accounts are never up for grabs.
    state.db.lock().execute("DELETE FROM tokens", []).unwrap();
    let (st, _) = post_json(&app, "/auth/register", mine).await;
    assert_eq!(st, StatusCode::CONFLICT);
}

/// Hashing a password takes a good part of a second. On this one-threaded test
/// runtime, doing it on the request's own thread would let nothing else run
/// until it was over.
#[tokio::test]
async fn other_requests_are_answered_while_a_password_is_hashed() {
    use tower::ServiceExt;
    let app = hub_marketplace::router(hub_marketplace::test_state());
    let request = |method: &str, uri: &str, body: &str| {
        axum::http::Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap()
    };
    let signing_up = tokio::spawn(
        app.clone().oneshot(request("POST", "/auth/register", r#"{"email":"slow@x.y","password":"hunter22"}"#)),
    );
    // Lets the sign-up run until it has to wait for something.
    tokio::task::yield_now().await;
    let res = app.oneshot(request("GET", "/health", "")).await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(!signing_up.is_finished(), "the sign-up ran to its end before anything else could");
    assert_eq!(signing_up.await.unwrap().unwrap().status(), 200);
}

/// The app throws its session away on a 401, so only a session that is really
/// over may get one.
#[tokio::test]
async fn a_database_error_does_not_look_like_an_expired_session() {
    use tower::ServiceExt;
    let state = hub_marketplace::test_state();
    let app = hub_marketplace::router(state.clone());
    let whoami = || {
        axum::http::Request::builder()
            .uri("/auth/whoami")
            .header("authorization", "Bearer nobody")
            .body(axum::body::Body::empty())
            .unwrap()
    };
    assert_eq!(app.clone().oneshot(whoami()).await.unwrap().status(), 401);
    state.db.lock().execute("ALTER TABLE tokens RENAME TO gone", []).unwrap();
    assert_eq!(app.oneshot(whoami()).await.unwrap().status(), 500);
}
