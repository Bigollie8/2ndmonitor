//! Leaving: signing out for real, taking your data with you, and deleting
//! your account.
//!
//! Deleting empties the `users` row rather than removing it. The row's id is
//! what keeps a published bundle's id owned (submit.rs gives an id to its
//! first author, so a freed one could be claimed by a stranger and pushed to
//! everybody who installed the original) and what keeps other people's
//! replies attached to a thread. Nothing that says who it was stays on it.
//!
//! `tests/account.rs` fails when a table is added to the schema and nobody
//! has decided here what happens to it.

use crate::auth::{bearer_user, client_ip, rate_ok, user_key};
use crate::db::db_err;
use crate::state::AppState;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use base64::Engine;
use rusqlite::types::ValueRef;
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Map, Value};

/// End this session. Answers the same whether or not it was still live: the
/// caller wants to be signed out, and is.
pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    if let Some(token) = crate::auth::bearer(&headers) {
        state
            .db
            .lock()
            .execute(
                "DELETE FROM tokens WHERE token = ?1 AND kind = 'session'",
                [crate::db::token_key(token)],
            )
            .map_err(db_err("signing out"))?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// End every session, this one included: a lost laptop, a shared machine.
pub async fn logout_all(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let user = bearer_user(&state, &headers)?;
    let ended = state
        .db
        .lock()
        .execute("DELETE FROM tokens WHERE user_id = ?1 AND kind = 'session'", [user])
        .map_err(db_err("signing out everywhere"))?;
    Ok(Json(json!({ "ok": true, "ended": ended })))
}

/// Rows as JSON objects keyed by column name.
fn rows(db: &Connection, sql: &str, user: i64) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = db.prepare(sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let out = stmt.query_map([user], |r| {
        let mut o = Map::new();
        for (i, name) in names.iter().enumerate() {
            let v = match r.get_ref(i)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => n.into(),
                ValueRef::Real(f) => json!(f),
                ValueRef::Text(t) => String::from_utf8_lossy(t).into(),
                ValueRef::Blob(b) => base64::engine::general_purpose::STANDARD.encode(b).into(),
            };
            o.insert(name.clone(), v);
        }
        Ok(Value::Object(o))
    })?;
    out.collect()
}

