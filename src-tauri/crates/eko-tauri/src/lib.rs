#[cfg(target_os = "macos")]
mod broadcast;
mod commands;
mod import;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod media;
mod midi;
mod player;
mod stream;
mod viz;

// Pro source no longer lives in this crate at all. Licensing (`pro::license`),
// the offline cache (`pro::offline`) and the parametric EQ (`pro::param_eq`) are
// all in `eko_core::pro::*`, reachable only under `--features pro`; what remains
// here are the `#[tauri::command]` wrappers in `commands::{license, offline}` and
// the `#[cfg(feature = "pro")]` seams below. The Pro dev examples moved with the
// licensing code to `crates/eko-core/examples/`.

use std::sync::Mutex;
// CheckMenuItem is needed in BOTH builds: the free "Visualizer ▸ On" toggle uses it
// (Galaxy is a free feature). The Pro Skins menu uses it for skin/accent/theme radios.
use tauri::menu::{
    AboutMetadata, CheckMenuItem, MenuBuilder, MenuItem, PredefinedMenuItem, Submenu,
    SubmenuBuilder,
};
use tauri::Manager;
// Emitter (app.emit for menu-action events) is needed in BOTH builds: the free build
// still emits `sleep:*` events from the native "Controls ▸ Sleep Timer" menu.
use tauri::Emitter;

/// The configured Navidrome origin the `stream://` proxy is allowed to fetch (SSRF guard).
///
/// `pub(crate)` because `commands::subsonic::subsonic_set_config` keeps it in step with
/// the configured server as well — see that command's docs. Only the proxy reads it.
#[derive(Default)]
pub(crate) struct StreamOrigin(pub(crate) Mutex<Option<String>>);

/// Set/clear the allowed origin; called by the frontend on Navidrome connect/disconnect.
#[tauri::command]
fn set_stream_origin(origin: Option<String>, state: tauri::State<StreamOrigin>) {
    *state.0.lock().unwrap() = origin.filter(|s| !s.is_empty());
}

// ── Pro: native "Skins" menu — skin + accent + dark-mode, mirrored to the frontend store ──
//
// In the free build the Skins menu itself is not compiled: no sync_menu command, no Skins
// submenu, and no handling of skin/accent/theme actions. `MenuItems` (below) and
// `sync_visualizer` ARE compiled in both builds — the free Visualizer menu needs them.

/// Holds the check-menu items so the frontend can keep their checkmarks in sync.
/// Present in BOTH builds: the free build uses it for the Visualizer menu (Galaxy is free);
/// the Pro build additionally registers the Skins menu's skin/accent/theme items.
#[derive(Default)]
struct MenuItems(Mutex<std::collections::HashMap<String, CheckMenuItem<tauri::Wry>>>);

/// Sync the native "Skins" menu checkmarks to the frontend's current skin / accent / theme.
/// Pro build only — the free build never calls this; the command is not registered.
#[cfg(feature = "pro")]
#[tauri::command]
fn sync_menu(skin: String, accent: String, theme: String, items: tauri::State<MenuItems>) {
    let map = items.0.lock().unwrap();
    for (id, item) in map.iter() {
        let checked = match id.split_once(':') {
            Some(("skin", v)) => v == skin,
            Some(("accent", v)) => v == accent,
            Some(("theme", "dark")) => theme == "dark",
            _ => false,
        };
        let _ = item.set_checked(checked);
    }
}

/// Sync the native "Visualizer" menu checkmarks to the frontend's current visualizer state.
/// FREE — the Galaxy visualizer ships in every build, so both builds register this. Ids not
/// present in the current menu (the Pro-only presets, in a free build) are simply skipped.
#[tauri::command]
fn sync_visualizer(open: bool, preset: String, items: tauri::State<MenuItems>) {
    let map = items.0.lock().unwrap();
    for (id, item) in map.iter() {
        let checked = match id.as_str() {
            "visualizer:on" => open,
            other => match other.split_once(':') {
                Some(("visualizer", v)) => v == preset,
                _ => continue,
            },
        };
        let _ = item.set_checked(checked);
    }
}

/// Build the "Controls" menu (Sleep Timer submenu). FREE feature — present in every build
/// and skin. The items just emit `menu-action` events (`sleep:off|15|30|45|60|eot`); the
/// frontend owns the timer state and shows the live countdown pill in the transport.
fn build_controls_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let sleep = SubmenuBuilder::new(app, "Sleep Timer")
        .item(&MenuItem::with_id(
            app,
            "sleep:off",
            "Off",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "sleep:15",
            "15 Minutes",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sleep:30",
            "30 Minutes",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sleep:45",
            "45 Minutes",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sleep:60",
            "60 Minutes",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "sleep:eot",
            "End of Track",
            true,
            None::<&str>,
        )?)
        .build()?;
    SubmenuBuilder::new(app, "Controls").item(&sleep).build()
}

