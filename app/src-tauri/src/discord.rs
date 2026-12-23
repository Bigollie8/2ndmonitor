//! Discord integration via OAuth2 PKCE → REST API polling.
//!
//! Why PKCE: Discord's `messages.read` scope is gated to verified apps, so we
//! can't legitimately read user DMs/channel messages. What we *can* read with
//! plain `identify` + `guilds` scopes is the user's profile and server list —
//! enough to render a real bespoke tile that shows who you are and where you
//! hang out. PKCE means the user only needs to register a "Public Client"
//! Discord app (no client_secret) and paste the client_id into our tile.
//!
//! Setup the user does once:
//!   1. https://discord.com/developers/applications → New Application
//!   2. OAuth2 → Redirects → add `http://localhost:14201/callback`
//!   3. Copy the Application ID (client_id)
//!   4. Paste it in our tile's "Connect Discord" prompt
//!
//! After that, "Connect" opens the browser, user clicks Authorize once, and
//! we keep the access+refresh tokens in the encrypted store (session_store.rs).

use crate::oauth;
use crate::session_store::{self, Loaded, Session};
use base64::Engine;
use once_cell::sync::Lazy;
use parking_lot::{Condvar, Mutex};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Cursor,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Runtime};

const REDIRECT_PORT: u16 = 14201;
const REDIRECT_URI: &str = "http://localhost:14201/callback";
const SCOPES: &str = "identify guilds rpc rpc.notifications.read rpc.voice.read rpc.voice.write";
/// The profile and server list rarely change; the tile asks for a fresh copy
/// when it opens (`discord_status`), so this is only a slow backstop.
const REST_INTERVAL: Duration = Duration::from_secs(30 * 60);
/// After a failure, or while not connected (which costs no request).
const REST_RETRY: Duration = Duration::from_secs(60);
/// A tile opening does not re-fetch data younger than this.
const REST_FRESH: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscordUser {
    pub id: String,
    pub username: String,
    #[serde(default)]
    pub global_name: Option<String>,
    #[serde(default)]
    pub discriminator: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscordGuild {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct DiscordState {
    pub connected: bool,
    pub connecting: bool,
    pub error: Option<String>,
    pub user: Option<DiscordUser>,
    pub guilds: Vec<DiscordGuild>,
    /// True once a successful poll has produced data; lets the UI distinguish
    /// "connecting → waiting on first fetch" from "connected with data".
    pub has_data: bool,
}

#[derive(Default, Clone)]
struct StoredCreds {
    client_id: Option<String>,
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_at: Option<u64>,
    /// Space-separated list of OAuth scopes Discord actually granted us.
    /// Used by the RPC module to detect missing scopes before subscribing.
    granted_scopes: Option<String>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
    #[serde(default)]
    scope: String,
}

static STATE: Lazy<Mutex<DiscordState>> = Lazy::new(|| Mutex::new(DiscordState::default()));
static CREDS: Lazy<Mutex<StoredCreds>> = Lazy::new(|| Mutex::new(StoredCreds::default()));

/// Lets a command cut a worker's wait short.
pub struct Wake {
    asked: Mutex<bool>,
    cv: Condvar,
}

impl Wake {
    const fn new() -> Self {
        Self { asked: parking_lot::const_mutex(false), cv: Condvar::new() }
    }
    pub fn notify(&self) {
        *self.asked.lock() = true;
        self.cv.notify_one();
    }
    /// Wait up to `timeout`; true if woken. A notify sent while nobody was
    /// waiting counts.
    fn wait(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut asked = self.asked.lock();
        while !*asked {
            if self.cv.wait_until(&mut asked, deadline).timed_out() {
                break;
            }
        }
        std::mem::take(&mut *asked)
    }
    /// Wait out `interval`, or until woken once `quiet` has passed. True if
    /// it was cut short.
    pub fn wait_out(&self, interval: Duration, quiet: Duration) -> bool {
        let start = Instant::now();
        while start.elapsed() < interval {
            if self.wait(interval.saturating_sub(start.elapsed())) && start.elapsed() >= quiet {
                return true;
            }
        }
        false
    }
}

static REST_WAKE: Wake = Wake::new();
/// The RPC worker's; it backs off after failures, so signing in or opening a
/// tile must be able to bring the next attempt forward.
pub static RPC_WAKE: Wake = Wake::new();

/// Counts sign-ins and sign-outs. Anything slow (a poll, a token refresh, the
/// local RPC session) notes the value when it starts and drops its result if
/// the value has moved on, so work begun before a sign-out cannot undo it.
/// Only ever bumped while CREDS is locked.
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn generation() -> u64 {
    GENERATION.load(Ordering::SeqCst)
}

/// Every Discord HTTP call goes through this agent. ureq's default has no read
/// timeout, so one connection that went silent across a sleep or a network
/// change used to block the poll thread until the app restarted.
static HTTP: Lazy<ureq::Agent> = Lazy::new(|| {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
});

fn http() -> &'static ureq::Agent {
    &HTTP
}

const UNREACHABLE: &str = "Can't reach Discord. Retrying.";
const SLOW_DOWN: &str = "Discord asked us to slow down. Retrying in a while.";
const GRANT_ENDED: &str = "Discord ended this sign-in. Connect again to continue.";

/// A failed Discord request, with the wait Discord asked for on a 429.
#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub message: String,
    pub retry_after: Option<Duration>,
    /// Discord refused the token itself.
    pub rejected: bool,
}

