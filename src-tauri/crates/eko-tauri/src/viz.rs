//! The visualizer's own window: **pop-out** (a normal, resizable window, e.g. for a second
//! screen) or **background** (borderless, covering the screen, kept behind every other
//! window and ignoring the mouse, so it sits on the desktop like a live wallpaper).
//!
//! Both use the same `visualizer` webview, which renders only the visualizer (see
//! `src/main.tsx`). Every change is announced to all windows as a `viz-window` event
//! ("popout" | "background" | "closed") so the main window's controls stay in sync.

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

/// Open the visualizer window as "popout" or "background", or "close" it.
#[tauri::command]
pub fn viz_window(app: AppHandle, mode: String) -> Result<(), String> {
    if mode == "close" {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.destroy();
        }
        announce(&app, "closed");
        return Ok(());
    }
    let w = window(&app)?;
    let e = |r: tauri::Result<()>| r.map_err(|e| e.to_string());
    if mode == "background" {
        // The screen the main window is on.
        let monitor = app
            .get_webview_window("main")
            .and_then(|m| m.current_monitor().ok().flatten())
            .or_else(|| w.primary_monitor().ok().flatten());
        // Each step is best-effort: a platform that lacks one (e.g. no taskbar) still gets
        // the rest, rather than an error and no background at all.
        let _ = w.set_fullscreen(false);
        let _ = w.set_decorations(false);
        let _ = w.set_resizable(false);
        if let Some(m) = monitor {
            let _ = w.set_position(*m.position());
            let _ = w.set_size(*m.size());
        }
        let _ = w.set_always_on_top(false);
        let _ = w.set_always_on_bottom(true);
        let _ = w.set_ignore_cursor_events(true);
        let _ = w.set_skip_taskbar(true);
        let _ = w.set_visible_on_all_workspaces(true);
        e(w.show())?;
    } else {
        let was_background = *app.state::<VizWindow>().0.lock().unwrap() == "background";
        let _ = w.set_ignore_cursor_events(false);
        let _ = w.set_always_on_bottom(false);
        let _ = w.set_visible_on_all_workspaces(false);
        let _ = w.set_skip_taskbar(false);
        let _ = w.set_decorations(true);
        let _ = w.set_resizable(true);
        if was_background {
            let _ = w.set_size(tauri::LogicalSize::new(960.0, 540.0));
            let _ = w.center();
        }
        e(w.show())?;
        e(w.set_focus())?;
    }
    announce(&app, &mode);
    Ok(())
}

/// The visualizer window's current mode ("popout" | "background" | "closed").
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
