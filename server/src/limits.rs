//! Who is asking, and how often they may.
//!
//! WHO. Behind a proxy the TCP peer is the proxy, and the visitor's address
//! is in `X-Forwarded-For` — a header anyone can write. So it is read only
//! when the peer is a proxy we were told about (`TRUSTED_PROXIES`), and from
//! the RIGHT: each proxy appends the address it saw, so the last entry not
//! belonging to a trusted proxy is the last one that was observed rather than
//! claimed. Taking the first entry, as this used to, meant a made-up address
//! per request and no limit at all.
//!
//! HOW OFTEN. One table, `policy`. Anonymous routes count per address; what
//! somebody does signed in counts per account, so changing networks does not
//! reset it and sharing one does not lock other people out.

use crate::state::AppState;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use std::cell::Cell;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::time::{Duration, Instant};

/// Requests allowed per window, by route name.
fn policy(route: &str) -> (usize, Duration) {
    let secs = Duration::from_secs;
    match route {
        // Signed-in writes that nobody does by the dozen.
        "rate" | "review" => (30, secs(3600)),
        "avatar" => (20, secs(3600)),
        "handle" => (10, secs(3600)),
        "account" => (10, secs(3600)),
        "profile" => (60, secs(3600)),
        // A first backup pushes the whole folder: up to 200 files at once.
        "preset" => (600, secs(3600)),
        // Attempts, not publications (see submit.rs for those): somebody
        // fixing a manifest by trial and error needs room to.
        "submit" => (30, secs(60)),
        // Failures only; see auth::login.
        "login-failed" => (10, secs(900)),
        // Mail that lands in somebody's inbox, whoever asked for it.
        "mail-reset" | "mail-verify" => (5, secs(3600)),
        _ => (10, secs(60)),
    }
}

/// Distinct (caller, route) pairs remembered at once.
const MAX_KEYS: usize = 50_000;

pub type Hits = HashMap<(String, String), Vec<Instant>>;

tokio::task_local! {
    /// Seconds a refused caller should wait, handed from wherever the refusal
    /// happened to the middleware that writes the response header.
    static RETRY_AFTER: Cell<u64>;
}

pub fn set_retry_after(seconds: u64) {
    let _ = RETRY_AFTER.try_with(|c| c.set(seconds.max(1)));
}

/// Counted under an account rather than an address.
pub fn user_key(user_id: i64) -> String {
    format!("user:{user_id}")
}

/// Is this caller inside the budget for `route`? Records nothing.
pub fn within(state: &AppState, who: &str, route: &str) -> bool {
    let (max, window) = policy(route);
    let map = state.limiter.lock();
    let Some(hits) = map.get(&(who.to_string(), route.to_string())) else { return true };
    let live: Vec<Duration> = hits.iter().map(Instant::elapsed).filter(|e| *e < window).collect();
    if live.len() < max {
        return true;
    }
    // Free again once the oldest hit still counting has aged out.
    let oldest = live.iter().max().copied().unwrap_or_default();
    set_retry_after((window - oldest).as_secs() + 1);
    false
}

pub fn record(state: &AppState, who: &str, route: &str) {
    let mut map = state.limiter.lock();
    let key = (who.to_string(), route.to_string());
    if map.len() >= MAX_KEYS && !map.contains_key(&key) {
        sweep(&mut map);
        // Still full of live entries: drop one. Losing a count is better than
        // refusing strangers or growing without end.
        if map.len() >= MAX_KEYS {
            if let Some(victim) = map.keys().next().cloned() {
                map.remove(&victim);
            }
        }
    }
    let window = policy(route).1;
    let hits = map.entry(key).or_default();
    hits.retain(|t| t.elapsed() < window);
    hits.push(Instant::now());
}

pub fn forget(state: &AppState, who: &str, route: &str) {
    state.limiter.lock().remove(&(who.to_string(), route.to_string()));
}

/// True when this caller is within budget; records the hit.
pub fn rate_ok(state: &AppState, who: &str, route: &str) -> bool {
    if !within(state, who, route) {
        return false;
    }
    record(state, who, route);
    true
}

