//! Spotify Web API integration via OAuth-PKCE.
//!
//! User pastes their Spotify Developer App's Client ID. We open the system
//! browser to the authorize URL with redirect to http://127.0.0.1:14202/callback,
//! catch the code, exchange for an access + refresh token, and keep both in
//! the encrypted store (session_store.rs). A unified polling worker hits `/me/player`
//! every 5 s for current device + volume, and `/me/player/queue` every other
//! tick (10 s effective) for the upcoming-track list. State diffs emit on
//! `spotify:state`; queue snapshots also emit on `spotify:queue`.

use crate::oauth;
use crate::session_store::{self, Loaded, Session};
use base64::Engine;
use parking_lot::Mutex;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Runtime};

const REDIRECT_URI: &str = "http://127.0.0.1:14202/callback";
const CALLBACK_PORT: u16 = 14202;
const PLAYER_POLL_SECS: u64 = 5;
// /me/player/queue is hit every other player tick (so 10 s effective cadence,
// matching the previous QUEUE_POLL_SECS behaviour).
const SCOPES: &str = "user-read-currently-playing user-read-playback-state user-modify-playback-state";

#[derive(Default, Clone)]
struct StoredCreds {
    client_id: Option<String>,
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_at: Option<u64>,
}

#[derive(Default, Serialize, Clone, Debug)]
pub struct SpotifyTrack {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub art_url: Option<String>,
    pub duration_ms: u64,
}

#[derive(Default, Serialize, Clone)]
pub struct SpotifyState {
    pub connected: bool,
    pub connecting: bool,
    pub error: Option<String>,
    pub queue: Vec<SpotifyTrack>,
    pub premium_required: bool,
    pub volume_percent: Option<u8>,    // 0..=100, None when no active device
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub volume_supported: bool,         // mirrors device.supports_volume
    pub needs_reauth: bool,             // true when API returned insufficient_scope
}

static CREDS: once_cell::sync::Lazy<Mutex<StoredCreds>> = once_cell::sync::Lazy::new(|| Mutex::new(StoredCreds::default()));
static STATE: once_cell::sync::Lazy<Mutex<SpotifyState>> = once_cell::sync::Lazy::new(|| Mutex::new(SpotifyState::default()));

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn save_creds<R: Runtime>(app: &AppHandle<R>, creds: &StoredCreds) {
    let session = Session {
        access_token: creds.access_token.clone(),
        refresh_token: creds.refresh_token.clone(),
        expires_at: creds.expires_at,
        granted_scopes: None,
    };
    session_store::save(app, &session_store::SPOTIFY, creds.client_id.as_deref(), &session);
}

fn emit_state<R: Runtime>(app: &AppHandle<R>) {
    let s = STATE.lock().clone();
    let _ = app.emit("spotify:state", &s);
}

fn emit_queue<R: Runtime>(app: &AppHandle<R>, queue: &[SpotifyTrack]) {
    let _ = app.emit("spotify:queue", queue);
}

fn random_verifier() -> String {
    let mut bytes = [0u8; 64];
    rand::thread_rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn pkce_challenge(verifier: &str) -> String {
    let digest = sha2::Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        let c = *b;
        let safe = (c as char).is_ascii_alphanumeric() || c == b'-' || c == b'_' || c == b'.' || c == b'~';
        if safe { out.push(c as char); } else { out.push_str(&format!("%{:02X}", c)); }
    }
    out
}

pub fn spawn<R: Runtime>(app: AppHandle<R>) {
    CREDS.lock().client_id = session_store::load_client_id(&app, &session_store::SPOTIFY);
    let handle = app.clone();
    crate::supervise::supervise(&handle, "spotify", move || {
        restore(&app);
        poll_worker(app.clone());
    });
}

/// Bring back the previous run's sign-in.
fn restore<R: Runtime>(app: &AppHandle<R>) {
    let loaded = session_store::load_session(app, &session_store::SPOTIFY);
    let mut c = CREDS.lock();
    if c.access_token.is_some() {
        return; // signed in while the store was being read
    }
    let mut s = STATE.lock();
    match loaded {
        Loaded::SignedOut => return,
        // A stored refresh grant counts as connected even when the (1-hour)
        // access token has long expired — the poll worker's first tick
        // refreshes it. Before 0.9.2 an expired-but-refreshable session
        // started "connected" and then dropped to the Connect form the
        // moment one refresh attempt failed transiently.
        Loaded::Session(session) => {
            c.access_token = session.access_token;
            c.refresh_token = session.refresh_token;
            c.expires_at = session.expires_at;
            s.connected = true;
        }
        Loaded::Unreadable => s.error = Some(session_store::UNREADABLE_MESSAGE.into()),
    }
    drop(s);
    drop(c);
    emit_state(app);
}

fn poll_worker<R: Runtime>(app: AppHandle<R>) {
    let mut tick: u64 = 0;
    loop {
        let connected = STATE.lock().connected;
        let has_grant = CREDS.lock().refresh_token.is_some();
        if connected {
            apply_player(&app);
            // Hit /me/player/queue every other tick → 10 s effective cadence.
            if tick % 2 == 0 {
                apply_queue(&app);
            }
        } else if has_grant && tick % 6 == 0 {
            // Self-heal (0.9.2): disconnected but a grant survives on disk —
            // e.g. a 401 raced a refresh, or a pre-0.9.2 build dropped the
            // session. Try roughly every 30 s; only finish_exchange used to
            // be able to set `connected` back, which required the browser.
            if try_refresh(&app, None) == RefreshOutcome::Refreshed {
                let mut s = STATE.lock();
                s.connected = true;
                s.error = None;
                drop(s);
                emit_state(&app);
            }
        }
        tick = tick.wrapping_add(1);
        std::thread::sleep(Duration::from_secs(PLAYER_POLL_SECS));
    }
}