impl From<String> for ApiError {
    fn from(message: String) -> Self {
        Self { message, retry_after: None, rejected: false }
    }
}

/// `Retry-After` in seconds (Discord may send a fraction). Always at least a
/// second, and capped so a bad value cannot park a worker for days.
fn parse_retry_after(header: Option<&str>) -> Duration {
    let secs = header.and_then(|h| h.trim().parse::<f64>().ok()).filter(|s| s.is_finite()).unwrap_or(60.0);
    Duration::from_secs(secs.clamp(1.0, 3600.0).ceil() as u64)
}

/// GET a Discord endpoint as JSON with the user's token. `label` names it in
/// error messages.
pub fn api_get<T: serde::de::DeserializeOwned>(token: &str, url: &str, label: &str) -> Result<T, ApiError> {
    let resp = http().get(url).set("Authorization", &format!("Bearer {token}")).call();
    match resp {
        Ok(r) => r.into_json().map_err(|e| format!("{label} parse: {e}").into()),
        Err(ureq::Error::Status(429, r)) => Err(ApiError {
            message: format!("{label}: Discord asked us to slow down"),
            retry_after: Some(parse_retry_after(r.header("Retry-After"))),
            rejected: false,
        }),
        Err(e @ ureq::Error::Status(401, _)) => {
            Err(ApiError { message: format!("{label}: {e}"), retry_after: None, rejected: true })
        }
        Err(e) => Err(format!("{label}: {e}").into()),
    }
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn save_creds<R: Runtime>(app: &AppHandle<R>, creds: &StoredCreds) {
    let session = Session {
        access_token: creds.access_token.clone(),
        refresh_token: creds.refresh_token.clone(),
        expires_at: creds.expires_at,
        granted_scopes: creds.granted_scopes.clone(),
    };
    session_store::save(app, &session_store::DISCORD, creds.client_id.as_deref(), &session);
}

fn emit_state<R: Runtime>(app: &AppHandle<R>) {
    let state = STATE.lock().clone();
    let _ = app.emit("discord:state", &state);
}

fn random_verifier() -> String {
    let mut bytes = [0u8; 64];
    rand::thread_rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn pkce_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

/// Set by `discord_cancel_connect`; polled while waiting for the redirect.
static CANCEL_CONNECT: AtomicBool = AtomicBool::new(false);

const NO_ANSWER: &str = "Didn't hear back from Discord. Check that the Application ID is correct \
     and that http://localhost:14201/callback is added under OAuth2 → Redirects";

fn exchange_code(client_id: &str, code: &str, verifier: &str) -> Result<TokenResponse, String> {
    http()
        .post("https://discord.com/api/oauth2/token")
        .set("Content-Type", "application/x-www-form-urlencoded")
        .send_form(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("code_verifier", verifier),
        ])
        .map_err(|e| format!("token exchange: {e}"))?
        .into_json()
        .map_err(|e| format!("token parse: {e}"))
}

/// `Err(revoked)` — the bool says whether the GRANT itself is dead
/// (`invalid_grant` from the token endpoint) as opposed to a transient
/// network/server failure. Callers must only erase stored credentials when
/// it is true (0.9.2): a single offline launch used to wipe the tokens and
/// force a full browser re-authorize.
fn refresh_tokens(client_id: &str, refresh_token: &str) -> Result<TokenResponse, (String, bool)> {
    let resp = http()
        .post("https://discord.com/api/oauth2/token")
        .set("Content-Type", "application/x-www-form-urlencoded")
        .send_form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", client_id),
        ]);
    match resp {
        Ok(r) => r
            .into_json()
            // A 2xx we can't parse is a server hiccup, not a revocation.
            .map_err(|e| (format!("refresh parse: {e}"), false)),
        Err(ureq::Error::Status(status, r)) => {
            let text = r.into_string().unwrap_or_default();
            let revoked = status == 400 && text.contains("invalid_grant");
            Err((format!("refresh: HTTP {status}"), revoked))
        }
        Err(e) => Err((format!("refresh: {e}"), false)),
    }
}

