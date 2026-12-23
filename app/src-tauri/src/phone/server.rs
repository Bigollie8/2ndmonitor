//! HTTP + WebSocket side of the phone companion.
//!
//! Routes:
//! - `GET  /api/info`             unauthenticated: is a Hub here (first pairing)
//! - `GET  /api/prove?device=&nonce=`  shows a paired phone that this is its PC
//! - `POST /api/pair`             one-time pairing, proven with the QR's key
//! - `GET  /api/device?device=`   is this phone still paired (true/false)
//! - `GET  /bridge?device=<id>`   encrypted WebSocket (protocol below)
//! - `GET  /__vizsandbox/*`       scripted-visualizer sandbox document
//! - `GET  /*`                    the hub UI (same embedded assets as the desktop)
//!
//! Bridge protocol. The server's first frame is plaintext
//! `{"t":"hello","v":1,"challenge":<b64>}`. Every frame after that, both
//! directions, is a secretbox under the device key (crypto.rs) of a JSON
//! object carrying a strictly increasing `n`. The phone's first sealed frame
//! must be `{"t":"auth","challenge":<same>,"n":1}`; the server answers
//! `ready`. A phone that adds `"bin":1` to `auth` gets audio as binary
//! messages (outbox.rs), which count in the same `n`. Then:
//!   phone → `invoke {id, cmd, args}` · `listen {event}` · `unlisten {event}` · `ping`
//!   PC    → `result {id, ok, value|error}` · `event {event, payload}` · `pong`
//!           · `hosts {hosts}` (this PC's addresses changed; also in `ready`)
//!           · `reload` (the phone's saved layout was replaced)
//! A frame that fails to open, or replays/reorders `n`, ends the connection.

use super::outbox::{write_loop, Latest};
use super::{crypto, devices, gate, Out};
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Query};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, Stream, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, watch, Semaphore};

/// Largest frame a phone may send, sealed and base64. Layouts and tile
/// settings are far smaller; bridge.ts refuses to send more (MAX_FRAME).
const MAX_FRAME: usize = 4 << 20;
/// Requests one phone may have running, and running or waiting, at once.
const MAX_RUNNING: usize = 32;
const MAX_WAITING: usize = 256;
/// The phone pings every 10 seconds (bridge.ts). Nothing for this long means
/// the link is gone, even if the OS has not noticed yet.
const SILENCE: Duration = Duration::from_secs(35);

/// The page the phone loads. Same policy shape as the desktop's
/// tauri.conf.json CSP, minus Tauri's IPC origins, with the sandbox frame now
/// same-origin (`/__vizsandbox/`).
const PAGE_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
font-src 'self'; img-src 'self' data: blob: https: http:; connect-src 'self' ws: wss: https: http:; \
media-src 'self' https:; object-src 'none'; frame-src 'self'";

pub(super) fn bind(port: u16) -> std::io::Result<std::net::TcpListener> {
    let l = std::net::TcpListener::bind(("0.0.0.0", port))?;
    l.set_nonblocking(true)?;
    Ok(l)
}

pub(super) async fn serve(listener: std::net::TcpListener, shutdown: oneshot::Receiver<()>) {
    let listener = match tokio::net::TcpListener::from_std(listener) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("phone server: {e}");
            return;
        }
    };
    let app = Router::new()
        .route("/api/info", get(info))
        .route("/api/prove", get(prove))
        .route("/api/pair", post(pair))
        .route("/api/device", get(device_status))
        .route("/bridge", get(bridge))
        .route("/__vizsandbox/{*rest}", get(sandbox))
        .fallback(get(asset))
        .layer(DefaultBodyLimit::max(4096)); // only /api/pair takes a body
    let listener = gate::PhoneListener::new(listener, super::networks);
    let server = axum::serve(listener, app).with_graceful_shutdown(async {
        let _ = shutdown.await;
    });
    tokio::select! {
        _ = server => {}
        _ = super::announce_hosts() => {}
    }
}

