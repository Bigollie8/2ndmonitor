//! Shared state + configuration. Every optional capability is driven by an
//! env var and degrades gracefully when absent (see README):
//!   PORT               listen port (default 8787)
//!   BIND_ADDR          address to listen on (default 127.0.0.1, so nothing
//!                      outside the machine reaches it except via a proxy)
//!   TRUSTED_PROXIES    comma-separated addresses or ranges whose
//!                      X-Forwarded-For is believed (default: loopback)
//!   SERVER_DATA_DIR    sqlite db + signing key location (default ./data)
//!   EXPECTED_PUBKEY    public key the app pins; refuse to start with another
//!   ADMIN_TOKEN        bearer token for /admin — unset ⇒ admin endpoints 403
//!   ANTHROPIC_API_KEY  enables the AI review pipeline step
//!   SMTP_URL           reserved for a mail relay; unset ⇒ dev mode (links
//!                      returned in responses and logged)

use parking_lot::Mutex;
use rusqlite::Connection;
use std::sync::Arc;

#[derive(Clone)]
pub struct Config {
    pub port: u16,
    pub bind_addr: std::net::IpAddr,
    /// See limits.rs. Wrong in one direction it lets callers dodge every
    /// limit; in the other, all visitors share a single one.
    pub trusted_proxies: Vec<crate::limits::Net>,
    pub data_dir: std::path::PathBuf,
    /// See keys.rs.
    pub expected_pubkey: Option<String>,
    pub admin_token: Option<String>,
    pub anthropic_api_key: Option<String>,
    pub smtp_url: Option<String>,
    /// Opt-in ONLY. When true and no relay is configured, verification and
    /// reset tokens come back in the API response. See email.rs for why this
    /// is no longer the default.
    pub dev_email: bool,
    /// Absolute base the links in outbound mail are built from, e.g.
    /// "https://market.basedsecurity.net". No trailing slash.
    pub public_base_url: String,
    /// Envelope From for outbound mail.
    pub smtp_from: String,
}

impl Config {
    pub fn from_env() -> Self {
        Config {
            port: std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787),
            // A typo here must stop the server, not silently become a default
            // that is reachable from somewhere it should not be.
            bind_addr: std::env::var("BIND_ADDR")
                .unwrap_or_else(|_| "127.0.0.1".into())
                .trim()
                .parse()
                .expect("BIND_ADDR must be an IP address"),
            trusted_proxies: std::env::var("TRUSTED_PROXIES")
                .unwrap_or_else(|_| "127.0.0.0/8,::1".into())
                .split(',')
                .filter(|s| !s.trim().is_empty())
                .map(|s| crate::limits::Net::parse(s).unwrap_or_else(|e| panic!("TRUSTED_PROXIES: {e}")))
                .collect(),
            data_dir: std::env::var("SERVER_DATA_DIR").unwrap_or_else(|_| "./data".into()).into(),
            expected_pubkey: std::env::var("EXPECTED_PUBKEY").ok().filter(|s| !s.trim().is_empty()),
            admin_token: std::env::var("ADMIN_TOKEN").ok().filter(|s| !s.is_empty()),
            anthropic_api_key: std::env::var("ANTHROPIC_API_KEY").ok().filter(|s| !s.is_empty()),
            smtp_url: std::env::var("SMTP_URL").ok().filter(|s| !s.is_empty()),
            dev_email: std::env::var("DEV_EMAIL")
                .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                .unwrap_or(false),
            public_base_url: std::env::var("PUBLIC_BASE_URL")
                .unwrap_or_else(|_| "https://market.basedsecurity.net".into())
                .trim_end_matches('/')
                .to_string(),
            smtp_from: std::env::var("SMTP_FROM")
                .unwrap_or_else(|_| "no-reply@basedsecurity.net".into()),
        }
    }

    /// In-memory config for tests: admin token "test-admin", and dev email
    /// opted into EXPLICITLY via `dev_email: true`. That flag is what keeps
    /// the existing auth tests getting their token back now that the
    /// deployment default is to refuse — see email.rs.
    pub fn test() -> Self {
        Config {
            port: 0,
            bind_addr: std::net::Ipv4Addr::LOCALHOST.into(),
            trusted_proxies: vec![crate::limits::Net::parse("127.0.0.1").expect("loopback")],
            data_dir: std::env::temp_dir().join("hub-marketplace-test"),
            expected_pubkey: None,
            admin_token: Some("test-admin".into()),
            anthropic_api_key: None,
            smtp_url: None,
            dev_email: true,
            public_base_url: "https://market.test".into(),
            smtp_from: "no-reply@market.test".into(),
        }
    }
}

/// Signature over the review closure so tests can inject a canned reviewer.
pub type ReviewFn = Arc<dyn Fn(&str, &str, Option<&str>) -> Option<String> + Send + Sync>;

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub cfg: Config,
    /// (caller, route) -> hit timestamps within the window. See limits.rs.
    pub limiter: Arc<Mutex<crate::limits::Hits>>,
    /// The signed index as last built, and what makes it out of date.
    pub index: Arc<crate::index::IndexCache>,
    /// ed25519 signing key seed (32 bytes). Loaded/generated at startup.
    pub signing_seed: [u8; 32],
    /// AI reviewer: (manifest, code, prev_code) -> ai_report JSON. None = skip.
    pub review_fn: Option<ReviewFn>,
}