fn apply_player<R: Runtime>(app: &AppHandle<R>) {
    match fetch_player(app) {
        Ok(Some(d)) => {
            let mut s = STATE.lock();
            clear_rejected(&mut s);
            s.volume_percent = d.volume_percent;
            s.device_id = d.id;
            s.device_name = d.name;
            s.volume_supported = d.supports_volume.unwrap_or(false);
            s.error = None;
            drop(s);
            emit_state(app);
        }
        Ok(None) => {
            let mut s = STATE.lock();
            clear_rejected(&mut s);
            s.volume_percent = None;
            s.device_id = None;
            s.device_name = None;
            s.volume_supported = false;
            s.error = None;
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::PremiumRequired) => {
            let mut s = STATE.lock();
            s.premium_required = true;
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::Unauthorized) => {
            let mut s = STATE.lock();
            s.error = Some("Spotify auth expired — reconnect".into());
            s.connected = false;
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::Transient) => {
            // Network down / Spotify 5xx: the grant is still good. Keep the
            // session; the next 5 s tick retries. (0.9.2 — this used to drop
            // to the Connect form, forcing a browser re-authorize.)
            let mut s = STATE.lock();
            s.error = Some("Spotify unreachable — retrying".into());
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::Rejected) => mark_rejected(app),
        Err(ApiErr::Other(e)) => {
            eprintln!("spotify player: {e}");
        }
    }
}

fn apply_queue<R: Runtime>(app: &AppHandle<R>) {
    match fetch_queue(app) {
        Ok(queue) => {
            {
                let mut s = STATE.lock();
                s.queue = queue.clone();
                s.error = None;
                s.premium_required = false;
            }
            emit_state(app);
            emit_queue(app, &queue);
        }
        Err(ApiErr::PremiumRequired) => {
            let mut s = STATE.lock();
            s.premium_required = true;
            s.queue.clear();
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::Unauthorized) => {
            let mut s = STATE.lock();
            s.error = Some("Spotify auth expired — reconnect".into());
            s.connected = false;
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::Transient) => {
            // Same as apply_player: soft banner, keep the session, retry on
            // the next tick.
            let mut s = STATE.lock();
            s.error = Some("Spotify unreachable — retrying".into());
            drop(s);
            emit_state(app);
        }
        Err(ApiErr::Rejected) => mark_rejected(app),
        Err(ApiErr::Other(e)) => {
            eprintln!("spotify queue: {e}");
        }
    }
}

/// What a playback command tells the user when it could not even be sent.
fn command_error(e: ApiErr) -> String {
    match e {
        ApiErr::Transient => "Spotify unreachable — try again",
        ApiErr::Rejected => "Spotify refused this sign-in — sign out and connect again",
        _ => "Spotify is not connected",
    }
    .into()
}

/// Set while `needs_reauth` is up because of `ApiErr::Rejected`, so a later
/// good poll can take it down again. A missing scope sets `needs_reauth`
/// without this, and polls succeeding says nothing about that.
static REJECTED: AtomicBool = AtomicBool::new(false);

fn mark_rejected<R: Runtime>(app: &AppHandle<R>) {
    REJECTED.store(true, Ordering::Relaxed);
    let mut s = STATE.lock();
    s.needs_reauth = true;
    s.error = Some("Spotify refused this sign-in — sign out and connect again".into());
    drop(s);
    emit_state(app);
}

fn clear_rejected(s: &mut SpotifyState) {
    if REJECTED.swap(false, Ordering::Relaxed) {
        s.needs_reauth = false;
    }
}

#[derive(Debug)]
enum ApiErr {
    PremiumRequired,
    /// The GRANT is gone (revoked or never existed) — only this drops the
    /// session to the Connect form.
    Unauthorized,
    /// Spotify refuses even a freshly minted token. The session stays, with the
    /// reconnect banner: only signing in again can help.
    Rejected,
    /// Network/server trouble; the session stays connected and the next poll
    /// tick retries. Surfaced as a soft banner, never the Connect form.
    Transient,
    Other(String),
}

#[derive(Deserialize)]
struct QueueResp {
    queue: Option<Vec<SpotifyItem>>,
}
#[derive(Deserialize)]
struct SpotifyItem {
    id: Option<String>,
    name: Option<String>,
    duration_ms: Option<u64>,
    artists: Option<Vec<SpotifyArtist>>,
    album: Option<SpotifyAlbum>,
}
#[derive(Deserialize)]
struct SpotifyArtist { name: Option<String> }
#[derive(Deserialize)]
#[allow(dead_code)]
struct SpotifyAlbum {
    name: Option<String>,
    images: Option<Vec<SpotifyImage>>,
}
#[derive(Deserialize)]
#[allow(dead_code)]
struct SpotifyImage { url: String, width: Option<u32>, height: Option<u32> }

#[derive(Deserialize)]
struct PlayerResp {
    device: Option<PlayerDevice>,
}

#[derive(Deserialize)]
struct PlayerDevice {
    id: Option<String>,
    name: Option<String>,
    volume_percent: Option<u8>,
    supports_volume: Option<bool>,
}

/// Make one API call with a valid token. If Spotify rejects the token, refresh
/// it once and repeat the call. Anything but a 401 is the caller's to classify.
/// Blocking.
fn with_token<R: Runtime>(
    app: &AppHandle<R>,
    call: impl Fn(&str) -> Result<ureq::Response, ureq::Error>,
) -> Result<Result<ureq::Response, ureq::Error>, ApiErr> {
    let token = ensure_fresh_token(app)?;
    let first = call(&token);
    if !matches!(first, Err(ureq::Error::Status(401, _))) {
        return Ok(first);
    }
    match try_refresh(app, Some(&token)) {
        RefreshOutcome::Refreshed => {}
        RefreshOutcome::Refused => return Err(ApiErr::Rejected),
        RefreshOutcome::Transient => return Err(ApiErr::Transient),
        RefreshOutcome::Revoked => return Err(ApiErr::Unauthorized),
    }
    let token = CREDS.lock().access_token.clone().ok_or(ApiErr::Unauthorized)?;
    match call(&token) {
        Err(ureq::Error::Status(401, _)) => Err(ApiErr::Rejected),
        second => Ok(second),
    }
}