/// Anyone on the network can ask, so it says what this is and nothing about
/// the PC: a paired phone already has the name, and `ready` carries the version.
async fn info() -> Json<Value> {
    Json(json!({ "app": "second-monitor-hub", "protocol": 1 }))
}

#[derive(Deserialize)]
struct ProveQ {
    device: String,
    nonce: String,
}

/// The phone asks this before it loads the page, which gets its key: any
/// machine at a saved address can claim to be a Hub, but only this PC can seal
/// the phone's fresh nonce with that key. It stops a stranger at the same
/// address, not someone on the path who passes the question on.
async fn prove(Query(q): Query<ProveQ>) -> Response {
    if !valid_nonce(&q.nonce) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Some(key) = devices::key(super::app(), &q.device) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    ([(header::CACHE_CONTROL, "no-store")], Json(json!({ "sealed": proof(&key, &q.nonce) }))).into_response()
}

fn valid_nonce(nonce: &str) -> bool {
    nonce.len() == 32 && nonce.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Anyone may ask for one of these, so it must be useless anywhere else under
/// the same key: it has its own type, and no `n`, without which both ends of
/// the bridge end the connection.
fn proof(key: &crypto::Key, nonce: &str) -> String {
    crypto::seal(key, json!({ "t": "hub-proof", "nonce": nonce }).to_string().as_bytes())
}

/// Lets a phone whose bridge keeps failing tell "PC unreachable" apart from
/// "this PC forgot me" (revoked), so the shell can offer to pair again.
async fn device_status(Query(q): Query<BridgeQ>) -> Json<Value> {
    let paired = devices::is_paired(super::app(), &q.device);
    Json(json!({ "paired": paired }))
}

#[derive(Deserialize)]
struct PairReq {
    pairing: String,
    proof: String,
}

async fn pair(Json(req): Json<PairReq>) -> Response {
    match super::complete_pairing(&req.pairing, &req.proof) {
        Ok((pkey, device, key)) => {
            let reply = json!({
                "deviceId": device.id,
                "key": crypto::key_to_b64(&key),
                "hub": super::hub_name(),
                "hubId": super::hub_id(),
            });
            Json(json!({ "ok": true, "reply": crypto::seal(&pkey, reply.to_string().as_bytes()) }))
                .into_response()
        }
        Err(msg) => (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "error": msg }))).into_response(),
    }
}

#[derive(Deserialize)]
struct BridgeQ {
    device: String,
}

async fn bridge(ws: WebSocketUpgrade, Query(q): Query<BridgeQ>) -> Response {
    let Some(key) = devices::key(super::app(), &q.device) else {
        return (StatusCode::UNAUTHORIZED, "This phone is not paired with this PC").into_response();
    };
    ws.max_message_size(MAX_FRAME)
        .max_frame_size(MAX_FRAME)
        .on_upgrade(move |socket| connection(socket, q.device, key))
}

fn open_json(key: &crypto::Key, frame: &str) -> Option<Value> {
    serde_json::from_slice(&crypto::open(key, frame)?).ok()
}

/// Reads the phone's frames until the link ends, a frame fails to open or
/// arrives out of order, or the session is ended from this side. The last one
/// wins over frames already waiting: a phone that ignores the close, or a
/// writer stuck on a dead link, gets nothing more executed.
///
/// `silence` applies from the phone's first ping: a page that was loaded
/// before pings existed can stay open across a PC update.
async fn read_loop<S, E>(
    mut stream: S,
    key: &crypto::Key,
    mut last_in: u64,
    mut cancelled: watch::Receiver<bool>,
    silence: Duration,
    tx: &mpsc::Sender<Out>,
    mut on_msg: impl FnMut(Value),
) where
    S: Stream<Item = Result<Message, E>> + Unpin,
{
    let mut pings = false;
    loop {
        let frame = tokio::select! {
            biased;
            _ = cancelled.wait_for(|c| *c) => return,
            _ = tx.closed() => return, // the writer gave up
            frame = stream.next() => frame,
            _ = tokio::time::sleep(silence), if pings => return,
        };
        let text = match frame {
            Some(Ok(Message::Text(t))) => t,
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
            Some(Ok(_)) => continue,
        };
        let Some(msg) = open_json(key, text.as_str()) else { return };
        let n = msg.get("n").and_then(Value::as_u64).unwrap_or(0);
        if n <= last_in {
            return;
        }
        last_in = n;
        pings |= msg.get("t").and_then(Value::as_str) == Some("ping");
        on_msg(msg);
    }
}