/// Build the "Visualizer" menu. FREE — the Galaxy GPU visualizer ships in every build, so the
/// menu (and its `On` toggle) is present for every tier; that toggle IS the only way to open the
/// overlay, so it must never be license-gated.
///
/// `pro_presets` adds the Pro-only presets (Cymatics, Murmuration) and the preset list itself —
/// with just Galaxy there is nothing to choose between, so the free menu is only `On`.
///
/// Returns the submenu plus the check items to register in `MenuItems` for checkmark syncing.
fn build_visualizer_menu(
    app: &tauri::AppHandle,
    pro_presets: bool,
) -> tauri::Result<(Submenu<tauri::Wry>, Vec<CheckMenuItem<tauri::Wry>>)> {
    let viz_on = CheckMenuItem::with_id(app, "visualizer:on", "On", true, false, None::<&str>)?;
    let mut b = SubmenuBuilder::new(app, "Visualizer").item(&viz_on);
    let mut items = vec![viz_on];

    if pro_presets {
        let galaxy =
            CheckMenuItem::with_id(app, "visualizer:galaxy", "Galaxy", true, true, None::<&str>)?;
        let cymatics = CheckMenuItem::with_id(
            app,
            "visualizer:cymatics",
            "Cymatics",
            true,
            false,
            None::<&str>,
        )?;
        let murmuration = CheckMenuItem::with_id(
            app,
            "visualizer:murmuration",
            "Murmuration",
            true,
            false,
            None::<&str>,
        )?;
        b = b
            .separator()
            .item(&galaxy)
            .item(&cymatics)
            .item(&murmuration);
        items.extend([galaxy, cymatics, murmuration]);
    }

    Ok((b.build()?, items))
}