fn fetch_queue<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<SpotifyTrack>, ApiErr> {
    let resp = with_token(app, |token| {
        ureq::get("https://api.spotify.com/v1/me/player/queue")
            .set("Authorization", &format!("Bearer {token}"))
            .timeout(Duration::from_secs(8))
            .call()
    })?;
    match resp {
        Ok(r) => {
            let q: QueueResp = r.into_json().map_err(|e| ApiErr::Other(e.to_string()))?;
            let items = q.queue.unwrap_or_default();
            Ok(items.into_iter().take(20).map(map_item).collect())
        }
        Err(ureq::Error::Status(403, _)) => Err(ApiErr::PremiumRequired),
        Err(ureq::Error::Status(404, _)) => Ok(Vec::new()), // no active player
        Err(e) => Err(ApiErr::Other(e.to_string())),
    }
}

fn fetch_player<R: Runtime>(app: &AppHandle<R>) -> Result<Option<PlayerDevice>, ApiErr> {
    let resp = with_token(app, |token| {
        ureq::get("https://api.spotify.com/v1/me/player")
            .set("Authorization", &format!("Bearer {token}"))
            .timeout(Duration::from_secs(8))
            .call()
    })?;
    match resp {
        Ok(r) => {
            // Spotify returns 204 No Content when no device is active. ureq
            // surfaces 204 as Ok with an empty body — `into_json` would fail,
            // so check status first.
            if r.status() == 204 {
                return Ok(None);
            }
            let p: PlayerResp = r.into_json().map_err(|e| ApiErr::Other(e.to_string()))?;
            Ok(p.device)
        }
        Err(ureq::Error::Status(403, _)) => Err(ApiErr::PremiumRequired),
        Err(ureq::Error::Status(404, _)) => Ok(None), // no active player
        Err(e) => Err(ApiErr::Other(e.to_string())),
    }
}

fn map_item(it: SpotifyItem) -> SpotifyTrack {
    let art = it.album.as_ref()
        .and_then(|a| a.images.as_ref())
        .and_then(|imgs| imgs.iter().find(|i| i.width.unwrap_or(0) <= 64).or_else(|| imgs.last()))
        .map(|i| i.url.clone());
    let artist = it.artists
        .map(|v| v.into_iter().filter_map(|a| a.name).collect::<Vec<_>>().join(", "))
        .unwrap_or_default();
    SpotifyTrack {
        id: it.id.unwrap_or_default(),
        title: it.name.unwrap_or_default(),
        artist,
        album: it.album.and_then(|a| a.name).unwrap_or_default(),
        art_url: art,
        duration_ms: it.duration_ms.unwrap_or(0),
    }
}