async fn connection(socket: WebSocket, device: String, key: crypto::Key) {
    let (mut sink, mut stream) = socket.split();
    let challenge = crypto::random_b64(16);
    let hello = json!({ "t": "hello", "v": 1, "challenge": challenge }).to_string();
    if sink.send(Message::Text(hello.into())).await.is_err() {
        return;
    }

    // Authenticate: the first sealed frame must echo this connection's challenge.
    let first = match tokio::time::timeout(Duration::from_secs(10), stream.next()).await {
        Ok(Some(Ok(Message::Text(t)))) => t,
        _ => return,
    };
    let Some(auth) = open_json(&key, first.as_str()) else { return };
    if auth.get("t").and_then(Value::as_str) != Some("auth")
        || auth.get("challenge").and_then(Value::as_str) != Some(challenge.as_str())
    {
        return;
    }
    let last_in = auth.get("n").and_then(Value::as_u64).unwrap_or(0);

    let binary_audio = auth.get("bin").and_then(Value::as_u64) == Some(1);

    let (tx, rx) = mpsc::channel::<Out>(512);
    let latest = Arc::new(Latest::default());
    let Some((conn_id, cancelled)) = super::register(&device, tx.clone(), latest.clone(), binary_audio) else {
        let _ = sink.send(Message::Close(None)).await;
        return;
    };

    let registered = super::Registered(conn_id);

    // Read once registered: a copy after this finds the session and tells it.
    let layout_rev = devices::layout_rev(super::app(), &device);
    let mut writer = tokio::spawn(write_loop(sink, rx, latest, key));

    let _ = tx
        .send(Out::Msg(json!({
            "t": "ready",
            "hub": super::hub_name(),
            "version": env!("CARGO_PKG_VERSION"),
            "deviceId": device,
            "hosts": super::phone_hosts(),
            "layout": layout_rev,
        })))
        .await;

    let running = Arc::new(Semaphore::new(MAX_RUNNING));
    let waiting = Arc::new(Semaphore::new(MAX_WAITING));
    read_loop(&mut stream, &key, last_in, cancelled, SILENCE, &tx, |msg| {
        match msg.get("t").and_then(Value::as_str) {
            Some("invoke") => {
                let id = msg.get("id").cloned().unwrap_or(Value::Null);
                let cmd = msg.get("cmd").and_then(Value::as_str).unwrap_or("").to_string();
                let args = msg.get("args").cloned().unwrap_or_else(|| json!({}));
                let Ok(place) = waiting.clone().try_acquire_owned() else {
                    let _ = tx.try_send(Out::Msg(json!({
                        "t": "result", "id": id, "ok": false, "error": "Too many requests at once",
                    })));
                    return;
                };
                let running = running.clone();
                let tx = tx.clone();
                let device = device.clone();
                tokio::spawn(async move {
                    let _place = place;
                    let _turn = running.acquire().await;
                    let out = match super::handle_invoke(conn_id, &device, layout_rev, &cmd, args).await {
                        Ok(value) => json!({ "t": "result", "id": id, "ok": true, "value": value }),
                        Err(error) => json!({ "t": "result", "id": id, "ok": false, "error": error }),
                    };
                    let _ = tx.send(Out::Msg(out)).await;
                });
            }
            Some("listen") => {
                if let Some(ev) = msg.get("event").and_then(Value::as_str) {
                    super::subscribe(conn_id, ev);
                }
            }
            Some("unlisten") => {
                if let Some(ev) = msg.get("event").and_then(Value::as_str) {
                    super::unsubscribe(conn_id, ev);
                }
            }
            Some("ping") => {
                let _ = tx.try_send(Out::Msg(json!({ "t": "pong" })));
            }
            _ => {}
        }
    })
    .await;

    drop(registered);
    let _ = tx.try_send(Out::Close);
    drop(tx);
    if tokio::time::timeout(Duration::from_secs(1), &mut writer).await.is_err() {
        writer.abort();
    }
}

