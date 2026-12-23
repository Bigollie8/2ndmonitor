//! The browser tile: one native child webview showing real web pages inside the
//! visualizer tile. The page places, hides and closes it through the webview
//! API (src/state/browserWebview.ts); it is created here because only Rust can
//! watch where it navigates and give it a profile of its own.

use parking_lot::Mutex;
use serde::Serialize;
use std::time::Duration;
use tauri::{
    webview::WebviewBuilder, AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager,
    Runtime, Url, Webview, WebviewUrl,
};

/// `WEBVIEW_LABEL` in browserWebview.ts.
const LABEL: &str = "browser-tile";
/// macOS keeps profiles by id instead of by folder. Changing it signs everyone out.
const DATA_STORE: [u8; 16] = *b"hub-browser-tile";

/// The address the tile was opened with, to return to after signing out.
static START: Mutex<Option<Url>> = Mutex::new(None);

/// Which page the tile is on, for the bar above it.
#[derive(Clone, Serialize)]
struct Page {
    host: String,
    secure: bool,
}

fn page_of(url: &Url) -> Option<Page> {
    let secure = url.scheme() == "https";
    if !secure && url.scheme() != "http" {
        return None;
    }
    // As the URL parser writes it: a lookalike in other letters reads xn--...
    Some(Page { host: url.host_str()?.to_string(), secure })
}

/// Names under .localhost are how WebView2 addresses the app itself, its command
/// channel and the visualizer sandbox. Plain localhost is somebody's own server.
fn is_app_host(url: &Url) -> bool {
    url.host_str().is_some_and(|h| h.trim_end_matches('.').ends_with(".localhost"))
}

/// Every navigation, and on macOS those of frames inside the page too, which is
/// why the schemes pages build frames from are let through.
fn may_navigate(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => !is_app_host(url),
        "about" | "blob" | "data" => true,
        _ => false,
    }
}

/// Bookmarks are typed by the user but also arrive in imported settings.
fn parse_start(url: &str) -> Result<Url, String> {
    Url::parse(url.trim())
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https") && !is_app_host(u))
        .ok_or_else(|| "Only http:// and https:// addresses can be opened here".into())
}

/// Apart from the app's own profile, so that signing out of the sites cannot
/// take the app's notes and settings with it.
fn profile_dir<R: Runtime>(app: &AppHandle<R>) -> Result<std::path::PathBuf, String> {
    app.path().app_local_data_dir().map(|d| d.join("browser-tile")).map_err(|e| e.to_string())
}

fn builder<R: Runtime>(app: &AppHandle<R>, url: Url) -> Result<WebviewBuilder<R>, String> {
    Ok(WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        .data_directory(profile_dir(app)?)
        .data_store_identifier(DATA_STORE)
        .on_navigation(may_navigate))
}

#[tauri::command]
pub async fn browser_tile_open<R: Runtime>(
    app: AppHandle<R>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let start = parse_start(&url)?;
    *START.lock() = Some(start.clone());
    let builder = builder(&app, start)?.on_page_load(|webview, load| {
        if let Some(page) = page_of(load.url()) {
            let _ = webview.app_handle().emit_to(EventTarget::webview("main"), "browser-tile:page", page);
        }
    });
    app.get_window("main")
        .ok_or("main window not found")?
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// For when the page that owned the tile is going away and cannot close it: the
/// tile would stay on top of the new page, which could then not open its own.
pub fn close_leftover<R: Runtime>(app: &AppHandle<R>) {
    if let Some(tile) = app.get_webview(LABEL) {
        let _ = tile.close();
    }
}

/// The buttons in the bar: back, reload, or open the page in the user's browser.
#[tauri::command]
pub async fn browser_tile_go<R: Runtime>(app: AppHandle<R>, action: String) -> Result<(), String> {
    let webview = app.get_webview(LABEL).ok_or("no page is open")?;
    match action.as_str() {
        "back" => webview.eval("history.back()").map_err(|e| e.to_string()),
        "reload" => webview.reload().map_err(|e| e.to_string()),
        "external" => {
            let url = webview.url().map_err(|e| e.to_string())?;
            tauri::async_runtime::spawn_blocking(move || crate::external_url::open(url.as_str()))
                .await
                .map_err(|e| e.to_string())?
        }
        _ => Err("unknown action".into()),
    }
}

/// Forget every sign-in and all site data of the browser tile.
#[tauri::command]
pub async fn browser_tile_sign_out<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let tile = match app.get_webview(LABEL) {
        Some(webview) => clear_open(&app, webview).await,
        None => clear_closed(app.clone()).await,
    };
    // Whatever became of the other one, clear both.
    let old = clear_old_profile(&app);
    tile.and(old)
}

