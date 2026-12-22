use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use hub_marketplace::{router, test_state};
use tower::ServiceExt;

#[tokio::test]
async fn health_returns_ok() {
    let app = router(test_state());
    let res = app
        .oneshot(Request::builder().uri("/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["ok"], true);
}

#[tokio::test]
async fn health_says_whether_sign_up_can_be_confirmed_by_email() {
    for (relay, expected) in [(None, false), (Some("smtps://mail.example.com"), true)] {
        let mut state = test_state();
        state.cfg.smtp_url = relay.map(String::from);
        state.cfg.dev_email = false;
        let res = router(state)
            .oneshot(Request::builder().uri("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["mail"], expected);
    }
}

#[tokio::test]
async fn ready_means_the_index_can_be_served_and_health_does_not() {
    let state = test_state();
    let app = router(state.clone());
    let get = |uri: &'static str| {
        let app = app.clone();
        async move {
            app.oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap()
        }
    };
    // Empty is ready: a new server has to be able to come up.
    let res = get("/ready").await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().contains_key("x-request-id"));

    state.db.lock().execute("ALTER TABLE bundles RENAME TO gone", []).unwrap();
    assert_eq!(get("/ready").await.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(get("/health").await.status(), StatusCode::OK);
}
