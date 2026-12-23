//! Global shortcuts: keys that reach the hub while another app has the focus.
//!
//! The page owns the bindings (they are an ordinary saved setting) and pushes
//! the whole list; this module registers it with the OS and says which
//! shortcuts could not be taken. None ship assigned: a clash with a game or an
//! editor is worse than no shortcut.

use tauri::AppHandle;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Handled here rather than in the page, so it still works if the page is stuck.
const TOGGLE_HUB: &str = "toggleHub";

#[derive(serde::Deserialize)]
pub struct Binding {
    action: String,
    /// `Control+Alt+KeyP`: modifiers, then a KeyboardEvent.code.
    keys: String,
}

#[derive(serde::Serialize)]
pub struct Problem {
    action: String,
    message: String,
}

/// Parse a shortcut and refuse one that would swallow ordinary typing in every
/// other program. The page has stricter rules (state/globalHotkeys.ts); this is
/// the backstop for a hand-edited settings file.
fn parse(keys: &str) -> Result<Shortcut, String> {
    let shortcut: Shortcut = keys.parse().map_err(|_| "This shortcut is not one the system knows.".to_string())?;
    let spare_key = matches!(
        shortcut.key,
        Code::F13 | Code::F14 | Code::F15 | Code::F16 | Code::F17 | Code::F18
            | Code::F19 | Code::F20 | Code::F21 | Code::F22 | Code::F23 | Code::F24
    );
    if !spare_key && !shortcut.mods.intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER) {
        return Err("Add Ctrl, Alt or Win to this shortcut.".into());
    }
    Ok(shortcut)
}

/// Main thread only, see `set_global_hotkeys`.
fn apply(app: &AppHandle, bindings: Vec<Binding>) -> Vec<Problem> {
    let shortcuts = app.global_shortcut();
    if let Err(e) = shortcuts.unregister_all() {
        eprintln!("hotkeys: could not release the previous shortcuts: {e}");
    }
    let mut problems = Vec::new();
    for Binding { action, keys } in bindings {
        let id = action.clone();
        let result = parse(&keys).and_then(|shortcut| {
            shortcuts
                .on_shortcut(shortcut, move |app, _, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    if id == TOGGLE_HUB {
                        crate::tray::toggle_window(app);
                    } else {
                        crate::tray::emit_action(app, &id, None);
                    }
                })
                .map_err(|e| {
                    eprintln!("hotkeys: {keys} refused: {e}");
                    "Another program is already using this shortcut.".to_string()
                })
        });
        if let Err(message) = result {
            problems.push(Problem { action, message });
        }
    }
    problems
}

/// Replace every registered shortcut with `bindings`. Returns the ones the
/// system refused; an empty list releases them all.
///
/// The work runs on the main thread in one go. The plugin holds its table lock
/// while it waits for the main thread, and a key press takes that same lock on
/// the main thread, so calling it from here could deadlock the window.
#[tauri::command]
pub async fn set_global_hotkeys(app: AppHandle, bindings: Vec<Binding>) -> Result<Vec<Problem>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(apply(&handle, bindings));
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn understands_what_the_page_sends() {
        for keys in ["Control+Alt+KeyP", "Control+Shift+ArrowRight", "Alt+F9", "Super+Shift+Digit2", "Control+Alt+Backquote", "F13"] {
            assert!(parse(keys).is_ok(), "{keys}");
        }
    }

    #[test]
    fn refuses_keys_people_type_with() {
        for keys in ["KeyV", "Shift+KeyV", "F5", "Space", "", "Control+", "Control+Alt+Banana"] {
            assert!(parse(keys).is_err(), "{keys:?}");
        }
    }
}