/// Build the native menu for the current license tier and apply it. The Skins menu is present
/// only for a licensed user; an unlicensed user gets the app menu (which still carries Enter
/// License Key… / Get EKO Pro) plus Controls and Visualizer, both FREE. The Visualizer menu is
/// always present — only its extra presets (Cymatics, Murmuration) are license-gated. Called at
/// startup and live on a license change (via `refresh_menu`), so activating a key reveals the
/// Pro menu + presets without a relaunch.
#[cfg(feature = "pro")]
fn apply_pro_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    let about = about_metadata(app);
    use eko_core::pro::license::{compute_status, Tier};
    let config_dir = crate::commands::license::config_dir(app);
    let licensed = compute_status(config_dir.as_deref()).tier == Tier::Pro;

    // Licensing entries adapt to the tier: licensed → "Remove License"; free → "Enter
    // License Key…" + "Get EKO Pro" (no purchase link once activated).
    let mut app_menu_b = SubmenuBuilder::new(app, "EKO")
        .item(&PredefinedMenuItem::about(
            app,
            Some("About EKO"),
            Some(about),
        )?)
        .separator()
        .item(&settings_item(app)?)
        .separator();
    if licensed {
        app_menu_b = app_menu_b.item(&MenuItem::with_id(
            app,
            "license:remove",
            "Remove License",
            true,
            None::<&str>,
        )?);
    } else {
        app_menu_b = app_menu_b
            .item(&MenuItem::with_id(
                app,
                "license:enter",
                "Enter License Key…",
                true,
                None::<&str>,
            )?)
            .item(&MenuItem::with_id(
                app,
                "license:get",
                "Get EKO Pro",
                true,
                None::<&str>,
            )?);
    }
    let app_menu = app_menu_b
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;
    let file_menu = build_file_menu(app)?;
    let window_menu = build_window_menu(app)?;

    // Edit menu — REQUIRED on macOS for Cmd+X/C/V/A (and undo/redo) to work inside the webview's
    // text fields, e.g. pasting a server password on the connect screen. WKWebView takes these
    // shortcuts from the app's native Edit menu; without it they silently do nothing. FREE, every
    // tier. (github.com/reactivepixels/eko#3)
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;

    // Controls (Sleep Timer) — FREE, present regardless of tier.
    let controls_menu = build_controls_menu(app)?;

    // Reset the checkmark-sync map; repopulate below for whichever menus are present.
    app.state::<MenuItems>().0.lock().unwrap().clear();

    // Visualizer (Galaxy) is FREE — present at every tier. Only the extra presets are Pro.
    let (visualizer_menu, viz_items) = build_visualizer_menu(app, licensed)?;
    {
        let st = app.state::<MenuItems>();
        let mut map = st.0.lock().unwrap();
        for it in &viz_items {
            map.insert(it.id().as_ref().to_string(), it.clone());
        }
    }

    if !licensed {
        app.set_menu(
            MenuBuilder::new(app)
                .items(&[
                    &app_menu,
                    &file_menu,
                    &edit_menu,
                    &controls_menu,
                    &visualizer_menu,
                    &window_menu,
                ])
                .build()?,
        )?;
        return Ok(());
    }

    let porcelain =
        CheckMenuItem::with_id(app, "skin:porcelain", "Porcelain", true, true, None::<&str>)?;
    let studio = CheckMenuItem::with_id(app, "skin:studio", "Studio", true, false, None::<&str>)?;
    let aether = CheckMenuItem::with_id(app, "skin:aether", "Aether", true, false, None::<&str>)?;
    let acc_orange =
        CheckMenuItem::with_id(app, "accent:orange", "Orange", true, true, None::<&str>)?;
    let acc_violet =
        CheckMenuItem::with_id(app, "accent:violet", "Violet", true, false, None::<&str>)?;
    let acc_blue = CheckMenuItem::with_id(app, "accent:blue", "Blue", true, false, None::<&str>)?;
    let acc_teal = CheckMenuItem::with_id(app, "accent:teal", "Teal", true, false, None::<&str>)?;
    let acc_graphite = CheckMenuItem::with_id(
        app,
        "accent:graphite",
        "Graphite",
        true,
        false,
        None::<&str>,
    )?;
    let acc_cyan = CheckMenuItem::with_id(app, "accent:cyan", "Cyan", true, false, None::<&str>)?;
    let theme_dark =
        CheckMenuItem::with_id(app, "theme:dark", "Dark Mode", true, false, None::<&str>)?;
    let accent_menu = SubmenuBuilder::new(app, "Accent")
        .item(&acc_orange)
        .item(&acc_violet)
        .item(&acc_blue)
        .item(&acc_teal)
        .item(&acc_graphite)
        .item(&acc_cyan)
        .build()?;
    let skins_menu = SubmenuBuilder::new(app, "Skins")
        .item(&porcelain)
        .item(&studio)
        .item(&aether)
        .separator()
        .item(&accent_menu)
        .separator()
        .item(&theme_dark)
        .build()?;
    {
        let st = app.state::<MenuItems>();
        let mut map = st.0.lock().unwrap();
        for it in [
            &porcelain,
            &studio,
            &aether,
            &acc_orange,
            &acc_violet,
            &acc_blue,
            &acc_teal,
            &acc_graphite,
            &acc_cyan,
            &theme_dark,
        ] {
            map.insert(it.id().as_ref().to_string(), it.clone());
        }
        // Visualizer items were already registered above (they exist at every tier).
    }

    app.set_menu(
        MenuBuilder::new(app)
            .items(&[
                &app_menu,
                &file_menu,
                &edit_menu,
                &controls_menu,
                &skins_menu,
                &visualizer_menu,
                &window_menu,
            ])
            .build()?,
    )?;
    Ok(())
}

/// Rebuild the native menu for the current license (called from the frontend after a key
/// is activated or deactivated). Pro build only.
#[cfg(feature = "pro")]
#[tauri::command]
fn refresh_menu(app: tauri::AppHandle) -> Result<(), String> {
    apply_pro_menu(&app).map_err(|e| e.to_string())
}

// ── Credential persistence (Keychain primary, file mirror fallback) ─────────────
//
// The macOS Keychain is the primary, secure credential store. But an UNSIGNED build
// run under Gatekeeper app-translocation (e.g. a DMG downloaded from GitHub before we
// have an Apple Developer ID) is mounted from a random read-only path and gets an
// unstable code identity — so Keychain items written in one launch cannot be read
// back in the next, and logins appear "not persisted". (Server *metadata* in the
// WebView's localStorage survives because it's keyed to the bundle id, not the path;
// the Keychain ACL is keyed to the code signature, which is what breaks.)
//
// To make credentials survive relaunch TODAY we mirror them to a 0600 JSON file under
// the app data dir — which is bundle-id-keyed and therefore stable across
// translocation — and fall back to it when the Keychain read misses. Values are
// lightly obfuscated (XOR + base64) so the file isn't casually readable; this is NOT
// cryptography — the OS file permissions are the real protection. Once Developer ID
// signing lands, the Keychain round-trips and this becomes a redundant mirror we can
// encrypt or drop. This whole path is FREE (multi-server credential storage).

const SECRET_PAD: &[u8] = b"eko-secret-pad-v1-not-for-real-security";

/// Detect Gatekeeper app-translocation: a translocated (unsigned/quarantined) bundle
/// runs from `…/AppTranslocation/…`, where the Keychain neither persists nor reads
/// reliably (and can raise auth prompts). When translocated we skip the Keychain
/// entirely and use the file mirror.
fn keychain_usable() -> bool {
    std::env::current_exe()
        .map(|p| !p.to_string_lossy().contains("/AppTranslocation/"))
        .unwrap_or(true)
}