/// `Host` is echoed into a CSP header, so only hostname/IP/port characters pass.
fn embedder_origin(headers: &HeaderMap) -> Option<String> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    let ok = !host.is_empty()
        && host.len() <= 255
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b"-.:[]".contains(&b));
    ok.then(|| format!("http://{host}"))
}

async fn sandbox(headers: HeaderMap) -> Response {
    let Some(origin) = embedder_origin(&headers) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let (parts, body) = crate::sandbox::phone_response(&origin).into_parts();
    Response::from_parts(parts, Body::from(body))
}

fn mime_for(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// The embedded frontend in a packaged build; `app/dist` on disk in a debug
/// build (where `tauri dev` serves the UI from Vite and embeds nothing —
/// run `npm run build` once so the phone has something to load).
fn load_asset(path: &str) -> Option<(Vec<u8>, String)> {
    if let Some(a) = super::app().asset_resolver().get(path.to_string()) {
        return Some((a.bytes().to_vec(), a.mime_type().to_string()));
    }
    if cfg!(debug_assertions) {
        let p = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../dist"))
            .join(path.trim_start_matches('/'));
        if let Ok(bytes) = std::fs::read(&p) {
            return Some((bytes, mime_for(path).to_string()));
        }
    }
    None
}

async fn asset(uri: Uri) -> Response {
    let path = uri.path();
    if path.split('/').any(|seg| seg == ".." || seg.contains('\\')) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let path = if path == "/" { "/index.html" } else { path };
    // SPA fallback: an unknown extensionless path is the app itself.
    let found = load_asset(path).or_else(|| {
        let last = path.rsplit('/').next().unwrap_or("");
        (!last.contains('.')).then(|| load_asset("/index.html")).flatten()
    });
    let Some((bytes, mime)) = found else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let is_html = mime.starts_with("text/html");
    let mut res = Response::new(Body::from(bytes));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, mime.parse().unwrap_or(header::HeaderValue::from_static("application/octet-stream")));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, header::HeaderValue::from_static("nosniff"));
    if is_html {
        h.insert(header::CONTENT_SECURITY_POLICY, header::HeaderValue::from_static(PAGE_CSP));
        // A PC update must reach the phone on its next load.
        h.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    } else if path.starts_with("/assets/") {
        // Vite's hashed build output.
        h.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("public, max-age=31536000, immutable"));
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_header_is_sanitized() {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, "192.168.1.20:8790".parse().unwrap());
        assert_eq!(embedder_origin(&h).as_deref(), Some("http://192.168.1.20:8790"));
        h.insert(header::HOST, "evil; script-src *".parse().unwrap());
        assert_eq!(embedder_origin(&h), None);
    }

    #[test]
    fn page_csp_has_no_ipc_origins() {
        assert!(!PAGE_CSP.contains("ipc"));
        assert!(PAGE_CSP.contains("frame-src 'self'"));
        assert!(PAGE_CSP.contains("script-src 'self';"));
    }

    // A phone's side of the wire: sealed frames with increasing `n`, fed by hand.
    fn frame(key: &crypto::Key, n: u64) -> Result<Message, ()> {
        typed(key, "invoke", n)
    }

    fn typed(key: &crypto::Key, t: &str, n: u64) -> Result<Message, ()> {
        let body = json!({ "t": t, "cmd": "media_toggle", "n": n }).to_string();
        Ok(Message::Text(crypto::seal(key, body.as_bytes()).into()))
    }

    struct Session {
        phone: mpsc::UnboundedSender<Result<Message, ()>>,
        cancel: watch::Sender<bool>,
        handled: mpsc::UnboundedReceiver<u64>,
        writer: mpsc::Receiver<Out>,
        ended: tokio::task::JoinHandle<()>,
    }

    fn session(key: crypto::Key) -> Session {
        session_with(key, SILENCE)
    }

    fn session_with(key: crypto::Key, silence: Duration) -> Session {
        let (phone, mut frames) = mpsc::unbounded_channel();
        let (cancel, cancelled) = watch::channel(false);
        let (tx, writer) = mpsc::channel(1);
        let (done, handled) = mpsc::unbounded_channel();
        let ended = tokio::spawn(async move {
            let stream = futures_util::stream::poll_fn(move |cx| frames.poll_recv(cx));
            read_loop(stream, &key, 0, cancelled, silence, &tx, |m| {
                let _ = done.send(m["n"].as_u64().unwrap());
            })
            .await;
        });
        Session { phone, cancel, handled, writer, ended }
    }

    async fn ends(s: tokio::task::JoinHandle<()>) {
        tokio::time::timeout(Duration::from_secs(5), s).await.expect("session ended").unwrap();
    }

    /// Remove must work on a phone that never answers the close and keeps
    /// sending: its stream stays open here, as it does with such a client.
    #[tokio::test]
    async fn a_removed_phone_that_ignores_the_close_runs_nothing_more() {
        let key = crypto::random_key();
        let mut s = session(key);
        s.phone.send(frame(&key, 1)).unwrap();
        assert_eq!(s.handled.recv().await, Some(1));

        s.cancel.send_replace(true);
        let _ = s.phone.send(frame(&key, 2));
        ends(s.ended).await;
        assert_eq!(s.handled.recv().await, None);
    }

    #[tokio::test]
    async fn a_phone_that_stops_pinging_is_dropped() {
        let key = crypto::random_key();
        let s = session_with(key, Duration::from_millis(50));
        s.phone.send(typed(&key, "ping", 1)).unwrap();
        ends(s.ended).await;
    }

    #[tokio::test]
    async fn a_page_from_before_pings_is_not_dropped_for_silence() {
        let key = crypto::random_key();
        let mut s = session_with(key, Duration::from_millis(20));
        s.phone.send(frame(&key, 1)).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        s.phone.send(frame(&key, 2)).unwrap();
        assert_eq!(s.handled.recv().await, Some(1));
        assert_eq!(s.handled.recv().await, Some(2));
    }

    #[tokio::test]
    async fn a_dead_writer_ends_the_session() {
        let key = crypto::random_key();
        let s = session(key);
        drop(s.writer);
        ends(s.ended).await;
    }

    #[test]
    fn only_a_plain_nonce_is_sealed() {
        assert!(valid_nonce(&"0a".repeat(16)));
        for bad in ["", "0a", &"0a".repeat(17), &"zz".repeat(16), &format!("{}\"", "a".repeat(31))] {
            assert!(!valid_nonce(bad), "{bad}");
        }
    }

    /// Anyone can get proofs from /api/prove; feeding one back does nothing.
    #[tokio::test]
    async fn a_proof_is_not_a_bridge_frame() {
        let key = crypto::random_key();
        let mut s = session(key);
        s.phone.send(Ok(Message::Text(proof(&key, &"0a".repeat(16)).into()))).unwrap();
        ends(s.ended).await;
        assert_eq!(s.handled.recv().await, None);
    }

    #[tokio::test]
    async fn a_replayed_frame_ends_the_session() {
        let key = crypto::random_key();
        let mut s = session(key);
        s.phone.send(frame(&key, 5)).unwrap();
        s.phone.send(frame(&key, 5)).unwrap();
        ends(s.ended).await;
        assert_eq!(s.handled.recv().await, Some(5));
        assert_eq!(s.handled.recv().await, None);
    }
}
