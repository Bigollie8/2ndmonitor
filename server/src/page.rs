//! The few HTML pages this server renders itself: the admin review queue, the
//! password reset form, and the "address confirmed" page.
//!
//! All of them go through `html_page`, so none can be served without the
//! security headers. The policy names the page's own inline script and style
//! by hash and allows nothing else: even if untrusted text ever reached the
//! markup, a browser would refuse to run it. A consequence worth knowing
//! before editing a page: inline `onclick="..."` attributes and `style="..."`
//! attributes are blocked too. Use addEventListener and a class.

use axum::http::{header, HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use sha2::{Digest, Sha256};

fn csp_hash(source: &str) -> String {
    let digest = Sha256::digest(source.as_bytes());
    format!("'sha256-{}'", base64::engine::general_purpose::STANDARD.encode(digest))
}

/// `title`, `css`, `body` and `js` must be compile-time text, never anything a
/// caller supplied. `js` may be empty.
pub fn html_page(
    status: StatusCode,
    title: &'static str,
    css: &'static str,
    body: &'static str,
    js: &'static str,
) -> Response {
    let csp = format!(
        "default-src 'none'; script-src {}; style-src {}; img-src data:; connect-src 'self'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        if js.is_empty() { "'none'".to_string() } else { csp_hash(js) },
        csp_hash(css),
    );
    let script = if js.is_empty() { String::new() } else { format!("<script>{js}</script>") };
    let html = format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>{title}</title>\n<style>{css}</style></head><body>\n{body}\n{script}</body></html>"
    );
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8".to_string()),
            (header::CONTENT_SECURITY_POLICY, csp),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::X_FRAME_OPTIONS, "DENY".to_string()),
            // The reset page carries a live token in its own address.
            (header::REFERRER_POLICY, "no-referrer".to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
            (HeaderName::from_static("cross-origin-opener-policy"), "same-origin".to_string()),
        ],
        html,
    )
        .into_response()
}