fn obfuscate(value: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = value
        .as_bytes()
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_PAD[i % SECRET_PAD.len()])
        .collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn deobfuscate(encoded: &str) -> Option<String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let plain: Vec<u8> = bytes
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_PAD[i % SECRET_PAD.len()])
        .collect();
    String::from_utf8(plain).ok()
}

fn secrets_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("secrets.json"))
}

fn read_file_secrets(app: &tauri::AppHandle) -> std::collections::HashMap<String, String> {
    secrets_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_file_secrets(app: &tauri::AppHandle, map: &std::collections::HashMap<String, String>) {
    let Some(path) = secrets_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(raw) = serde_json::to_string(map) else {
        return;
    };
    if std::fs::write(&path, raw).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
    }
}

/// Store `value` for `key` — in the Keychain (when usable) and always in the file
/// mirror so it survives relaunch on unsigned builds. Free feature.
#[tauri::command]
fn secret_set(app: tauri::AppHandle, key: String, value: String) -> Result<(), String> {
    if keychain_usable() {
        if let Ok(entry) = keyring::Entry::new("com.reactivepixels.eko", &key) {
            let _ = entry.set_password(&value);
        }
    }
    let mut map = read_file_secrets(&app);
    map.insert(key, obfuscate(&value));
    write_file_secrets(&app, &map);
    Ok(())
}

/// Retrieve a secret: prefer the Keychain (authoritative on signed builds), fall back
/// to the file mirror. Returns `None` when neither has it. Free feature.
#[tauri::command]
fn secret_get(app: tauri::AppHandle, key: String) -> Result<Option<String>, String> {
    if keychain_usable() {
        if let Ok(entry) = keyring::Entry::new("com.reactivepixels.eko", &key) {
            if let Ok(v) = entry.get_password() {
                return Ok(Some(v));
            }
        }
    }
    Ok(read_file_secrets(&app)
        .get(&key)
        .and_then(|v| deobfuscate(v)))
}

/// Delete a secret from both stores; idempotent. Free feature.
#[tauri::command]
fn secret_delete(app: tauri::AppHandle, key: String) -> Result<(), String> {
    if keychain_usable() {
        if let Ok(entry) = keyring::Entry::new("com.reactivepixels.eko", &key) {
            let _ = entry.delete_credential(); // ignore NoEntry / errors — best-effort
        }
    }
    let mut map = read_file_secrets(&app);
    map.remove(&key);
    write_file_secrets(&app, &map);
    Ok(())
}

// ── Standard macOS menus shared by the free and Pro builds ─────────────────────────────
//
// "Settings…" (⌘,) lives in the app menu per the macOS HIG; File carries Open (⌘O) and Add
// Folder; Window carries Minimize / Zoom / Close. Every custom item just emits a
// `menu-action` event the frontend handles (see src/hooks/useAppMenu.ts).

/// The standard About panel. This build is maintained by Kindnetteth; the credit line to
/// Reactive Pixels is kept because the MIT License requires retaining the original
/// copyright notice (see LICENSE / NOTICE).
fn about_metadata(app: &tauri::AppHandle) -> AboutMetadata<'static> {
    AboutMetadata {
        name: Some("EKO".into()),
        version: Some(app.package_info().version.to_string()),
        authors: Some(vec!["Kindnetteth".into()]),
        copyright: Some("© 2026 Kindnetteth".into()),
        // macOS shows `credits` under the icon (`comments` / `website` are not shown there).
        credits: Some(
            "A native music player for macOS and Windows, for local files and self-hosted \
             music servers.\n\n\
             Based on EKO by Reactive Pixels, used under the MIT License."
                .into(),
        ),
        comments: Some(
            "A native music player for macOS and Windows, for local files and self-hosted music \
             servers."
                .into(),
        ),
        ..Default::default()
    }
}

fn settings_item(app: &tauri::AppHandle) -> tauri::Result<MenuItem<tauri::Wry>> {
    MenuItem::with_id(app, "settings:open", "Settings…", true, Some("CmdOrCtrl+,"))
}

fn build_file_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    SubmenuBuilder::new(app, "File")
        .item(&MenuItem::with_id(
            app,
            "file:open",
            "Open…",
            true,
            Some("CmdOrCtrl+O"),
        )?)
        .item(&MenuItem::with_id(
            app,
            "file:add-folder",
            "Add Folder to Library…",
            true,
            Some("CmdOrCtrl+Shift+O"),
        )?)
        .item(&MenuItem::with_id(
            app,
            "file:import",
            "Import Playlists…",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .build()
}

fn build_window_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "window:main",
            "EKO",
            true,
            None::<&str>,
        )?)
        .build()
}