fn ensure_fresh_token<R: Runtime>(app: &AppHandle<R>) -> Result<String, ApiErr> {
    let creds = CREDS.lock().clone();
    if let Some(access) = creds.access_token.clone() {
        if creds.expires_at.unwrap_or(0) > now_secs() + 60 {
            return Ok(access);
        }
    } else if creds.refresh_token.is_none() {
        // Nothing stored at all — genuinely not connected.
        return Err(ApiErr::Unauthorized);
    }
    // Expired (the normal case at every launch — access tokens live 1 hour)
    // or access token missing but a refresh grant survives: refresh, and let
    // the outcome say whether the session is over or merely unreachable.
    match try_refresh(app, None) {
        RefreshOutcome::Refreshed => {
            CREDS.lock().access_token.clone().ok_or(ApiErr::Unauthorized)
        }
        RefreshOutcome::Refused => Err(ApiErr::Rejected),
        RefreshOutcome::Transient => Err(ApiErr::Transient),
        RefreshOutcome::Revoked => Err(ApiErr::Unauthorized),
    }
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct TokenResp {
    access_token: String,
    token_type: Option<String>,
    expires_in: Option<u64>,
    refresh_token: Option<String>,
    scope: Option<String>,
}

/// How a refresh attempt ended. The distinction is the whole 0.9.2 fix: the
/// old bool collapsed "network was down for 8 seconds" and "Spotify revoked
/// the grant" into the same `false`, and the caller responded to both by
/// dropping to the Connect form — which is why testers had to re-authorize
/// in the browser on practically every launch (access tokens live an hour,
/// so almost every startup begins with a refresh).
#[derive(Debug, Clone, Copy, PartialEq)]
enum RefreshOutcome {
    Refreshed,
    /// Try again later; the stored grant is still presumed good.
    Transient,
    /// Spotify said `invalid_grant`: the refresh token is dead. This is the
    /// ONLY outcome that erases stored credentials and surfaces the
    /// interactive Connect flow again.
    Revoked,
    /// The token just rejected came from a refresh moments ago. Another one
    /// would not help, and the 5 s poll would ask for it forever.
    Refused,
}

/// Whether to contact Spotify. `rejected` is the token an API call just got a
/// 401 for; its stored expiry then means nothing. If the stored token is a
/// different one, another thread has already refreshed.
fn refresh_needed(stored: Option<&str>, expires_at: u64, now: u64, rejected: Option<&str>) -> bool {
    match (stored, rejected) {
        (None, _) => true,
        (Some(s), Some(r)) if s == r => true,
        _ => expires_at <= now + 60,
    }
}

/// When a rejected token last forced a refresh ahead of its expiry.
static LAST_FORCED: Mutex<Option<Instant>> = Mutex::new(None);
const FORCED_REFRESH_GAP: Duration = Duration::from_secs(300);

/// Serializes refreshes across the poll thread and command handlers
/// (`spotify_set_volume`'s 401 path). Spotify rotates PKCE refresh tokens:
/// two concurrent refreshes spend the same token, and the loser's rotated
/// token is permanently invalid — a self-inflicted `Revoked`.
static REFRESH_LOCK: once_cell::sync::Lazy<Mutex<()>> =
    once_cell::sync::Lazy::new(|| Mutex::new(()));

fn try_refresh<R: Runtime>(app: &AppHandle<R>, rejected: Option<&str>) -> RefreshOutcome {
    let _serialized = REFRESH_LOCK.lock();
    let creds = CREDS.lock().clone();
    let Some(client_id) = creds.client_id else { return RefreshOutcome::Revoked };
    let Some(refresh_token) = creds.refresh_token else { return RefreshOutcome::Revoked };
    // Another caller may have refreshed while we waited on the lock — if the
    // token is fresh again, don't spend the rotated refresh token twice.
    let stored = creds.access_token.as_deref();
    if !refresh_needed(stored, creds.expires_at.unwrap_or(0), now_secs(), rejected) {
        return RefreshOutcome::Refreshed;
    }
    let forced = rejected.is_some() && stored == rejected;
    if forced && LAST_FORCED.lock().is_some_and(|t| t.elapsed() < FORCED_REFRESH_GAP) {
        return RefreshOutcome::Refused;
    }
    let body = format!(
        "grant_type=refresh_token&refresh_token={}&client_id={}",
        urlencode(&refresh_token), urlencode(&client_id),
    );
    let resp = ureq::post("https://accounts.spotify.com/api/token")
        .set("Content-Type", "application/x-www-form-urlencoded")
        .timeout(Duration::from_secs(8))
        .send_string(&body);
    let r = match resp {
        Ok(r) => r,
        Err(ureq::Error::Status(status, r)) => {
            let text = r.into_string().unwrap_or_default();
            // Spotify's token endpoint answers a dead/revoked refresh token
            // with 400 `invalid_grant`. Anything else (5xx, rate limit,
            // invalid_client on a misconfigured id) is not proof the GRANT
            // is gone — keep the session and let a later attempt decide.
            if status == 400 && text.contains("invalid_grant") {
                let mut c = CREDS.lock();
                if c.refresh_token.as_deref() != Some(refresh_token.as_str()) {
                    return RefreshOutcome::Transient;
                }
                c.access_token = None;
                c.refresh_token = None;
                c.expires_at = None;
                save_creds(app, &c);
                return RefreshOutcome::Revoked;
            }
            eprintln!("spotify refresh: HTTP {status} (treated as transient)");
            return RefreshOutcome::Transient;
        }
        Err(e) => {
            eprintln!("spotify refresh: transport error (treated as transient): {e}");
            return RefreshOutcome::Transient;
        }
    };
    // A 2xx whose body we can't parse is a server hiccup, not a revocation.
    let Ok(tok): Result<TokenResp, _> = r.into_json() else { return RefreshOutcome::Transient };
    let mut c = CREDS.lock();
    if c.refresh_token.as_deref() != Some(refresh_token.as_str()) {
        // Signed out, or signed in afresh, while this was in flight.
        return RefreshOutcome::Transient;
    }
    c.access_token = Some(tok.access_token);
    if let Some(rt) = tok.refresh_token { c.refresh_token = Some(rt); }
    c.expires_at = Some(now_secs() + tok.expires_in.unwrap_or(3600));
    save_creds(app, &c);
    if forced {
        *LAST_FORCED.lock() = Some(Instant::now());
    }
    RefreshOutcome::Refreshed
}

#[tauri::command]
pub async fn spotify_status() -> SpotifyState {
    STATE.lock().clone()
}

#[tauri::command]
pub async fn spotify_get_client_id() -> Option<String> {
    CREDS.lock().client_id.clone()
}

#[tauri::command]
pub async fn spotify_disconnect<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    {
        let mut c = CREDS.lock();
        c.access_token = None;
        c.refresh_token = None;
        c.expires_at = None;
        save_creds(&app, &c);
    }
    {
        let mut s = STATE.lock();
        s.connected = false;
        s.queue.clear();
        s.error = None;
        s.premium_required = false;
        s.needs_reauth = false;
        s.volume_percent = None;
        s.device_id = None;
        s.device_name = None;
        s.volume_supported = false;
    }
    emit_state(&app);
    Ok(())
}

/// Set by `spotify_cancel_connect`; polled while waiting for the redirect.
static CANCEL_CONNECT: AtomicBool = AtomicBool::new(false);

const NO_ANSWER: &str = "Didn't hear back from Spotify. Check that the Client ID is right and \
     that http://127.0.0.1:14202/callback is listed as a Redirect URI";

/// Spotify Client IDs are 32 hex digits. Spotify answers anything else with an
/// error page of its own and never redirects back.
fn is_client_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

#[tauri::command]
pub async fn spotify_connect<R: Runtime>(app: AppHandle<R>, client_id: String) -> Result<(), String> {
    let client_id = client_id.trim().to_string();
    if !is_client_id(&client_id) {
        return Err("A Spotify Client ID is 32 letters and digits".into());
    }
    {
        let mut s = STATE.lock();
        // A second attempt would only fail on the busy redirect port.
        if s.connecting {
            return Ok(());
        }
        s.connecting = true;
        s.error = None;
    }
    CANCEL_CONNECT.store(false, Ordering::Relaxed);
    emit_state(&app);

    std::thread::spawn(move || {
        let result = crate::supervise::caught(|| sign_in(&app, &client_id));
        let mut s = STATE.lock();
        s.connecting = false;
        match result {
            Ok(()) => {
                REJECTED.store(false, Ordering::Relaxed);
                *LAST_FORCED.lock() = None;
                s.connected = true;
                s.error = None;
                s.needs_reauth = false;
                s.premium_required = false;
            }
            Err(e) if e == oauth::CANCELLED => s.error = None,
            Err(e) => s.error = Some(e),
        }
        drop(s);
        emit_state(&app);
    });
    Ok(())
}

/// Aborts a pending `spotify_connect` within about half a second.
#[tauri::command]
pub async fn spotify_cancel_connect() {
    CANCEL_CONNECT.store(true, Ordering::Relaxed);
}