/// Tell Discord to drop the grant, so signing out here also ends it there.
/// Best effort: offline, the local sign-out has already happened. `client_id`
/// is required because this is a public (PKCE) client with no secret.
fn revoke_grant(client_id: &str, token: &str, hint: &str) {
    let resp = http()
        .post("https://discord.com/api/oauth2/token/revoke")
        .timeout(Duration::from_secs(5))
        .send_form(&[("token", token), ("token_type_hint", hint), ("client_id", client_id)]);
    if let Err(e) = resp {
        eprintln!("discord: token revoke failed: {e}");
    }
}

/// Serializes refreshes: the REST and RPC workers both call `ensure_token`,
/// and a refresh token is spent by its first use, so the loser of a race would
/// be told its grant is dead and erase good credentials.
static REFRESH_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

/// What a caller has to work with, mirroring spotify.rs: "offline for a moment"
/// and "Discord ended the grant" must not look the same to the user.
#[derive(Debug, Clone, PartialEq)]
pub enum TokenOutcome {
    Ready(String),
    /// Try again next poll; the stored grant is still presumed good.
    Transient,
    Revoked,
    SignedOut,
}

/// Returns the access token, refreshing if expired. Saves to disk on refresh.
/// `started` is the generation the caller began in: a refresh that finishes
/// after a sign-out must not write tokens back. Can block on the network.
pub fn ensure_token<R: Runtime>(app: &AppHandle<R>, started: u64) -> TokenOutcome {
    let _serialized = REFRESH_LOCK.lock();
    let creds = CREDS.lock();
    let (Some(access), Some(client_id)) = (creds.access_token.clone(), creds.client_id.clone())
    else {
        return TokenOutcome::SignedOut;
    };
    let refresh = creds.refresh_token.clone();
    let expires_at = creds.expires_at.unwrap_or(0);

    // Refresh 60s before expiry.
    if expires_at > now_secs() + 60 {
        return TokenOutcome::Ready(access);
    }
    let Some(refresh_tok) = refresh else { return TokenOutcome::Ready(access) };
    drop(creds);

    match refresh_tokens(&client_id, &refresh_tok) {
        Ok(t) => {
            let mut c = CREDS.lock();
            if generation() != started {
                return TokenOutcome::SignedOut;
            }
            c.access_token = Some(t.access_token.clone());
            c.refresh_token = Some(t.refresh_token);
            c.expires_at = Some(now_secs() + t.expires_in);
            save_creds(app, &c);
            TokenOutcome::Ready(t.access_token)
        }
        Err((e, revoked)) => {
            if revoked {
                // Discord said invalid_grant: the grant is provably dead —
                // erasing is correct and the Connect flow is the only way on.
                let mut c = CREDS.lock();
                if generation() != started {
                    return TokenOutcome::SignedOut;
                }
                c.access_token = None;
                c.refresh_token = None;
                c.expires_at = None;
                save_creds(app, &c);
                drop(c);
                // The RPC worker may be the caller, so the tile is told here
                // rather than at the next REST poll.
                let changed = apply_poll(&mut STATE.lock(), started, generation(), PollResult::Revoked);
                if changed {
                    emit_state(app);
                }
                TokenOutcome::Revoked
            } else {
                // Transient (offline at login, Discord 5xx): keep the stored
                // grant untouched and let the next poll retry. Before 0.9.2
                // this arm ERASED the tokens from disk, so one bad moment
                // meant re-authorizing in the browser forever after.
                eprintln!("discord: refresh failed transiently: {e} — keeping stored grant");
                TokenOutcome::Transient
            }
        }
    }
}