/// Everything held about the caller, as one JSON document. Binary values are
/// base64. Password hashes and sign-in tokens are left out: they are secrets
/// of the server's, not information about the person.
///
/// The one response that carries the full address, to the person it is.
pub async fn export(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let user = bearer_user(&state, &headers)?;
    if !rate_ok(&state, &user_key(user), "account") {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    const SECTIONS: &[(&str, &str)] = &[
        ("account", "SELECT id, email, verified, created_at, display_name, handle, bio, links, accent,
                            badges, role, suspended, avatar, avatar_removed FROM users WHERE id = ?1"),
        ("bundles", "SELECT id, version, kind, name, status, manifest, code, summary, description, category,
                            tags, changelog, review_note, downloads, created_at, approved_at, zip, preview
                     FROM bundles WHERE author_id = ?1 ORDER BY created_at"),
        ("presetBackups", "SELECT file, content, sha256, size, updated_at FROM user_presets WHERE user_id = ?1"),
        ("comments", "SELECT id, bundle_id, body, created_at, hidden FROM comments WHERE user_id = ?1"),
        ("reviews", "SELECT bundle_id, body, created_at, hidden FROM reviews WHERE user_id = ?1"),
        ("ratings", "SELECT bundle_id, stars, rated_at FROM ratings WHERE user_id = ?1"),
        ("topics", "SELECT id, title, body, bundle_id, created_at, hidden FROM topics WHERE author_id = ?1"),
        ("replies", "SELECT id, topic_id, body, created_at, hidden FROM topic_replies WHERE author_id = ?1"),
        ("shouts", "SELECT id, body, created_at, hidden FROM shouts WHERE author_id = ?1"),
        ("favourites", "SELECT bundle_id, created_at FROM favourites WHERE user_id = ?1"),
        ("following", "SELECT u.handle, f.created_at FROM follows f JOIN users u ON u.id = f.creator_id
                       WHERE f.follower_id = ?1"),
        ("blocked", "SELECT u.handle, b.created_at FROM blocks b JOIN users u ON u.id = b.blocked_id
                     WHERE b.user_id = ?1"),
        ("reportsFiled", "SELECT target_kind, target_id, reason, created_at, status FROM reports WHERE reporter_id = ?1"),
        ("notifications", "SELECT kind, actor_handle, target_kind, target_id, body, created_at, read_at
                           FROM notifications WHERE user_id = ?1"),
        ("invites", "SELECT code, note, max_uses, uses, created_at, expires_at, revoked FROM invites WHERE created_by = ?1"),
        ("staffActions", "SELECT action, args, created_at FROM audit WHERE actor_id = ?1"),
    ];
    let db = state.db.lock();
    let mut out = Map::new();
    for (name, sql) in SECTIONS {
        let found = rows(&db, sql, user).map_err(db_err("exporting an account"))?;
        let value = if *name == "account" { found.into_iter().next().unwrap_or(Value::Null) } else { found.into() };
        out.insert((*name).to_string(), value);
    }
    Ok(Json(Value::Object(out)))
}

#[derive(Deserialize)]
pub struct DeleteBody {
    /// Asked for again: a session alone, on a machine somebody walked away
    /// from, must not be enough to destroy an account.
    password: String,
    /// Also take down what they published. Off by default, because other
    /// people may be relying on it; either way it no longer names them.
    #[serde(default)]
    unpublish: bool,
}

pub async fn delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<DeleteBody>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user = bearer_user(&state, &headers).map_err(|s| (s, "sign in first".to_string()))?;
    let guesser = format!("{}|delete:{user}", client_ip(&headers));
    if !rate_ok(&state, &user_key(user), "account") || !crate::limits::within(&state, &guesser, "login-failed") {
        return Err((StatusCode::TOO_MANY_REQUESTS, "too many tries -- wait a while".into()));
    }
    let failed = |e: rusqlite::Error| (db_err("deleting an account")(e), "could not delete the account".to_string());

    let hash: String = state
        .db
        .lock()
        .query_row("SELECT pass_hash FROM users WHERE id = ?1", [user], |r| r.get(0))
        .map_err(failed)?;
    let matches = crate::auth::password_matches(hash, body.password)
        .await
        .map_err(|s| (s, "could not check your password".to_string()))?;
    if !matches {
        crate::limits::record(&state, &guesser, "login-failed");
        return Err((StatusCode::FORBIDDEN, "that is not your password".into()));
    }

    let db = state.db.lock();
    // All of it or none of it.
    let tx = db.unchecked_transaction().map_err(failed)?;
    erase(&tx, user, body.unpublish).map_err(failed)?;
    tx.commit().map_err(failed)?;
    Ok(Json(json!({ "ok": true })))
}

/// What the logs call somebody who has left. Reserved in handle.rs, so nobody
/// can sign up as it.
pub const GONE: &str = "deleted-user";

/// Every handle this person has had. The log and other people's inboxes keep
/// names as they were at the time, so a rename leaves the old one behind.
fn all_handles(db: &Connection, user: i64) -> rusqlite::Result<Vec<String>> {
    let current: Option<String> =
        db.query_row("SELECT handle FROM users WHERE id = ?1", [user], |r| r.get(0))?;
    let mut found: Vec<String> = current.into_iter().collect();
    let mut next = 0;
    while next < found.len() {
        let earlier: Vec<String> = db
            .prepare(
                "SELECT json_extract(prior, '$.handle') FROM audit
                 WHERE action = 'rename-handle' AND json_valid(args) AND json_valid(prior)
                   AND LOWER(TRIM(json_extract(args, '$.newHandle'))) = ?1
                   AND json_extract(prior, '$.handle') IS NOT NULL
                   -- Unless somebody else has it now: then it means them.
                   AND json_extract(prior, '$.handle') NOT IN
                       (SELECT handle FROM users WHERE handle IS NOT NULL AND id <> ?2)",
            )?
            .query_map(params![found[next], user], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        for h in earlier {
            if !found.contains(&h) {
                found.push(h);
            }
        }
        next += 1;
    }
    Ok(found)
}

fn erase(db: &Connection, user: i64, unpublish: bool) -> rusqlite::Result<()> {
    let handles = all_handles(db, user)?;

    // Theirs alone: gone. Both directions of a follow or a block.
    for sql in [
        "DELETE FROM tokens WHERE user_id = ?1",
        "DELETE FROM user_presets WHERE user_id = ?1",
        "DELETE FROM favourites WHERE user_id = ?1",
        "DELETE FROM ratings WHERE user_id = ?1",
        "DELETE FROM reviews WHERE user_id = ?1",
        "DELETE FROM comments WHERE user_id = ?1",
        "DELETE FROM shouts WHERE author_id = ?1",
        "DELETE FROM notifications WHERE user_id = ?1",
        "DELETE FROM follows WHERE follower_id = ?1 OR creator_id = ?1",
        "DELETE FROM blocks WHERE user_id = ?1 OR blocked_id = ?1",
        // Other people replied to these. Empty them and leave the thread.
        "UPDATE topics SET title = '[deleted]', body = '[deleted]' WHERE author_id = ?1",
        "UPDATE topic_replies SET body = '[deleted]' WHERE author_id = ?1",
        // The report may still need acting on; what they wrote does not stay.
        "UPDATE reports SET reason = '' WHERE reporter_id = ?1",
        "UPDATE invites SET note = NULL WHERE created_by = ?1",
        // Nothing of theirs is waiting to be published any more.
        "UPDATE bundles SET status = 'rejected', review_note = NULL WHERE author_id = ?1 AND status = 'pending'",
    ] {
        db.execute(sql, [user])?;
    }
    if unpublish {
        db.execute("UPDATE bundles SET status = 'removed' WHERE author_id = ?1 AND status = 'approved'", [user])?;
    }

    // Copies of their name kept by value rather than by id.
    db.execute("UPDATE audit SET actor_handle = ?2 WHERE actor_id = ?1", params![user, GONE])?;
    for h in &handles {
        // These quote what they wrote as well as naming them.
        db.execute("DELETE FROM notifications WHERE actor_handle = ?1", [h])?;
        db.execute(
            "UPDATE reports SET target_id = ?2, reason = '', status = 'closed'
             WHERE target_kind = 'creator' AND LOWER(TRIM(target_id)) = ?1",
            [h.as_str(), GONE],
        )?;
        db.execute("UPDATE audit SET undone_by = ?2 WHERE undone_by = ?1", [h.as_str(), GONE])?;
        for (column, path) in [("args", "$.handle"), ("args", "$.newHandle"), ("prior", "$.handle")] {
            // Undoing such an entry would look for somebody who is not there.
            db.execute(
                &format!(
                    "UPDATE audit SET {column} = json_set({column}, '{path}', ?2), undoable = 0
                     WHERE json_valid({column}) AND LOWER(TRIM(json_extract({column}, '{path}'))) = ?1"
                ),
                [h.as_str(), GONE],
            )?;
        }
    }

    // `suspended` stays: deleting an account is not a way to get suspended
    // work back on the shelf. The address has no '@', so it can neither be
    // registered nor signed in to, and the real one is free again.
    db.execute(
        "UPDATE users SET email = 'deleted:' || id, pass_hash = '', verified = 1,
                display_name = 'Deleted user', handle = NULL, bio = NULL, links = '[]',
                avatar_seed = NULL, accent = NULL, badges = '[]', avatar = NULL,
                avatar_removed = NULL, role = 'user', created_at = 0
         WHERE id = ?1",
        [user],
    )?;
    Ok(())
}
