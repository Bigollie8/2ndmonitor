//! Rate limits, driven with a real peer address the way the running server
//! gets one (the other suites call the router with none).

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, HeaderMap, Request, StatusCode};
use http_body_util::BodyExt;
use hub_marketplace::{router, test_state};
use serde_json::{json, Value};
use std::net::SocketAddr;
use tower::ServiceExt;

async fn from(
    app: &axum::Router,
    peer: &str,
    forwarded: Option<&str>,
    token: Option<&str>,
    uri: &str,
    body: Value,
) -> (StatusCode, HeaderMap, Value) {
    let peer: SocketAddr = format!("{peer}:4000").parse().unwrap();
    let mut req = Request::builder()
        .method("POST")
        .uri(uri)
        .extension(ConnectInfo(peer))
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(f) = forwarded {
        req = req.header("x-forwarded-for", f);
    }
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let res = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let (st, h) = (res.status(), res.headers().clone());
    let b = res.into_body().collect().await.unwrap().to_bytes();
    (st, h, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn account(app: &axum::Router, state: &hub_marketplace::state::AppState, name: &str, peer: &str) -> String {
    let creds = json!({ "email": format!("{name}@x.y"), "password": "hunter22222" });
    let (st, ..) = from(app, peer, None, None, "/auth/register", creds.clone()).await;
    assert_eq!(st, StatusCode::OK);
    state.db.lock().execute("UPDATE users SET verified = 1", []).unwrap();
    let (_, _, b) = from(app, peer, None, None, "/auth/login", creds).await;
    let t = b["token"].as_str().unwrap().to_string();
    from(app, peer, None, Some(&t), "/account/handle", json!({ "handle": name })).await;
    t
}

fn guess() -> Value {
    json!({ "email": "victim@x.y", "password": "wrong-one" })
}

#[tokio::test]
async fn a_new_made_up_address_each_time_does_not_buy_a_new_budget() {
    let app = router(test_state());
    let mut last = StatusCode::OK;
    for i in 0..11 {
        // Directly, and through the trusted proxy with the forgery in front.
        let fake = format!("10.9.8.{i}");
        last = from(&app, "203.0.113.5", Some(&fake), None, "/auth/login", guess()).await.0;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    for i in 0..11 {
        let fake = format!("10.9.8.{i}, 203.0.113.6");
        last = from(&app, "127.0.0.1", Some(&fake), None, "/auth/login", guess()).await.0;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn visitors_behind_the_proxy_do_not_share_a_budget() {
    let app = router(test_state());
    for _ in 0..11 {
        from(&app, "127.0.0.1", Some("203.0.113.7"), None, "/auth/login", guess()).await;
    }
    let (st, ..) = from(&app, "127.0.0.1", Some("203.0.113.8"), None, "/auth/login", guess()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "somebody else's guessing is not their problem");
}

#[tokio::test]
async fn a_refusal_says_when_to_come_back() {
    let app = router(test_state());
    let mut h = HeaderMap::new();
    for _ in 0..11 {
        h = from(&app, "203.0.113.5", None, None, "/auth/login", guess()).await.1;
    }
    let wait: u64 = h[header::RETRY_AFTER].to_str().unwrap().parse().unwrap();
    assert!((1..=61).contains(&wait), "{wait}");
}

#[tokio::test]
async fn wrong_passwords_for_one_account_run_out_long_before_the_right_one_is_found() {
    let state = test_state();
    let app = router(state.clone());
    account(&app, &state, "victim", "203.0.113.1").await;
    let forget_minute = || state.limiter.lock().retain(|(_, route), _| route != "login");
    for _ in 0..10 {
        assert_eq!(from(&app, "203.0.113.5", None, None, "/auth/login", guess()).await.0, StatusCode::UNAUTHORIZED);
    }
    // The next minute: the general limit has reset, this one has not.
    forget_minute();
    let right = json!({ "email": "victim@x.y", "password": "hunter22222" });
    let (st, h, _) = from(&app, "203.0.113.5", None, None, "/auth/login", right.clone()).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    assert!(h[header::RETRY_AFTER].to_str().unwrap().parse::<u64>().unwrap() > 60);
    // The owner, somewhere else, is not locked out by it.
    let (st, ..) = from(&app, "203.0.113.1", None, None, "/auth/login", right).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn publishing_has_an_hourly_allowance_that_staff_are_exempt_from() {
    let state = test_state();
    let app = router(state.clone());
    let t = account(&app, &state, "busy", "203.0.113.1").await;
    let publish = |i: usize, name: &str| json!({
        "kind": "preset", "preset_json": "{}",
        "manifest": json!({ "id": format!("p-{i}"), "name": name, "version": "1.0.0", "api": 1, "permissions": [] }).to_string(),
    });
    // A refused submission does not use one up.
    let (st, ..) = from(&app, "203.0.113.1", None, Some(&t), "/submissions", publish(0, "<bad>")).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    for i in 0..10 {
        let (st, _, b) = from(&app, "203.0.113.1", None, Some(&t), "/submissions", publish(i, "P")).await;
        assert_eq!(st, StatusCode::OK, "{i}: {b}");
    }
    // From another network: the limit follows the account.
    let (st, h, _) = from(&app, "203.0.113.2", None, Some(&t), "/submissions", publish(10, "P")).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    assert!(h[header::RETRY_AFTER].to_str().unwrap().parse::<u64>().unwrap() > 3000);

    state.db.lock().execute("UPDATE users SET role = 'admin'", []).unwrap();
    let (st, ..) = from(&app, "203.0.113.2", None, Some(&t), "/submissions", publish(10, "P")).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn ratings_are_limited_per_account() {
    let state = test_state();
    let app = router(state.clone());
    let t = account(&app, &state, "rater", "203.0.113.1").await;
    let mut last = StatusCode::OK;
    for i in 0..31 {
        let peer = format!("203.0.113.{}", 10 + i);
        last = from(&app, &peer, None, Some(&t), "/ratings", json!({ "id": "x", "stars": 1 })).await.0;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn a_reset_password_works_straight_away_even_after_many_wrong_guesses() {
    let state = test_state();
    let app = router(state.clone());
    account(&app, &state, "victim", "203.0.113.1").await;
    for _ in 0..10 {
        from(&app, "203.0.113.5", None, None, "/auth/login", guess()).await;
    }
    state.limiter.lock().retain(|(_, route), _| route != "login");
    let (_, _, b) = from(&app, "203.0.113.5", None, None, "/auth/request-reset", json!({ "email": "victim@x.y" })).await;
    let (st, ..) = from(&app, "203.0.113.5", None, None, "/auth/reset",
        json!({ "token": b["reset_token"], "password": "new-password-9" })).await;
    assert_eq!(st, StatusCode::OK);
    let (st, ..) = from(&app, "203.0.113.5", None, None, "/auth/login",
        json!({ "email": "victim@x.y", "password": "new-password-9" })).await;
    assert_eq!(st, StatusCode::OK);
}
