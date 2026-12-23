//! What the server says about itself: one log line per request, SQLite's own
//! errors, and whether it is actually able to serve.
//!
//! The line carries the path and never the query string or a header, because
//! `/auth/verify?token=` and `Authorization` are both credentials.

use crate::state::AppState;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use axum::Json;
use serde_json::{json, Value};
use std::time::Instant;

tokio::task_local! {
    static REQUEST_ID: String;
}

/// The id of the request being served, for error lines. "-" outside of one.
pub fn request_id() -> String {
    REQUEST_ID.try_with(String::clone).unwrap_or_else(|_| "-".into())
}

/// Logs each request as a line of JSON, and gives it an id that is also in the
/// response and in the error lines, so "it said 500" can be matched to the
/// line that says why.
pub async fn log_requests(req: Request, next: Next) -> Response {
    let id = format!("{:016x}", rand::random::<u64>());
    let method = req.method().to_string();
    let path: String = req.uri().path().chars().take(200).collect();
    let started = Instant::now();
    let mut res = REQUEST_ID.scope(id.clone(), next.run(req)).await;
    if let Ok(v) = HeaderValue::from_str(&id) {
        res.headers_mut().insert(HeaderName::from_static("x-request-id"), v);
    }
    // Something polls this every few seconds.
    if path != "/health" {
        println!(
            "{}",
            json!({
                "at": crate::db::now(), "id": id, "method": method, "path": path,
                "status": res.status().as_u16(), "ms": started.elapsed().as_millis() as u64,
            })
        );
    }
    res
}

/// Send SQLite's error messages to the log. Most handlers answer a database
/// error with a bare 500, so without this the reason is gone. The messages
/// name statements and columns, not values: every query here is parameterised.
///
/// Must run before the first connection is opened.
pub fn log_sqlite_errors() {
    fn report(code: std::os::raw::c_int, message: &str) {
        eprintln!("[sqlite] {} ({code}) {message}", request_id());
    }
    // SAFETY: the callback calls nothing in SQLite, and main calls this before
    // any connection or other thread exists.
    if let Err(e) = unsafe { rusqlite::trace::config_log(Some(report)) } {
        eprintln!("[sqlite] could not enable error logging: {e}");
    }
}

/// The process is up. Deliberately touches nothing else, so something that
/// restarts on failure does not restart over a problem a restart cannot fix.
/// `mail` lets the app's sign-up form ask for an invite code only when there is
/// no other way in.
pub async fn health(State(state): State<AppState>) -> Json<Value> {
    use crate::email::{email_mode, EmailMode};
    let mail = email_mode(state.cfg.smtp_url.as_deref(), state.cfg.dev_email) != EmailMode::Refuse;
    Json(json!({ "ok": true, "mail": mail }))
}

/// The server can do its job: the database answers and the index can be built.
/// An empty store is ready — a new or freshly restored server has to be able
/// to come up — so the count is reported rather than judged. The public key is
/// here too: comparing it with the one the app pins is how to tell, from
/// outside, that this is the right store.
pub async fn ready(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    let pubkey = crate::keys::pubkey_hex(&state.signing_seed);
    match crate::index::index_entries(&state.db.lock()) {
        Ok(entries) => (StatusCode::OK, Json(json!({ "ok": true, "listed": entries.len(), "pubkey": pubkey }))),
        Err(_) => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "ok": false }))),
    }
}