// ── Opening audio files from Finder ("Open With", double-click, drag onto the Dock icon) ──
//
// macOS delivers these as Apple Events to the ONE running instance (LaunchServices never
// starts a second copy of a bundled app), surfaced by Tauri as `RunEvent::Opened`. At cold
// launch that event can arrive before the webview has loaded, so paths are parked here until
// the frontend calls `take_open_files`; after that they are emitted live as `open-files`.

#[derive(Default)]
struct PendingOpen {
    paths: Mutex<Vec<String>>,
    /// Files sent with `--play-next` (Explorer's "Play next in EKO" verb).
    next: Mutex<Vec<String>>,
    ready: std::sync::atomic::AtomicBool,
    /// Set once `setup` has created the windows. Before that nothing may build one: at a
    /// cold launch from Finder the "open documents" event arrives BEFORE setup, and a main
    /// window created then made setup fail ("a webview with label `main` already exists").
    launched: std::sync::atomic::AtomicBool,
}

fn is_supported_audio(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| eko_core::metadata::AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn deliver_open_files(app: &tauri::AppHandle, paths: Vec<String>, next: bool) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<PendingOpen>();
    // "Play next" from Explorer doesn't steal focus from whatever you were doing. While
    // launching, the window shows itself; files just wait for the frontend.
    if !next && state.launched.load(std::sync::atomic::Ordering::SeqCst) {
        show_main_window(app);
    }
    if state.ready.load(std::sync::atomic::Ordering::SeqCst) {
        let event = if next {
            "play-next-files"
        } else {
            "open-files"
        };
        let _ = app.emit_to("main", event, paths);
    } else if next {
        state.next.lock().unwrap().extend(paths);
    } else {
        state.paths.lock().unwrap().extend(paths);
    }
}

/// Split command-line arguments (program name already removed) into supported audio files,
/// and whether they came with `--play-next`.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn parse_open_args(args: impl IntoIterator<Item = String>) -> (Vec<String>, bool) {
    let mut next = false;
    let mut paths = Vec::new();
    for a in args {
        if a == "--play-next" {
            next = true;
            continue;
        }
        let p = std::path::Path::new(&a);
        if p.is_file() && is_supported_audio(p) {
            paths.push(a);
        }
    }
    (paths, next)
}