/// The whole browser sign-in. Blocking. The Client ID is stored only together
/// with working tokens, so a typo cannot replace one that works.
fn sign_in<R: Runtime>(app: &AppHandle<R>, client_id: &str) -> Result<(), String> {
    let verifier = random_verifier();
    let state = oauth::random_state();
    let auth_url = format!(
        "https://accounts.spotify.com/authorize?client_id={}&response_type=code&redirect_uri={}&code_challenge_method=S256&code_challenge={}&scope={}&state={}",
        urlencode(client_id),
        urlencode(REDIRECT_URI),
        urlencode(&pkce_challenge(&verifier)),
        urlencode(SCOPES),
        urlencode(&state),
    );
    let server = oauth::listen(CALLBACK_PORT)?;
    oauth::open_browser(&auth_url)?;
    let code = oauth::wait_for_code(&server, "Spotify", &state, &CANCEL_CONNECT, NO_ANSWER)?;
    drop(server);

    let tok = exchange_code(client_id, &code, &verifier)?;
    let mut c = CREDS.lock();
    c.client_id = Some(client_id.to_string());
    c.access_token = Some(tok.access_token);
    c.refresh_token = tok.refresh_token;
    c.expires_at = Some(now_secs() + tok.expires_in.unwrap_or(3600));
    save_creds(app, &c);
    Ok(())
}

#[tauri::command]
pub async fn spotify_set_volume<R: Runtime>(app: AppHandle<R>, percent: u8) -> Result<(), String> {
    let percent = percent.min(100);

    // Snapshot device id before we PUT, then optimistically update local state
    // so the slider doesn't snap back before the next /me/player poll lands.
    let device_id = {
        let mut s = STATE.lock();
        s.volume_percent = Some(percent);
        s.device_id.clone()
    };
    emit_state(&app);

    // spawn_blocking (0.8.7 audit): this was the one async command issuing
    // blocking ureq calls in its async body — worst case (401 → refresh POST
    // → retry PUT) is three sequential 8s-timeout calls parked on a tokio
    // worker, which a few slider drags on a bad network could multiply into
    // starving the runtime's small worker pool.
    tauri::async_runtime::spawn_blocking(move || {
    let mut url = format!(
        "https://api.spotify.com/v1/me/player/volume?volume_percent={percent}"
    );
    if let Some(id) = device_id.as_deref() {
        url.push_str("&device_id=");
        url.push_str(&urlencode(id));
    }

    let classify = |resp: Result<ureq::Response, ureq::Error>, app: &AppHandle<R>| -> Result<(), String> {
        match resp {
            Ok(_) => Ok(()),
            Err(ureq::Error::Status(403, r)) => {
                // 403 covers two cases:
                //   - PREMIUM_REQUIRED: free account
                //   - insufficient_scope: token predates the new scope
                // Spotify returns a JSON error body distinguishing them.
                let body = r.into_string().unwrap_or_default();
                if body.contains("insufficient_scope") {
                    let mut s = STATE.lock();
                    s.needs_reauth = true;
                    drop(s);
                    emit_state(app);
                    Err("Reconnect Spotify for playback control".into())
                } else if body.contains("PREMIUM_REQUIRED") {
                    let mut s = STATE.lock();
                    s.premium_required = true;
                    drop(s);
                    emit_state(app);
                    Err("Spotify Premium required".into())
                } else {
                    Err(format!("Spotify 403: {body}"))
                }
            }
            Err(ureq::Error::Status(404, _)) => Err("No active Spotify device".into()),
            Err(e) => Err(e.to_string()),
        }
    };

    let resp = with_token(&app, |token| {
        ureq::put(&url)
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Length", "0")
            .timeout(Duration::from_secs(8))
            .call()
    })
    .map_err(command_error)?;
    classify(resp, &app)
    })
    .await
    .map_err(|e| format!("volume task failed: {e}"))?
}

// ── Pick a song (0.9.4): play / queue / search ───────────────────────────────
// GSMTC can only skip; starting a CHOSEN track is Spotify-Web-API-only. The
// scope these need (user-modify-playback-state) has been requested since the
// volume feature, so most connected users need no re-authorize; a token from
// before that gets the existing insufficient_scope → Reconnect banner path.

/// True for exactly the URI shape the pick-a-song feature may play or queue:
/// `spotify:track:<alphanumeric id>`. An allowlist, not a parser — playlist/
/// album/artist contexts (and anything else a crafted queue row or search
/// result could carry) are refused before any request is made.
pub fn is_track_uri(uri: &str) -> bool {
    match uri.strip_prefix("spotify:track:") {
        Some(id) => {
            !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric())
        }
        None => false,
    }
}

/// The playback-control error taxonomy, shared by play/queue (same rules the
/// volume command established): 403 distinguishes insufficient_scope (flips
/// needs_reauth so the Reconnect banner shows) from PREMIUM_REQUIRED (free
/// account — playback control is a Premium API), 404 means no active device.
fn classify_control<R: Runtime>(
    resp: Result<ureq::Response, ureq::Error>,
    app: &AppHandle<R>,
) -> Result<(), String> {
    match resp {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(403, r)) => {
            let body = r.into_string().unwrap_or_default();
            if body.contains("insufficient_scope") {
                let mut s = STATE.lock();
                s.needs_reauth = true;
                drop(s);
                emit_state(app);
                Err("Reconnect Spotify to enable playback control".into())
            } else if body.contains("PREMIUM_REQUIRED") {
                let mut s = STATE.lock();
                s.premium_required = true;
                drop(s);
                emit_state(app);
                Err("Spotify Premium is required to control playback".into())
            } else {
                Err(format!("Spotify 403: {body}"))
            }
        }
        Err(ureq::Error::Status(404, _)) => {
            Err("No active Spotify device — start playback anywhere first".into())
        }
        Err(e) => Err(e.to_string()),
    }
}

