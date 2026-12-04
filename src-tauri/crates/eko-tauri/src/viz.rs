//! The visualizer's own windows:
//! - the **pop-out** (`visualizer`): a normal, resizable window. Every change is announced
//!   to all windows as a `viz-window` event ("popout" | "closed").
//! - one window **per display** (`visualizer-m<i>`, the Displays menu), each in its own
//!   mode: **full** (full screen on that display) or **background** (borderless, exactly
//!   covering the display, kept behind every other window and ignoring the mouse — a live
//!   wallpaper; the opposite of always-on-top). Changes are announced as `viz-mirrors`.
//!
//! All render only the visualizer (see `src/main.tsx`) and stay frame-identical.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "visualizer";

#[derive(Default)]
pub struct VizWindow(Mutex<String>);

fn announce(app: &AppHandle, mode: &str) {
    *app.state::<VizWindow>().0.lock().unwrap() = mode.to_string();
    let _ = app.emit("viz-window", mode.to_string());
}

fn window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return Ok(w);
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("EKO Visualizer")
        .inner_size(960.0, 540.0)
        .min_inner_size(320.0, 180.0)
        .theme(Some(tauri::Theme::Dark))
        .visible(false);
    // macOS: no title bar strip over the picture, just the traffic lights floating on it
    // (the window drags from its top edge, see VizWindow.tsx).
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let w = builder.build().map_err(|e| e.to_string())?;
    let handle = app.clone();
    w.on_window_event(move |e| {
        if matches!(e, tauri::WindowEvent::Destroyed) {
            announce(&handle, "closed");
        }
    });
    Ok(w)
}

/// Open the pop-out visualizer window ("popout"), or "close" it.
///
/// Async on purpose: building a webview from a synchronous command deadlocks on Windows
/// (WebView2 needs the main thread the command would be blocking).
#[tauri::command]
pub async fn viz_window(app: AppHandle, mode: String) -> Result<(), String> {
    if mode == "close" {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.destroy();
        }
        announce(&app, "closed");
        return Ok(());
    }
    let w = window(&app)?;
    let e = |r: tauri::Result<()>| r.map_err(|e| e.to_string());
    e(w.show())?;
    e(w.set_focus())?;
    announce(&app, &mode);
    Ok(())
}

/// The pop-out window's current state ("popout" | "closed").
#[tauri::command]
pub fn viz_window_mode(app: AppHandle) -> String {
    let m = app.state::<VizWindow>().0.lock().unwrap().clone();
    if m.is_empty() || app.get_webview_window(LABEL).is_none() {
        "closed".into()
    } else {
        m
    }
}

/// Toggle full screen for the window that asks (the main window or the pop-out).
#[tauri::command]
pub fn viz_fullscreen(window: tauri::WebviewWindow, on: Option<bool>) -> Result<bool, String> {
    let next = on.unwrap_or(!window.is_fullscreen().unwrap_or(false));
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

/// Each display's visualizer mode ("full" | "background"); absent = off.
#[derive(Default)]
pub struct VizMirrors(Mutex<HashMap<usize, String>>);

/// One screen, for the visualizer's Displays menu.
#[derive(serde::Serialize)]
pub struct VizMonitor {
    index: usize,
    name: String,
    width: u32,
    height: u32,
    mirrored: bool,
    /// "off" | "full" | "background".
    mode: String,
}

/// A display and the mode wanted on it.
#[derive(serde::Deserialize)]
pub struct MirrorSpec {
    index: usize,
    mode: String,
}

const MIRROR: &str = "visualizer-m";

fn mirror_index(label: &str) -> Option<usize> {
    label.strip_prefix(MIRROR)?.parse().ok()
}

/// Every screen, and the visualizer's mode on it.
#[tauri::command]
pub fn viz_monitors(app: AppHandle) -> Vec<VizMonitor> {
    let on: Vec<usize> = app
        .webview_windows()
        .keys()
        .filter_map(|l| mirror_index(l))
        .collect();
    let modes = app.state::<VizMirrors>().0.lock().unwrap().clone();
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let mirrored = on.contains(&i);
            VizMonitor {
                index: i,
                name: m
                    .name()
                    .cloned()
                    .unwrap_or_else(|| format!("Display {}", i + 1)),
                width: m.size().width,
                height: m.size().height,
                mirrored,
                mode: if mirrored {
                    modes.get(&i).cloned().unwrap_or_else(|| "full".into())
                } else {
                    "off".into()
                },
            }
        })
        .collect()
}

