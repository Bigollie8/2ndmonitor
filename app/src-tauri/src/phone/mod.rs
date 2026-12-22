//! Phone companion: an opt-in server that lets a paired phone run the hub UI
//! with its own layout. See docs/superpowers/specs/2026-11-30-phone-companion-design.md.
//!
//! - `server.rs` — HTTP (UI assets, /api/info, /api/pair) and the encrypted
//!   WebSocket bridge.
//! - `outbox.rs` — what waits to be sent to a phone: a queue for replies, only
//!   the newest frame for live streams.
//! - `gate.rs` — which networks may connect, connection limits, idle timeout.
//! - `route.rs` — where each phone `invoke` goes (relay / native / denied).
//! - `demand.rs` — per-phone "keep running" flags merged with the desktop's.
//! - `devices.rs` — paired phones, their keys and their own settings.
//! - `crypto.rs` — NaCl secretbox framing shared with the phone (tweetnacl).

pub mod crypto;
pub mod demand;
pub mod devices;
mod gate;
mod outbox;
pub mod route;
mod server;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, EventId, Listener};
use tokio::sync::{mpsc, oneshot, watch};

use outbox::{Frame, Latest};
pub(crate) use outbox::Out;

pub const DEFAULT_PORT: u16 = 47290;
const PAIRING_TTL: Duration = Duration::from_secs(300);
/// How often to look for a changed address while a phone is connected.
const HOSTS_EVERY: Duration = Duration::from_secs(20);
const RELAY_TIMEOUT: Duration = Duration::from_secs(60);
/// Desktop webview event carrying relayed invokes (see app/src/phone/relay.ts).
pub const RELAY_EVENT: &str = "phone://invoke";
/// Tells the desktop Settings → Phone panel to refresh.
pub const STATUS_EVENT: &str = "phone:status-changed";

/// A phone finished pairing: `{id, again}`, `again` when it was paired before.
const PAIRED_EVENT: &str = "phone:paired";

// ---------------------------------------------------------------- config

/// Networks phones may connect over. A shared or public Wi-Fi looks the same
/// as home Wi-Fi from here, so `Tailscale` is the choice for a PC that travels.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum Networks {
    #[default]
    All,
    Lan,
    Tailscale,
}

impl Networks {
    /// `kind` as returned by `classify`.
    pub fn include(self, kind: &str) -> bool {
        match self {
            Networks::All => true,
            Networks::Lan => kind == "lan",
            Networks::Tailscale => kind == "tailscale",
        }
    }
}

/// The current choice, read for every connection (gate.rs).
static NETWORKS: AtomicU8 = AtomicU8::new(Networks::All as u8);

fn networks() -> Networks {
    match NETWORKS.load(Ordering::Relaxed) {
        n if n == Networks::Lan as u8 => Networks::Lan,
        n if n == Networks::Tailscale as u8 => Networks::Tailscale,
        _ => Networks::All,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    #[serde(default)]
    pub networks: Networks,
    /// Random, made once. Lets a phone recognise this PC when it pairs again
    /// without trusting the computer name, which anyone can use. Only ever
    /// shown in the pairing QR and sent inside the sealed pairing reply.
    #[serde(default)]
    pub hub_id: String,
}

impl Default for Config {
    fn default() -> Self {
        Self { enabled: false, port: DEFAULT_PORT, networks: Networks::All, hub_id: String::new() }
    }
}

fn config_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(devices::phone_dir(app)?.join("config.json"))
}

