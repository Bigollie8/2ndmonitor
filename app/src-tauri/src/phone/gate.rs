//! Who may open a connection to the phone server, and how many.
//!
//! The server listens on every interface because addresses change (Wi-Fi to
//! Ethernet, Tailscale coming up). This is where a connection is refused
//! before any of it is read: wrong network, or too many already open. It also
//! closes connections that go quiet, so they cannot pile up.

use super::{classify, Networks};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::future::Future;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{Instant, Sleep};

/// A phone page uses up to 6 HTTP connections plus its WebSocket, and a reload
/// can overlap the old ones.
const PER_ADDRESS: usize = 16;
const TOTAL: usize = 64;
/// Longer than the bridge's own silence limit (server.rs), so this only ever
/// ends idle or stalled HTTP connections.
const IDLE: Duration = Duration::from_secs(60);

/// When a device last got through to the server, in ms since 1970. Zero while
/// pairing usually means a firewall or a different network.
static LAST_REQUEST: AtomicU64 = AtomicU64::new(0);

pub(super) fn last_request_at() -> u64 {
    LAST_REQUEST.load(Ordering::Relaxed)
}

/// `local` is this PC's address the connection arrived on, which says which
/// network it came through. This PC itself is always allowed.
fn allowed(local: IpAddr, peer: IpAddr, networks: Networks) -> bool {
    if peer.is_loopback() {
        return true;
    }
    let (IpAddr::V4(local), IpAddr::V4(peer)) = (local, peer) else { return false };
    classify(peer).is_some() && classify(local).is_some_and(|(_, kind)| networks.include(kind))
}

type Counts = Arc<Mutex<HashMap<IpAddr, usize>>>;

/// One open connection; gives its place back when dropped.
struct Slot {
    counts: Counts,
    peer: IpAddr,
}

fn admit(counts: &Counts, peer: IpAddr) -> Option<Slot> {
    let mut c = counts.lock();
    if c.values().sum::<usize>() >= TOTAL || c.get(&peer).copied().unwrap_or(0) >= PER_ADDRESS {
        return None;
    }
    *c.entry(peer).or_default() += 1;
    Some(Slot { counts: counts.clone(), peer })
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut c = self.counts.lock();
        if let Some(n) = c.get_mut(&self.peer) {
            *n -= 1;
            if *n == 0 {
                c.remove(&self.peer);
            }
        }
    }
}

pub(super) struct PhoneListener {
    inner: TcpListener,
    counts: Counts,
    networks: fn() -> Networks,
    idle: Duration,
}

impl PhoneListener {
    pub(super) fn new(inner: TcpListener, networks: fn() -> Networks) -> Self {
        Self { inner, counts: Counts::default(), networks, idle: IDLE }
    }
}

impl axum::serve::Listener for PhoneListener {
    type Io = PhoneStream;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (PhoneStream, SocketAddr) {
        loop {
            // axum's own listener retries accept errors for us.
            let (io, peer) = axum::serve::Listener::accept(&mut self.inner).await;
            let Ok(local) = io.local_addr() else { continue };
            if !allowed(local.ip(), peer.ip(), (self.networks)()) {
                continue;
            }
            if !peer.ip().is_loopback() {
                LAST_REQUEST.store(super::devices::now_ms(), Ordering::Relaxed);
            }
            let Some(slot) = admit(&self.counts, peer.ip()) else { continue };
            let stream = PhoneStream {
                io,
                _slot: slot,
                local: local.ip(),
                peer: peer.ip(),
                networks: self.networks,
                idle: self.idle,
                last: Instant::now(),
                timer: Box::pin(tokio::time::sleep(self.idle)),
            };
            return (stream, peer);
        }
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.inner.local_addr()
    }
}

pub(super) struct PhoneStream {
    io: TcpStream,
    _slot: Slot,
    local: IpAddr,
    peer: IpAddr,
    networks: fn() -> Networks,
    idle: Duration,
    /// When bytes last moved either way.
    last: Instant,
    timer: Pin<Box<Sleep>>,
}