/// One control call: fresh token, attempt, single 401-refresh retry, then
/// classify. Blocking — call from spawn_blocking only.
fn control_request<R: Runtime>(
    app: &AppHandle<R>,
    make: impl Fn(&str) -> Result<ureq::Response, ureq::Error>,
) -> Result<(), String> {
    let resp = with_token(app, make).map_err(command_error)?;
    classify_control(resp, app)
}

/// Skip forward to a track that is ALREADY in the queue, preserving what
/// follows it (0.9.12). A bare `play {uris:[one]}` REPLACES the playback
/// context — tapping a queued row used to collapse the whole queue to that
/// one song. Two strategies, in order:
///  1. The player is inside a playlist/album context → jump within the SAME
///     context via `offset: {uri}` — everything after still follows.
///  2. Otherwise (manual queue, radio, mixes) → POST /me/player/next
///     (index+1) times; Spotify pops the queue forward, keeping the rest.
///     Capped defensively: the Up Next tile only shows 20 rows.
#[derive(Deserialize)]
struct PlayerContextResp {
    context: Option<PlayerContext>,
}
#[derive(Deserialize)]
struct PlayerContext {
    uri: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[tauri::command]
pub async fn spotify_skip_to_queued<R: Runtime>(
    app: AppHandle<R>,
    uri: String,
    index: u32,
) -> Result<(), String> {
    if !is_track_uri(&uri) {
        return Err("only spotify:track: URIs can be skipped to".into());
    }
    if index > 25 {
        return Err("queue position out of range".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // What context is the player in right now?
        let ctx: Option<PlayerContext> = ensure_fresh_token(&app).ok().and_then(|token| {
            ureq::get("https://api.spotify.com/v1/me/player")
                .set("Authorization", &format!("Bearer {token}"))
                .timeout(Duration::from_secs(8))
                .call()
                .ok()
                .filter(|r| r.status() != 204)
                .and_then(|r| r.into_json::<PlayerContextResp>().ok())
                .and_then(|p| p.context)
        });

        let in_jumpable_context = ctx
            .as_ref()
            .map(|c| matches!(c.kind.as_deref(), Some("playlist") | Some("album")))
            .unwrap_or(false);

        if in_jumpable_context {
            let context_uri = ctx.and_then(|c| c.uri);
            if let Some(context_uri) = context_uri {
                let body = serde_json::json!({
                    "context_uri": context_uri,
                    "offset": { "uri": uri },
                })
                .to_string();
                let jumped = control_request(&app, |token| {
                    ureq::put("https://api.spotify.com/v1/me/player/play")
                        .set("Authorization", &format!("Bearer {token}"))
                        .set("Content-Type", "application/json")
                        .timeout(Duration::from_secs(8))
                        .send_string(&body)
                });
                // A track only reachable through the manual queue is not in
                // the context — Spotify 404s the offset. Fall through to
                // next-stepping rather than failing the tap.
                if jumped.is_ok() {
                    return Ok(());
                }
            }
        }

        // Next-step to the target. index is the row's position in the queue
        // array, so index+1 skips land on it. Each next() pops the real
        // queue forward — nothing after the target is lost.
        for _ in 0..=index {
            control_request(&app, |token| {
                ureq::post("https://api.spotify.com/v1/me/player/next")
                    .set("Authorization", &format!("Bearer {token}"))
                    .timeout(Duration::from_secs(8))
                    .send_string("")
            })?;
            // Spotify applies next() asynchronously; a small gap keeps the
            // steps from racing each other on slower devices.
            std::thread::sleep(Duration::from_millis(120));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("skip task failed: {e}"))?
}

/// Start playing one specific track on the user's active device.
#[tauri::command]
pub async fn spotify_play<R: Runtime>(app: AppHandle<R>, uri: String) -> Result<(), String> {
    if !is_track_uri(&uri) {
        return Err("only spotify:track: URIs can be played".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let body = serde_json::json!({ "uris": [uri] }).to_string();
        control_request(&app, |token| {
            ureq::put("https://api.spotify.com/v1/me/player/play")
                .set("Authorization", &format!("Bearer {token}"))
                .set("Content-Type", "application/json")
                .timeout(Duration::from_secs(8))
                .send_string(&body)
        })
    })
    .await
    .map_err(|e| format!("play task failed: {e}"))?
}

/// Append one specific track to the user's queue.
#[tauri::command]
pub async fn spotify_queue_add<R: Runtime>(app: AppHandle<R>, uri: String) -> Result<(), String> {
    if !is_track_uri(&uri) {
        return Err("only spotify:track: URIs can be queued".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let url = format!(
            "https://api.spotify.com/v1/me/player/queue?uri={}",
            urlencode(&uri)
        );
        control_request(&app, |token| {
            ureq::post(&url)
                .set("Authorization", &format!("Bearer {token}"))
                .set("Content-Length", "0")
                .timeout(Duration::from_secs(8))
                .call()
        })
    })
    .await
    .map_err(|e| format!("queue task failed: {e}"))?
}

#[derive(Deserialize)]
struct SearchResp {
    tracks: Option<SearchTracks>,
}
#[derive(Deserialize)]
struct SearchTracks {
    items: Option<Vec<SpotifyItem>>,
}

/// Track search for pick-a-song. Read-only (no playback scope needed), so it
/// works on Free accounts too — only PLAYING the result is Premium-gated.
#[tauri::command]
pub async fn spotify_search<R: Runtime>(
    app: AppHandle<R>,
    query: String,
) -> Result<Vec<SpotifyTrack>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let url = format!(
            "https://api.spotify.com/v1/search?type=track&limit=10&q={}",
            urlencode(&q)
        );
        let resp = with_token(&app, |token| {
            ureq::get(&url)
                .set("Authorization", &format!("Bearer {token}"))
                .timeout(Duration::from_secs(8))
                .call()
        })
        .map_err(command_error)?;
        let r = resp.map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("Spotify search failed: HTTP {code}"),
            e => format!("Spotify search failed: {e}"),
        })?;
        let sr: SearchResp = r.into_json().map_err(|e| format!("search parse: {e}"))?;
        Ok(sr
            .tracks
            .and_then(|t| t.items)
            .unwrap_or_default()
            .into_iter()
            .take(10)
            .map(map_item)
            .collect())
    })
    .await
    .map_err(|e| format!("search task failed: {e}"))?
}