/// What one poll means for when to ask again.
enum PollOutcome {
    Fetched,
    /// No usable token, or a request failed.
    Failed { retry_after: Option<Duration> },
}

/// What one poll learned.
enum PollResult {
    Profile(DiscordUser, Vec<DiscordGuild>),
    Unreachable,
    RateLimited,
    Revoked,
    SignedOut,
}

/// Fold a poll into the visible state. Returns whether anything may have
/// changed. A result from before the latest sign-in or sign-out is dropped.
fn apply_poll(s: &mut DiscordState, started: u64, current: u64, result: PollResult) -> bool {
    if started != current {
        return false;
    }
    match result {
        PollResult::Profile(user, guilds) => {
            *s = DiscordState {
                connected: true,
                connecting: false,
                error: None,
                user: Some(user),
                guilds,
                has_data: true,
            };
        }
        // Keep whatever we last knew; only the banner changes.
        PollResult::Unreachable => {
            s.connected = true;
            s.connecting = false;
            s.error = Some(UNREACHABLE.into());
        }
        PollResult::RateLimited => {
            s.connected = true;
            s.connecting = false;
            s.error = Some(SLOW_DOWN.into());
        }
        PollResult::Revoked => {
            *s = DiscordState { error: Some(GRANT_ENDED.into()), ..Default::default() };
        }
        PollResult::SignedOut => {
            // Not `connected` covers a sign-in in progress: leave it alone.
            if !s.connected {
                return false;
            }
            *s = DiscordState::default();
        }
    }
    true
}

fn fetch_profile(token: &str) -> Result<PollResult, ApiError> {
    let user = api_get(token, "https://discord.com/api/v10/users/@me", "/users/@me")?;
    let guilds = api_get(token, "https://discord.com/api/v10/users/@me/guilds", "/users/@me/guilds")?;
    Ok(PollResult::Profile(user, guilds))
}

/// Discord refused `token` before its expiry (the user removed the app in
/// Discord's settings, say). Mark it expired so the next attempt refreshes and
/// learns whether the grant is really gone.
pub fn token_rejected(token: &str) {
    let mut c = CREDS.lock();
    if c.access_token.as_deref() == Some(token) {
        c.expires_at = None;
    }
}

