//! Marketplace server for Second-Monitor Hub — library surface.
//! The binary (main.rs) is a thin wrapper; integration tests build the same
//! router against an in-memory database.

pub mod account;
pub mod admin;
pub mod ai_review;
pub mod auth;
pub mod collections;
pub mod db;
pub mod email;
pub mod handle;
pub mod httpcache;
pub mod index;
pub mod profiles;
pub mod comments;
pub mod moderation;
pub mod avatar;
pub mod directory;
pub mod forum;
pub mod shouts;
pub mod invites;
pub mod notify;
pub mod observe;
pub mod ops;
pub mod page;
pub mod roles;
pub mod social;
pub mod staff;
pub mod keys;
pub mod limits;
pub mod manifest;
pub mod media;
pub mod presets;
pub mod ratings;
pub mod reviews;
pub mod state;
pub mod submit;

use axum::routing::{delete, patch, post};
use axum::{routing::get, Router};
use parking_lot::Mutex;
use state::{AppState, Config};
use std::collections::HashMap;
use std::sync::Arc;

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(observe::health))
        .route("/ready", get(observe::ready))
        .route("/auth/register", post(auth::register))
        .route("/auth/verify", get(auth::verify))
        .route("/auth/login", post(auth::login))
        .route("/auth/request-reset", post(auth::request_reset))
        .route("/auth/resend-verification", post(auth::resend_verification))
        .route("/auth/reset", get(auth::reset_page).post(auth::reset))
        .route("/auth/whoami", get(auth::whoami))
        .route("/auth/logout", post(account::logout))
        .route("/auth/logout-all", post(account::logout_all))
        .route(
            "/account",
            get(profiles::get_account).patch(profiles::patch_account).delete(account::delete),
        )
        .route("/account/export", get(account::export))
        .route("/account/handle", post(profiles::claim_handle))
        .route("/creators/:handle", get(profiles::get_creator))
        .route("/creators", get(directory::list))
        .route("/account/avatar", post(avatar::put_avatar))
        .route("/account/presets", get(presets::list).post(presets::put))
        .route("/account/presets/get", post(presets::get_one))
        .route("/account/presets/delete", post(presets::delete_one))
        .route("/creators/:handle/avatar", get(avatar::get_avatar))
        .route("/topics", get(forum::list_topics).post(forum::create_topic))
        .route("/topics/replies", get(forum::list_replies).post(forum::create_reply))
        .route("/shouts", get(shouts::list).post(shouts::post))
        .route("/follows", post(social::set_follow).get(social::follow_status))
        .route("/follows/mine", get(social::follows_mine))
        .route("/favourites", post(social::set_favourite).get(social::favourites))
        .route("/feed", get(social::feed))
        .route("/comments", get(comments::list).post(comments::post))
        .route("/comments/mine", axum::routing::delete(comments::delete_own))
        .route("/notifications", get(notify::list))
        .route("/notifications/read", post(notify::mark_read))
        .route("/blocks", post(comments::set_block))
        .route("/reports", post(comments::report))
        .route("/admin/invites", get(invites::list).post(invites::create))
        .route("/admin/users", get(staff::users))
        .route("/admin/whoami", get(staff::whoami))
        .route("/admin/reports", get(moderation::queue))
        .route("/admin/moderate", post(moderation::act))
        .route("/admin/audit", get(moderation::audit))
        .route("/admin/undo", post(moderation::undo))
        .route("/submissions", post(submit::submit))
        .route("/submissions/mine", get(submit::mine))
        .route("/ratings", post(ratings::rate).get(ratings::ratings))
        .route("/admin", get(admin::page))
        .route("/admin/queue", get(admin::queue))
        .route("/admin/decide", post(admin::decide))
        .route("/admin/bundles/:id/:version", patch(admin::patch_bundle))
        .route("/index.json", get(index::index_json))
        .route("/bundle/:id/:version", get(index::download))
        .route("/bundle/:id/:version/preview", get(index::preview))
        .route("/bundle/:id/:version/media/:idx", get(media::get_media))
        .route("/admin/bundles/:id/:version/media", post(media::put_media))
        .route("/admin/bundles/:id/:version/media/:idx", delete(media::delete_media))
        .route("/collections", get(collections::list))
        .route("/admin/collections", post(collections::upsert))
        .route("/admin/collections/:slug", delete(collections::remove))
        .route("/reviews", get(reviews::list).post(reviews::post))
        .route("/admin/reviews/:bundle_id/:user_id/hide", post(reviews::hide))
        .layer(
            // CORS is browser plumbing, not authorization: bearer tokens
            // (user + admin) still gate every protected route. Wildcard
            // origin is safe because nothing here uses cookies — tokens are
            // ordinary headers the site attaches itself.
            tower_http::cors::CorsLayer::new()
                .allow_origin(tower_http::cors::Any)
                .allow_methods(tower_http::cors::Any)
                .allow_headers([
                    axum::http::header::CONTENT_TYPE,
                    axum::http::header::AUTHORIZATION,
                ]),
        )
        .layer(axum::middleware::from_fn_with_state(state.clone(), limits::middleware))
        // Somebody sending a body one byte at a time does not get to hold a
        // connection open for ever.
        .layer(tower_http::timeout::TimeoutLayer::with_status_code(
            axum::http::StatusCode::REQUEST_TIMEOUT,
            std::time::Duration::from_secs(30),
        ))
        .layer(axum::middleware::from_fn(observe::log_requests))
        .with_state(state)
}

pub fn build_state(cfg: Config, conn: rusqlite::Connection, seed: [u8; 32]) -> AppState {
    db::init(&conn);
    let index = Arc::new(index::IndexCache::default());
    index.watch(&conn);
    AppState {
        db: Arc::new(Mutex::new(conn)),
        cfg,
        limiter: Arc::new(Mutex::new(HashMap::new())),
        index,
        signing_seed: seed,
        review_fn: None,
    }
}

/// Save download counts and forget expired rate-limit counters every minute,
/// expired tokens every hour. A plain thread, because both hold a blocking lock.
pub fn housekeeping(state: AppState) {
    std::thread::spawn(move || {
        let mut minute = 0u64;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
            minute = minute.wrapping_add(1);
            limits::sweep(&mut state.limiter.lock());
            state.index.save_downloads(&state.db.lock());
            if minute % 60 == 0 {
                if let Err(e) = db::purge_expired_tokens(&state.db.lock()) {
                    eprintln!("[db] purging expired tokens: {e}");
                }
            }
        }
    });
}

/// Test harness: in-memory DB, test config, fixed seed.
pub fn test_state() -> AppState {
    let conn = rusqlite::Connection::open_in_memory().expect("memory db");
    build_state(Config::test(), conn, [7u8; 32])
}

/// Test harness with an injected AI reviewer (runs synchronously in kick()).
pub fn test_state_with_reviewer(review_fn: state::ReviewFn) -> AppState {
    let mut s = test_state();
    s.review_fn = Some(review_fn);
    s
}
