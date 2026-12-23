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

use crate::db::{now, rand_token, token_key};
use crate::page::html_page;
pub use crate::limits::{client_ip, rate_ok, user_key};
use crate::state::AppState;
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

const SESSION_TTL: i64 = 30 * 24 * 3600;
const EMAIL_TOKEN_TTL: i64 = 24 * 3600;

pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
}

/// Resolve `Authorization: Bearer <token>` to a user id.
pub fn bearer_user(state: &AppState, headers: &HeaderMap) -> Result<i64, StatusCode> {
    let token = bearer(headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let db = state.db.lock();
    db.query_row(
        "SELECT user_id FROM tokens WHERE token = ?1 AND kind = 'session' AND expires_at > ?2",
        rusqlite::params![token_key(token), now()],
        |r| r.get(0),
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => StatusCode::UNAUTHORIZED,
        // The app signs itself out on a 401, so a database having a bad
        // moment must not answer with one.
        other => crate::db::db_err("looking up a session")(other),
    })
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
                    eprintln!("[email] {kind} mail to a user failed: {e}");
                    Err(StatusCode::SERVICE_UNAVAILABLE)
                }
            }
        }
        EmailMode::Refuse => {
            eprintln!(
                "[email] refusing to send a {kind} mail: no SMTP_URL and DEV_EMAIL is not set. \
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
        // What an erased account's address is replaced with; see account.rs.
        && !email.starts_with("deleted:")
        && !email
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '"' | '\\'))
}

/// `deliver` for the endpoints that must not reveal whether an address has an
/// account. The send happens on its own thread, because waiting for a relay
/// only when the account exists would answer the question by stopwatch, and a
/// failure is logged rather than returned. The person can ask again.
fn deliver_quietly(state: &AppState, kind: &'static str, email: &str, token: &str) -> Option<String> {
    let mode = crate::email::email_mode(state.cfg.smtp_url.as_deref(), state.cfg.dev_email);
    if mode == crate::email::EmailMode::DevReturnToken {
        return deliver(state, kind, email, token).unwrap_or(None);
    }
    let (state, email, token) = (state.clone(), email.to_string(), token.to_string());
    std::thread::spawn(move || {
        let _ = deliver(&state, kind, &email, &token);
    });
    None
}