/// Drop everything that no longer counts against anybody.
pub fn sweep(map: &mut Hits) {
    map.retain(|(_, route), hits| {
        let window = policy(route).1;
        hits.retain(|t| t.elapsed() < window);
        !hits.is_empty()
    });
}

/// A trusted proxy: one address, or a range written `172.16.0.0/12`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Net {
    addr: IpAddr,
    bits: u8,
}

impl Net {
    pub fn parse(s: &str) -> Result<Net, String> {
        let bad = || format!("{s:?} is not an address or a range like 172.16.0.0/12");
        let (addr, bits) = match s.trim().split_once('/') {
            Some((a, b)) => (a, Some(b.parse::<u8>().map_err(|_| bad())?)),
            None => (s.trim(), None),
        };
        let addr: IpAddr = addr.parse().map_err(|_| bad())?;
        let full = if addr.is_ipv4() { 32 } else { 128 };
        let bits = bits.unwrap_or(full);
        if bits > full {
            return Err(bad());
        }
        Ok(Net { addr, bits })
    }

    fn contains(&self, ip: IpAddr) -> bool {
        fn same(a: u128, b: u128, width: u32, bits: u8) -> bool {
            bits == 0 || (a ^ b) >> (width - u32::from(bits)) == 0
        }
        match (self.addr, ip) {
            (IpAddr::V4(a), IpAddr::V4(b)) => same(u32::from(a).into(), u32::from(b).into(), 32, self.bits),
            (IpAddr::V6(a), IpAddr::V6(b)) => same(a.into(), b.into(), 128, self.bits),
            _ => false,
        }
    }
}

/// The address a request really came from.
fn resolve(peer: IpAddr, headers: &HeaderMap, trusted: &[Net]) -> IpAddr {
    let is_trusted = |ip: IpAddr| trusted.iter().any(|n| n.contains(ip));
    let mut seen = peer.to_canonical();
    if !is_trusted(seen) {
        return seen;
    }
    // Several headers mean the same as one joined with commas, in order.
    let hops: Vec<&str> = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .collect();
    for hop in hops.iter().rev() {
        let parsed = hop
            .parse::<IpAddr>()
            .or_else(|_| hop.parse::<SocketAddr>().map(|s| s.ip()));
        // Nonsense from here on was written by the caller. Stop at the last
        // hop that made sense.
        let Ok(ip) = parsed else { break };
        seen = ip.to_canonical();
        if !is_trusted(seen) {
            break;
        }
    }
    seen
}

/// One IPv6 customer is handed at least a /64, so counting single addresses
/// would hand each of them billions of fresh budgets.
fn bucket(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            let net = u128::from(v6) >> 64 << 64;
            format!("{}/64", Ipv6Addr::from(net))
        }
    }
}

/// Set by `middleware` and overwritten on every request, so nothing a caller
/// sends under this name survives.
static CLIENT: HeaderName = HeaderName::from_static("x-hub-client");

pub fn client_ip(headers: &HeaderMap) -> String {
    headers.get(&CLIENT).and_then(|v| v.to_str().ok()).unwrap_or("unknown").to_string()
}

/// Works out who is calling before any handler asks, and tells refused
/// callers when to come back.
pub async fn middleware(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let peer = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    let who = match peer {
        Some(peer) => {
            let trusted = &state.cfg.trusted_proxies;
            if req.headers().contains_key("x-forwarded-for")
                && !trusted.iter().any(|n| n.contains(peer.to_canonical()))
            {
                warn_untrusted(peer);
            }
            bucket(resolve(peer, req.headers(), trusted))
        }
        // Only a router driven without a socket, which is to say a test.
        None => "unknown".to_string(),
    };
    let value = HeaderValue::from_str(&who).unwrap_or(HeaderValue::from_static("unknown"));
    req.headers_mut().insert(CLIENT.clone(), value);

    let (mut res, wait) = RETRY_AFTER
        .scope(Cell::new(60), async {
            let res = next.run(req).await;
            (res, RETRY_AFTER.with(Cell::get))
        })
        .await;
    if res.status() == StatusCode::TOO_MANY_REQUESTS {
        res.headers_mut().insert(header::RETRY_AFTER, wait.into());
    }
    res
}

