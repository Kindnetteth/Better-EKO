//! Import playlists from other players.
//!
//! Each source is read without changing it, and turned into plain playlists of songs
//! (title, artist, album, length, plus a local path and/or a Google Drive file id). Matching
//! those songs to files EKO can play happens in the frontend (`src/import/resolve.ts`).
//!
//! * **Evermusic** (macOS): its library database, read through the system `sqlite3` tool in
//!   read-only mode (no SQLite linked into EKO). Google Drive songs carry their Drive file id.
//! * **Apple Music / iTunes** and **MusicBee**: the "iTunes Library XML" both can write.
//! * **Playlist files**: `.m3u`, `.m3u8`, `.pls`, `.xspf`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Seconds (0 = unknown).
    pub duration: f64,
    /// A file on this computer, when the source knows one.
    pub path: Option<String>,
    /// A Google Drive file id, when the song lives in Drive.
    pub drive_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub name: String,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// "evermusic" | "apple" | "musicbee" | "files"
    pub id: &'static str,
    pub name: &'static str,
    /// Something importable was found.
    pub found: bool,
    /// What was found, or how to make it available.
    pub detail: String,
    /// The file(s) this source reads.
    pub paths: Vec<String>,
}

fn home(app: &AppHandle) -> PathBuf {
    app.path().home_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// `file://` URL → local path. Accepts `file://localhost/…` (iTunes, MusicBee).
fn url_to_path(s: &str) -> Option<String> {
    let s = s.trim();
    let normalized = s
        .strip_prefix("file://localhost/")
        .map(|rest| format!("file:///{rest}"))
        .unwrap_or_else(|| s.to_string());
    url::Url::parse(&normalized)
        .ok()?
        .to_file_path()
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

fn stem(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string())
}

// ── Evermusic ───────────────────────────────────────────────────────────────────────

fn evermusic_dir(app: &AppHandle) -> PathBuf {
    home(app).join("Library/Containers/com.leshko.cloudplayer.mac/Data")
}

fn evermusic_db(app: &AppHandle) -> PathBuf {
    evermusic_dir(app).join("Library/Application Support/data.sqlite")
}

fn sqlite_json(db: &Path, sql: &str) -> Result<Vec<HashMap<String, serde_json::Value>>, String> {
    let uri = format!("file:{}?mode=ro", db.to_string_lossy());
    let out = std::process::Command::new("/usr/bin/sqlite3")
        .args(["-readonly", "-json", &uri, sql])
        .output()
        .map_err(|e| format!("Couldn't read the Evermusic library: {e}"))?;
    if !out.status.success() {
        return Err("Couldn't read the Evermusic library (is Evermusic open and syncing?).".into());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

fn s(v: Option<&serde_json::Value>) -> String {
    match v {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn read_evermusic(app: &AppHandle) -> Result<Vec<Playlist>, String> {
    let db = evermusic_db(app);
    let docs = evermusic_dir(app).join("Documents");
    let lists = sqlite_json(&db, "select id, title from playLists order by id")?;
    let rows = sqlite_json(
        &db,
        "select li.playListID as pl, p.fileType as ft, p.path as path, p.name as name, \
         p.serverModelID as sid, p.remoteFileModelID as rid, p.title as title, \
         p.artist as artist, p.album as album, p.duration as dur \
         from playListItems li join playerItems p on p.id = li.playerItemID \
         order by li.playListID, li.playerItemOrderIndex",
    )?;
    let mut by_list: HashMap<String, Vec<Item>> = HashMap::new();
    for r in rows {
        let ft = s(r.get("ft"));
        let path = s(r.get("path"));
        let name = s(r.get("name"));
        let mut item = Item {
            title: {
                let t = s(r.get("title"));
                if t.is_empty() {
                    stem(&name)
                } else {
                    t
                }
            },
            artist: s(r.get("artist")),
            album: s(r.get("album")),
            duration: r.get("dur").and_then(|v| v.as_f64()).unwrap_or(0.0),
            ..Default::default()
        };
        match ft.as_str() {
            // A Google Drive file.
            "1" => item.drive_id = Some(s(r.get("sid"))).filter(|x| !x.is_empty()),
            // A downloaded copy of a cloud file: the original's Drive id, plus the copy
            // inside Evermusic's own folder as a fallback.
            "0" => {
                item.drive_id = Some(s(r.get("rid"))).filter(|x| !x.is_empty());
                if let Some(rest) = path.strip_prefix("file:///LS-D0C11MENT5/") {
                    let decoded = url_to_path(&format!("file:///{rest}")).unwrap_or_default();
                    let local = docs.join(decoded.trim_start_matches('/'));
                    item.path = Some(local.to_string_lossy().into_owned());
                }
            }
            // A local file.
            _ => item.path = url_to_path(&path),
        }
        by_list.entry(s(r.get("pl"))).or_default().push(item);
    }
    Ok(lists
        .into_iter()
        .map(|l| Playlist {
            name: {
                let t = s(l.get("title"));
                if t.is_empty() {
                    "Evermusic playlist".into()
                } else {
                    t
                }
            },
            items: by_list.remove(&s(l.get("id"))).unwrap_or_default(),
        })
        .filter(|p| !p.items.is_empty())
        .collect())
}

// ── iTunes Library XML (Apple Music, iTunes, MusicBee) ──────────────────────────────

fn read_itunes_xml(path: &Path) -> Result<Vec<Playlist>, String> {
    let root = plist::Value::from_file(path).map_err(|e| format!("Couldn't read {path:?}: {e}"))?;
    let dict = root.as_dictionary().ok_or("Not an iTunes library file.")?;
    let empty = plist::Dictionary::new();
    let tracks = dict
        .get("Tracks")
        .and_then(|v| v.as_dictionary())
        .unwrap_or(&empty);
    let get_str = |d: &plist::Dictionary, k: &str| {
        d.get(k)
            .and_then(|v| v.as_string())
            .unwrap_or("")
            .to_string()
    };
    let item_for = |id: &str| -> Option<Item> {
        let t = tracks.get(id)?.as_dictionary()?;
        let path = t
            .get("Location")
            .and_then(|v| v.as_string())
            .and_then(url_to_path);
        let ms = t
            .get("Total Time")
            .and_then(|v| v.as_signed_integer())
            .unwrap_or(0);
        Some(Item {
            title: get_str(t, "Name"),
            artist: get_str(t, "Artist"),
            album: get_str(t, "Album"),
            duration: ms as f64 / 1000.0,
            path,
            drive_id: None,
        })
    };
    let mut out = Vec::new();
    for pl in dict
        .get("Playlists")
        .and_then(|v| v.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[])
    {
        let Some(p) = pl.as_dictionary() else {
            continue;
        };
        let flag = |k: &str| p.get(k).and_then(|v| v.as_boolean()).unwrap_or(false);
        // The whole library, built-in lists (Music, Podcasts…) and folders aren't playlists.
        if flag("Master") || flag("Folder") || p.contains_key("Distinguished Kind") {
            continue;
        }
        let items: Vec<Item> = p
            .get("Playlist Items")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        let id = e.as_dictionary()?.get("Track ID")?.as_signed_integer()?;
                        item_for(&id.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !items.is_empty() {
            out.push(Playlist {
                name: get_str(p, "Name"),
                items,
            });
        }
    }
    Ok(out)
}

// ── Playlist files ──────────────────────────────────────────────────────────────────

fn resolve_entry(base: &Path, entry: &str) -> Option<String> {
    let e = entry.trim();
    if e.is_empty() {
        return None;
    }
    if e.starts_with("file:") {
        return url_to_path(e);
    }
    if e.contains("://") {
        return None; // web streams aren't songs in a library
    }
    let p = Path::new(e);
    let full = if p.is_absolute() || e.starts_with('\\') || e.get(1..2) == Some(":") {
        PathBuf::from(e)
    } else {
        base.join(e.replace('\\', "/"))
    };
    Some(full.to_string_lossy().into_owned())
}

fn parse_m3u(text: &str, base: &Path) -> Vec<Item> {
    let mut out = Vec::new();
    let mut pending: Option<(f64, String)> = None;
    for line in text.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        if let Some(info) = line.strip_prefix("#EXTINF:") {
            let (dur, label) = info.split_once(',').unwrap_or((info, ""));
            pending = Some((
                dur.trim().parse::<f64>().unwrap_or(0.0).max(0.0),
                label.trim().into(),
            ));
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(path) = resolve_entry(base, line) else {
            pending = None;
            continue;
        };
        let (duration, label) = pending.take().unwrap_or_default();
        let (artist, title) = match label.split_once(" - ") {
            Some((a, t)) => (a.trim().to_string(), t.trim().to_string()),
            None if !label.is_empty() => (String::new(), label),
            None => (String::new(), stem(&path)),
        };
        out.push(Item {
            title,
            artist,
            duration,
            path: Some(path),
            ..Default::default()
        });
    }
    out
}

fn parse_pls(text: &str, base: &Path) -> Vec<Item> {
    let mut files: Vec<(u32, String)> = Vec::new();
    let mut titles: HashMap<u32, String> = HashMap::new();
    let mut lengths: HashMap<u32, f64> = HashMap::new();
    for line in text.lines() {
        let Some((k, v)) = line.trim().split_once('=') else {
            continue;
        };
        let k = k.trim().to_ascii_lowercase();
        let num = |prefix: &str| k.strip_prefix(prefix).and_then(|n| n.parse::<u32>().ok());
        if let Some(n) = num("file") {
            files.push((n, v.trim().into()));
        } else if let Some(n) = num("title") {
            titles.insert(n, v.trim().into());
        } else if let Some(n) = num("length") {
            lengths.insert(n, v.trim().parse().unwrap_or(0.0));
        }
    }
    files.sort_by_key(|(n, _)| *n);
    files
        .into_iter()
        .filter_map(|(n, f)| {
            let path = resolve_entry(base, &f)?;
            Some(Item {
                title: titles.remove(&n).unwrap_or_else(|| stem(&path)),
                duration: lengths.get(&n).copied().unwrap_or(0.0).max(0.0),
                path: Some(path),
                ..Default::default()
            })
        })
        .collect()
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn xml_tag(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    Some(xml_unescape(block[start..end].trim()))
}

fn parse_xspf(text: &str, base: &Path) -> Vec<Item> {
    text.split("<track>")
        .skip(1)
        .filter_map(|block| {
            let block = block.split("</track>").next().unwrap_or("");
            let path = resolve_entry(base, &xml_tag(block, "location")?)?;
            Some(Item {
                title: xml_tag(block, "title").unwrap_or_else(|| stem(&path)),
                artist: xml_tag(block, "creator").unwrap_or_default(),
                album: xml_tag(block, "album").unwrap_or_default(),
                duration: xml_tag(block, "duration")
                    .and_then(|d| d.parse::<f64>().ok())
                    .map(|ms| ms / 1000.0)
                    .unwrap_or(0.0),
                path: Some(path),
                drive_id: None,
            })
        })
        .collect()
}

fn read_playlist_file(path: &Path) -> Result<Playlist, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&bytes);
    let base = path.parent().unwrap_or(Path::new("."));
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let items = match ext.as_str() {
        "pls" => parse_pls(&text, base),
        "xspf" => parse_xspf(&text, base),
        _ => parse_m3u(&text, base),
    };
    Ok(Playlist {
        name: stem(&path.to_string_lossy()),
        items,
    })
}

fn playlist_files_in(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|it| {
            it.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    matches!(
                        p.extension()
                            .and_then(|e| e.to_str())
                            .map(str::to_ascii_lowercase)
                            .as_deref(),
                        Some("m3u" | "m3u8" | "pls" | "xspf")
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

// ── Detection ───────────────────────────────────────────────────────────────────────

fn first_existing(cands: &[PathBuf]) -> Option<PathBuf> {
    cands.iter().find(|p| p.is_file()).cloned()
}

fn apple_xml(app: &AppHandle) -> Option<PathBuf> {
    let m = home(app).join("Music");
    first_existing(&[
        m.join("Music/Library.xml"),
        m.join("Music/Music Library.xml"),
        m.join("iTunes/iTunes Music Library.xml"),
        m.join("iTunes/iTunes Library.xml"),
    ])
}

fn musicbee_dir(app: &AppHandle) -> PathBuf {
    home(app).join("Music").join("MusicBee")
}

fn musicbee_paths(app: &AppHandle) -> Vec<PathBuf> {
    let d = musicbee_dir(app);
    let mut v = Vec::new();
    if let Some(x) = first_existing(&[
        d.join("iTunes Music Library.xml"),
        d.join("MusicBee Library.xml"),
    ]) {
        v.push(x);
    }
    v.extend(playlist_files_in(&d.join("Exported Playlists")));
    v.extend(playlist_files_in(&d.join("Playlists")));
    v
}

#[tauri::command]
pub fn import_sources(app: AppHandle) -> Vec<Source> {
    let mut out = Vec::new();
    if cfg!(target_os = "macos") {
        let db = evermusic_db(&app);
        out.push(Source {
            id: "evermusic",
            name: "Evermusic",
            found: db.is_file(),
            detail: if db.is_file() {
                "Playlists, including songs from your Google Drive".into()
            } else {
                "Evermusic isn't set up on this Mac".into()
            },
            paths: vec![],
        });
    }
    if cfg!(target_os = "windows") {
        let paths = musicbee_paths(&app);
        out.push(Source {
            id: "musicbee",
            name: "MusicBee",
            found: !paths.is_empty(),
            detail: if paths.is_empty() {
                "In MusicBee, open Edit ▸ Edit Preferences ▸ Library and turn on “export the \
                 library as an iTunes compatible XML file”, then come back here."
                    .into()
            } else {
                "Your MusicBee playlists".into()
            },
            paths: paths
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
        });
    }
    let xml = apple_xml(&app);
    out.push(Source {
        id: "apple",
        name: if cfg!(target_os = "macos") {
            "Apple Music"
        } else {
            "iTunes"
        },
        found: xml.is_some(),
        detail: match &xml {
            Some(_) => "Your playlists (songs stored on this computer)".into(),
            None if cfg!(target_os = "macos") => "In Music, open Settings ▸ Advanced and turn on \
                 “Share Library XML with other applications”, then come back here."
                .into(),
            None => "In iTunes, open Edit ▸ Preferences ▸ Advanced and turn on “Share iTunes \
                 Library XML with other applications”."
                .into(),
        },
        paths: xml
            .into_iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
    });
    out.push(Source {
        id: "files",
        name: "Playlist files",
        found: true,
        detail: ".m3u, .m3u8, .pls or .xspf from any player (foobar2000, VLC, Winamp, …)".into(),
        paths: vec![],
    });
    out
}

/// Read the playlists of `source`. For "files", `paths` are the playlist files to read.
#[tauri::command]
pub async fn import_read(
    app: AppHandle,
    source: String,
    paths: Vec<String>,
) -> Result<Vec<Playlist>, String> {
    tauri::async_runtime::spawn_blocking(move || match source.as_str() {
        "evermusic" => read_evermusic(&app),
        "apple" => match apple_xml(&app) {
            Some(p) => read_itunes_xml(&p),
            None => Err("No Apple Music library file was found.".into()),
        },
        "musicbee" => {
            let mut out = Vec::new();
            for p in musicbee_paths(&app) {
                let is_xml = p
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("xml"));
                if is_xml {
                    out.extend(read_itunes_xml(&p)?);
                } else if let Ok(pl) = read_playlist_file(&p) {
                    // Exported copies of playlists already in the XML are skipped.
                    if !out.iter().any(|o: &Playlist| o.name == pl.name) {
                        out.push(pl);
                    }
                }
            }
            Ok(out)
        }
        _ => Ok(paths
            .iter()
            .filter_map(|p| read_playlist_file(Path::new(p)).ok())
            .filter(|p| !p.items.is_empty())
            .collect()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn m3u_reads_extinf_relative_and_url_entries() {
        let base = Path::new("/music/lists");
        let text = "#EXTM3U\n#EXTINF:215,Artist Name - Song One\n../a/one.mp3\n\
                    file:///music/b/two%20x.flac\nhttp://radio/stream\n";
        let items = parse_m3u(text, base);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Song One");
        assert_eq!(items[0].artist, "Artist Name");
        assert_eq!(items[0].duration, 215.0);
        assert!(items[0]
            .path
            .as_deref()
            .unwrap()
            .ends_with("lists/../a/one.mp3"));
        assert_eq!(items[1].path.as_deref(), Some("/music/b/two x.flac"));
        assert_eq!(items[1].title, "two x");
    }

    #[test]
    fn pls_and_xspf_are_read_in_order() {
        let base = Path::new("/m");
        let pls = "[playlist]\nFile2=/m/b.mp3\nFile1=/m/a.mp3\nTitle1=Alpha\nLength1=61\n";
        let items = parse_pls(pls, base);
        assert_eq!(items[0].title, "Alpha");
        assert_eq!(items[1].path.as_deref(), Some("/m/b.mp3"));
        let xspf = "<playlist><trackList><track><location>file:///m/c.flac</location>\
                    <title>C &amp; D</title><creator>Band</creator><duration>90000</duration>\
                    </track></trackList></playlist>";
        let items = parse_xspf(xspf, base);
        assert_eq!(items[0].title, "C & D");
        assert_eq!(items[0].duration, 90.0);
    }

    #[test]
    fn itunes_locations_with_localhost_become_paths() {
        assert_eq!(
            url_to_path("file://localhost/Users/me/Music/a%20b.mp3").as_deref(),
            Some("/Users/me/Music/a b.mp3")
        );
    }
}
