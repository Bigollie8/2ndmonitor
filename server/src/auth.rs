//! Accounts: register → email-verify → login → bearer sessions, plus
//! password reset. Argon2 hashes; tokens are random 32-byte hex rows in
//! `tokens` with a kind + expiry.
//!
//! Email: delivery mode is decided by `email::email_mode`. A configured
//! SMTP_URL sends real mail; an explicit DEV_EMAIL=1 returns the token in the
//! response for local work; anything else REFUSES with 503.
//!
//! That default changed in 0.9.0. It used to be that an unset SMTP_URL simply
//! returned the token — a defensible contract for a friends-scale service,
//! and exactly wrong once strangers can register, because it lets anyone
//! self-verify unlimited accounts and email verification is the only sybil
//! control the marketplace has.

use crate::db::{now, rand_token};
pub use crate::limits::{client_ip, rate_ok, user_key};
use crate::state::AppState;
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

const SESSION_TTL: i64 = 30 * 24 * 3600;
const EMAIL_TOKEN_TTL: i64 = 24 * 3600;

/// Resolve `Authorization: Bearer <token>` to a user id.
pub fn bearer_user(state: &AppState, headers: &HeaderMap) -> Result<i64, StatusCode> {
    let token = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let db = state.db.lock();
    db.query_row(
        "SELECT user_id FROM tokens WHERE token = ?1 AND kind = 'session' AND expires_at > ?2",
        rusqlite::params![token, now()],
        |r| r.get(0),
    )
    .map_err(|_| StatusCode::UNAUTHORIZED)
}

/// Refuse anyone whose account is suspended. Suspending somebody hides what
/// they already made; without this it did nothing about what they do next.
pub fn require_not_suspended(
    db: &rusqlite::Connection,
    user_id: i64,
) -> Result<(), (StatusCode, String)> {
    let suspended: i64 = db
        .query_row("SELECT suspended FROM users WHERE id = ?1", [user_id], |r| r.get(0))
        .map_err(|_| (StatusCode::NOT_FOUND, "no such account".to_string()))?;
    if suspended != 0 {
        return Err((StatusCode::FORBIDDEN, "your account is suspended".into()));
    }
    Ok(())
}

/// The rule for putting anything with your name on it in front of other
/// people: an account in good standing that has claimed a handle. Returns the
/// handle. `doing` finishes the sentence "choose a handle before ...".
pub fn require_active_author(
    db: &rusqlite::Connection,
    user_id: i64,
    doing: &str,
) -> Result<String, (StatusCode, String)> {
    require_not_suspended(db, user_id)?;
    let handle: Option<String> = db
        .query_row("SELECT handle FROM users WHERE id = ?1", [user_id], |r| r.get(0))
        .map_err(|_| (StatusCode::NOT_FOUND, "no such account".to_string()))?;
    handle.ok_or_else(|| (StatusCode::FORBIDDEN, format!("choose a handle before {doing}")))
}

/// Deliver an account email. `Ok(Some(token))` only in explicitly enabled dev
/// mode, `Ok(None)` when a relay accepted it, and `Err` when nothing can be
/// delivered — in which case the caller MUST fail the request rather than
/// proceed, or it creates an account that can never verify.
fn deliver(state: &AppState, kind: &str, email: &str, token: &str) -> Result<Option<String>, StatusCode> {
    use crate::email::{email_mode, reset_body, send, verify_body, EmailMode};

    match email_mode(state.cfg.smtp_url.as_deref(), state.cfg.dev_email) {
        EmailMode::DevReturnToken => {
            println!("[dev-email] {kind} for {email}: token={token}");
            Ok(Some(token.to_string()))
        }
        EmailMode::Smtp => {
            let (subject, body) = if kind == "verify" {
                verify_body(&state.cfg.public_base_url, token)
            } else {
                reset_body(&state.cfg.public_base_url, token)
            };
            match send(&state.cfg, email, &subject, &body) {
                Ok(()) => Ok(None),
                Err(e) => {
                    // Loud, and a failure: silently swallowing this leaves the
                    // user staring at "check your email" forever.
                    eprintln!("[email] {kind} to {email} failed: {e}");
                    Err(StatusCode::SERVICE_UNAVAILABLE)
                }
            }
        }
        EmailMode::Refuse => {
            eprintln!(
                "[email] refusing to {kind} {email}: no SMTP_URL and DEV_EMAIL is not set. \
                 Returning the token would let anyone self-verify an account."
            );
            Err(StatusCode::SERVICE_UNAVAILABLE)
        }
    }
}