fn poll<R: Runtime>(app: &AppHandle<R>) -> PollOutcome {
    let started = generation();
    let mut outcome = PollOutcome::Failed { retry_after: None };
    let result = match ensure_token(app, started) {
        TokenOutcome::Ready(token) => match fetch_profile(&token) {
            Ok(profile) => {
                outcome = PollOutcome::Fetched;
                profile
            }
            Err(e) => {
                eprintln!("discord: {}", e.message);
                if e.rejected {
                    token_rejected(&token);
                }
                let limited = e.retry_after.is_some();
                outcome = PollOutcome::Failed { retry_after: e.retry_after };
                if limited { PollResult::RateLimited } else { PollResult::Unreachable }
            }
        },
        TokenOutcome::Transient => PollResult::Unreachable,
        TokenOutcome::Revoked => PollResult::Revoked,
        TokenOutcome::SignedOut => PollResult::SignedOut,
    };

    if generation() != started {
        // Dropped below; whoever is signed in now still needs a first fetch.
        outcome = PollOutcome::Failed { retry_after: None };
    }
    let changed = apply_poll(&mut STATE.lock(), started, generation(), result);
    if changed {
        emit_state(app);
    }
    outcome
}

/// False until the stored sign-in has been looked up, so the RPC thread can
/// tell "not yet" from "not signed in".
static RESTORED: AtomicBool = AtomicBool::new(false);

pub fn restored() -> bool {
    RESTORED.load(Ordering::SeqCst)
}

/// Bring back the previous run's sign-in. The first poll refines it.
fn restore<R: Runtime>(app: &AppHandle<R>) {
    let started = generation();
    let loaded = session_store::load_session(app, &session_store::DISCORD);
    let mut c = CREDS.lock();
    if generation() != started {
        return;
    }
    let mut s = STATE.lock();
    match loaded {
        Loaded::SignedOut => return,
        Loaded::Session(session) => {
            c.access_token = session.access_token;
            c.refresh_token = session.refresh_token;
            c.expires_at = session.expires_at;
            c.granted_scopes = session.granted_scopes;
            s.connected = c.access_token.is_some();
        }
        Loaded::Unreadable => s.error = Some(session_store::UNREADABLE_MESSAGE.into()),
    }
    drop(s);
    drop(c);
    emit_state(app);
}

/// How long until the next REST poll, and how long until a tile opening may
/// bring it forward.
fn rest_schedule(outcome: &PollOutcome) -> (Duration, Duration) {
    match outcome {
        PollOutcome::Fetched => (REST_INTERVAL, REST_FRESH),
        PollOutcome::Failed { retry_after: None } => (REST_RETRY, Duration::ZERO),
        PollOutcome::Failed { retry_after: Some(d) } => ((*d).max(REST_RETRY), *d),
    }
}

pub fn spawn<R: Runtime>(app: AppHandle<R>) {
    CREDS.lock().client_id = session_store::load_client_id(&app, &session_store::DISCORD);
    let handle = app.clone();
    crate::supervise::supervise(&handle, "discord", move || {
        if !RESTORED.load(Ordering::SeqCst) {
            restore(&app);
            RESTORED.store(true, Ordering::SeqCst);
        }
        loop {
            let (interval, quiet) = rest_schedule(&poll(&app));
            REST_WAKE.wait_out(interval, quiet);
        }
    });
}

