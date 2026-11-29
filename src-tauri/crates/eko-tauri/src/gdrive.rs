//! Google Drive: connect accounts, browse folders, stream and download audio.
//!
//! * **Sign-in** is Google's installed-app flow: the system browser opens Google's own
//!   consent page, Google redirects to a one-shot listener on `127.0.0.1`, and the code is
//!   exchanged with PKCE. EKO never sees a password. Only read access is requested
//!   (`drive.readonly`).
//! * **Tokens**: the refresh token goes into the same secret store as server passwords
//!   (Keychain + obfuscated mirror, see `secret_set` in `lib.rs`); short-lived access tokens
//!   live in memory only. Queue items carry a Drive file id and an account, never a token
//!   or URL; the player's resolver signs the request when an item starts.
//! * **Offline**: downloads are plain files in `<app data>/drive_cache/<file id>.<ext>`.
//!   The resolver plays a downloaded copy when there is one.
//! * **Google key**: a build can embed an OAuth client (`EKO_GOOGLE_CLIENT_ID` /
//!   `EKO_GOOGLE_CLIENT_SECRET` at compile time), and anyone can use their own from
//!   Settings. For installed apps Google does not treat the client secret as secret.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const API: &str = "https://www.googleapis.com/drive/v3";
const SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const SHORTCUT_MIME: &str = "application/vnd.google-apps.shortcut";
/// How long the browser sign-in may take before EKO gives up waiting.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// Upper bound for "play / download a whole folder", so a huge Drive can't stall the app.
const WALK_LIMIT: usize = 5000;

const BUILTIN_CLIENT_ID: Option<&str> = option_env!("EKO_GOOGLE_CLIENT_ID");
const BUILTIN_CLIENT_SECRET: Option<&str> = option_env!("EKO_GOOGLE_CLIENT_SECRET");
const CLIENT_SECRET_KEY: &str = "gdrive:client_secret";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub email: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size: Option<u64>,
    pub is_folder: bool,
    pub modified: Option<String>,
}

/// Live state: access tokens (memory only) and files currently downloading.
#[derive(Default)]
pub struct Drive {
    tokens: Mutex<HashMap<String, (String, Instant)>>,
    downloading: Mutex<HashSet<String>>,
    /// Which account can read a file, for songs imported without one (see `token_for_file`).
    file_accounts: Mutex<HashMap<String, String>>,
}

fn http() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .unwrap_or_else(|_| reqwest::blocking::Client::new())
}

/// A reqwest error without its URL (a URL here can carry a token or an auth code).
fn safe(e: reqwest::Error) -> String {
    e.without_url().to_string()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

// ── Google key (OAuth client) ───────────────────────────────────────────────────────

#[derive(Default, Serialize, Deserialize)]
struct CustomClient {
    id: String,
}

fn custom_client(app: &AppHandle) -> Option<(String, String)> {
    let raw = std::fs::read_to_string(data_dir(app).ok()?.join("gdrive_client.json")).ok()?;
    let c: CustomClient = serde_json::from_str(&raw).ok()?;
    if c.id.trim().is_empty() {
        return None;
    }
    let secret = crate::secret_get(app.clone(), CLIENT_SECRET_KEY.into())
        .ok()
        .flatten()
        .unwrap_or_default();
    Some((c.id.trim().to_string(), secret))
}

fn client(app: &AppHandle) -> Result<(String, String), String> {
    if let Some(c) = custom_client(app) {
        return Ok(c);
    }
    match (BUILTIN_CLIENT_ID, BUILTIN_CLIENT_SECRET) {
        (Some(id), secret) if !id.is_empty() => Ok((id.into(), secret.unwrap_or("").into())),
        _ => Err("No Google key is set up. Add one in Settings ▸ Google Drive.".into()),
    }
}

// ── Accounts ────────────────────────────────────────────────────────────────────────

fn accounts_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("gdrive_accounts.json"))
}