/// Shape only — the mail it sends is what proves an address is real. What this
/// does rule out is anything that could not be an address but could be markup:
/// the raw address is shown to whoever works the review queue.
fn email_ok(email: &str) -> bool {
    email.len() <= 254
        && email.contains('@')
        && !email
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '"' | '\\'))
}

#[derive(Deserialize)]
pub struct RegisterBody {
    email: String,
    password: String,
    /// Optional invite code. Present and valid, it stands in for email
    /// verification entirely — see invites.rs.
    #[serde(default)]
    invite: Option<String>,
}

/// Argon2 with a fresh salt. Shared so registration and an admin reset can
/// never disagree about how a password is stored.
pub fn hash_password(password: &str) -> Result<String, ()> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| ())
}

pub async fn register(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RegisterBody>,
) -> Result<Json<Value>, StatusCode> {
    if !rate_ok(&state, &client_ip(&headers), "register") {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let email = body.email.trim().to_lowercase();
    if !email_ok(&email) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if body.password.len() < 8 {
        return Err(StatusCode::BAD_REQUEST);
    }
    // An invite is redeemed BEFORE the account exists, so a bad code cannot
    // leave a half-made row behind — and a good one is spent exactly once
    // even if two people race the last use.
    let invited = match body.invite.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        Some(code) => {
            let db = state.db.lock();
            crate::invites::redeem(&db, code).map_err(|_| StatusCode::FORBIDDEN)?;
            true
        }
        None => false,
    };

    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(body.password.as_bytes(), &salt)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .to_string();

    let user_id: i64 = {
        let db = state.db.lock();
        match db.execute(
            "INSERT INTO users (email, pass_hash, created_at, verified) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![email, hash, now(), i64::from(invited)],
        ) {
            Ok(_) => db.last_insert_rowid(),
            Err(_) => return Err(StatusCode::CONFLICT),
        }
    };

    // An invited account is already verified: the code IS the proof, and
    // asking for an emailed confirmation on top would demand a second proof
    // of the same fact through a channel that may not even be configured.
    if invited {
        return Ok(Json(json!({ "ok": true, "verified": true })));
    }

    let token = rand_token();
    state.db.lock().execute(
        "INSERT INTO tokens (token, user_id, kind, expires_at) VALUES (?1, ?2, 'verify', ?3)",
        rusqlite::params![token, user_id, now() + EMAIL_TOKEN_TTL],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // The user row is already inserted above, so a delivery failure has to
    // roll it back: leaving an unverifiable account behind would also block
    // the address from ever registering again (email is UNIQUE).
    let dev_token = match deliver(&state, "verify", &email, &token) {
        Ok(t) => t,
        Err(status) => {
            let db = state.db.lock();
            let _ = db.execute("DELETE FROM tokens WHERE user_id = ?1 AND kind = 'verify'", [user_id]);
            let _ = db.execute("DELETE FROM users WHERE id = ?1", [user_id]);
            return Err(status);
        }
    };
    Ok(Json(match dev_token {
        Some(t) => json!({ "ok": true, "verify_token": t }),
        None => json!({ "ok": true }),
    }))
}

#[derive(Deserialize)]
pub struct VerifyQuery {
    token: String,
}

pub async fn verify(
    State(state): State<AppState>,
    Query(q): Query<VerifyQuery>,
) -> Result<Json<Value>, StatusCode> {
    let db = state.db.lock();
    let user_id: i64 = db
        .query_row(
            "SELECT user_id FROM tokens WHERE token = ?1 AND kind = 'verify' AND expires_at > ?2",
            rusqlite::params![q.token, now()],
            |r| r.get(0),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    db.execute("UPDATE users SET verified = 1 WHERE id = ?1", [user_id])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    db.execute("DELETE FROM tokens WHERE token = ?1", [&q.token])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct LoginBody {
    email: String,
    password: String,
}

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> Result<Json<Value>, StatusCode> {
    if !rate_ok(&state, &client_ip(&headers), "login") {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let email = body.email.trim().to_lowercase();
    if email.len() > 254 {
        return Err(StatusCode::UNAUTHORIZED);
    }
    // Wrong passwords for one account from one place, on top of the limit
    // above. Per place, not per account alone: that would let anybody lock
    // somebody else out by guessing badly on purpose.
    let guesser = format!("{}|{email}", client_ip(&headers));
    if !crate::limits::within(&state, &guesser, "login-failed") {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let (user_id, hash, verified): (i64, String, i64) = state
        .db
        .lock()
        .query_row(
            "SELECT id, pass_hash, verified FROM users WHERE email = ?1",
            [&email],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| {
            // Counted like any other failure, or being cut off after ten
            // guesses would itself reveal which addresses have an account.
            crate::limits::record(&state, &guesser, "login-failed");
            StatusCode::UNAUTHORIZED
        })?;
    let parsed = PasswordHash::new(&hash).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if Argon2::default()
        .verify_password(body.password.as_bytes(), &parsed)
        .is_err()
    {
        crate::limits::record(&state, &guesser, "login-failed");
        return Err(StatusCode::UNAUTHORIZED);
    }
    crate::limits::forget(&state, &guesser, "login-failed");
    if verified == 0 {
        return Err(StatusCode::FORBIDDEN);
    }
    let token = rand_token();
    state.db.lock().execute(
        "INSERT INTO tokens (token, user_id, kind, expires_at) VALUES (?1, ?2, 'session', ?3)",
        rusqlite::params![token, user_id, now() + SESSION_TTL],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "token": token })))
}

#[derive(Deserialize)]
pub struct ResetRequestBody {
    email: String,
}

pub async fn request_reset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ResetRequestBody>,
) -> Result<Json<Value>, StatusCode> {
    if !rate_ok(&state, &client_ip(&headers), "request-reset") {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    // Checked BEFORE the account lookup, deliberately. "Cannot send mail at
    // all" is a property of the server, not of this address, so failing here
    // reveals nothing. Failing AFTER the lookup would 503 for addresses that
    // exist and 200 for ones that don't — an account-enumeration oracle, and
    // this endpoint returns an identical body either way precisely to avoid
    // being one.
    if matches!(
        crate::email::email_mode(state.cfg.smtp_url.as_deref(), state.cfg.dev_email),
        crate::email::EmailMode::Refuse
    ) {
        eprintln!("[email] refusing password reset: no SMTP_URL and DEV_EMAIL is not set");
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let email = body.email.trim().to_lowercase();
    let user_id: Option<i64> = state
        .db
        .lock()
        .query_row("SELECT id FROM users WHERE email = ?1", [&email], |r| r.get(0))
        .ok();
    // Same response either way — no account enumeration.
    let Some(user_id) = user_id else {
        return Ok(Json(json!({ "ok": true })));
    };
    let token = rand_token();
    state.db.lock().execute(
        "INSERT INTO tokens (token, user_id, kind, expires_at) VALUES (?1, ?2, 'reset', ?3)",
        rusqlite::params![token, user_id, now() + EMAIL_TOKEN_TTL],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    // A send failure here returns 200 anyway, unlike register. Distinguishing
    // "relay hiccuped for a real address" from "no such address" would leak
    // account existence, which this endpoint is built not to do. It is logged
    // loudly instead, and the user can press the button again.
    let dev_token = deliver(&state, "reset", &email, &token).unwrap_or(None);
    Ok(Json(match dev_token {
        Some(t) => json!({ "ok": true, "reset_token": t }),
        None => json!({ "ok": true }),
    }))
}

#[derive(Deserialize)]
pub struct ResetBody {
    token: String,
    password: String,
}

pub async fn reset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ResetBody>,
) -> Result<Json<Value>, StatusCode> {
    if !rate_ok(&state, &client_ip(&headers), "reset") {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    if body.password.len() < 8 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(body.password.as_bytes(), &salt)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .to_string();
    let db = state.db.lock();
    let user_id: i64 = db
        .query_row(
            "SELECT user_id FROM tokens WHERE token = ?1 AND kind = 'reset' AND expires_at > ?2",
            rusqlite::params![body.token, now()],
            |r| r.get(0),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    db.execute("UPDATE users SET pass_hash = ?1 WHERE id = ?2", rusqlite::params![hash, user_id])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    // Reset consumes the token and every live session for the account.
    db.execute("DELETE FROM tokens WHERE user_id = ?1", [user_id])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn whoami(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let user_id = bearer_user(&state, &headers)?;
    let email: String = state
        .db
        .lock()
        .query_row("SELECT email FROM users WHERE id = ?1", [user_id], |r| r.get(0))
        .map_err(|_| StatusCode::UNAUTHORIZED)?;
    Ok(Json(json!({ "id": user_id, "email": email })))
}