/// Bring the main window back (Dock click, Window ▸ EKO, opening a file). The frontend hides
/// it on close rather than destroying it; if it was destroyed anyway, rebuild it from the
/// config so the app is never left playing with no window.
fn show_main_window(app: &tauri::AppHandle) {
    // In compact mode the mini player stands in for the main window: bring it forward
    // instead, or both would be on screen.
    if let Some(mini) = app.get_webview_window("mini") {
        if mini.is_visible().unwrap_or(false) {
            let _ = mini.unminimize();
            let _ = mini.set_focus();
            return;
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }
    // Rebuild only a window that existed and was destroyed — never one setup has yet to
    // create (see `PendingOpen::launched`).
    let launched = app
        .try_state::<PendingOpen>()
        .is_some_and(|s| s.launched.load(std::sync::atomic::Ordering::SeqCst));
    if !launched {
        return;
    }
    if let Some(cfg) = app.config().app.windows.iter().find(|w| w.label == "main") {
        if let Ok(win) = tauri::WebviewWindowBuilder::from_config(app, cfg).and_then(|b| b.build())
        {
            let _ = win.set_focus();
        }
    }
}

/// Called once by the frontend when it is ready to receive files. Returns anything opened
/// before that point (cold launch from Finder) and switches to live `open-files` events.
#[tauri::command]
fn take_open_files(state: tauri::State<PendingOpen>) -> OpenBatch {
    state.ready.store(true, std::sync::atomic::Ordering::SeqCst);
    OpenBatch {
        open: std::mem::take(&mut *state.paths.lock().unwrap()),
        next: std::mem::take(&mut *state.next.lock().unwrap()),
    }
}

#[derive(serde::Serialize)]
struct OpenBatch {
    open: Vec<String>,
    next: Vec<String>,
}

/// Which of `paths` currently exist as files. Used to mark history / library entries whose
/// file was moved or deleted. Read-only: never touches the files themselves.
/// Async (on a blocking thread) so a slow network or cloud path can't freeze the window.
#[tauri::command]
async fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| std::path::Path::new(p).is_file())
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .manage(eko_core::engine::Engine::default())
        .manage(StreamOrigin::default())
        // The OpenSubsonic client — empty until the frontend calls `subsonic_set_config`.
        // FREE: talking to your own server is not a Pro feature.
        .manage(commands::subsonic::SubsonicClient::default());

    // Both builds: the checkmark-sync map. Free needs it for the Visualizer menu (Galaxy is
    // free); the Pro build additionally uses it for the Skins menu.
    builder = builder.manage(MenuItems::default());
    builder = builder.manage(PendingOpen::default());
    builder = builder.manage(commands::loudness::LoudnessCache::default());
    builder = builder.manage(viz::VizWindow::default());
    builder = builder.manage(viz::VizMirrors::default());
    builder = builder.manage(midi::Midi::default());

    // Windows/Linux: opening files while EKO runs starts a second process with the paths
    // as arguments. Forward them to the running instance (and focus it) instead — the
    // behaviour macOS gives bundled apps natively (RunEvent::Opened). Must be registered
    // before any other plugin.
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let (paths, next) = parse_open_args(argv.into_iter().skip(1));
            if paths.is_empty() {
                show_main_window(app);
            } else {
                deliver_open_files(app, paths, next);
            }
        }));
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        builder = builder.manage(media::Media::default());
    }

    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // No `tauri_plugin_http`: it existed solely to give the old TypeScript Subsonic
        // client a CORS-free `fetch`, and that client is gone. Every remaining HTTP caller
        // is Rust-side and uses `reqwest` directly — `eko-net` for the OpenSubsonic API,
        // `stream.rs` for the audio/art proxy, and `tauri-plugin-updater` internally.
        // Its `http:default` capability entry went with it (a capability naming an
        // unregistered plugin fails the build, so the two must move together).
        // Progressive audio streaming proxy — see src/stream.rs (restricted to the configured origin).
        .register_asynchronous_uri_scheme_protocol("stream", |ctx, request, responder| {
            let uri = request.uri().to_string();
            let range = request
                .headers()
                .get(tauri::http::header::RANGE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let allowed = ctx
                .app_handle()
                .state::<StreamOrigin>()
                .0
                .lock()
                .unwrap()
                .clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(stream::proxy(uri, range, allowed).await);
            });
        })
        .setup(|app| {
            let h = app.handle();

            // ── Pro: full menu (app + Skins + Visualizer), license-aware ──────────────
            // `apply_pro_menu` builds the whole menu from the on-disk license: licensed users
            // get the Skins menu, the Pro visualizer presets, and a "Remove License" entry;
            // unlicensed users get the app menu with "Enter License Key…" / "Get EKO Pro" plus
            // the FREE Controls and Visualizer menus. The same function is re-run via the
            // `refresh_menu` command after activate/deactivate so the Pro entries appear (or
            // disappear) live, with no relaunch.
            #[cfg(feature = "pro")]
            {
                apply_pro_menu(h)?;
            }

            // ── Free build: app menu + Controls (Sleep Timer) + Visualizer (Galaxy) ───
            #[cfg(not(feature = "pro"))]
            {
                let about = about_metadata(h);
                let app_menu = SubmenuBuilder::new(h, "EKO")
                    .item(&PredefinedMenuItem::about(
                        h,
                        Some("About EKO"),
                        Some(about),
                    )?)
                    .separator()
                    .item(&settings_item(h)?)
                    .separator()
                    .item(&PredefinedMenuItem::hide(h, None)?)
                    .item(&PredefinedMenuItem::hide_others(h, None)?)
                    .item(&PredefinedMenuItem::show_all(h, None)?)
                    .separator()
                    .item(&PredefinedMenuItem::quit(h, None)?)
                    .build()?;
                let file_menu = build_file_menu(h)?;
                let window_menu = build_window_menu(h)?;
                // Edit menu — REQUIRED on macOS so Cmd+X/C/V/A (and undo/redo) work in the
                // webview's text fields, e.g. pasting a server password on the connect screen.
                // Without a native Edit menu, WKWebView has no key equivalents and these silently
                // no-op. (github.com/reactivepixels/eko#3)
                let edit_menu = SubmenuBuilder::new(h, "Edit")
                    .item(&PredefinedMenuItem::undo(h, None)?)
                    .item(&PredefinedMenuItem::redo(h, None)?)
                    .separator()
                    .item(&PredefinedMenuItem::cut(h, None)?)
                    .item(&PredefinedMenuItem::copy(h, None)?)
                    .item(&PredefinedMenuItem::paste(h, None)?)
                    .item(&PredefinedMenuItem::select_all(h, None)?)
                    .build()?;
                let controls_menu = build_controls_menu(h)?;
                // Visualizer (Galaxy) — FREE. The "On" toggle here is the only way to open the
                // overlay, so it must exist in the free build.
                let (visualizer_menu, viz_items) = build_visualizer_menu(h, false)?;
                {
                    let st = h.state::<MenuItems>();
                    let mut map = st.0.lock().unwrap();
                    for it in &viz_items {
                        map.insert(it.id().as_ref().to_string(), it.clone());
                    }
                }
                let menu = MenuBuilder::new(h)
                    .items(&[
                        &app_menu,
                        &file_menu,
                        &edit_menu,
                        &controls_menu,
                        &visualizer_menu,
                        &window_menu,
                    ])
                    .build()?;
                // macOS gets the native app menu. On Windows/Linux a menu would render as a
                // bar inside the window; the same actions are keyboard shortcuts there
                // (handled in the frontend) and Settings is the gear in the top bar.
                #[cfg(target_os = "macos")]
                app.set_menu(menu)?;
                #[cfg(not(target_os = "macos"))]
                drop(menu);
            }

            // Menu clicks → tell the frontend (both builds; sleep:* is a free menu). The
            // frontend updates its store (the source of truth) + re-syncs any checkmarks.
            app.on_menu_event(move |app, event| {
                let id = event.id().as_ref().to_string();
                if id.starts_with("sleep:")
                    || id.starts_with("skin:")
                    || id.starts_with("accent:")
                    || id.starts_with("theme:")
                    || id.starts_with("visualizer:")
                    || id.starts_with("license:")
                    || id.starts_with("settings:")
                    || id.starts_with("file:")
                {
                    // Settings / Open act on the main window — bring it back first.
                    if id.starts_with("settings:") || id.starts_with("file:") {
                        show_main_window(app);
                    }
                    let _ = app.emit("menu-action", id);
                } else if id == "window:main" {
                    show_main_window(app);
                }
            });

            // Engine-owned playback: how queued items become sources, and who hears about
            // track changes. The resolver looks the offline cache up per item, so it does
            // not matter that the cache is managed further down.
            {
                let engine = h.state::<eko_core::engine::Engine>();
                engine.set_resolver(std::sync::Arc::new(player::AppResolver::new(h.clone())));
                engine.set_observer(std::sync::Arc::new(player::AppObserver::new(h.clone())));
            }

            // System "Now Playing" + hardware media keys (macOS). Must be set up on the
            // main thread, which `setup` runs on.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            media::init(&h.clone());

            // Files passed on the command line (`EKO.app/Contents/MacOS/eko song.flac`, or a
            // non-macOS launcher). Finder opens arrive as `RunEvent::Opened` instead.
            let (argv, next) = parse_open_args(std::env::args().skip(1));
            if !argv.is_empty() {
                let state = h.state::<PendingOpen>();
                let slot = if next { &state.next } else { &state.paths };
                slot.lock().unwrap().extend(argv);
            }

            // Offline cache — only compiled + initialised in Pro builds.
            // The AppHandle is needed to resolve the cache directory; `eko-core` is
            // Tauri-free, so we resolve it here and pass the path in. This expression
            // is verbatim what `OfflineCache::init` used to run against the handle —
            // changing it would silently relocate every existing user's offline library.
            // `init` still appends the `offline/` subdirectory itself.
            h.state::<PendingOpen>()
                .launched
                .store(true, std::sync::atomic::Ordering::SeqCst);

            #[cfg(feature = "pro")]
            app.manage(eko_core::pro::offline::OfflineCache::init(
                h.path()
                    .app_cache_dir()
                    .unwrap_or_else(|_| std::path::PathBuf::from(".")),
            ));

            Ok(())
        })
        // ── Unified command handler ─────────────────────────────────────────────
        // Free commands are always present.  Pro commands are wrapped in
        // `#[cfg(feature = "pro")]` so they compile away in the free build.
        .invoke_handler(tauri::generate_handler![
            commands::metadata::read_metadata,
            commands::export::export_song,
            commands::export::export_cancel,
            commands::metadata::scan_music_folder,
            commands::metadata::read_cover,
            commands::engine::engine_play,
            commands::engine::engine_play_url,
            commands::engine::engine_pause,
            commands::engine::engine_resume,
            commands::engine::engine_seek,
            commands::engine::engine_stop,
            commands::engine::engine_status,
            commands::engine::engine_bands,
            commands::engine::engine_spectrum,
            commands::engine::engine_meters,
            commands::engine::engine_set_advanced_eq,
            commands::engine::engine_set_soft_clip,
            commands::engine::engine_set_fx,
            commands::engine::engine_set_fx_loudness,
            commands::engine::engine_waveform,
            commands::loudness::loudness_get,
            import::import_sources,
            import::import_read,
            viz::viz_window,
            midi::midi_scan,
            midi::vj_window,
            viz::viz_window_mode,
            viz::viz_monitors,
            viz::viz_mirror,
            viz::viz_close_self,
            viz::viz_fullscreen,
            commands::engine::engine_set_eq,
            commands::engine::engine_set_eq_mode,
            commands::engine::engine_set_volume,
            commands::engine::engine_set_replaygain,
            commands::engine::engine_set_now_playing,
            commands::engine::engine_now_playing,
            commands::engine::engine_list_devices,
            commands::engine::engine_set_device,
            commands::engine::engine_default_device,
            commands::player::engine_poll,
            commands::player::queue_sync,
            commands::player::queue_restore,
            commands::player::queue_clear,
            commands::player::player_play,
            commands::player::player_next,
            commands::player::player_prev,
            commands::player::player_toggle,
            commands::player::player_pause,
            commands::player::player_resume,
            commands::player::player_stop,
            commands::player::player_seek,
            commands::player::player_set_modes,
            commands::player::player_set_replaygain,
            commands::player::player_set_scrobble,
            commands::player::player_sleep_after_track,
            commands::player::player_sleep_in,
            commands::player::player_cancel_sleep,
            commands::player::player_restart,
            // ── The bit-perfect seal (free — ONE derivation for the GUI and the CLI) ──
            commands::signal::signal_path,
            commands::signal::signal_replaygain,
            set_stream_origin,
            // ── Keychain commands (free — multi-server credential storage) ──
            secret_set,
            secret_get,
            secret_delete,
            // ── Visualizer menu sync (free — Galaxy ships in every build) ───
            sync_visualizer,
            take_open_files,
            paths_exist,
            // ── OpenSubsonic (free — `eko-net`; credentials never reach the webview) ──
            commands::subsonic::subsonic_set_config,
            commands::subsonic::subsonic_ping,
            commands::subsonic::subsonic_get_albums,
            commands::subsonic::subsonic_get_songs,
            commands::subsonic::subsonic_get_album,
            commands::subsonic::subsonic_search,
            commands::subsonic::subsonic_get_playlists,
            commands::subsonic::subsonic_get_playlist,
            commands::subsonic::subsonic_get_random_songs,
            commands::subsonic::subsonic_get_genres,
            commands::subsonic::subsonic_get_album_list2,
            commands::subsonic::subsonic_get_similar_songs2,
            commands::subsonic::subsonic_get_artist_info2,
            commands::subsonic::subsonic_get_starred2,
            commands::subsonic::subsonic_scrobble,
            commands::subsonic::subsonic_get_lyrics_by_song_id,
            commands::subsonic::subsonic_get_lyrics_legacy,
            // ── Pro commands (compiled away in free build) ──────────────────
            #[cfg(feature = "pro")]
            sync_menu,
            #[cfg(feature = "pro")]
            refresh_menu,
            #[cfg(feature = "pro")]
            commands::engine::engine_play_cached,
            #[cfg(feature = "pro")]
            commands::engine::engine_set_param_eq,
            #[cfg(feature = "pro")]
            commands::engine::engine_eq_curve,
            #[cfg(feature = "pro")]
            commands::engine::engine_parse_autoeq,
            #[cfg(feature = "pro")]
            commands::engine::engine_import_autoeq_file,
            #[cfg(feature = "pro")]
            commands::offline::cache_track,
            #[cfg(feature = "pro")]
            commands::offline::cache_album,
            #[cfg(feature = "pro")]
            commands::offline::remove_offline,
            #[cfg(feature = "pro")]
            commands::offline::offline_list,
            #[cfg(feature = "pro")]
            commands::offline::offline_stats,
            #[cfg(feature = "pro")]
            commands::offline::set_cache_limit,
            #[cfg(feature = "pro")]
            commands::license::license_status,
            #[cfg(feature = "pro")]
            commands::license::license_activate,
            #[cfg(feature = "pro")]
            commands::license::license_deactivate,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| match event {
            // Windows/Linux have no Dock to bring a hidden window back, so closing the main
            // window quits (the hidden mini player would otherwise keep the process alive).
            #[cfg(not(target_os = "macos"))]
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "main" => app.exit(0),
            tauri::RunEvent::Exit => {
                #[cfg(target_os = "macos")]
                eko_core::coreaudio::restore_all();
            }
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            tauri::RunEvent::Opened { urls } => {
                let paths: Vec<String> = urls
                    .into_iter()
                    .filter(|u| u.scheme() == "file")
                    .filter_map(|u| u.to_file_path().ok())
                    .filter(|p| is_supported_audio(p))
                    .filter_map(|p| p.to_str().map(|s| s.to_string()))
                    .collect();
                deliver_open_files(app, paths, false);
            }
            // Clicking the Dock icon with no visible window (e.g. after ⌘W) brings the
            // main window back instead of doing nothing.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => show_main_window(app),
            _ => {}
        });
}
