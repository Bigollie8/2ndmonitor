//! The browser half of an OAuth sign-in, shared by Spotify and Discord: open
//! the authorize page, then wait on a loopback port for the redirect.
//!
//! Both services show their own error page for a mistyped app ID and never
//! redirect back, so the wait must be cancellable and must end with a message
//! that names the likely cause.

use base64::Engine;
use rand::RngCore;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Sentinel error for a user-initiated cancel: the caller resets its state
/// WITHOUT surfacing an error message (cancelling is not a failure).
pub const CANCELLED: &str = "__connect_cancelled__";

/// Leaves room for a real login with a password manager and a second factor;
/// the Cancel button covers the impatient path.
const DEADLINE: Duration = Duration::from_secs(120);

/// A random `state` value. Only a redirect that carries it back is ours; any
/// other page can make the browser request the loopback port.
pub fn random_state() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub fn open_browser(url: &str) -> Result<(), String> {
    // Avoid `cmd /C start ...`: cmd interprets `&` as a command separator,
    // which silently strips everything after the first `&` in our query
    // string (client_id, redirect_uri, etc. all get lost). rundll32 isn't a
    // shell, so the URL is passed through to the default browser intact.
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let mut cmd = Command::new("xdg-open");
    cmd.arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open your browser: {e}"))
}

/// Bind the redirect port. Done before the browser opens, so a port conflict
/// is reported instead of stranding the user on a page that cannot return.
pub fn listen(port: u16) -> Result<tiny_http::Server, String> {
    tiny_http::Server::http(("127.0.0.1", port)).map_err(|e| {
        format!("Port {port} is in use by another program, so the sign-in cannot return here ({e})")
    })
}

#[derive(Debug, PartialEq)]
enum Callback {
    Code(String),
    Refused(String),
    /// Favicon fetches, and anything without our `state`.
    Stray,
}

fn parse_callback(url: &str, state: &str) -> Callback {
    if query_value(url, "state").as_deref() != Some(state) {
        return Callback::Stray;
    }
    if let Some(code) = query_value(url, "code").filter(|c| !c.is_empty()) {
        return Callback::Code(code);
    }
    match query_value(url, "error") {
        Some(e) => Callback::Refused(e),
        None => Callback::Stray,
    }
}

/// Block until the redirect arrives, the user cancels or the deadline passes.
/// `no_answer` is the timeout message. Waits in short slices so a cancel
/// lands promptly.
pub fn wait_for_code(
    server: &tiny_http::Server,
    service: &str,
    state: &str,
    cancel: &AtomicBool,
    no_answer: &str,
) -> Result<String, String> {
    let deadline = Instant::now() + DEADLINE;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(no_answer.into());
        }
        let request = match server.recv_timeout(remaining.min(Duration::from_millis(500))) {
            Ok(Some(r)) => r,
            Ok(None) => continue,
            Err(e) => return Err(format!("The sign-in listener stopped: {e}. Try again.")),
        };
        match parse_callback(request.url(), state) {
            Callback::Code(code) => {
                reply(request, &format!("{service} connected"), "You can close this tab.");
                return Ok(code);
            }
            Callback::Refused(e) => {
                reply(request, &format!("{service} was not connected"), "You can close this tab and try again.");
                return Err(if e == "access_denied" {
                    format!("{service} sign-in was declined in the browser.")
                } else {
                    format!("{service} refused the sign-in ({e}).")
                });
            }
            Callback::Stray => {
                let _ = request.respond(tiny_http::Response::empty(404));
            }
        }
    }
}

/// Fixed text only: nothing from the request is echoed into the page.
fn reply(request: tiny_http::Request, heading: &str, text: &str) {
    let body = format!(
        "<!doctype html><html><body style=\"font-family:system-ui;padding:40px;background:#06070a;color:#eee\"><h2>{heading}</h2><p>{text}</p><script>setTimeout(()=>window.close(),1500)</script></body></html>"
    );
    let response = tiny_http::Response::from_data(body.into_bytes()).with_header(
        tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..])
            .unwrap(),
    );
    let _ = request.respond(response);
}

fn query_value(url: &str, key: &str) -> Option<String> {
    let q = url.split_once('?')?.1;
    q.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (k == key).then(|| percent_decode(&v.replace('+', " ")))
    })
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_redirect_must_carry_our_state() {
        assert_eq!(parse_callback("/callback?code=abc&state=s1", "s1"), Callback::Code("abc".into()));
        assert_eq!(parse_callback("/callback?code=abc&state=other", "s1"), Callback::Stray);
        assert_eq!(parse_callback("/callback?code=abc", "s1"), Callback::Stray);
        assert_eq!(parse_callback("/callback?error=access_denied", "s1"), Callback::Stray);
        assert_eq!(parse_callback("/favicon.ico", "s1"), Callback::Stray);
    }

    #[test]
    fn errors_and_escapes_are_read() {
        assert_eq!(
            parse_callback("/callback?error=access_denied&state=s1", "s1"),
            Callback::Refused("access_denied".into())
        );
        assert_eq!(
            parse_callback("/callback?state=s1&code=a%2Fb%3D", "s1"),
            Callback::Code("a/b=".into())
        );
        assert_eq!(parse_callback("/callback?code=&state=s1", "s1"), Callback::Stray);
    }

    #[test]
    fn a_cancel_ends_the_wait_at_once() {
        let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
        let cancel = AtomicBool::new(true);
        let r = wait_for_code(&server, "Test", "s", &cancel, "no answer");
        assert_eq!(r, Err(CANCELLED.to_string()));
    }
}
