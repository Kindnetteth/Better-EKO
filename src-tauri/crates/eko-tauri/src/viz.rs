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

/// Each display's visualizer: its mode ("full" | "background") and the generation of its
/// window (a mode change opens a fresh window; see `viz_mirror`). Absent = off.
#[derive(Default)]
pub struct VizMirrors(Mutex<HashMap<usize, (String, u32)>>);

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

/// "visualizer-m<display>g<generation>" → display.
fn mirror_index(label: &str) -> Option<usize> {
    let rest = label.strip_prefix(MIRROR)?;
    rest.split('g').next()?.parse().ok()
}

/// Every screen, and the visualizer's mode on it.
#[tauri::command]
pub fn viz_monitors(app: AppHandle) -> Vec<VizMonitor> {
    let modes = app.state::<VizMirrors>().0.lock().unwrap().clone();
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, m)| VizMonitor {
            index: i,
            name: m
                .name()
                .cloned()
                .unwrap_or_else(|| format!("Display {}", i + 1)),
            width: m.size().width,
            height: m.size().height,
            mirrored: modes.contains_key(&i),
            mode: modes
                .get(&i)
                .map(|(m, _)| m.clone())
                .unwrap_or_else(|| "off".into()),
        })
        .collect()
}

/// Cover the display exactly, in physical pixels.
fn place(w: &tauri::WebviewWindow, m: &tauri::Monitor) {
    let _ = w.set_position(*m.position());
    let _ = w.set_size(*m.size());
}

/// Show a fresh display window in `mode`. Each mode gets its own window rather than
/// switching one in place: macOS crashes taking a window that is visible on every Space to
/// full screen, and a clean window can't inherit a frame, shadow or level from the other
/// mode. Background covers the display exactly — no shadow or frame (on Windows an
/// undecorated window otherwise keeps a resize border and shadow that leave the left / top
/// edge uncovered) — and is placed again once shown, because macOS and Windows may adjust a
/// window's first frame (scale factor, menu bar) as it appears.
fn open_display(
    app: &AppHandle,
    i: usize,
    gen: u32,
    m: &tauri::Monitor,
    mode: &str,
) -> Result<tauri::WebviewWindow, String> {
    let scale = m.scale_factor();
    let pos = m.position().to_logical::<f64>(scale);
    let size = m.size().to_logical::<f64>(scale);
    let label = format!("{MIRROR}{i}g{gen}");
    let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("EKO Visualizer")
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .position(pos.x, pos.y)
        .inner_size(size.width, size.height)
        .theme(Some(tauri::Theme::Dark))
        .visible(false);
    if mode == "background" {
        b = b
            .always_on_bottom(true)
            .skip_taskbar(true)
            .visible_on_all_workspaces(true);
    }
    let w = b.build().map_err(|e| e.to_string())?;
    place(&w, m);
    if mode == "background" {
        let _ = w.set_ignore_cursor_events(true);
        let _ = w.show();
        place(&w, m);
        // And once more after the window server has settled it.
        let (w2, m2) = (w.clone(), m.clone());
        std::thread::spawn(move || {
            for ms in [120, 500] {
                std::thread::sleep(std::time::Duration::from_millis(ms));
                place(&w2, &m2);
            }
        });
    } else {
        let _ = w.show();
        // macOS: "simple" full screen — covers the display, menu bar and Dock included,
        // without a Space of its own. Native full screen there takes Esc to leave (leaving a
        // small window behind) and closing it leaves an empty Space.
        #[cfg(target_os = "macos")]
        let _ = w.set_simple_fullscreen(true);
        #[cfg(not(target_os = "macos"))]
        let _ = w.set_fullscreen(true);
        let _ = w.set_focus();
    }
    Ok(w)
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
    let state = app.state::<VizMirrors>();
    let before = state.0.lock().unwrap().clone();
    // Close displays switched off or to another mode.
    for (label, w) in app.webview_windows() {
        if let Some(i) = mirror_index(&label) {
            let keep = matches!((before.get(&i), want.get(&i)), (Some((a, _)), Some(b)) if a == b);
            if !keep {
                let _ = w.destroy();
            }
        }
    }
    let mut next: HashMap<usize, (String, u32)> = HashMap::new();
    for (&i, mode) in &want {
        if let Some((m, g)) = before.get(&i) {
            if m == mode {
                next.insert(i, (m.clone(), *g));
                continue;
            }
        }
        let gen = before.get(&i).map_or(0, |(_, g)| g + 1);
        let w = open_display(&app, i, gen, &all[i], mode)?;
        let handle = app.clone();
        w.on_window_event(move |e| {
            if matches!(e, tauri::WindowEvent::Destroyed) {
                // Only if this window is still the display's (not replaced by a new mode).
                let st = handle.state::<VizMirrors>();
                let mut map = st.0.lock().unwrap();
                if map.get(&i).is_some_and(|(_, g)| *g == gen) {
                    map.remove(&i);
                }
                drop(map);
                let _ = handle.emit("viz-mirrors", ());
            }
        });
        next.insert(i, (mode.clone(), gen));
    }
    *state.0.lock().unwrap() = next;
    let _ = app.emit("viz-mirrors", ());
    Ok(())
}

/// Close the window that asks (a mirror closing itself: Esc or double-click).
#[tauri::command]
pub fn viz_close_self(window: tauri::WebviewWindow) {
    let _ = window.destroy();
}
