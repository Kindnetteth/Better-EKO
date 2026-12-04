//! MIDI input for the visualizer's VJ board, and the board's own window.
//!
//! Every MIDI input on the system is opened (a controller plugged in later is picked up by
//! `midi_scan`); each channel message arrives in the web views as a `midi` event
//! `[status, data1, data2]`. Learning and mapping happen in the front end (see
//! `src/player/visualizer/vj.ts`). WebKit has no Web MIDI, hence this.

use std::sync::Mutex;

use midir::{Ignore, MidiInput, MidiInputConnection};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
pub struct Midi(Mutex<Vec<(String, MidiInputConnection<()>)>>);

/// (Re)open every MIDI input; returns their names.
#[tauri::command]
pub fn midi_scan(app: AppHandle) -> Result<Vec<String>, String> {
    let state = app.state::<Midi>();
    let mut conns = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let probe = MidiInput::new("EKO").map_err(|e| e.to_string())?;
    let ports = probe.ports();
    let names: Vec<String> = ports
        .iter()
        .filter_map(|p| probe.port_name(p).ok())
        .collect();
    // Already open and still there: keep. Gone: close.
    conns.retain(|(n, _)| names.contains(n));
    for port in &ports {
        let Ok(name) = probe.port_name(port) else {
            continue;
        };
        if conns.iter().any(|(n, _)| *n == name) {
            continue;
        }
        let Ok(mut input) = MidiInput::new("EKO") else {
            continue;
        };
        input.ignore(Ignore::All); // no sysex, clock or active sensing
        let handle = app.clone();
        if let Ok(c) = input.connect(
            port,
            "eko-vj",
            move |_, msg, _| {
                // Channel voice messages only (note on/off, CC); a running-status-free
                // 3-byte form is all the board needs.
                if msg.len() >= 3 && (0x80..0xF0).contains(&msg[0]) {
                    let _ = handle.emit("midi", [msg[0], msg[1], msg[2]]);
                }
            },
            (),
        ) {
            conns.push((name, c));
        }
    }
    Ok(conns.iter().map(|(n, _)| n.clone()).collect())
}

const VJ: &str = "vj";

/// Open (or bring forward) the VJ board window.
///
/// Async: building a webview from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn vj_window(app: AppHandle) -> Result<(), String> {
    let e = |r: tauri::Result<()>| r.map_err(|e| e.to_string());
    if let Some(w) = app.get_webview_window(VJ) {
        e(w.unminimize())?;
        e(w.show())?;
        return e(w.set_focus());
    }
    let builder = WebviewWindowBuilder::new(&app, VJ, WebviewUrl::App("index.html".into()))
        .title("EKO VJ Board")
        .inner_size(1000.0, 520.0)
        .min_inner_size(760.0, 420.0)
        .theme(Some(tauri::Theme::Dark));
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}