/// A proxy missing from TRUSTED_PROXIES puts every visitor in one bucket,
/// which looks like "the store is randomly rate limiting everybody". Say so
/// once rather than leaving somebody to work that out.
fn warn_untrusted(peer: IpAddr) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        eprintln!(
            "[limits] {peer} sent X-Forwarded-For but is not in TRUSTED_PROXIES, so the header is \
             ignored. If that is your reverse proxy, add it, or all visitors share one limit."
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn xff(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for v in values {
            h.append("x-forwarded-for", v.parse().unwrap());
        }
        h
    }
    fn nets(list: &[&str]) -> Vec<Net> {
        list.iter().map(|s| Net::parse(s).unwrap()).collect()
    }
    fn who(peer: &str, header: &[&str], trusted: &[&str]) -> String {
        resolve(peer.parse().unwrap(), &xff(header), &nets(trusted)).to_string()
    }

    #[test]
    fn a_stranger_cannot_choose_their_own_address() {
        assert_eq!(who("203.0.113.9", &["1.1.1.1"], &["127.0.0.1"]), "203.0.113.9");
    }

    #[test]
    fn behind_a_proxy_the_address_the_proxy_saw_wins_over_the_one_claimed() {
        assert_eq!(who("127.0.0.1", &["1.1.1.1, 203.0.113.9"], &["127.0.0.1"]), "203.0.113.9");
        assert_eq!(who("127.0.0.1", &["1.1.1.1", "203.0.113.9"], &["127.0.0.1"]), "203.0.113.9");
        // Two proxies of ours in a row.
        assert_eq!(
            who("127.0.0.1", &["6.6.6.6, 203.0.113.9, 172.18.0.4"], &["127.0.0.1", "172.16.0.0/12"]),
            "203.0.113.9"
        );
    }

    #[test]
    fn a_missing_or_broken_header_falls_back_to_who_is_connected() {
        assert_eq!(who("127.0.0.1", &[], &["127.0.0.1"]), "127.0.0.1");
        assert_eq!(who("127.0.0.1", &["203.0.113.9, garbage"], &["127.0.0.1"]), "127.0.0.1");
    }

    #[test]
    fn mapped_and_ported_addresses_are_understood() {
        assert_eq!(who("::ffff:127.0.0.1", &["203.0.113.9:5123"], &["127.0.0.1"]), "203.0.113.9");
    }

    #[test]
    fn ranges_match_what_they_say() {
        let n = Net::parse("172.16.0.0/12").unwrap();
        assert!(n.contains("172.31.255.1".parse().unwrap()));
        assert!(!n.contains("172.32.0.1".parse().unwrap()));
        assert!(!n.contains("::1".parse().unwrap()));
        assert!(Net::parse("0.0.0.0/0").unwrap().contains("8.8.8.8".parse().unwrap()));
        assert!(Net::parse("fd00::/8").unwrap().contains("fd12::1".parse().unwrap()));
        for bad in ["", "proxy", "10.0.0.0/33", "10.0.0.0/x"] {
            assert!(Net::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn one_ipv6_network_is_one_caller() {
        let b = |s: &str| bucket(s.parse().unwrap());
        assert_eq!(b("2001:db8:1:2::1"), b("2001:db8:1:2:ffff::9"));
        assert_ne!(b("2001:db8:1:2::1"), b("2001:db8:1:3::1"));
    }

    #[test]
    fn a_sweep_forgets_only_what_no_longer_counts() {
        let mut map = Hits::new();
        let key = |r: &str| ("x".to_string(), r.to_string());
        map.insert(key("login"), vec![]);
        map.insert(key("review"), vec![Instant::now()]);
        sweep(&mut map);
        assert_eq!(map.keys().map(|k| k.1.as_str()).collect::<Vec<_>>(), ["review"]);
    }
}