fn load_config(app: &AppHandle) -> Config {
    config_path(app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_config(app: &AppHandle, c: &Config) -> Result<(), String> {
    devices::write_atomic(&config_path(app)?, &serde_json::to_vec_pretty(c).unwrap())
}

/// This PC's id for pairing, created on first use.
pub(crate) fn hub_id() -> Option<String> {
    let mut cfg = load_config(app());
    if cfg.hub_id.is_empty() {
        cfg.hub_id = hex::encode(rand::random::<[u8; 16]>());
        // An id that could not be kept would look like a different PC next time.
        save_config(app(), &cfg).ok()?;
    }
    Some(cfg.hub_id)
}

// ---------------------------------------------------------------- shared state

pub(crate) struct Conn {
    pub device: String,
    pub tx: mpsc::Sender<Out>,
    pub latest: Arc<Latest>,
    /// This page reads audio as binary frames (it said so in `auth`).
    pub binary_audio: bool,
    pub subs: HashSet<String>,
    /// Set to true to end the session now, whatever the phone does next. Not a
    /// message on `tx`: that queue can be full exactly when this matters.
    cancel: watch::Sender<bool>,
}

struct Pairing {
    id: String,
    key: crypto::Key,
    expires: Instant,
}

struct ServerHandle {
    shutdown: oneshot::Sender<()>,
    port: u16,
}

#[derive(Default)]
struct State {
    conns: HashMap<u64, Conn>,
    pending: HashMap<u64, oneshot::Sender<Result<Value, Value>>>,
    pairing: Option<Pairing>,
    server: Option<ServerHandle>,
    last_error: Option<String>,
}

static STATE: once_cell::sync::Lazy<Mutex<State>> =
    once_cell::sync::Lazy::new(|| Mutex::new(State::default()));
/// event name → (listener id, number of subscriptions). Deliberately a
/// separate lock from STATE: Tauri may hold its own handler lock while calling
/// `forward_event` (which takes STATE), so `listen_any`/`unlisten` must never
/// run while STATE is held, or the two could deadlock.
static LISTENERS: once_cell::sync::Lazy<Mutex<HashMap<String, (EventId, usize)>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(HashMap::new()));
static APP: once_cell::sync::OnceCell<AppHandle> = once_cell::sync::OnceCell::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static CONNECTED: AtomicUsize = AtomicUsize::new(0);

pub(crate) fn app() -> &'static AppHandle {
    APP.get().expect("phone::init ran in setup")
}

fn next_id() -> u64 {
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
}

/// True while any phone has an authenticated session. Background work that
/// idles when the desktop window is hidden keeps running for it.
pub fn any_connected() -> bool {
    CONNECTED.load(Ordering::Relaxed) > 0
}

fn notify_status() {
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", STATUS_EVENT, ());
    }
}

// ---------------------------------------------------------------- lifecycle

pub fn init(app: AppHandle) {
    let _ = APP.set(app.clone());
    let cfg = load_config(&app);
    NETWORKS.store(cfg.networks as u8, Ordering::Relaxed);
    if cfg.enabled {
        start(cfg.port);
    }
}

fn start(port: u16) {
    stop();
    let (tx, rx) = oneshot::channel();
    match server::bind(port) {
        Ok(listener) => {
            tauri::async_runtime::spawn(server::serve(listener, rx));
            let mut st = STATE.lock();
            st.server = Some(ServerHandle { shutdown: tx, port });
            st.last_error = None;
        }
        Err(e) => {
            STATE.lock().last_error = Some(format!("Could not open port {port}: {e}"));
        }
    }
}

fn stop() {
    let server = {
        let mut st = STATE.lock();
        st.pairing = None;
        disconnect(&st, |_| true);
        st.server.take()
    };
    if let Some(s) = server {
        let _ = s.shutdown.send(());
    }
}

// ---------------------------------------------------------------- connections

/// End every matching session. The connection task sees this at once and stops
/// reading; it does not wait for the phone to answer the WebSocket close.
fn disconnect(st: &State, which: impl Fn(&Conn) -> bool) {
    for c in st.conns.values().filter(|c| which(c)) {
        c.cancel.send_replace(true);
    }
}

/// Add an authenticated session. None if phone access was turned off or the
/// phone was removed while it was still connecting.
pub(crate) fn register(
    device: &str,
    tx: mpsc::Sender<Out>,
    latest: Arc<Latest>,
    binary_audio: bool,
) -> Option<(u64, watch::Receiver<bool>)> {
    let id = next_id();
    let (cancel, cancelled) = watch::channel(false);
    {
        let mut st = STATE.lock();
        st.server.as_ref()?;
        st.conns.insert(
            id,
            Conn { device: device.to_string(), tx, latest, binary_audio, subs: HashSet::new(), cancel },
        );
    }
    CONNECTED.fetch_add(1, Ordering::Relaxed);
    // Checked after the insert: phone_revoke updates the list first and then
    // looks for sessions, so one of the two always sees the other.
    if !devices::is_paired(app(), device) {
        unregister(id);
        return None;
    }
    demand::DEMANDS.lock().add_device(device);
    demand::apply();
    devices::forget_old_key(app(), device);
    notify_status();
    Some((id, cancelled))
}

