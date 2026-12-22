//! Public marketplace surface: the signed index and bundle downloads.
//! The signature covers the exact serialized `bundles` array string that
//! appears in the response — the app re-serializes nothing, it verifies the
//! raw substring, so canonicalization is trivially stable.

use crate::db::{db_err, now};
use crate::keys::{pubkey_hex, sign_hex};
use crate::state::AppState;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};

/// Author display fallback when no `display_name` is set: the same masked email
/// the `author` field has always carried, so an author page has a title on day
/// one without a claim flow.
fn masked_display(email: &str) -> String {
    format!("{}***", email.chars().take(3).collect::<String>())
}

/// One published version as it appears in the index, with its author's id
/// alongside for the caller's own accounting (it is not part of the entry).
fn index_entry(r: &rusqlite::Row) -> rusqlite::Result<(i64, Value)> {
    let email: String = r.get(8)?;
    // Mask author email: "oliver@x.y" -> "oli***"
    let masked = masked_display(&email);
    let display: Option<String> = r.get(19)?;
    let has_preview_blob: bool = r.get(9)?;
    let media_count: i64 = r.get(20)?;
    // Appended to the SELECT rather than inserted, so every
    // existing positional index above stays valid.
    let author_handle: Option<String> = r.get(21)?;
    // `hasPreview` must stay true for the bundles published before
    // Market v2, whose image lives in the legacy `bundles.preview`
    // blob and not in `bundle_media`.
    let has_preview = has_preview_blob || media_count > 0;
    let tags: Value = serde_json::from_str::<Value>(&r.get::<_, String>(13)?).unwrap_or(json!([]));
    let entry = json!({
        "id": r.get::<_, String>(0)?,
        "version": r.get::<_, String>(1)?,
        "kind": r.get::<_, String>(2)?,
        "name": r.get::<_, String>(3)?,
        "permissions": serde_json::from_str::<Value>(&r.get::<_, String>(4)?).unwrap_or(json!([])),
        "sha256": r.get::<_, Option<String>>(5)?,
        "size": r.get::<_, Option<i64>>(6)?,
        "downloads": r.get::<_, i64>(7)?,
        "author": masked.clone(),
        "hasPreview": has_preview,
        "summary": r.get::<_, Option<String>>(10)?,
        "description": r.get::<_, Option<String>>(11)?,
        "category": r.get::<_, Option<String>>(12)?,
        "tags": tags,
        "icon": r.get::<_, Option<String>>(14)?,
        "changelog": r.get::<_, Option<String>>(15)?,
        "minAppVersion": r.get::<_, Option<String>>(16)?,
        "featured": r.get::<_, i64>(17)? != 0,
        "approvedAt": r.get::<_, Option<i64>>(18)?,
        "authorDisplay": display.unwrap_or(masked),
        // Null until the author claims one. Attribution rides the
        // SIGNED payload, so a card links to a creator with no
        // second fetch and the link cannot be altered in transit.
        "authorHandle": author_handle,
        "mediaCount": media_count,
    });
    Ok((r.get(22)?, entry))
}