/// Put a display's window into `mode`. Background covers the display exactly: no shadow
/// or frame (on Windows an undecorated window otherwise keeps a resize border and shadow
/// that leave the left / top edge uncovered), physical pixels, set again after showing
/// (moving onto a display with another scale factor rescales the first size).
fn apply_mode(w: &tauri::WebviewWindow, m: &tauri::Monitor, mode: &str) {
    let place = || {
        let _ = w.set_position(*m.position());
        let _ = w.set_size(*m.size());
    };
    if mode == "background" {
        let _ = w.set_fullscreen(false);
        let _ = w.set_always_on_top(false);
        let _ = w.set_decorations(false);
        let _ = w.set_shadow(false);
        let _ = w.set_resizable(false);
        place();
        let _ = w.set_always_on_bottom(true);
        let _ = w.set_ignore_cursor_events(true);
        let _ = w.set_skip_taskbar(true);
        let _ = w.set_visible_on_all_workspaces(true);
        let _ = w.show();
        place();
    } else {
        let _ = w.set_ignore_cursor_events(false);
        let _ = w.set_always_on_bottom(false);
        let _ = w.set_visible_on_all_workspaces(false);
        let _ = w.set_skip_taskbar(false);
        let _ = w.set_shadow(false);
        place();
        let _ = w.show();
        let _ = w.set_fullscreen(true);
    }
}

/// Show the visualizer on exactly these displays (indices from `viz_monitors`), each in
/// its own mode and window, all following the same preset. Async: see [`viz_window`].
#[tauri::command]
pub async fn viz_mirror(app: AppHandle, monitors: Vec<MirrorSpec>) -> Result<(), String> {
    let all = app.available_monitors().map_err(|e| e.to_string())?;
    let want: HashMap<usize, String> = monitors
        .into_iter()
        .filter(|s| s.index < all.len())
        .map(|s| {
            let mode = if s.mode == "background" {
                "background"
            } else {
                "full"
            };
            (s.index, mode.to_string())
        })
        .collect();
    for (label, w) in app.webview_windows() {
        if mirror_index(&label).is_some_and(|i| !want.contains_key(&i)) {
            let _ = w.destroy();
        }
    }
    let before = app.state::<VizMirrors>().0.lock().unwrap().clone();
    for (&i, mode) in &want {
        let m = &all[i];
        let label = format!("{MIRROR}{i}");
        if let Some(w) = app.get_webview_window(&label) {
            if before.get(&i) != Some(mode) {
                apply_mode(&w, m, mode);
            }
            continue;
        }
        let w = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .title("EKO Visualizer")
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .theme(Some(tauri::Theme::Dark))
            .visible(false)
            .build()
            .map_err(|e| e.to_string())?;
        apply_mode(&w, m, mode);
        let handle = app.clone();
        w.on_window_event(move |e| {
            if matches!(e, tauri::WindowEvent::Destroyed) {
                handle.state::<VizMirrors>().0.lock().unwrap().remove(&i);
                let _ = handle.emit("viz-mirrors", ());
            }
        });
    }
    *app.state::<VizMirrors>().0.lock().unwrap() = want;
    let _ = app.emit("viz-mirrors", ());
    Ok(())
}

/// Close the window that asks (a mirror closing itself: Esc or double-click).
#[tauri::command]
pub fn viz_close_self(window: tauri::WebviewWindow) {
    let _ = window.destroy();
}
