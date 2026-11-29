//! `#[tauri::command]` wrappers over `eko_core::metadata`. See `commands` module docs —
//! no logic here, only forwarding.
//!
//! All of them are `async` and do the file work on a blocking thread: a synchronous command
//! runs on the main thread, and one slow or hung read (a network share, a cloud placeholder,
//! a sleeping drive) would freeze the whole window.

use eko_core::metadata;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_metadata(path: String) -> Result<metadata::TrackMetadata, String> {
    blocking(move || metadata::read_metadata(path)).await?
}

#[tauri::command]
pub async fn scan_music_folder(path: String) -> Result<Vec<metadata::TrackMetadata>, String> {
    blocking(move || metadata::scan_music_folder(path)).await?
}

#[tauri::command]
pub async fn read_cover(path: String) -> Result<Option<String>, String> {
    blocking(move || metadata::read_cover(path)).await?
}