pub fn accounts(app: &AppHandle) -> Vec<Account> {
    accounts_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_accounts(app: &AppHandle, list: &[Account]) -> Result<(), String> {
    let p = accounts_path(app)?;
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    std::fs::write(p, serde_json::to_string_pretty(list).unwrap_or_default())
        .map_err(|e| e.to_string())
}

fn refresh_key(email: &str) -> String {
    format!("gdrive:refresh:{email}")
}

// ── Sign-in (loopback + PKCE) ───────────────────────────────────────────────────────

fn random_string(len: usize) -> String {
    use rand::distributions::Alphanumeric;
    use rand::Rng;
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

fn pkce_challenge(verifier: &str) -> String {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    expires_in: u64,
    #[serde(default)]
    refresh_token: Option<String>,
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>EKO</title>\
<body style=\"font:15px -apple-system,Segoe UI,sans-serif;background:#1d1f24;color:#eee;\
display:grid;place-items:center;height:90vh\"><div style=\"text-align:center\">\
<h2>Google Drive is connected</h2><p>You can close this tab and go back to EKO.</p></div>";
const FAIL_PAGE: &str = "<!doctype html><meta charset=utf-8><title>EKO</title>\
<body style=\"font:15px -apple-system,Segoe UI,sans-serif;background:#1d1f24;color:#eee;\
display:grid;place-items:center;height:90vh\"><div style=\"text-align:center\">\
<h2>Not connected</h2><p>Sign-in was cancelled. You can close this tab.</p></div>";

/// Wait for Google's redirect on `listener`; returns the `code`.
fn wait_for_code(listener: TcpListener, state: &str) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        if Instant::now() > deadline {
            return Err("Sign-in timed out.".into());
        }
        let (mut stream, _) = match listener.accept() {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut line = String::new();
        let _ = BufReader::new(&mut stream).read_line(&mut line);
        // "GET /?state=…&code=… HTTP/1.1"
        let target = line.split_whitespace().nth(1).unwrap_or("/");
        let parsed = url::Url::parse(&format!("http://127.0.0.1{target}")).ok();
        let params: HashMap<String, String> = parsed
            .map(|u| u.query_pairs().into_owned().collect())
            .unwrap_or_default();
        let respond = |stream: &mut std::net::TcpStream, body: &str| {
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        };
        if let Some(err) = params.get("error") {
            respond(&mut stream, FAIL_PAGE);
            return Err(if err == "access_denied" {
                "Sign-in was cancelled.".into()
            } else {
                format!("Google said: {err}")
            });
        }
        let Some(code) = params.get("code") else {
            // A favicon or other stray request: answer it and keep waiting.
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
            continue;
        };
        if params.get("state").map(String::as_str) != Some(state) {
            respond(&mut stream, FAIL_PAGE);
            return Err("Sign-in response didn't match. Please try again.".into());
        }
        respond(&mut stream, DONE_PAGE);
        return Ok(code.clone());
    }
}

fn sign_in(app: &AppHandle) -> Result<Account, String> {
    use tauri_plugin_opener::OpenerExt;
    let (client_id, client_secret) = client(app)?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}");
    let verifier = random_string(64);
    let state = random_string(24);
    let url = url::Url::parse_with_params(
        AUTH_URL,
        &[
            ("client_id", client_id.as_str()),
            ("redirect_uri", redirect.as_str()),
            ("response_type", "code"),
            ("scope", &format!("{SCOPE} email")),
            ("code_challenge", &pkce_challenge(&verifier)),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "consent select_account"),
            ("state", state.as_str()),
        ],
    )
    .map_err(|e| e.to_string())?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())?;
    let code = wait_for_code(listener, &state)?;

    let tok: TokenResponse = http()
        .post(TOKEN_URL)
        .form(&[
            ("code", code.as_str()),
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("redirect_uri", redirect.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(safe)?
        .json()
        .map_err(safe)?;
    let refresh = tok
        .refresh_token
        .ok_or("Google didn't grant offline access. Please try again.")?;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct User {
        email_address: String,
        #[serde(default)]
        display_name: String,
    }
    #[derive(Deserialize)]
    struct About {
        user: User,
    }
    let about: About = http()
        .get(format!("{API}/about"))
        .query(&[("fields", "user(emailAddress,displayName)")])
        .bearer_auth(&tok.access_token)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(safe)?
        .json()
        .map_err(safe)?;
    let account = Account {
        email: about.user.email_address,
        name: about.user.display_name,
    };

    crate::secret_set(app.clone(), refresh_key(&account.email), refresh)?;
    app.state::<Drive>().tokens.lock().unwrap().insert(
        account.email.clone(),
        (
            tok.access_token,
            Instant::now() + Duration::from_secs(tok.expires_in.max(60)),
        ),
    );
    let mut list = accounts(app);
    list.retain(|a| a.email != account.email);
    list.push(account.clone());
    save_accounts(app, &list)?;
    Ok(account)
}

/// A valid access token for `email`, refreshed when it has (nearly) expired.
pub fn access_token(app: &AppHandle, email: &str) -> Result<String, String> {
    let drive = app.state::<Drive>();
    if let Some((tok, until)) = drive.tokens.lock().unwrap().get(email) {
        if *until > Instant::now() + Duration::from_secs(60) {
            return Ok(tok.clone());
        }
    }
    let refresh = crate::secret_get(app.clone(), refresh_key(email))?
        .ok_or_else(|| format!("{email} is signed out of Google Drive."))?;
    let (client_id, client_secret) = client(app)?;
    let resp = http()
        .post(TOKEN_URL)
        .form(&[
            ("refresh_token", refresh.as_str()),
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .map_err(safe)?;
    if resp.status().as_u16() == 400 || resp.status().as_u16() == 401 {
        return Err(format!(
            "Google signed {email} out. Reconnect it in Settings ▸ Google Drive."
        ));
    }
    let tok: TokenResponse = resp
        .error_for_status()
        .map_err(safe)?
        .json()
        .map_err(safe)?;
    drive.tokens.lock().unwrap().insert(
        email.to_string(),
        (
            tok.access_token.clone(),
            Instant::now() + Duration::from_secs(tok.expires_in.max(60)),
        ),
    );
    Ok(tok.access_token)
}

// ── Listing ─────────────────────────────────────────────────────────────────────────

pub fn is_audio_name(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| eko_core::metadata::AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawShortcut {
    target_id: String,
    #[serde(default)]
    target_mime_type: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFile {
    id: String,
    name: String,
    mime_type: String,
    #[serde(default)]
    size: Option<String>,
    #[serde(default)]
    modified_time: Option<String>,
    #[serde(default)]
    shortcut_details: Option<RawShortcut>,
}

impl RawFile {
    /// Folders and audio only; shortcuts resolve to what they point at.
    fn into_entry(self) -> Option<DriveFile> {
        let (id, mime) = match (self.mime_type.as_str(), self.shortcut_details) {
            (SHORTCUT_MIME, Some(s)) => (s.target_id, s.target_mime_type),
            _ => (self.id, self.mime_type),
        };
        let is_folder = mime == FOLDER_MIME;
        if !is_folder && !(is_audio_name(&self.name) || mime.starts_with("audio/")) {
            return None;
        }
        Some(DriveFile {
            id,
            name: self.name,
            mime_type: mime,
            size: self.size.and_then(|s| s.parse().ok()),
            is_folder,
            modified: self.modified_time,
        })
    }
}

const FILE_FIELDS: &str =
    "id,name,mimeType,size,modifiedTime,shortcutDetails(targetId,targetMimeType)";

/// The folders and audio files in `folder` ("root" = My Drive, "shared" = Shared with me).
pub fn list(app: &AppHandle, email: &str, folder: &str) -> Result<Vec<DriveFile>, String> {
    let token = access_token(app, email)?;
    let q = if folder == "shared" {
        "sharedWithMe and trashed=false".to_string()
    } else {
        let f: String = folder
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        format!("'{f}' in parents and trashed=false")
    };
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Page {
        #[serde(default)]
        files: Vec<RawFile>,
        #[serde(default)]
        next_page_token: Option<String>,
    }
    let mut out = Vec::new();
    let mut page_token: Option<String> = None;
    loop {
        let fields = format!("nextPageToken,files({FILE_FIELDS})");
        let mut req = http()
            .get(format!("{API}/files"))
            .bearer_auth(&token)
            .query(&[
                ("q", q.as_str()),
                ("fields", fields.as_str()),
                ("pageSize", "1000"),
                ("orderBy", "folder,name_natural"),
                ("supportsAllDrives", "true"),
                ("includeItemsFromAllDrives", "true"),
            ]);
        if let Some(t) = &page_token {
            req = req.query(&[("pageToken", t.as_str())]);
        }
        let page: Page = req
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(safe)?
            .json()
            .map_err(safe)?;
        out.extend(page.files.into_iter().filter_map(RawFile::into_entry));
        match page.next_page_token {
            Some(t) if out.len() < WALK_LIMIT => page_token = Some(t),
            _ => break,
        }
    }
    Ok(out)
}

/// Every audio file under `folder`, depth-first in name order (capped at `WALK_LIMIT`).
pub fn walk(app: &AppHandle, email: &str, folder: &str) -> Result<Vec<DriveFile>, String> {
    let mut out = Vec::new();
    let mut stack = vec![folder.to_string()];
    let mut seen = HashSet::new();
    while let Some(f) = stack.pop() {
        if !seen.insert(f.clone()) || out.len() >= WALK_LIMIT {
            continue;
        }
        let entries = list(app, email, &f)?;
        let mut sub = Vec::new();
        for e in entries {
            if e.is_folder {
                sub.push(e.id);
            } else {
                out.push(e);
            }
        }
        // Reverse so the stack visits sub-folders in name order.
        stack.extend(sub.into_iter().rev());
    }
    out.truncate(WALK_LIMIT);
    Ok(out)
}

/// A token that can read Drive file `id`. Songs imported before Drive was connected carry
/// no account (`account` is empty): the first connected account that can see the file is
/// used, and remembered.
pub fn token_for_file(app: &AppHandle, account: &str, id: &str) -> Option<String> {
    if !account.is_empty() {
        return access_token(app, account).ok();
    }
    let drive = app.state::<Drive>();
    let known = drive.file_accounts.lock().unwrap().get(id).cloned();
    if let Some(email) = known {
        return access_token(app, &email).ok();
    }
    let email = accounts(app)
        .into_iter()
        .find(|a| get_file(app, &a.email, id).is_some())?
        .email;
    drive
        .file_accounts
        .lock()
        .unwrap()
        .insert(id.to_string(), email.clone());
    access_token(app, &email).ok()
}

/// Look a file up by id with `email`'s access; `None` when that account can't see it.
fn get_file(app: &AppHandle, email: &str, id: &str) -> Option<DriveFile> {
    let token = access_token(app, email).ok()?;
    let raw: RawFile = http()
        .get(format!("{API}/files/{id}"))
        .bearer_auth(token)
        .query(&[("fields", FILE_FIELDS), ("supportsAllDrives", "true")])
        .send()
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .ok()?;
    raw.into_entry()
}

// ── Offline copies ──────────────────────────────────────────────────────────────────

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("drive_cache"))
}

fn ext_of(name: &str) -> String {
    std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| e.chars().all(|c| c.is_ascii_alphanumeric()) && e.len() <= 5)
        .unwrap_or_else(|| "audio".into())
}

/// The downloaded copy of Drive file `id`, if there is a complete one.
pub fn cached_path(app: &AppHandle, id: &str) -> Option<PathBuf> {
    let dir = cache_dir(app).ok()?;
    let prefix = format!("{id}.");
    std::fs::read_dir(dir).ok()?.flatten().find_map(|e| {
        let name = e.file_name().to_string_lossy().to_string();
        (name.starts_with(&prefix) && !name.ends_with(".part")).then(|| e.path())
    })
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub account: String,
    pub id: String,
    pub name: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadEvent {
    id: String,
    /// "progress" | "done" | "error"
    state: &'static str,
    received: u64,
    total: Option<u64>,
    error: Option<String>,
}

fn download_one(app: &AppHandle, item: &DownloadItem) -> Result<(), String> {
    if cached_path(app, &item.id).is_some() {
        return Ok(());
    }
    let dir = cache_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let token = access_token(app, &item.account)?;
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(safe)?;
    let mut resp = client
        .get(format!("{API}/files/{}", item.id))
        .bearer_auth(token)
        .query(&[("alt", "media"), ("supportsAllDrives", "true")])
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(safe)?;
    let total = resp.content_length();
    let final_path = dir.join(format!("{}.{}", item.id, ext_of(&item.name)));
    let part = final_path.with_extension(format!("{}.part", ext_of(&item.name)));
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut received = 0u64;
    let mut last_emit = 0u64;
    loop {
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        received += n as u64;
        if received - last_emit >= 1024 * 1024 {
            last_emit = received;
            let _ = app.emit(
                "gdrive-download",
                DownloadEvent {
                    id: item.id.clone(),
                    state: "progress",
                    received,
                    total,
                    error: None,
                },
            );
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    if total.is_some_and(|t| t != received) {
        let _ = std::fs::remove_file(&part);
        return Err("Download was interrupted.".into());
    }
    std::fs::rename(&part, &final_path).map_err(|e| e.to_string())?;
    Ok(())
}

fn dir_size(dir: &std::path::Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|it| {
            it.flatten()
                .filter_map(|e| e.metadata().ok())
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0)
}

// ── Commands ────────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// A Google key is available (built in or the user's own).
    configured: bool,
    /// The user's own key is in use.
    custom: bool,
    custom_id: String,
    accounts: Vec<Account>,
}

#[tauri::command]
pub fn gdrive_status(app: AppHandle) -> Status {
    let custom = custom_client(&app);
    Status {
        configured: client(&app).is_ok(),
        custom: custom.is_some(),
        custom_id: custom.map(|c| c.0).unwrap_or_default(),
        accounts: accounts(&app),
    }
}

/// Use your own Google key (empty `id` goes back to the built-in one).
#[tauri::command]
pub fn gdrive_set_client(app: AppHandle, id: String, secret: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let _ = std::fs::create_dir_all(&dir);
    std::fs::write(
        dir.join("gdrive_client.json"),
        serde_json::to_string(&CustomClient {
            id: id.trim().to_string(),
        })
        .unwrap_or_default(),
    )
    .map_err(|e| e.to_string())?;
    if secret.trim().is_empty() {
        crate::secret_delete(app.clone(), CLIENT_SECRET_KEY.into())?;
    } else {
        crate::secret_set(app.clone(), CLIENT_SECRET_KEY.into(), secret.trim().into())?;
    }
    // Tokens were issued to the old key.
    app.state::<Drive>().tokens.lock().unwrap().clear();
    Ok(())
}

/// Use the key file Google offers to download after creating a "Desktop app" OAuth client
/// (`client_secret_….json`). Returns the client id.
#[tauri::command]
pub fn gdrive_use_key_file(app: AppHandle, path: String) -> Result<String, String> {
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let (id, secret) = parse_key_file(&raw)?;
    gdrive_set_client(app, id.clone(), secret)?;
    Ok(id)
}

fn parse_key_file(raw: &str) -> Result<(String, String), String> {
    let v: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| "That isn't a Google key file. Pick the .json file Google downloaded.")?;
    let c = v
        .get("installed")
        .or_else(|| v.get("web"))
        .ok_or("That file isn't an OAuth client key. Create one of type “Desktop app”.")?;
    let id = c
        .get("client_id")
        .and_then(|x| x.as_str())
        .filter(|x| !x.is_empty())
        .ok_or("The key file has no client id.")?;
    let secret = c
        .get("client_secret")
        .and_then(|x| x.as_str())
        .unwrap_or("");
    Ok((id.to_string(), secret.to_string()))
}

#[tauri::command]
pub async fn gdrive_add_account(app: AppHandle) -> Result<Account, String> {
    tauri::async_runtime::spawn_blocking(move || sign_in(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gdrive_remove_account(app: AppHandle, email: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(Some(refresh)) = crate::secret_get(app.clone(), refresh_key(&email)) {
            let _ = http().post(REVOKE_URL).form(&[("token", refresh)]).send();
        }
        crate::secret_delete(app.clone(), refresh_key(&email))?;
        app.state::<Drive>().tokens.lock().unwrap().remove(&email);
        let mut list = accounts(&app);
        list.retain(|a| a.email != email);
        save_accounts(&app, &list)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gdrive_list(
    app: AppHandle,
    account: String,
    folder: String,
) -> Result<Vec<DriveFile>, String> {
    tauri::async_runtime::spawn_blocking(move || list(&app, &account, &folder))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gdrive_walk(
    app: AppHandle,
    account: String,
    folder: String,
) -> Result<Vec<DriveFile>, String> {
    tauri::async_runtime::spawn_blocking(move || walk(&app, &account, &folder))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    account: String,
    file: DriveFile,
}

/// For each Drive file id, the first connected account that can read it (import).
#[tauri::command]
pub async fn gdrive_find(app: AppHandle, ids: Vec<String>) -> Result<Vec<Option<Found>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let accts = accounts(&app);
        let find = |id: &String| {
            accts.iter().find_map(|a| {
                get_file(&app, &a.email, id).map(|file| Found {
                    account: a.email.clone(),
                    file,
                })
            })
        };
        // A few lookups at a time: an imported playlist can hold hundreds of Drive songs.
        let chunk = ids.len().div_ceil(8).max(1);
        std::thread::scope(|scope| {
            let workers: Vec<_> = ids
                .chunks(chunk)
                .map(|part| scope.spawn(move || part.iter().map(find).collect::<Vec<_>>()))
                .collect();
            workers
                .into_iter()
                .flat_map(|w| w.join().unwrap_or_default())
                .collect()
        })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Download files for offline play, one after another, in the background. Progress and
/// completion arrive as `gdrive-download` events.
#[tauri::command]
pub fn gdrive_download(app: AppHandle, items: Vec<DownloadItem>) {
    std::thread::spawn(move || {
        for item in items {
            {
                let drive = app.state::<Drive>();
                let mut busy = drive.downloading.lock().unwrap();
                if !busy.insert(item.id.clone()) {
                    continue;
                }
            }
            let result = download_one(&app, &item);
            app.state::<Drive>()
                .downloading
                .lock()
                .unwrap()
                .remove(&item.id);
            let _ = app.emit(
                "gdrive-download",
                DownloadEvent {
                    id: item.id.clone(),
                    state: if result.is_ok() { "done" } else { "error" },
                    received: 0,
                    total: None,
                    error: result.err(),
                },
            );
        }
    });
}

/// Which of `ids` have a downloaded copy.
#[tauri::command]
pub fn gdrive_downloaded(app: AppHandle, ids: Vec<String>) -> Vec<bool> {
    let names: HashSet<String> = cache_dir(&app)
        .ok()
        .and_then(|d| std::fs::read_dir(d).ok())
        .map(|it| {
            it.flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .filter(|n| !n.ends_with(".part"))
                .filter_map(|n| n.split('.').next().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    ids.iter().map(|id| names.contains(id)).collect()
}

#[tauri::command]
pub fn gdrive_remove_downloads(app: AppHandle, ids: Vec<String>) {
    for id in ids {
        if let Some(p) = cached_path(&app, &id) {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Bytes used by downloaded Drive files.
#[tauri::command]
pub fn gdrive_cache_size(app: AppHandle) -> u64 {
    cache_dir(&app).map(|d| dir_size(&d)).unwrap_or(0)
}

#[tauri::command]
pub fn gdrive_clear_cache(app: AppHandle) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_matches_the_rfc_7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn listing_keeps_folders_and_audio_and_follows_shortcuts() {
        let raw = |name: &str, mime: &str| RawFile {
            id: "x".into(),
            name: name.into(),
            mime_type: mime.into(),
            size: Some("10".into()),
            modified_time: None,
            shortcut_details: None,
        };
        assert!(raw("Albums", FOLDER_MIME).into_entry().unwrap().is_folder);
        assert!(raw("song.flac", "application/octet-stream")
            .into_entry()
            .is_some());
        assert!(raw("voice", "audio/mpeg").into_entry().is_some());
        assert!(raw("notes.pdf", "application/pdf").into_entry().is_none());
        let sc = RawFile {
            shortcut_details: Some(RawShortcut {
                target_id: "real".into(),
                target_mime_type: FOLDER_MIME.into(),
            }),
            ..raw("Link", SHORTCUT_MIME)
        };
        let e = sc.into_entry().unwrap();
        assert_eq!((e.id.as_str(), e.is_folder), ("real", true));
    }

    #[test]
    fn key_files_from_google_are_read() {
        let raw = r#"{"installed":{"client_id":"123-abc.apps.googleusercontent.com","project_id":"eko","client_secret":"GOCSPX-x","redirect_uris":["http://localhost"]}}"#;
        assert_eq!(
            parse_key_file(raw).unwrap(),
            ("123-abc.apps.googleusercontent.com".into(), "GOCSPX-x".into())
        );
        assert!(parse_key_file("{}").is_err());
        assert!(parse_key_file("not json").is_err());
    }

    #[test]
    fn cache_names_keep_a_safe_extension() {
        assert_eq!(ext_of("Song.FLAC"), "flac");
        assert_eq!(ext_of("no extension"), "audio");
        assert_eq!(ext_of("weird.m/p3"), "audio");
    }
}
