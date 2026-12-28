//! Inpost draws its own title bar. This fits it to the desktop: which buttons do something there,
//! and no second bar on top.

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Buttons {
    /// The system draws its own (macOS traffic lights).
    native: bool,
    minimize: bool,
    maximize: bool,
}

/// `desktop` is XDG_CURRENT_DESKTOP. Tiling compositors ignore these requests from apps.
fn buttons_for(os: &str, desktop: &str) -> Buttons {
    let desktop = desktop.to_ascii_lowercase();
    let is = |names: &[&str]| os == "linux" && desktop.split(':').any(|d| names.contains(&d));
    Buttons {
        native: os == "macos",
        minimize: !is(&["hyprland", "niri", "sway", "i3"]),
        maximize: !is(&["sway", "i3"]),
    }
}

#[tauri::command]
pub fn window_buttons() -> Buttons {
    buttons_for(
        std::env::consts::OS,
        &std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default(),
    )
}

#[tauri::command(async)]
pub fn toggle_maximize(window: tauri::Window) -> Result<(), String> {
    // Hyprland tells every window it is maximized already, so asking through the toolkit does nothing.
    #[cfg(target_os = "linux")]
    if on_hyprland() {
        let lua = format!(
            r#"hl.dispatch(hl.dsp.window.fullscreen({{ mode = "maximized", action = "toggle", window = "pid:{}" }}))"#,
            std::process::id()
        );
        // Before 0.55 there is no Lua.
        return if hyprctl(&["eval", &lua]) || hyprctl(&["dispatch", "fullscreen", "1"]) {
            Ok(())
        } else {
            Err("Hyprland did not accept the maximize request".into())
        };
    }
    let result = if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
    } else {
        window.maximize()
    };
    result.map_err(|e| e.to_string())
}

/// Hyprland's hyprbars plugin adds a title bar to every floating window, including ones that draw
/// their own, and only a window rule turns it off. The rule is limited to Inpost and replaces
/// itself. A config reload drops it, so this runs whenever the window gets focus.
#[cfg(target_os = "linux")]
pub fn hide_hyprland_bar() {
    if on_hyprland() {
        std::thread::spawn(|| {
            hyprctl(&[
                "eval",
                r#"if hl.plugin and hl.plugin.hyprbars then hl.window_rule({ name = "inpost-own-titlebar", match = { class = "^inpost$" }, ["hyprbars:no_bar"] = true }) end"#,
            ])
        });
    }
}

#[cfg(target_os = "linux")]
fn on_hyprland() -> bool {
    std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some()
}

/// hyprctl exits 0 even when it refuses, and prints "ok" when it worked.
#[cfg(target_os = "linux")]
fn hyprctl(args: &[&str]) -> bool {
    std::process::Command::new("hyprctl")
        .args(args)
        .output()
        .is_ok_and(|o| o.stdout.trim_ascii() == b"ok")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_only_buttons_that_work() {
        let b = |native, minimize, maximize| Buttons { native, minimize, maximize };
        assert_eq!(buttons_for("windows", ""), b(false, true, true));
        assert_eq!(buttons_for("macos", ""), b(true, true, true));
        assert_eq!(buttons_for("linux", "ubuntu:GNOME"), b(false, true, true));
        assert_eq!(buttons_for("linux", "KDE"), b(false, true, true));
        assert_eq!(buttons_for("linux", "Hyprland"), b(false, false, true));
        assert_eq!(buttons_for("linux", "sway"), b(false, false, false));
    }
}