/// Everything on the shelf, or an error — never a partial list.
///
/// On 2026-08-04 a transient read error was dropped here, what was left was
/// signed, and 419 bundles vanished from every client: the signature was
/// valid, so the empty catalog replaced each client's good cached copy. A
/// failure makes clients keep that copy instead. The cost is that one
/// permanently unreadable row stops the index updating, so the log names it.
pub fn index_entries(db: &rusqlite::Connection) -> Result<Vec<(i64, Value)>, StatusCode> {
    let mut stmt = db
        .prepare(
            "SELECT b.id, b.version, b.kind, b.name, b.permissions, b.sha256, b.size, b.downloads, u.email,
                    b.preview IS NOT NULL AS has_preview_blob,
                    b.summary, b.description, b.category, b.tags, b.icon, b.changelog,
                    b.min_app_version, b.featured, b.approved_at, u.display_name,
                    (SELECT COUNT(*) FROM bundle_media m
                      WHERE m.bundle_id = b.id AND m.version = b.version) AS media_count,
                    u.handle, b.author_id
             FROM bundles b JOIN users u ON u.id = b.author_id
             WHERE b.status = 'approved' AND u.suspended = 0 ORDER BY b.id, b.created_at",
        )
        .map_err(db_err("preparing the index"))?;
    let entries = stmt
        .query_map([], |r| {
            index_entry(r).inspect_err(|e| {
                eprintln!(
                    "[index] {} cannot read bundle {:?} version {:?}: {e}",
                    crate::observe::request_id(),
                    r.get_ref(0),
                    r.get_ref(1)
                )
            })
        })
        .map_err(db_err("reading the index"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err("reading the index; refusing to sign a shortened one"))?;

    // The other way to end up with nothing: rows that exist but whose author
    // no longer resolves. Suspended authors are the legitimate reason for an
    // approved row to be missing, so they do not count.
    if entries.is_empty() {
        let expected: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM bundles b LEFT JOIN users u ON u.id = b.author_id
                 WHERE b.status = 'approved' AND COALESCE(u.suspended, 0) = 0",
                [],
                |r| r.get(0),
            )
            .map_err(db_err("counting approved bundles"))?;
        if expected > 0 {
            eprintln!(
                "[index] {} refusing to sign an empty index: {expected} approved bundles exist",
                crate::observe::request_id()
            );
            return Err(StatusCode::INTERNAL_SERVER_ERROR);
        }
    }
    Ok(entries)
}

/// The app refuses an index larger than this (`FETCH_CAP` in
/// app/src-tauri/src/marketplace.rs), and it downloads the whole thing. Going
/// over does not degrade the store, it closes it: for everybody, at once.
pub const CLIENT_INDEX_CAP: usize = 1_048_576;
/// Nothing is published past this. The gap below the cap is for growth that
/// does not come through publishing: metadata edits by staff, counters.
const INDEX_BUDGET: usize = CLIENT_INDEX_CAP / 10 * 9;
const INDEX_WARN: usize = CLIENT_INDEX_CAP / 10 * 6;
/// The most of it one ordinary account may fill. Without this the budget
/// would only change what a single account could do to everybody else, from
/// breaking the store to filling it.
const AUTHOR_SHARE: usize = CLIENT_INDEX_CAP / 8;

/// Does the index still fit, as it stands? Call it inside the transaction that
/// publishes something and roll back on `Err`: measuring the real thing beats
/// estimating it. `author` is None when the per-author share does not apply.
pub fn check_fits(
    db: &rusqlite::Connection,
    author: Option<i64>,
) -> Result<(), (StatusCode, String)> {
    let (mut total, mut theirs) = (0usize, 0usize);
    for (author_id, entry) in index_entries(db).map_err(|s| (s, "could not read the index".to_string()))? {
        let size = entry.to_string().len() + 1;
        total += size;
        if Some(author_id) == author {
            theirs += size;
        }
    }
    if total > INDEX_WARN {
        eprintln!(
            "[index] ALERT: the index is {total} bytes; publishing stops at {INDEX_BUDGET} \
             and the app stops loading it at {CLIENT_INDEX_CAP}"
        );
    }
    if total > INDEX_BUDGET {
        return Err((
            StatusCode::INSUFFICIENT_STORAGE,
            "the store is full right now -- please tell its owner".into(),
        ));
    }
    if theirs > AUTHOR_SHARE {
        return Err((
            StatusCode::FORBIDDEN,
            "you have published as much as one account can -- ask a moderator to make room".into(),
        ));
    }
    Ok(())
}