#[tauri::command]
pub async fn discord_connect<R: Runtime>(app: AppHandle<R>, client_id: String) -> Result<(), String> {
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err("client_id is empty".into());
    }

    {
        let mut s = STATE.lock();
        // A second attempt would only fail on the busy redirect port.
        if s.connecting {
            return Ok(());
        }
        s.connecting = true;
        s.error = None;
        drop(s);
        emit_state(&app);
    }
    // A fresh attempt clears any stale cancel from a previous one.
    CANCEL_CONNECT.store(false, Ordering::Relaxed);

    // spawn_blocking (0.9.5): this body blocks for up to the whole callback
    // deadline — parked directly on a tokio worker it was the same
    // starve-the-runtime shape the 0.9.2 audit cleaned out elsewhere.
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let client_id = client_id.clone();
        move || -> Result<(), String> {
            let verifier = random_verifier();
            let challenge = pkce_challenge(&verifier);
            let state = oauth::random_state();
            let auth_url = format!(
                "https://discord.com/api/oauth2/authorize?response_type=code&client_id={cid}&scope={scope}&redirect_uri={ru}&code_challenge={ch}&code_challenge_method=S256&state={state}",
                cid = client_id,
                scope = SCOPES.replace(' ', "+"),
                ru = "http%3A%2F%2Flocalhost%3A14201%2Fcallback",
                ch = challenge,
            );
            let server = oauth::listen(REDIRECT_PORT)?;
            oauth::open_browser(&auth_url)?;
            let code = oauth::wait_for_code(&server, "Discord", &state, &CANCEL_CONNECT, NO_ANSWER)?;
            drop(server);
            let tokens = exchange_code(&client_id, &code, &verifier)?;
            eprintln!("discord: token granted with scopes = [{}]", tokens.scope);
            let mut creds = CREDS.lock();
            GENERATION.fetch_add(1, Ordering::SeqCst);
            creds.client_id = Some(client_id.clone());
            creds.access_token = Some(tokens.access_token);
            creds.refresh_token = Some(tokens.refresh_token);
            creds.expires_at = Some(now_secs() + tokens.expires_in);
            creds.granted_scopes = Some(tokens.scope);
            save_creds(&app, &creds);
            drop(creds);
            Ok(())
        }
    })
    .await
    .map_err(|e| format!("connect task failed: {e}"))
    .and_then(|r| r);

    if let Err(ref e) = result {
        let mut s = STATE.lock();
        s.connecting = false;
        // A user-initiated cancel is not a failure — no error banner, just
        // back to the editable form.
        s.error = if e == oauth::CANCELLED { None } else { Some(e.clone()) };
        drop(s);
        emit_state(&app);
        if e == oauth::CANCELLED {
            return Ok(());
        }
    } else {
        RPC_WAKE.notify();
        // Kick a poll right away so the UI updates before the next tick.
        poll(&app);
    }
    result
}

/// Aborts a pending `discord_connect`: the waiting loop notices within
/// ~500ms, unwinds, and the connect command itself resets `connecting` and
/// emits — so the tile returns to the editable form without a restart.
#[tauri::command]
pub async fn discord_cancel_connect() {
    CANCEL_CONNECT.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub async fn discord_disconnect<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let old = {
        let mut creds = CREDS.lock();
        GENERATION.fetch_add(1, Ordering::SeqCst);
        // The client_id stays, for re-connect convenience.
        let kept = StoredCreds { client_id: creds.client_id.clone(), ..Default::default() };
        let old = std::mem::replace(&mut *creds, kept);
        save_creds(&app, &creds);
        old
    };
    // The local connection to the Discord client stays authenticated for as
    // long as it is open, whatever happens to our copy of the token.
    crate::discord_rpc::end_session(&app);
    *STATE.lock() = DiscordState::default();
    emit_state(&app);

    // Awaited, not fired and forgotten: "Reconnect" signs straight back in,
    // and Discord's revoke ends every token of the grant.
    if let Some(client_id) = old.client_id {
        let token = old
            .refresh_token
            .map(|t| (t, "refresh_token"))
            .or(old.access_token.map(|t| (t, "access_token")));
        if let Some((token, hint)) = token {
            let _ = tauri::async_runtime::spawn_blocking(move || {
                revoke_grant(&client_id, &token, hint)
            })
            .await;
        }
    }
    Ok(())
}

/// Called when a Discord tile opens, so it also asks the poll thread for fresh
/// data (which it skips if what we have is recent).
#[tauri::command]
pub async fn discord_status() -> DiscordState {
    REST_WAKE.notify();
    STATE.lock().clone()
}

#[tauri::command]
pub async fn discord_get_client_id() -> Option<String> {
    CREDS.lock().client_id.clone()
}

/// Internal accessors so the RPC module (which lives in a sibling file) can
/// piggyback on the same OAuth tokens without re-authenticating. The token
/// itself comes from `ensure_token`.
pub fn has_access_token() -> bool {
    CREDS.lock().access_token.is_some()
}

pub fn current_client_id() -> Option<String> {
    CREDS.lock().client_id.clone()
}

pub fn current_granted_scopes() -> Option<String> {
    CREDS.lock().granted_scopes.clone()
}