impl AsyncRead for PhoneStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        // Checked again here so changing the setting also ends connections
        // that are already open.
        if !allowed(self.local, self.peer, (self.networks)()) {
            return Poll::Ready(Err(io::ErrorKind::PermissionDenied.into()));
        }
        let read = Pin::new(&mut self.io).poll_read(cx, buf);
        if read.is_ready() {
            self.last = Instant::now();
            return read;
        }
        while self.timer.as_mut().poll(cx).is_ready() {
            let deadline = self.last + self.idle;
            if Instant::now() >= deadline {
                return Poll::Ready(Err(io::ErrorKind::TimedOut.into()));
            }
            self.timer.as_mut().reset(deadline);
        }
        Poll::Pending
    }
}

impl AsyncWrite for PhoneStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let wrote = Pin::new(&mut self.io).poll_write(cx, buf);
        if wrote.is_ready() {
            self.last = Instant::now();
        }
        wrote
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let wrote = Pin::new(&mut self.io).poll_write_vectored(cx, bufs);
        if wrote.is_ready() {
            self.last = Instant::now();
        }
        wrote
    }

    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn only_the_chosen_networks_may_connect() {
        let (lan, ts) = (ip("192.168.1.20"), ip("100.75.91.17"));
        let (lan_phone, ts_phone) = (ip("192.168.1.50"), ip("100.101.2.3"));
        for (nets, lan_ok, ts_ok) in [
            (Networks::All, true, true),
            (Networks::Lan, true, false),
            (Networks::Tailscale, false, true),
        ] {
            assert_eq!(allowed(lan, lan_phone, nets), lan_ok, "{nets:?} lan");
            assert_eq!(allowed(ts, ts_phone, nets), ts_ok, "{nets:?} tailscale");
            assert!(allowed(ip("127.0.0.1"), ip("127.0.0.1"), nets), "{nets:?} this PC");
        }
    }

    #[test]
    fn public_addresses_may_not_connect() {
        assert!(!allowed(ip("192.168.1.20"), ip("8.8.8.8"), Networks::All));
        assert!(!allowed(ip("8.8.4.4"), ip("192.168.1.50"), Networks::All));
        assert!(!allowed(ip("::1"), ip("2001:db8::1"), Networks::All));
    }

    #[test]
    fn places_are_limited_and_given_back() {
        let counts = Counts::default();
        let mut held: Vec<Slot> = (0..PER_ADDRESS).map(|_| admit(&counts, ip("10.0.0.1")).unwrap()).collect();
        assert!(admit(&counts, ip("10.0.0.1")).is_none(), "one address has a limit");
        assert!(admit(&counts, ip("10.0.0.2")).is_some(), "others still get in");
        held.pop();
        assert!(admit(&counts, ip("10.0.0.1")).is_some());

        let _more: Vec<Slot> = (0u8..)
            .map_while(|i| admit(&counts, ip(&format!("10.0.1.{i}"))))
            .collect();
        assert_eq!(counts.lock().values().sum::<usize>(), TOTAL);
        assert!(admit(&counts, ip("10.0.2.1")).is_none(), "the total has a limit");
        drop(_more);
        drop(held);
        assert!(counts.lock().is_empty());
    }

    async fn serve(idle: Duration) -> SocketAddr {
        let inner = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut listener = PhoneListener::new(inner, || Networks::All);
        listener.idle = idle;
        let addr = axum::serve::Listener::local_addr(&listener).unwrap();
        let app = axum::Router::new().route("/", axum::routing::get(|| async { "hi" }));
        tokio::spawn(async move { axum::serve(listener, app).await });
        addr
    }

    async fn closed_within(mut s: TcpStream, limit: Duration) -> bool {
        let mut b = [0u8; 1];
        // Closed = end of stream or a reset, not data.
        matches!(tokio::time::timeout(limit, s.read(&mut b)).await, Ok(Ok(0)) | Ok(Err(_)))
    }

    #[tokio::test]
    async fn a_silent_connection_is_closed() {
        let addr = serve(Duration::from_millis(100)).await;
        let s = TcpStream::connect(addr).await.unwrap();
        assert!(closed_within(s, Duration::from_secs(5)).await);
    }

    #[tokio::test]
    async fn one_connection_too_many_is_closed_at_once() {
        let addr = serve(IDLE).await;
        let mut held = Vec::new();
        for _ in 0..PER_ADDRESS {
            held.push(TcpStream::connect(addr).await.unwrap());
        }
        let extra = TcpStream::connect(addr).await.unwrap();
        assert!(closed_within(extra, Duration::from_secs(5)).await);
        assert!(!closed_within(held.remove(0), Duration::from_millis(100)).await);
    }
}