fn exchange_code(client_id: &str, code: &str, verifier: &str) -> Result<TokenResp, String> {
    let body = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={}",
        urlencode(code), urlencode(REDIRECT_URI), urlencode(client_id), urlencode(verifier),
    );
    ureq::post("https://accounts.spotify.com/api/token")
        .set("Content-Type", "application/x-www-form-urlencoded")
        .timeout(Duration::from_secs(8))
        .send_string(&body)
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => format!(
                "Spotify would not finish the sign-in (HTTP {code}). Check the Client ID and try again."
            ),
            _ => "Lost the connection to Spotify during sign-in. Try again.".to_string(),
        })?
        .into_json()
        .map_err(|_| "Spotify sent an unreadable answer. Try again.".to_string())
}

// ── Musically-synced visuals: the beat/bar/section grid (0.9.10) ─────────────
//
// GET /v1/audio-analysis/{id} gives per-track beats, bars and sections —
// timing data no amplitude-reactive visual can derive. HONEST CAVEAT baked
// into the design: Spotify deprecated this endpoint for API apps created
// after Nov 2024; such apps get 403. A 403/404 is therefore a NORMAL outcome
// here, cached per track like a success, and the command returns None — the
// visual falls back to live onset envelopes rather than erroring.

#[derive(Serialize, Clone)]
pub struct SyncEvent {
    pub start: f64,
    pub duration: f64,
    pub confidence: f64,
}

#[derive(Serialize, Clone)]
pub struct SyncSection {
    pub start: f64,
    pub duration: f64,
    pub loudness: f64,
    pub tempo: f64,
}

#[derive(Serialize, Clone)]
pub struct SyncGrid {
    pub track_id: String,
    /// Player progress at fetch time + when it was read, so a consumer can
    /// correct a stale local position if it ever needs to.
    pub progress_ms: u64,
    pub fetched_at_ms: u64,
    pub playing: bool,
    pub beats: Vec<SyncEvent>,
    pub bars: Vec<SyncEvent>,
    pub sections: Vec<SyncSection>,
}

#[derive(Clone)]
struct AnalysisSlim {
    beats: Vec<SyncEvent>,
    bars: Vec<SyncEvent>,
    sections: Vec<SyncSection>,
}

/// Per-track analysis memo. `None` records "asked, unavailable" (403/404 —
/// deprecated endpoint or no analysis for this track) so one bad track or a
/// post-2024 API app can never cause a refetch loop at the poll cadence.
/// Bounded: cleared wholesale past 32 entries — a session rarely plays that
/// many distinct tracks, and a refetch after clearing is one request.
static ANALYSIS_CACHE: once_cell::sync::Lazy<Mutex<std::collections::HashMap<String, Option<AnalysisSlim>>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(std::collections::HashMap::new()));

#[derive(Deserialize)]
struct NowResp {
    progress_ms: Option<u64>,
    is_playing: Option<bool>,
    item: Option<SpotifyItem>,
}

#[derive(Deserialize)]
struct AnEvent {
    start: Option<f64>,
    duration: Option<f64>,
    confidence: Option<f64>,
}

#[derive(Deserialize)]
struct AnSection {
    start: Option<f64>,
    duration: Option<f64>,
    loudness: Option<f64>,
    tempo: Option<f64>,
}

#[derive(Deserialize)]
struct AnalysisResp {
    beats: Option<Vec<AnEvent>>,
    bars: Option<Vec<AnEvent>>,
    sections: Option<Vec<AnSection>>,
}

fn slim_events(v: Option<Vec<AnEvent>>, cap: usize) -> Vec<SyncEvent> {
    v.unwrap_or_default()
        .into_iter()
        .take(cap)
        .map(|e| SyncEvent {
            start: e.start.unwrap_or(0.0),
            duration: e.duration.unwrap_or(0.0),
            confidence: e.confidence.unwrap_or(0.0),
        })
        .collect()
}

/// Blocking — call from spawn_blocking only.
fn fetch_analysis_slim(token: &str, track_id: &str) -> Result<Option<AnalysisSlim>, ApiErr> {
    let url = format!("https://api.spotify.com/v1/audio-analysis/{track_id}");
    let resp = ureq::get(&url)
        .set("Authorization", &format!("Bearer {token}"))
        .timeout(Duration::from_secs(10))
        .call();
    match resp {
        Ok(r) => {
            let a: AnalysisResp = r.into_json().map_err(|e| ApiErr::Other(e.to_string()))?;
            Ok(Some(AnalysisSlim {
                // ~10 min at 180bpm fits well under these caps; they exist so
                // a pathological payload can't balloon the IPC message.
                beats: slim_events(a.beats, 4000),
                bars: slim_events(a.bars, 1200),
                sections: a
                    .sections
                    .unwrap_or_default()
                    .into_iter()
                    .take(120)
                    .map(|s| SyncSection {
                        start: s.start.unwrap_or(0.0),
                        duration: s.duration.unwrap_or(0.0),
                        loudness: s.loudness.unwrap_or(-60.0),
                        tempo: s.tempo.unwrap_or(0.0),
                    })
                    .collect(),
            }))
        }
        // 403 = endpoint deprecated for this API app; 404 = no analysis for
        // this track. Both are the documented "no grid" outcome, not errors.
        Err(ureq::Error::Status(403, _)) | Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(ureq::Error::Status(401, _)) => Err(ApiErr::Unauthorized),
        Err(e) => Err(ApiErr::Other(e.to_string())),
    }
}

