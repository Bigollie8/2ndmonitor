//! Answering "has this changed since I last asked?".
//!
//! Everything goes out with an ETag and `no-cache`, which does not mean "do
//! not store" but "ask first": an unchanged file costs one small 304, and one
//! that was replaced or taken down is noticed at the next request.

use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use sha2::{Digest, Sha256};
use std::io::Write;

pub fn etag_of(bytes: &[u8]) -> String {
    format!("\"{}\"", &hex::encode(Sha256::digest(bytes))[..32])
}

/// Weak comparison, as the HTTP specification asks for here: a proxy that
/// compresses on the way out marks the tag it passes on with `W/`.
fn unchanged(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .any(|tag| tag == "*" || tag.trim_start_matches("W/") == etag)
}

/// 304 when the caller already has it, otherwise the body.
pub fn respond(headers: &HeaderMap, etag: &str, mime: &str, body: impl FnOnce() -> Vec<u8>) -> Response {
    let mut res = if unchanged(headers, etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let mut res = body().into_response();
        if let Ok(mime) = HeaderValue::from_str(mime) {
            res.headers_mut().insert(header::CONTENT_TYPE, mime);
        }
        res
    };
    if let Ok(etag) = HeaderValue::from_str(etag) {
        res.headers_mut().insert(header::ETAG, etag);
    }
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    res
}

pub fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|part| {
            let mut bits = part.split(';').map(str::trim);
            bits.next().is_some_and(|name| name.eq_ignore_ascii_case("gzip"))
                // "gzip;q=0" is how a caller says it must not be used.
                && !bits.any(|q| q.strip_prefix("q=").is_some_and(|n| n.parse::<f32>() == Ok(0.0)))
        })
}

pub fn gzip(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut out = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    out.write_all(bytes)?;
    out.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(name: header::HeaderName, value: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(name, value.parse().unwrap());
        h
    }

    #[test]
    fn a_tag_matches_in_a_list_and_when_a_proxy_weakened_it() {
        let has = |v: &str| unchanged(&with(header::IF_NONE_MATCH, v), "\"abc\"");
        assert!(has("\"abc\""));
        assert!(has("W/\"abc\""));
        assert!(has("\"x\", \"abc\""));
        assert!(!has("\"abcd\""));
        assert!(!unchanged(&HeaderMap::new(), "\"abc\""));
    }

    #[test]
    fn gzip_only_for_those_who_ask() {
        let wants = |v: &str| accepts_gzip(&with(header::ACCEPT_ENCODING, v));
        assert!(wants("gzip"));
        assert!(wants("br, GZIP;q=0.8"));
        assert!(!wants("gzip;q=0"));
        assert!(!wants("br"));
        assert!(!accepts_gzip(&HeaderMap::new()));
    }
}