fn is_live(conn_id: u64) -> bool {
    STATE.lock().conns.get(&conn_id).is_some_and(|c| !*c.cancel.borrow())
}

/// Ends a session however its task ends, a panic included. One left behind
/// would keep every background worker running at full speed for a phone that
/// is no longer there.
pub(crate) struct Registered(pub u64);
impl Drop for Registered {
    fn drop(&mut self) {
        unregister(self.0);
    }
}

pub(crate) fn unregister(conn_id: u64) {
    let (device, subs, binary_audio) = {
        let mut st = STATE.lock();
        let Some(conn) = st.conns.remove(&conn_id) else { return };
        let still = st.conns.values().any(|c| c.device == conn.device);
        ((!still).then_some(conn.device), conn.subs, conn.binary_audio)
    };
    for ev in subs {
        if !direct(binary_audio, &ev) {
            release_listener(&ev);
        }
    }
    CONNECTED.fetch_sub(1, Ordering::Relaxed);
    if let Some(device) = device {
        demand::DEMANDS.lock().remove_device(&device);
        demand::apply();
        devices::touch(app(), &device);
    }
    notify_status();
}

/// Audio for a page that reads binary frames comes from `push_audio`, so its
/// JSON events are not listened to at all.
fn direct(binary_audio: bool, event: &str) -> bool {
    binary_audio && outbox::audio_kind(event).is_some()
}

pub(crate) fn subscribe(conn_id: u64, event: &str) {
    if !route::may_listen(event) {
        return;
    }
    {
        let mut st = STATE.lock();
        let Some(conn) = st.conns.get_mut(&conn_id) else { return };
        if !conn.subs.insert(event.to_string()) || direct(conn.binary_audio, event) {
            return;
        }
    }
    let mut listeners = LISTENERS.lock();
    if let Some(entry) = listeners.get_mut(event) {
        entry.1 += 1;
        return;
    }
    let name = event.to_string();
    let id = app().listen_any(event, move |e| forward_event(&name, e.payload()));
    listeners.insert(event.to_string(), (id, 1));
}

pub(crate) fn unsubscribe(conn_id: u64, event: &str) {
    let removed = STATE
        .lock()
        .conns
        .get_mut(&conn_id)
        .map(|c| c.subs.remove(event) && !direct(c.binary_audio, event))
        .unwrap_or(false);
    if removed {
        release_listener(event);
    }
}

fn release_listener(event: &str) {
    let mut listeners = LISTENERS.lock();
    if let Some(entry) = listeners.get_mut(event) {
        entry.1 -= 1;
        if entry.1 == 0 {
            let (id, _) = listeners.remove(event).unwrap();
            app().unlisten(id);
        }
    }
}

/// Tell phones that are connected where else this PC can be reached, whenever
/// that changes (a new Wi-Fi, Tailscale installed later).
async fn announce_hosts() {
    let mut known = phone_hosts();
    loop {
        tokio::time::sleep(HOSTS_EVERY).await;
        if !any_connected() {
            continue; // `ready` tells the next one
        }
        let now = phone_hosts();
        if now == known {
            continue;
        }
        for c in STATE.lock().conns.values() {
            let _ = c.tx.try_send(Out::Msg(json!({ "t": "hosts", "hosts": now })));
        }
        known = now;
    }
}

fn forward_event(event: &str, payload: &str) {
    let payload: Value = serde_json::from_str(payload).unwrap_or(Value::Null);
    let st = STATE.lock();
    for c in st.conns.values().filter(|c| c.subs.contains(event) && !direct(c.binary_audio, event)) {
        let msg = json!({ "t": "event", "event": event, "payload": payload });
        if outbox::is_stream(event) {
            c.latest.put(event, Frame::Json(msg));
        } else {
            let _ = c.tx.try_send(Out::Msg(msg));
        }
    }
}

