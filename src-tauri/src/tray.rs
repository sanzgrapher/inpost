//! "Keep running when the window is closed": a tray icon, so MCP stays up with the window hidden.
//! The icon exists only while the setting is on, and closing hides only while the icon exists,
//! so a desktop that can't show one never strands a hidden app.

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

const ID: &str = "main";

pub fn is_on(app: &AppHandle) -> bool {
    app.tray_by_id(ID).is_some()
}

pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
    if !on {
        app.remove_tray_by_id(ID);
        return Ok(());
    }
    if is_on(app) {
        return Ok(());
    }
    // The Linux library panics when libayatana-appindicator is not installed.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build(app)))
        .unwrap_or_else(|_| Err("libayatana-appindicator is not installed".into()))
        .map_err(|e| format!("Could not add a tray icon: {e}"))
}

fn build(app: &AppHandle) -> Result<(), String> {
    let name = if cfg!(debug_assertions) { "Inpost Dev" } else { "Inpost" };
    let item = |id: &str, text: String| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = item("open", format!("Open {name}"))
        .and_then(|open| Ok((open, item("quit", format!("Quit {name}"))?)))
        .and_then(|(open, quit)| Menu::with_items(app, &[&open, &quit]))
        .map_err(|e| e.to_string())?;
    let mut tray = TrayIconBuilder::with_id(ID)
        .tooltip(name)
        .menu(&menu)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_window(app),
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    // Windows convention: left click opens, right click is the menu.
    #[cfg(target_os = "windows")]
    {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        tray = tray.show_menu_on_left_click(false).on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show_window(tray.app_handle());
            }
        });
    }
    tray.build(app).map(|_| ()).map_err(|e| e.to_string())
}

pub fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
