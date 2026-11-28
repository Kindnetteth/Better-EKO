//! Loudness lookup/analysis for volume normalization, with an on-disk cache
//! (`<app data>/loudness.json`, keyed by path and validated by size + mtime).

use eko_core::meters::Loudness;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::Manager;

#[derive(Serialize, Deserialize, Clone, Copy)]
struct Entry {
    size: u64,
    mtime: u64,
    #[serde(flatten)]
    loudness: Loudness,
}

#[derive(Default)]
pub struct LoudnessCache(Mutex<Option<HashMap<String, Entry>>>);

fn cache_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("loudness.json"))
}

fn stamp(path: &str) -> Option<(u64, u64)> {
    let m = std::fs::metadata(path).ok()?;
    let mtime = m
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    Some((m.len(), mtime))
}

/// Cached loudness for each path; with `analyze`, files not yet measured (or changed since)
/// are decoded and measured now, off the main thread.
#[tauri::command]
pub async fn loudness_get(
    app: tauri::AppHandle,
    paths: Vec<String>,
    analyze: bool,
) -> Result<Vec<Option<Loudness>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LoudnessCache>();
        let file = cache_path(&app);
        {
            let mut g = state.0.lock().unwrap();
            if g.is_none() {
                let loaded = file
                    .as_ref()
                    .and_then(|f| std::fs::read_to_string(f).ok())
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
                *g = Some(loaded);
            }
        }
        let mut out = Vec::with_capacity(paths.len());
        let mut changed = false;
        for p in &paths {
            let Some((size, mtime)) = stamp(p) else {
                out.push(None);
                continue;
            };
            let hit = state
                .0
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|m| m.get(p).copied())
                .filter(|e| e.size == size && e.mtime == mtime);
            if let Some(e) = hit {
                out.push(Some(e.loudness));
                continue;
            }
            if !analyze {
                out.push(None);
                continue;
            }
            // The decode happens without holding the lock.
            let measured = eko_core::loudness::analyze_file(p);
            if let Some(l) = measured {
                if let Some(m) = state.0.lock().unwrap().as_mut() {
                    m.insert(
                        p.clone(),
                        Entry {
                            size,
                            mtime,
                            loudness: l,
                        },
                    );
                    changed = true;
                }
            }
            out.push(measured);
        }
        if changed {
            if let (Some(f), Some(m)) = (file, state.0.lock().unwrap().as_ref()) {
                if let Some(dir) = f.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                if let Ok(s) = serde_json::to_string(m) {
                    let _ = std::fs::write(f, s);
                }
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}