/// Audio straight from the capture loop, for phones that read binary frames.
/// `body` is only built when such a phone wants this event (see
/// `outbox::audio_kind` for the layout).
pub fn push_audio(event: &str, body: impl FnOnce() -> Vec<u8>) {
    let Some(kind) = outbox::audio_kind(event).filter(|_| any_connected()) else { return };
    let latest: Vec<Arc<Latest>> = STATE
        .lock()
        .conns
        .values()
        .filter(|c| c.binary_audio && c.subs.contains(event))
        .map(|c| c.latest.clone())
        .collect();
    if latest.is_empty() {
        return;
    }
    let body: Arc<[u8]> = body().into();
    for l in latest {
        l.put(event, Frame::Audio { kind, body: body.clone() });
    }
}

// ---------------------------------------------------------------- invoke

pub(crate) async fn handle_invoke(
    conn_id: u64,
    device: &str,
    layout_rev: u64,
    cmd: &str,
    args: Value,
) -> Result<Value, Value> {
    use route::Route;
    if !is_live(conn_id) {
        return Err(Value::from("This phone was disconnected"));
    }
    // Read fresh, so turning a permission off applies to the next command.
    let grants = if route::needs_grants(cmd) {
        devices::grants(app(), device)
    } else {
        devices::Grants::default()
    };
    match route::route(cmd, grants) {
        Route::Relay => relay(cmd, args).await,
        Route::TweaksLoad => devices::load_tweaks(app(), device).map_err(Value::from),
        Route::TweaksSave => {
            let value = args.get("value").cloned().unwrap_or(Value::Null);
            devices::save_tweaks(app(), device, &value, layout_rev)
                .map(|_| Value::Null)
                .map_err(Value::from)
        }
        Route::Demand(flag) => {
            let v = demand::value_from_args(flag, &args)
                .ok_or_else(|| Value::from(format!("bad arguments for {cmd}")))?;
            demand::DEMANDS.lock().set(device, flag, v);
            demand::apply();
            if flag == demand::Flag::Lyrics && v > 0 {
                crate::lyrics::resend();
            }
            Ok(Value::Null)
        }
        Route::SandboxToken => Ok(Value::from(crate::sandbox::phone_token())),
        Route::Deny(msg) => Err(Value::from(msg)),
    }
}

async fn relay(cmd: &str, args: Value) -> Result<Value, Value> {
    let rid = next_id();
    let (tx, rx) = oneshot::channel();
    STATE.lock().pending.insert(rid, tx);
    if let Err(e) = app().emit_to("main", RELAY_EVENT, json!({ "rid": rid, "cmd": cmd, "args": args })) {
        STATE.lock().pending.remove(&rid);
        return Err(Value::from(format!("PC app is not ready: {e}")));
    }
    match tokio::time::timeout(RELAY_TIMEOUT, rx).await {
        Ok(Ok(res)) => res,
        _ => {
            STATE.lock().pending.remove(&rid);
            Err(Value::from(format!("{cmd} timed out on the PC")))
        }
    }
}

/// The desktop webview's answer to a relayed invoke (app/src/phone/relay.ts).
#[tauri::command]
pub fn phone_relay_reply(rid: u64, ok: bool, value: Option<Value>, error: Option<Value>) {
    if let Some(tx) = STATE.lock().pending.remove(&rid) {
        let _ = tx.send(if ok {
            Ok(value.unwrap_or(Value::Null))
        } else {
            Err(error.unwrap_or(Value::Null))
        });
    }
}

// ---------------------------------------------------------------- pairing

