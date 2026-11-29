//! Export a song with the current sound (see `eko_core::export`). Each export runs on its
//! own thread, apart from playback, and reports `export-progress` events.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use eko_core::export::{self, ExportRequest};
use eko_core::player::{ItemMedia, SourceResolver};
use tauri::{AppHandle, Emitter, Manager};

use crate::player::AppResolver;

static NEXT_ID: AtomicU32 = AtomicU32::new(1);
fn jobs() -> &'static Mutex<HashMap<u32, Arc<AtomicBool>>> {
    static J: std::sync::OnceLock<Mutex<HashMap<u32, Arc<AtomicBool>>>> =
        std::sync::OnceLock::new();
    J.get_or_init(Default::default)
}

/// Start exporting `media` with `request`'s sound into the Downloads folder. Returns the
/// job id at once; progress and the result arrive as `export-progress` events.
#[tauri::command]
pub fn export_song(
    app: AppHandle,
    media: ItemMedia,
    request: ExportRequest,
) -> Result<u32, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let source = AppResolver::new(app.clone())
        .resolve(&media)
        .ok_or("This song isn't available to export right now")?;
    let tag_from = match &media {
        ItemMedia::File { path } => Some(path.clone()),
        ItemMedia::Remote { .. } => None,
    };
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let cancel = Arc::new(AtomicBool::new(false));
    jobs().lock().unwrap().insert(id, cancel.clone());
    std::thread::Builder::new()
        .name(format!("eko-export-{id}"))
        .spawn(move || {
            export::run(
                id,
                &request,
                source,
                tag_from.as_deref(),
                &dir,
                &cancel,
                &mut |e| {
                    let _ = app.emit("export-progress", e);
                },
            );
            jobs().lock().unwrap().remove(&id);
        })
        .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub fn export_cancel(id: u32) {
    if let Some(c) = jobs().lock().unwrap().get(&id) {
        c.store(true, Ordering::Relaxed);
    }
}