/// Until 0.9.23 the tile shared the app's profile, and those cookies are still
/// there. The app itself uses none.
fn clear_old_profile<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let Some(main) = app.get_webview("main") else { return Ok(()) };
    let mut result = Ok(());
    for cookie in main.cookies().map_err(|e| e.to_string())? {
        result = result.and(main.delete_cookie(cookie).map_err(|e| e.to_string()));
    }
    result
}

async fn pause(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_millis(ms))).await;
}

/// The page leaves first, or it could write its session back while it is cleared.
async fn clear_open<R: Runtime>(app: &AppHandle<R>, webview: Webview<R>) -> Result<(), String> {
    webview.navigate(blank()?).map_err(|e| e.to_string())?;
    let mut left = false;
    for _ in 0..30 {
        pause(100).await;
        left = webview.url().is_ok_and(|u| u.scheme() == "about");
        if left {
            break;
        }
    }
    let cleared = clear_and_wait(&webview).await;
    // The tile may have been closed or given another address meanwhile.
    let start = START.lock().clone();
    if let (Some(webview), Some(start)) = (app.get_webview(LABEL), start) {
        webview.navigate(start).map_err(|e| e.to_string())?;
    }
    cleared?;
    if left { Ok(()) } else { Err("The page did not close".into()) }
}

fn blank() -> Result<Url, String> {
    Url::parse("about:blank").map_err(|e| e.to_string())
}

/// Tauri's own call returns before the data is gone, so ask WebView2 directly.
#[cfg(windows)]
async fn clear_and_wait<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    webview
        .with_webview(move |native| unsafe {
            use webview2_com::{ClearBrowsingDataCompletedHandler, Microsoft::Web::WebView2::Win32::*};
            use webview_windows_core::Interface;
            let done = tx.clone();
            let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                let _ = done.send(result.map_err(|e| e.to_string()));
                Ok(())
            }));
            let started = native
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_13>())
                .and_then(|core| core.Profile())
                .and_then(|profile| profile.cast::<ICoreWebView2Profile2>())
                .and_then(|profile| profile.ClearBrowsingDataAll(&handler));
            if let Err(e) = started {
                let _ = tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(20)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "Clearing did not finish".to_string())?
}

/// Here it does not say when it is done, so allow it a moment.
#[cfg(not(windows))]
async fn clear_and_wait<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    webview.clear_all_browsing_data().map_err(|e| e.to_string())?;
    pause(2000).await;
    Ok(())
}

#[cfg(windows)]
async fn clear_closed<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let dir = profile_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        // The browser process holds its files for a moment after the tile closes.
        for _ in 0..10 {
            match std::fs::remove_dir_all(&dir) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    std::thread::sleep(Duration::from_millis(500));
                }
                _ => return Ok(()),
            }
        }
        Err("The browser is still closing. Try again in a moment".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Elsewhere only a webview can reach its data, so open one out of sight.
#[cfg(not(windows))]
async fn clear_closed<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let webview = app
        .get_window("main")
        .ok_or("main window not found")?
        .add_child(builder(&app, blank()?)?, LogicalPosition::new(-10.0, -10.0), LogicalSize::new(1.0, 1.0))
        .map_err(|e| e.to_string())?;
    let cleared = clear_and_wait(&webview).await;
    let _ = webview.close();
    cleared
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn only_web_addresses_can_be_opened() {
        for ok in ["https://www.netflix.com", " http://192.168.1.5:32400/web ", "http://localhost:8096"] {
            assert!(parse_start(ok).is_ok(), "{ok}");
        }
        for bad in [
            "javascript:alert(1)", "file:///C:/Windows", "data:text/html,x", "netflix.com", "", "about:blank",
            "http://vizsandbox.localhost/", "http://ipc.localhost/secret_get", "http://TAURI.localhost./", "tauri://localhost",
        ] {
            assert!(parse_start(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_page_cannot_leave_for_the_app_or_another_program() {
        for ok in ["https://example.com/", "about:blank", "about:srcdoc", "blob:https://example.com/1", "data:text/html,x"] {
            assert!(may_navigate(&url(ok)), "{ok}");
        }
        for bad in ["http://ipc.localhost/x", "http://tauri.localhost/", "vizsandbox://localhost/", "file:///etc", "ms-settings:x", "javascript:1"] {
            assert!(!may_navigate(&url(bad)), "{bad}");
        }
    }

    #[test]
    fn the_bar_gets_the_real_host() {
        let p = page_of(&url("https://example.com@login.evil.example/x")).unwrap();
        assert_eq!((p.host.as_str(), p.secure), ("login.evil.example", true));
        assert_eq!(page_of(&url("https://nеtflix.com/")).unwrap().host, "xn--ntflix-3of.com", "a Cyrillic e");
        assert!(!page_of(&url("http://example.com/")).unwrap().secure);
        assert!(page_of(&url("about:blank")).is_none());
    }
}