/// Called by `/api/pair` once the phone proved it holds the QR's key.
/// Returns the pairing key (to seal the reply) and the new device + key.
pub(crate) fn complete_pairing(
    pairing_id: &str,
    sealed: &str,
) -> Result<(crypto::Key, devices::Device, crypto::Key), &'static str> {
    let pkey = {
        let mut st = STATE.lock();
        let p = st.pairing.as_ref().ok_or("No pairing in progress")?;
        if p.id != pairing_id {
            return Err("This QR code is no longer valid");
        }
        if Instant::now() > p.expires {
            st.pairing = None;
            return Err("This QR code has expired");
        }
        p.key
    };
    let plain = crypto::open(&pkey, sealed).ok_or("Pairing proof did not verify")?;
    let msg: Value = serde_json::from_slice(&plain).map_err(|_| "Bad pairing message")?;
    let name = msg.get("name").and_then(Value::as_str).unwrap_or("Phone");
    let known = earlier_device(&msg, pairing_id, |id| devices::re_pair_keys(app(), id));
    // One-time: consume before creating so a replay can't mint a second device.
    {
        let mut st = STATE.lock();
        if st.pairing.as_ref().map(|p| p.id.as_str()) != Some(pairing_id) {
            return Err("This QR code was already used");
        }
        st.pairing = None;
    }
    let again = known.is_some();
    let (device, key) = match known {
        Some((id, proven)) => {
            let paired = devices::rotate_key(app(), &id, &proven);
            disconnect(&STATE.lock(), |c| c.device == id); // it used the old key
            paired
        }
        None => devices::create(app(), name),
    }
    .map_err(|_| "Could not save the phone")?;
    notify_status();
    let _ = app().emit_to("main", PAIRED_EVENT, json!({ "id": device.id, "again": again }));
    Ok((pkey, device, key))
}

/// A phone that was paired before says which device it was, each claim sealed
/// with that device's key: `"prev": [{"id", "proof"}]`. Returns the first that
/// holds, with the key that proved it. The proof names this pairing, so one
/// seen in another pairing is worth nothing.
fn earlier_device(
    msg: &Value,
    pairing_id: &str,
    keys: impl Fn(&str) -> Vec<crypto::Key>,
) -> Option<(String, crypto::Key)> {
    msg.get("prev")?.as_array()?.iter().take(4).find_map(|p| {
        let (id, sealed) = (p.get("id")?.as_str()?, p.get("proof")?.as_str()?);
        keys(id).into_iter().find_map(|key| {
            let claim: Value = serde_json::from_slice(&crypto::open(&key, sealed)?).ok()?;
            (claim["t"] == "re-pair" && claim["pairing"] == pairing_id).then(|| (id.to_string(), key))
        })
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    link: String,
    svg: String,
    expires_at: u64,
}

#[tauri::command]
pub fn phone_begin_pairing() -> Result<PairingInfo, String> {
    let port = STATE
        .lock()
        .server
        .as_ref()
        .map(|s| s.port)
        .ok_or("Turn on phone access first")?;
    let id = crypto::random_b64(9).replace(['+', '/', '='], "");
    let key = crypto::random_key();
    let hosts = phone_hosts();
    if hosts.is_empty() {
        return Err("This PC is not connected to a network that phones may use".into());
    }
    let payload = json!({
        "v": 1,
        "n": hub_name(),
        "p": port,
        "h": hosts,
        "i": id,
        "k": crypto::key_to_b64(&key),
        "u": hub_id(),
    });
    let link = format!(
        "secondmonitor://pair?d={}",
        B64URL.encode(serde_json::to_vec(&payload).unwrap())
    );
    let svg = qrcode::QrCode::new(link.as_bytes())
        .map_err(|e| e.to_string())?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .build();
    STATE.lock().pairing = Some(Pairing { id, key, expires: Instant::now() + PAIRING_TTL });
    let expires_at = devices::now_ms() + PAIRING_TTL.as_millis() as u64;
    Ok(PairingInfo { link, svg, expires_at })
}

#[tauri::command]
pub fn phone_cancel_pairing() {
    STATE.lock().pairing = None;
}

// ---------------------------------------------------------------- status & settings

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    pub addr: String,
    /// "lan" | "tailscale"
    pub kind: &'static str,
}

/// Addresses a phone could reach this PC at, best first: home-LAN ranges,
/// then Tailscale (100.64.0.0/10). Loopback, link-local and public addresses
/// are left out.
pub fn classify(ip: Ipv4Addr) -> Option<(u8, &'static str)> {
    let o = ip.octets();
    if ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() {
        None
    } else if o[0] == 192 && o[1] == 168 {
        Some((0, "lan"))
    } else if o[0] == 10 {
        Some((1, "lan"))
    } else if o[0] == 172 && (16..=31).contains(&o[1]) {
        Some((2, "lan"))
    } else if o[0] == 100 && (64..=127).contains(&o[1]) {
        Some((3, "tailscale"))
    } else {
        None
    }
}

pub fn local_hosts() -> Vec<Host> {
    let mut found: Vec<(u8, Host)> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            std::net::IpAddr::V4(v4) => classify(v4).map(|(rank, kind)| {
                (rank, Host { addr: v4.to_string(), kind })
            }),
            _ => None,
        })
        .collect();
    found.sort_by_key(|(r, h)| (*r, h.addr.clone()));
    found.dedup_by(|a, b| a.1.addr == b.1.addr);
    found.into_iter().map(|(_, h)| h).collect()
}