#[cfg(test)]
mod poll_tests {
    use super::*;

    fn signed_in() -> DiscordState {
        DiscordState {
            connected: true,
            user: Some(DiscordUser { id: "1".into(), ..Default::default() }),
            guilds: vec![DiscordGuild { id: "g".into(), ..Default::default() }],
            has_data: true,
            ..Default::default()
        }
    }

    #[test]
    fn a_poll_that_outlives_a_sign_out_cannot_sign_back_in() {
        let mut s = DiscordState::default();
        let late = PollResult::Profile(DiscordUser::default(), vec![]);
        assert!(!apply_poll(&mut s, 3, 4, late));
        assert!(!s.connected);
        assert!(s.user.is_none());
        assert!(!apply_poll(&mut s, 3, 4, PollResult::Unreachable));
        assert!(!s.connected);
    }

    #[test]
    fn offline_keeps_the_profile_and_says_so() {
        let mut s = signed_in();
        assert!(apply_poll(&mut s, 1, 1, PollResult::Unreachable));
        assert!(s.connected);
        assert!(s.user.is_some());
        assert_eq!(s.guilds.len(), 1);
        assert_eq!(s.error.as_deref(), Some(UNREACHABLE));
    }

    #[test]
    fn a_revoked_grant_returns_to_the_form_with_a_reason() {
        let mut s = signed_in();
        assert!(apply_poll(&mut s, 1, 1, PollResult::Revoked));
        assert!(!s.connected);
        assert!(s.user.is_none());
        assert_eq!(s.error.as_deref(), Some(GRANT_ENDED));
    }

    #[test]
    fn an_idle_poll_does_not_disturb_a_sign_in_or_its_error() {
        let mut s = DiscordState { connecting: true, ..Default::default() };
        assert!(!apply_poll(&mut s, 1, 1, PollResult::SignedOut));
        assert!(s.connecting);
        let mut s = DiscordState { error: Some("x".into()), ..Default::default() };
        assert!(!apply_poll(&mut s, 1, 1, PollResult::SignedOut));
        assert_eq!(s.error.as_deref(), Some("x"));
    }
}

// suppressed unused warnings on non-Windows fields
#[allow(dead_code)]
fn _silence(_: Arc<()>, _: Cursor<()>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_is_read_and_bounded() {
        assert_eq!(parse_retry_after(Some("12")), Duration::from_secs(12));
        assert_eq!(parse_retry_after(Some("0.4")), Duration::from_secs(1));
        assert_eq!(parse_retry_after(Some("1.2")), Duration::from_secs(2));
        assert_eq!(parse_retry_after(Some("9999999")), Duration::from_secs(3600));
        assert_eq!(parse_retry_after(Some("NaN")), Duration::from_secs(60));
        assert_eq!(parse_retry_after(None), Duration::from_secs(60));
    }

    #[test]
    fn a_tile_opening_cannot_cut_a_rate_limit_short() {
        let limit = Duration::from_secs(300);
        let limited = PollOutcome::Failed { retry_after: Some(limit) };
        assert_eq!(rest_schedule(&limited), (limit, limit));
        let brief = PollOutcome::Failed { retry_after: Some(Duration::from_secs(2)) };
        assert_eq!(rest_schedule(&brief), (REST_RETRY, Duration::from_secs(2)));
        // An offline launch must not leave the tile signed out for half an hour.
        assert_eq!(rest_schedule(&PollOutcome::Failed { retry_after: None }).0, REST_RETRY);
    }

    #[test]
    fn a_wake_sent_before_the_wait_is_not_lost_and_is_used_once() {
        let wake = Wake::new();
        wake.notify();
        assert!(wake.wait(Duration::from_secs(5)));
        assert!(!wake.wait(Duration::from_millis(10)));

        wake.notify();
        assert!(wake.wait_out(Duration::from_secs(5), Duration::ZERO));
        wake.notify();
        assert!(!wake.wait_out(Duration::from_millis(30), Duration::from_secs(5)), "still quiet");
    }
}
