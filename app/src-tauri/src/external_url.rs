//! The one way this app hands a URL to the system browser or mail client.
//!
//! No command shell is involved on any platform. `cmd /C start "" <url>` was
//! used here until 0.9.23: Rust only quotes an argument that contains
//! whitespace, so a normal URL reached cmd.exe bare and everything after the
//! first `&` ran as a second command. Link URLs come from feeds and
//! marketplace tile responses, so that was remote code execution on click.
//! Do not reintroduce a shell and do not try to escape for one.

/// Parse and check a URL, returning the parser's own serialisation of it (what
/// gets launched). http, https and mailto only.
pub fn normalize(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty URL".into());
    }
    // Checked before parsing because the URL parser silently drops tabs and
    // newlines. Quotes matter after the launch too: Windows substitutes the
    // URL into the browser's registered command line between quotes. Refuse
    // rather than repair.
    if trimmed.contains('"') || trimmed.chars().any(char::is_control) {
        return Err("URL must not contain quotes, newlines, or control characters".into());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|e| format!("invalid URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err("URL must start with http://, https://, or mailto:".into());
    }
    Ok(parsed.into())
}

/// Open a URL in the user's default browser (or mail client). Can block while
/// the shell resolves the handler, so keep it off the window thread.
pub fn open(raw: &str) -> Result<(), String> {
    launch(&normalize(raw)?)
}

#[cfg(windows)]
fn launch(url: &str) -> Result<(), String> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        // NOASYNC: the calling worker thread has no message loop, so the
        // launch must finish before the call returns.
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: w!("open"),
        lpFile: PCWSTR(wide.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe {
        // Shell handlers may be COM objects. A failure here means the thread
        // is already initialised in another mode, which works too; only a
        // success is ours to balance.
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let result = ShellExecuteExW(&mut info);
        if com.is_ok() {
            CoUninitialize();
        }
        result.map_err(|e| format!("failed to launch browser: {e}"))
    }
}

/// `open` / `xdg-open` take the URL as a single argument with no shell in
/// between. The spawn error is propagated: a silently ignored NotFound is how
/// "every link does nothing, with no error anywhere" happens.
#[cfg(not(windows))]
fn launch(url: &str) -> Result<(), String> {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener)
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to launch browser: {e}"))
}

#[cfg(test)]
mod tests {
    use super::normalize;

    #[test]
    fn shell_metacharacters_arrive_whole() {
        for url in [
            "https://x.test/a?b=1&c=2&d=%20e",
            "http://x.test/&calc.exe",
            "https://x.test/a?b=1|2^3",
            "https://www.youtube.com/watch?v=abc&t=42s",
        ] {
            assert_eq!(normalize(url).unwrap(), url);
        }
    }

    #[test]
    fn the_parsed_scheme_decides() {
        assert_eq!(normalize("  HTTPS://X.test/a ").unwrap(), "https://x.test/a");
        assert_eq!(normalize("mailto:a@b.test?subject=x&body=y").unwrap(), "mailto:a@b.test?subject=x&body=y");
        for bad in ["", "   ", "javascript:alert(1)", "ftp://x", "file:///C:/Windows/notepad.exe",
                    r"C:\Windows\notepad.exe", "calc.exe", "https://"] {
            assert!(normalize(bad).is_err(), "{bad:?} must be refused");
        }
    }

    #[test]
    fn quotes_and_control_characters_are_refused() {
        assert!(normalize(r#"http://x/a" & powershell -enc AAAA & ""#).unwrap_err().contains("quotes"));
        assert!(normalize("http://x/a\u{0007}b").unwrap_err().contains("control"));
        assert!(normalize("http://x/a\nb").is_err());
        assert!(normalize("http://x/a\rb").is_err());
        assert!(normalize("java\tscript:alert(1)").is_err());
    }

    /// Every link affordance goes through this module, and nothing in the app
    /// starts a command shell.
    #[test]
    fn no_source_file_spawns_a_command_shell() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut pending = vec![dir];
        while let Some(dir) = pending.pop() {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    pending.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let source = std::fs::read_to_string(&path).unwrap().to_ascii_lowercase();
                    for shell in ["cmd", "cmd.exe", "powershell", "powershell.exe"] {
                        let needle = format!("command::new(\"{shell}\")");
                        assert!(!source.contains(&needle), "{} spawns {shell}", path.display());
                    }
                }
            }
        }
    }
}