/// Where phones may reach this PC, best first.
pub(crate) fn phone_hosts() -> Vec<String> {
    local_hosts().into_iter().filter(|h| networks().include(h.kind)).map(|h| h.addr).collect()
}

pub fn hub_name() -> String {
    // COMPUTERNAME on Windows; macOS GUI apps get no HOSTNAME, so ask the OS.
    std::env::var("COMPUTERNAME")
        .ok()
        .or_else(sysinfo::System::host_name)
        .map(|n| n.trim_end_matches(".local").to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "My PC".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    #[serde(flatten)]
    device: devices::Device,
    connected: bool,
    /// Has saved profiles and tiles that another phone could start from.
    has_layout: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    port: u16,
    networks: Networks,
    running: bool,
    error: Option<String>,
    hub_name: String,
    hosts: Vec<Host>,
    devices: Vec<DeviceStatus>,
    pairing: bool,
    last_request_at: u64,
}

#[tauri::command]
pub fn phone_status(app: AppHandle) -> Status {
    let cfg = load_config(&app);
    let (running, error, connected, pairing) = {
        let st = STATE.lock();
        let connected: HashSet<String> = st.conns.values().map(|c| c.device.clone()).collect();
        let pairing = st.pairing.as_ref().map(|p| Instant::now() < p.expires).unwrap_or(false);
        (st.server.is_some(), st.last_error.clone(), connected, pairing)
    };
    Status {
        enabled: cfg.enabled,
        port: cfg.port,
        networks: cfg.networks,
        running,
        error,
        hub_name: hub_name(),
        hosts: local_hosts(),
        devices: devices::list(&app)
            .into_iter()
            .map(|d| DeviceStatus {
                connected: connected.contains(&d.id),
                has_layout: devices::has_tweaks(&app, &d.id),
                device: d,
            })
            .collect(),
        pairing,
        last_request_at: gate::last_request_at(),
    }
}

#[tauri::command]
pub fn phone_set_enabled(app: AppHandle, enabled: bool, port: Option<u16>) -> Result<Status, String> {
    let mut cfg = load_config(&app);
    cfg.enabled = enabled;
    if let Some(p) = port {
        if p < 1024 {
            return Err("Use a port from 1024 to 65535".into());
        }
        cfg.port = p;
    }
    save_config(&app, &cfg)?;
    if enabled {
        start(cfg.port);
    } else {
        stop();
    }
    notify_status();
    Ok(phone_status(app))
}

#[tauri::command]
pub fn phone_set_networks(app: AppHandle, networks: Networks) -> Result<Status, String> {
    let mut cfg = load_config(&app);
    cfg.networks = networks;
    save_config(&app, &cfg)?;
    NETWORKS.store(networks as u8, Ordering::Relaxed);
    {
        // A phone on a network that is still allowed reconnects by itself. An
        // unscanned QR may name addresses that no longer work.
        let mut st = STATE.lock();
        st.pairing = None;
        disconnect(&st, |_| true);
    }
    notify_status();
    Ok(phone_status(app))
}

#[tauri::command]
pub fn phone_set_grants(app: AppHandle, id: String, grants: devices::Grants) -> Result<(), String> {
    devices::set_grants(&app, &id, grants)?;
    notify_status();
    Ok(())
}

#[tauri::command]
pub async fn phone_rename(app: AppHandle, id: String, name: String) -> Result<(), String> {
    devices::rename(&app, &id, &name)?;
    notify_status();
    Ok(())
}

/// Where the owner lets this app through the system firewall.
#[tauri::command]
pub async fn phone_open_firewall_settings() -> Result<(), String> {
    #[cfg(windows)]
    let (program, args) = ("control.exe", ["/name", "Microsoft.WindowsFirewall", "/page", "pageConfigureApps"]);
    #[cfg(not(windows))]
    let (program, args) = ("open", ["x-apple.systempreferences:com.apple.Network-Settings.extension?Firewall"]);
    std::process::Command::new(program)
        .args(args)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the firewall settings: {e}"))
}

/// Start `to` off with the layout of `from`, replacing its own.
#[tauri::command]
pub async fn phone_copy_layout(app: AppHandle, from: String, to: String) -> Result<(), String> {
    devices::copy_tweaks(&app, &from, &to)?;
    // An open page still has the old layout. One that misses this message finds
    // out from `ready` when it connects again; until then its saves are refused.
    for c in STATE.lock().conns.values().filter(|c| c.device == to) {
        if c.tx.try_send(Out::Msg(json!({ "t": "reload" }))).is_err() {
            c.cancel.send_replace(true);
        }
    }
    notify_status();
    Ok(())
}

#[tauri::command]
pub fn phone_revoke(app: AppHandle, id: String) -> Result<(), String> {
    devices::revoke(&app, &id)?;
    disconnect(&STATE.lock(), |c| c.device == id);
    demand::DEMANDS.lock().remove_device(&id);
    demand::apply();
    notify_status();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_config_saved_before_the_network_choice_allows_both() {
        let c: Config = serde_json::from_str(r#"{"enabled":true,"port":47290}"#).unwrap();
        assert_eq!(c.networks, Networks::All);
        assert_eq!(serde_json::to_value(Networks::Tailscale).unwrap(), "tailscale");
    }

    #[test]
    fn a_phone_pairing_again_must_prove_which_device_it_was() {
        let (mine, before) = ([1u8; 32], [2u8; 32]);
        let keys = |id: &str| if id == "aa" { vec![mine, before] } else { vec![] };
        let claim = |id: &str, key: &crypto::Key, t: &str, pairing: &str| {
            let proof = crypto::seal(key, json!({ "t": t, "pairing": pairing }).to_string().as_bytes());
            json!({ "id": id, "proof": proof })
        };
        let found = |prev: Vec<Value>| earlier_device(&json!({ "prev": prev }), "p1", keys);

        assert_eq!(found(vec![claim("aa", &mine, "re-pair", "p1")]), Some(("aa".into(), mine)));
        // The reply with the newer key never arrived.
        assert_eq!(found(vec![claim("aa", &before, "re-pair", "p1")]), Some(("aa".into(), before)));
        // One of several claims.
        let other = claim("bb", &mine, "re-pair", "p1");
        assert_eq!(found(vec![other.clone(), claim("aa", &mine, "re-pair", "p1")]), Some(("aa".into(), mine)));

        assert_eq!(found(vec![other]), None);
        assert_eq!(found(vec![claim("aa", &[3; 32], "re-pair", "p1")]), None);
        assert_eq!(found(vec![claim("aa", &mine, "re-pair", "p0")]), None);
        assert_eq!(found(vec![claim("aa", &mine, "hub-proof", "p1")]), None);
        assert_eq!(earlier_device(&json!({ "name": "iPhone" }), "p1", keys), None);
    }

    #[test]
    fn host_ranking() {
        assert_eq!(classify("192.168.1.20".parse().unwrap()), Some((0, "lan")));
        assert_eq!(classify("10.0.0.4".parse().unwrap()), Some((1, "lan")));
        assert_eq!(classify("172.20.1.1".parse().unwrap()), Some((2, "lan")));
        assert_eq!(classify("100.75.91.17".parse().unwrap()), Some((3, "tailscale")));
        assert_eq!(classify("127.0.0.1".parse().unwrap()), None);
        assert_eq!(classify("169.254.3.3".parse().unwrap()), None);
        assert_eq!(classify("8.8.8.8".parse().unwrap()), None);
        assert_eq!(classify("100.200.0.1".parse().unwrap()), None);
    }
}