/// Blocking — call from spawn_blocking only. Resolves what's playing NOW.
fn fetch_now_playing<R: Runtime>(app: &AppHandle<R>) -> Result<Option<(String, u64, bool)>, ApiErr> {
    let resp = with_token(app, |token| {
        ureq::get("https://api.spotify.com/v1/me/player")
            .set("Authorization", &format!("Bearer {token}"))
            .timeout(Duration::from_secs(8))
            .call()
    })?;
    let r = match resp {
        Ok(r) => r,
        Err(ureq::Error::Status(404, _)) => return Ok(None),
        Err(e) => return Err(ApiErr::Other(e.to_string())),
    };
    if r.status() == 204 {
        return Ok(None); // nothing playing
    }
    let now: NowResp = r.into_json().map_err(|e| ApiErr::Other(e.to_string()))?;
    let Some(item) = now.item else { return Ok(None) };
    let Some(id) = item.id.filter(|s| !s.is_empty()) else { return Ok(None) };
    Ok(Some((id, now.progress_ms.unwrap_or(0), now.is_playing.unwrap_or(false))))
}

/// The current track's beat/bar/section grid, or null when Spotify isn't
/// connected, nothing is playing, or analysis is unavailable (deprecated
/// endpoint / unknown track). Poll-friendly: the analysis body is cached per
/// track, so steady-state cost is one /me/player call per invocation.
#[tauri::command]
pub async fn spotify_sync_grid<R: Runtime>(app: AppHandle<R>) -> Option<SyncGrid> {
    tauri::async_runtime::spawn_blocking(move || {
        if !CREDS.lock().access_token.is_some() {
            return None;
        }
        let (track_id, progress_ms, playing) = fetch_now_playing(&app).ok().flatten()?;
        let cached = ANALYSIS_CACHE.lock().get(&track_id).cloned();
        let slim = match cached {
            Some(hit) => hit,
            None => {
                let token = ensure_fresh_token(&app).ok()?;
                let fetched = fetch_analysis_slim(&token, &track_id).ok()?;
                let mut cache = ANALYSIS_CACHE.lock();
                if cache.len() >= 32 {
                    cache.clear();
                }
                cache.insert(track_id.clone(), fetched.clone());
                fetched
            }
        };
        let slim = slim?;
        let fetched_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        Some(SyncGrid {
            track_id,
            progress_ms,
            fetched_at_ms,
            playing,
            beats: slim.beats,
            bars: slim.bars,
            sections: slim.sections,
        })
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod sync_grid_tests {
    use super::*;

    #[test]
    fn slim_events_caps_and_defaults() {
        let raw: Vec<AnEvent> = (0..5000)
            .map(|i| AnEvent { start: Some(i as f64), duration: Some(0.5), confidence: None })
            .collect();
        let slim = slim_events(Some(raw), 4000);
        assert_eq!(slim.len(), 4000);
        assert_eq!(slim[10].start, 10.0);
        assert_eq!(slim[0].confidence, 0.0);
        assert!(slim_events(None, 10).is_empty());
    }

    #[test]
    fn analysis_resp_parses_spotify_shape() {
        let json = r#"{
            "beats": [{"start": 0.5, "duration": 0.4, "confidence": 0.9}],
            "bars": [{"start": 0.5, "duration": 1.6, "confidence": 0.8}],
            "sections": [{"start": 0.0, "duration": 30.2, "loudness": -8.1, "tempo": 128.0, "key": 5}]
        }"#;
        let a: AnalysisResp = serde_json::from_str(json).unwrap();
        assert_eq!(a.beats.as_ref().unwrap().len(), 1);
        assert_eq!(a.sections.as_ref().unwrap()[0].tempo, Some(128.0));
    }
}

#[cfg(test)]
mod sign_in_tests {
    use super::{is_client_id, refresh_needed};

    #[test]
    fn a_rejected_token_is_refreshed_whatever_its_expiry_says() {
        assert!(refresh_needed(Some("a"), 5000, 1000, Some("a")));
    }

    #[test]
    fn a_token_someone_else_already_replaced_is_not_refreshed_again() {
        assert!(!refresh_needed(Some("b"), 5000, 1000, Some("a")));
        assert!(refresh_needed(Some("b"), 1030, 1000, Some("a")), "unless it is due anyway");
    }

    #[test]
    fn without_a_rejection_only_the_expiry_counts() {
        assert!(!refresh_needed(Some("a"), 5000, 1000, None));
        assert!(refresh_needed(Some("a"), 1030, 1000, None));
        assert!(refresh_needed(None, 5000, 1000, None));
    }

    #[test]
    fn client_ids_are_32_hex_digits() {
        assert!(is_client_id("0123456789abcdef0123456789ABCDEF"));
        assert!(!is_client_id("0123456789abcdef"));
        assert!(!is_client_id("https://open.spotify.com/app/123"));
        assert!(!is_client_id(""));
    }
}

#[cfg(test)]
mod pick_a_song_tests {
    use super::is_track_uri;

    #[test]
    fn accepts_exactly_track_uris() {
        assert!(is_track_uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC"));
        assert!(is_track_uri("spotify:track:abc123"));
    }

    #[test]
    fn rejects_everything_else() {
        // Other context kinds — playing a playlist/album is not this feature.
        assert!(!is_track_uri("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"));
        assert!(!is_track_uri("spotify:album:1ATL5GLyefJaxhQzSPVrLX"));
        assert!(!is_track_uri("spotify:artist:0OdUWJ0sBjDrqHygGUXeCF"));
        // Shape violations and injection-ish inputs.
        assert!(!is_track_uri("spotify:track:"));
        assert!(!is_track_uri("spotify:track:has space"));
        assert!(!is_track_uri("spotify:track:semi;colon"));
        assert!(!is_track_uri("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"));
        assert!(!is_track_uri(""));
        let long = format!("spotify:track:{}", "a".repeat(65));
        assert!(!is_track_uri(&long));
    }
}