/// Make a change that may put more into the index without publishing anything
/// new, and undo it if the index no longer fits. A change that adds nothing is
/// never refused, so a full store does not stop people doing something else.
pub fn within_budget(
    db: &rusqlite::Connection,
    author: Option<i64>,
    change: impl FnOnce(&rusqlite::Connection) -> Result<(), (StatusCode, String)>,
) -> Result<(), (StatusCode, String)> {
    let failed = |e| (db_err("changing what the index holds")(e), "could not save that".to_string());
    let size = |db: &rusqlite::Connection| -> Result<usize, (StatusCode, String)> {
        let entries = index_entries(db).map_err(|s| (s, "could not read the index".to_string()))?;
        Ok(entries.iter().map(|(_, entry)| entry.to_string().len()).sum())
    };
    // Dropped without a commit, a transaction rolls back.
    let tx = db.unchecked_transaction().map_err(failed)?;
    let before = size(&tx)?;
    change(&tx)?;
    if size(&tx)? > before {
        check_fits(&tx, author)?;
    }
    tx.commit().map_err(failed)
}

pub async fn index_json(State(state): State<AppState>) -> Result<Response, StatusCode> {
    let bundles: Vec<Value> =
        index_entries(&state.db.lock())?.into_iter().map(|(_, entry)| entry).collect();

    // Serialize the array ONCE; sign that exact string; embed it verbatim.
    let bundles_str = serde_json::to_string(&bundles).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let sig = sign_hex(&state.signing_seed, bundles_str.as_bytes());
    let body = format!(
        r#"{{"generated_at":{},"bundles":{},"pubkey":"{}","sig":"{}"}}"#,
        now(),
        bundles_str,
        pubkey_hex(&state.signing_seed),
        sig
    );
    Ok((
        // CORS for the whole router lives in lib.rs (CorsLayer).
        [(header::CONTENT_TYPE, "application/json")],
        body,
    )
        .into_response())
}

/// Preserved for 0.7.x clients, which fetch this path directly. Prefers
/// `bundle_media` index 0 and falls back to the legacy `bundles.preview` blob,
/// which is what every bundle published before Market v2 carries.
pub async fn preview(
    State(state): State<AppState>,
    Path((id, version)): Path<(String, String)>,
) -> Result<Response, StatusCode> {
    let db = state.db.lock();
    if let Ok((mime, bytes)) = db.query_row(
        "SELECT m.mime, m.bytes FROM bundle_media m
         JOIN bundles b ON b.id = m.bundle_id AND b.version = m.version
         JOIN users u ON u.id = b.author_id
         WHERE m.bundle_id = ?1 AND m.version = ?2 AND m.idx = 0 AND b.status = 'approved' AND u.suspended = 0",
        rusqlite::params![id, version],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)),
    ) {
        return Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response());
    }
    let bytes: Vec<u8> = db
        .query_row(
            "SELECT b.preview FROM bundles b JOIN users u ON u.id = b.author_id
             WHERE b.id = ?1 AND b.version = ?2 AND b.status = 'approved' AND u.suspended = 0 AND b.preview IS NOT NULL",
            rusqlite::params![id, version],
            |r| r.get(0),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let mime = crate::submit::sniff_image(&bytes).ok_or(StatusCode::NOT_FOUND)?;
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

pub async fn download(
    State(state): State<AppState>,
    Path((id, version)): Path<(String, String)>,
) -> Result<Response, StatusCode> {
    let db = state.db.lock();
    let zip: Vec<u8> = db
        .query_row(
            "SELECT b.zip FROM bundles b JOIN users u ON u.id = b.author_id
             WHERE b.id = ?1 AND b.version = ?2 AND b.status = 'approved' AND u.suspended = 0 AND b.zip IS NOT NULL",
            rusqlite::params![id, version],
            |r| r.get(0),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let _ = db.execute(
        "UPDATE bundles SET downloads = downloads + 1 WHERE id = ?1 AND version = ?2",
        rusqlite::params![id, version],
    );
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{id}-{version}.zip\""),
            ),
        ],
        zip,
    )
        .into_response())
}