/// What the two "send me an email" endpoints share: the checks that come
/// before looking anybody up. `Ok(None)` means the address could not belong
/// to an account, and gets the same answer as one that does not.
fn mail_request(
    state: &AppState,
    headers: &HeaderMap,
    route: &str,
    kind: &str,
    raw_email: &str,
) -> Result<Option<String>, StatusCode> {
    if !rate_ok(state, &client_ip(headers), route) {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    // Checked BEFORE the account lookup, deliberately. "Cannot send mail at
    // all" is a property of the server, not of this address, so failing here
    // reveals nothing. Failing AFTER the lookup would 503 for addresses that
    // exist and 200 for ones that don't — an account-enumeration oracle, and
    // these endpoints return an identical body either way precisely to avoid
    // being one.
    if matches!(
        crate::email::email_mode(state.cfg.smtp_url.as_deref(), state.cfg.dev_email),
        crate::email::EmailMode::Refuse
    ) {
        eprintln!("[email] refusing {route}: no SMTP_URL and DEV_EMAIL is not set");
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let email = raw_email.trim().to_lowercase();
    if !email_ok(&email) {
        return Ok(None);
    }
    // Whoever is asking, and from however many places, one inbox only gets so
    // many of these. Applies to addresses with no account too. Counted per
    // kind, so using up one does not also block the other.
    if !rate_ok(state, &format!("mail:{email}"), &format!("mail-{kind}")) {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    Ok(Some(email))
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

/// Argon2 is slow and hungry on purpose. Run on the threads that serve
/// requests, a few sign-ups at once would stall everybody else, so it gets
/// threads of its own, and no more of them than there are cores.
async fn off_the_request_threads<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, StatusCode> {
    static SLOTS: std::sync::LazyLock<tokio::sync::Semaphore> = std::sync::LazyLock::new(|| {
        tokio::sync::Semaphore::new(std::thread::available_parallelism().map_or(2, usize::from))
    });
    let slot = SLOTS.acquire().await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    tokio::task::spawn_blocking(move || {
        // Given back when the work ends, not when the caller stops waiting.
        let _slot = slot;
        work()
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

/// Argon2 with a fresh salt. Shared so registration and an admin reset can
/// never disagree about how a password is stored.
pub async fn hash_password(password: String) -> Result<String, StatusCode> {
    off_the_request_threads(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default().hash_password(password.as_bytes(), &salt).map(|h| h.to_string())
    })
    .await?
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

/// False for a stored value that is not a hash at all, which is how an
/// account nobody may sign in to is written.
pub async fn password_matches(hash: String, password: String) -> Result<bool, StatusCode> {
    off_the_request_threads(move || {
        PasswordHash::new(&hash)
            .is_ok_and(|parsed| Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok())
    })
    .await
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

    let hash = hash_password(body.password).await?;

    let token = rand_token();
    let failed = |_| StatusCode::INTERNAL_SERVER_ERROR;
    let user_id: i64 = {
        let db = state.db.lock();
        // One transaction for the account and its link. An account without a
        // live link counts as lapsed just below, so nobody may see it in
        // between.
        let tx = db.unchecked_transaction().map_err(failed)?;
        // An address nobody ever confirmed, whose link has run out, is not
        // taken. Otherwise signing up with somebody else's address, or losing
        // one email, would lock it for good.
        let lapsed: Option<i64> = tx
            .query_row(
                "SELECT id FROM users u WHERE email = ?1 AND verified = 0 AND NOT EXISTS
                   (SELECT 1 FROM tokens t WHERE t.user_id = u.id AND t.kind = 'verify' AND t.expires_at > ?2)",
                rusqlite::params![email, now()],
                |r| r.get(0),
            )
            .ok();
        if let Some(id) = lapsed {
            tx.execute("DELETE FROM tokens WHERE user_id = ?1", [id]).map_err(failed)?;
            tx.execute("DELETE FROM users WHERE id = ?1", [id]).map_err(failed)?;
        }
        let id = match tx.execute(
            "INSERT INTO users (email, pass_hash, created_at, verified) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![email, hash, now(), i64::from(invited)],
        ) {
            Ok(_) => tx.last_insert_rowid(),
            Err(_) => return Err(StatusCode::CONFLICT),
        };
        if !invited {
            tx.execute(
                "INSERT INTO tokens (token, user_id, kind, expires_at) VALUES (?1, ?2, 'verify', ?3)",
                rusqlite::params![token_key(&token), id, now() + EMAIL_TOKEN_TTL],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)?;
        id
    };

    // An invited account is already verified: the code IS the proof, and
    // asking for an emailed confirmation on top would demand a second proof
    // of the same fact through a channel that may not even be configured.
    if invited {
        return Ok(Json(json!({ "ok": true, "verified": true })));
    }

    // The user row is already inserted above, so a delivery failure has to
    // roll it back: leaving an unverifiable account behind would also block
    // the address from ever registering again (email is UNIQUE).
    // Waiting for the relay must not hold up other requests. The rollback goes
    // with it, because somebody who stops waiting takes this function with
    // them, but not a task that has already started.
    let dev_token = tokio::task::spawn_blocking(move || {
        deliver(&state, "verify", &email, &token).inspect_err(|_| {
            let db = state.db.lock();
            let _ = db.execute("DELETE FROM tokens WHERE user_id = ?1 AND kind = 'verify'", [user_id]);
            let _ = db.execute("DELETE FROM users WHERE id = ?1", [user_id]);
        })
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)??;
    Ok(Json(match dev_token {
        Some(t) => json!({ "ok": true, "verify_token": t }),
        None => json!({ "ok": true }),
    }))
}

#[derive(Deserialize)]
pub struct VerifyQuery {
    token: String,
}

/// The link in the verification mail opens this in a browser; the app calls it
/// itself in dev mode. A browser gets a page, the app keeps getting JSON.
pub async fn verify(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<VerifyQuery>,
) -> Response {
    let wants_page = headers
        .get(axum::http::header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/html"));
    let done = confirm(&state, &q.token);
    if !wants_page {
        return done.map(|()| Json(json!({ "ok": true }))).into_response();
    }
    let (status, body) = match done {
        Ok(()) => (StatusCode::OK, VERIFIED_BODY),
        Err(StatusCode::NOT_FOUND) => (StatusCode::NOT_FOUND, VERIFY_EXPIRED_BODY),
        Err(status) => (status, VERIFY_FAILED_BODY),
    };
    html_page(status, "Ficus marketplace", ACCOUNT_CSS, body, "")
}

fn confirm(state: &AppState, token: &str) -> Result<(), StatusCode> {
    let db = state.db.lock();
    let user_id: i64 = db
        .query_row(
            "SELECT user_id FROM tokens WHERE token = ?1 AND kind = 'verify' AND expires_at > ?2",
            rusqlite::params![token_key(token), now()],
            |r| r.get(0),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    db.execute("UPDATE users SET verified = 1 WHERE id = ?1", [user_id])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    db.execute("DELETE FROM tokens WHERE token = ?1", [token_key(token)])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(())
}

#[derive(Deserialize)]
pub struct LoginBody {
    email: String,
    password: String,
}

fn guesser_key(headers: &HeaderMap, email: &str) -> String {
    format!("{}|{email}", client_ip(headers))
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
    let guesser = guesser_key(&headers, &email);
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
    if !password_matches(hash, body.password).await? {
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
        rusqlite::params![token_key(&token), user_id, now() + SESSION_TTL],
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
    send_link(&state, &headers, "request-reset", "reset", &body.email)
}

/// Another verification mail, for somebody who lost the first or let it
/// expire. Same promise as a reset: the answer never says whether the address
/// has an account, or whether it is already verified.
pub async fn resend_verification(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ResetRequestBody>,
) -> Result<Json<Value>, StatusCode> {
    send_link(&state, &headers, "resend-verification", "verify", &body.email)
}

fn send_link(
    state: &AppState,
    headers: &HeaderMap,
    route: &str,
    kind: &'static str,
    raw_email: &str,
) -> Result<Json<Value>, StatusCode> {
    let nothing = Json(json!({ "ok": true }));
    let Some(email) = mail_request(state, headers, route, kind, raw_email)? else { return Ok(nothing) };
    let user: Option<(i64, i64)> = state
        .db
        .lock()
        .query_row("SELECT id, verified FROM users WHERE email = ?1", [&email], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .ok();
    // Same response either way — no account enumeration.
    let Some((user_id, verified)) = user else { return Ok(nothing) };
    if kind == "verify" && verified != 0 {
        return Ok(nothing);
    }
    let token = rand_token();
    state.db.lock().execute(
        "INSERT INTO tokens (token, user_id, kind, expires_at) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![token_key(&token), user_id, kind, now() + EMAIL_TOKEN_TTL],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(match deliver_quietly(state, kind, &email, &token) {
        Some(t) => Json(json!({ "ok": true, format!("{kind}_token"): t })),
        None => nothing,
    })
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
    let hash = hash_password(body.password).await?;
    let db = state.db.lock();
    let (user_id, email): (i64, String) = db
        .query_row(
            "SELECT t.user_id, u.email FROM tokens t JOIN users u ON u.id = t.user_id
             WHERE t.token = ?1 AND t.kind = 'reset' AND t.expires_at > ?2",
            rusqlite::params![token_key(&body.token), now()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| StatusCode::NOT_FOUND)?;
    // Holding this token proves the inbox, which is all verifying ever proved.
    db.execute(
        "UPDATE users SET pass_hash = ?1, verified = 1 WHERE id = ?2",
        rusqlite::params![hash, user_id],
    )
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    // Reset consumes the token and every live session for the account.
    db.execute("DELETE FROM tokens WHERE user_id = ?1", [user_id])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    // Wrong guesses are usually why somebody resets. They must not keep the
    // new password out.
    crate::limits::forget(&state, &guesser_key(&headers, &email), "login-failed");
    Ok(Json(json!({ "ok": true })))
}

/// Where the link in the reset mail lands: a form that posts back here.
pub async fn reset_page() -> Response {
    html_page(StatusCode::OK, "Choose a new password", ACCOUNT_CSS, RESET_BODY, RESET_JS)
}

const ACCOUNT_CSS: &str = r#"
body{font-family:system-ui;background:#0b0c10;color:#ddd;max-width:380px;margin:12vh auto;padding:0 20px;line-height:1.5}
h1{font-size:20px;color:#fff}
label{display:block;margin:14px 0 4px;font-size:13px;color:#aab}
input{box-sizing:border-box;width:100%;font:inherit;background:#15171d;color:#fff;border:1px solid #444;border-radius:8px;padding:9px 11px}
button{font:inherit;margin-top:18px;background:#7cf5d4;color:#0b0c10;border:0;border-radius:8px;padding:9px 16px;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
#msg{min-height:1.5em}
.bad{color:#ff9aa8}
"#;

const VERIFIED_BODY: &str = r#"<h1>Your address is confirmed</h1>
<p>Your account is ready. Go back to the app and sign in. You can close this page.</p>"#;

const VERIFY_EXPIRED_BODY: &str = r#"<h1>This link no longer works</h1>
<p>It may have already been used, or be more than 24 hours old. Try signing in from the app: if your
address still needs confirming, it will offer to send a new link.</p>"#;

const VERIFY_FAILED_BODY: &str = r#"<h1>Something went wrong</h1>
<p>That is a problem on our side. Please open the link again in a few minutes.</p>"#;

const RESET_BODY: &str = r#"<h1>Choose a new password</h1>
<form id="f">
<label for="p1">New password (at least 8 characters)</label>
<input id="p1" type="password" autocomplete="new-password" minlength="8" required autofocus>
<label for="p2">The same again</label>
<input id="p2" type="password" autocomplete="new-password" minlength="8" required>
<button id="go">Save password</button>
</form>
<p id="msg" role="status"></p>"#;

const RESET_JS: &str = r#"
const $=id=>document.getElementById(id);
const token=new URLSearchParams(location.search).get('token')||'';
// The token is a credential. Do not leave it in the address bar or history.
history.replaceState(null,'',location.pathname);
function say(text,bad){$('msg').textContent=text;$('msg').className=bad?'bad':''}
if(!token){$('f').hidden=true;say('This link is incomplete. Copy the whole address from the email.',true)}
$('f').addEventListener('submit',async e=>{
  e.preventDefault();
  if($('p1').value!==$('p2').value){say('Those two do not match.',true);return}
  $('go').disabled=true;say('Saving…');
  let status=0;
  try{
    status=(await fetch('/auth/reset',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({token,password:$('p1').value})})).status;
  }catch{}
  if(status===200){
    $('f').hidden=true;
    say('Password changed. Go back to the app and sign in. Everywhere else has been signed out.');
    return;
  }
  $('go').disabled=false;
  say(status===404?'This link has expired or was already used. Ask for a new one from the app.'
    :status===429?'Too many tries. Wait a minute and try again.'
    :status===400?'Use at least 8 characters.'
    :'That did not work. Check your connection and try again.',true);
});
"#;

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
