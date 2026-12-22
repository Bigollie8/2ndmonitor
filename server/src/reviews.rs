//! Written reviews, alongside the numeric `ratings`.
//!
//! Keyed `(bundle_id, user_id)` with no version, matching `ratings`: a review is
//! of the bundle, so re-publishing must not wipe it, and an upsert on that key
//! makes re-reviewing replace rather than stack with no application-level check
//! that could race.
//!
//! Moderation is a soft `hidden` flag, not a delete: an admin hiding abuse
//! should not also destroy the evidence, and the row that stays behind is what
//! stops the same user re-posting — so the upsert must never touch the flag.
//!
//! NOT gated on having installed the bundle. There is no per-user install
//! record anywhere — `bundles.downloads` is a bare counter — so that gate is
//! not implementable without a new table, and pretending otherwise would
//! misrepresent what this endpoint actually enforces.

use crate::auth::{bearer_user, rate_ok, user_key};
use crate::db::{db_err, now};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde_json::{json, Value};
use std::collections::HashMap;

const MAX_BODY: usize = 1000;

/// One page. Paged with `offset`, newest first.
const PAGE: i64 = 100;

/// A review's public id, for reporting and hiding one. Built from the key
/// rather than stored: a bundle id cannot contain a colon.
fn review_id(bundle_id: &str, user_id: i64) -> String {
    format!("{bundle_id}:{user_id}")
}

/// The reverse of `review_id`.
pub fn parse_review_id(id: &str) -> Option<(&str, i64)> {
    let (bundle, user) = id.split_once(':')?;
    Some((bundle, user.parse().ok()?))
}

pub async fn list(
    State(state): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, StatusCode> {
    let id = q.get("id").cloned().unwrap_or_default();
    let offset = q.get("offset").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0).max(0);
    let db = state.db.lock();
    let mut stmt = db
        .prepare(
            "SELECT u.email, r.body, r.created_at,
                    (SELECT stars FROM ratings g WHERE g.bundle_id = r.bundle_id AND g.user_id = r.user_id),
                    u.handle, u.display_name, r.user_id
             FROM reviews r JOIN users u ON u.id = r.user_id
             WHERE r.bundle_id = ?1 AND r.hidden = 0 AND u.suspended = 0
             ORDER BY r.created_at DESC, r.user_id DESC
             LIMIT ?2 OFFSET ?3",
        )
        .map_err(db_err("preparing reviews"))?;
    let rows: Vec<Value> = stmt
        .query_map(rusqlite::params![id, PAGE, offset], |r| {
            let email: String = r.get(0)?;
            let handle: Option<String> = r.get(4)?;
            // Reviews written before a handle was required have nothing else
            // to show. `author` is what app versions up to 0.9.23 render.
            let author = handle
                .clone()
                .unwrap_or_else(|| format!("{}***", email.chars().take(3).collect::<String>()));
            Ok(json!({
                "id": review_id(&id, r.get(6)?),
                "author": author,
                "handle": handle,
                "displayName": r.get::<_, Option<String>>(5)?,
                "body": r.get::<_, String>(1)?,
                "createdAt": r.get::<_, i64>(2)?,
                "stars": r.get::<_, Option<i64>>(3)?,
            }))
        })
        .map_err(db_err("reading reviews"))?
        .collect::<Result<_, _>>()
        .map_err(db_err("reading reviews"))?;
    Ok(Json(json!({ "reviews": rows })))
}

pub async fn post(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = bearer_user(&state, &headers).map_err(|s| (s, "auth required".to_string()))?;
    if !rate_ok(&state, &user_key(user_id), "review") {
        return Err((StatusCode::TOO_MANY_REQUESTS, "slow down".into()));
    }
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    let text = body.get("body").and_then(Value::as_str).unwrap_or("").trim();

    if text.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "review body must not be blank".into()));
    }
    if text.chars().count() > MAX_BODY {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("review must be at most {MAX_BODY} characters"),
        ));
    }

    let db = state.db.lock();
    crate::auth::require_active_author(&db, user_id, "reviewing")?;
    // Any approved version counts — a review targets the bundle id, not a
    // release. This also covers "bundle does not exist" for free: an unknown id
    // has zero approved rows, same as a pending-only one.
    let approved: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM bundles WHERE id = ?1 AND status = 'approved')",
            [id],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !approved {
        return Err((
            StatusCode::BAD_REQUEST,
            "bundle does not exist or is not approved".into(),
        ));
    }

    // The WHERE makes a hidden review refuse the write, in the same statement
    // that would have made it.
    let written = db
        .execute(
            "INSERT INTO reviews (bundle_id, user_id, body, created_at, hidden)
             VALUES (?1,?2,?3,?4,0)
             ON CONFLICT (bundle_id, user_id) DO UPDATE SET
               body = excluded.body, created_at = excluded.created_at
             WHERE hidden = 0",
            rusqlite::params![id, user_id, text, now()],
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if written == 0 {
        return Err((
            StatusCode::FORBIDDEN,
            "your review of this was removed by a moderator".into(),
        ));
    }

    Ok(Json(json!({ "ok": true })))
}

pub async fn hide(
    State(state): State<AppState>,
    Path((bundle_id, user_id)): Path<(String, i64)>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    crate::admin::require_admin_pub(&state, &headers)?;
    let db = state.db.lock();
    db.execute(
        "UPDATE reviews SET hidden = 1 WHERE bundle_id = ?1 AND user_id = ?2",
        rusqlite::params![bundle_id, user_id],
    )
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "ok": true })))
}
