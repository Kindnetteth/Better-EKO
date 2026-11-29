import { useCallback, useEffect, useMemo, useState } from "react";
import { useDrive, driveTrack, type DriveFile } from "../gdrive/useDrive";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useLocalPlaylists } from "../local/useLocalPlaylists";
import { useContextMenu, type MenuItem } from "./ContextMenu";
import type { Track } from "../types";

/**
 * Google Drive browser: pick an account, walk folders, play, queue, add to playlists, and
 * download for offline play. Clicking a song plays the songs of that folder from there,
 * like opening a folder in a file manager.
 */

type Crumb = { id: string; name: string };
const ROOTS: Record<string, string> = { root: "My Drive", shared: "Shared with me" };

const fmtSize = (n: number | null) =>
  n == null
    ? ""
    : n >= 1e9
      ? `${(n / 1e9).toFixed(1)} GB`
      : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`;

function DriveIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M8.5 3h7l6 10.5-3.5 6h-12L2.5 13.5z" />
      <path d="M8.5 3l6 10.5M15.5 3l-6 10.5M2.5 13.5h19" />
    </svg>
  );
}

function Connect() {
  const { configured, connecting, error, connect } = useDrive();
  return (
    <div className="empty-state">
      <div className="es-icon">
        <DriveIcon />
      </div>
      <div className="es-title">Play music from Google Drive</div>
      <div className="es-sub">
        Connect your Google account to browse and play the music in your Drive, add it to playlists,
        and download songs for offline listening. EKO only asks to read your files.
      </div>
      {configured ? (
        <div className="es-actions">
          <button className="btn" disabled={connecting} onClick={() => void connect()}>
            {connecting ? "Waiting for Google…" : "Connect Google Drive"}
          </button>
        </div>
      ) : (
        <div className="es-actions">
          <button className="btn" onClick={() => useSettingsStore.getState().openSettings("drive")}>
            Set up Google Drive
          </button>
        </div>
      )}
      {connecting && (
        <div className="es-sub">Finish signing in in your browser, then come back here.</div>
      )}
      {error && <div className="es-sub drive-error">{error}</div>}
    </div>
  );
}

export function DriveView() {
  const accounts = useDrive((s) => s.accounts);
  const account = useDrive((s) => s.account);
  const loaded = useDrive((s) => s.loaded);
  const downloaded = useDrive((s) => s.downloaded);
  const progress = useDrive((s) => s.progress);
  const query = useUiStore((s) => s.query)
    .trim()
    .toLowerCase();
  const [trail, setTrail] = useState<Crumb[]>([{ id: "root", name: ROOTS.root }]);
  const [files, setFiles] = useState<DriveFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { open: openMenu, menu } = useContextMenu();
  const folder = trail[trail.length - 1];

  useEffect(() => {
    if (!loaded) void useDrive.getState().refresh();
  }, [loaded]);

  const load = useCallback(async () => {
    if (!account) return;
    setFiles(null);
    setError(null);
    try {
      const list = await useDrive.getState().list(folder.id);
      setFiles(list);
      void useDrive.getState().checkDownloaded(list.filter((f) => !f.isFolder).map((f) => f.id));
    } catch (e) {
      setError(String(e));
      setFiles([]);
    }
  }, [account, folder.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Back to the top when switching accounts.
  useEffect(() => {
    setTrail([{ id: "root", name: ROOTS.root }]);
  }, [account]);

  const shown = useMemo(
    () => (files ?? []).filter((f) => !query || f.name.toLowerCase().includes(query)),
    [files, query],
  );
  const songs = shown.filter((f) => !f.isFolder);

  if (!loaded) return <div className="empty">Loading…</div>;
  if (!accounts.length || !account) return <Connect />;

  const tracksOf = (list: DriveFile[]): Track[] => list.map((f) => driveTrack(f, account));
  const allIn = async (f: DriveFile | null): Promise<Track[]> => {
    setBusy(f ? f.name : folder.name);
    try {
      const list = f
        ? await useDrive.getState().walk(f.id)
        : await useDrive.getState().walk(folder.id);
      return tracksOf(list);
    } finally {
      setBusy(null);
    }
  };
  const playFrom = (f: DriveFile) => {
    const list = tracksOf(songs);
    const at = songs.findIndex((s) => s.id === f.id);
    const p = usePlayerStore.getState();
    p.setQueue(list, false);
    void p.playAt(Math.max(0, at));
  };
  const download = (list: Track[]) =>
    useDrive
      .getState()
      .download(
        list.flatMap((t) =>
          t.drive
            ? [{ id: t.drive.id, account: t.drive.account, name: t.path.split("/").pop() ?? "" }]
            : [],
        ),
      );
  const playlistItems = (get: () => Promise<Track[]> | Track[]): MenuItem[] => {
    const lp = useLocalPlaylists.getState();
    return [
      { separator: true },
      {
        label: "Add to New Playlist",
        onSelect: () => void Promise.resolve(get()).then((t) => lp.create(undefined, t)),
      },
      ...lp.playlists.slice(0, 10).map((p) => ({
        label: `Add to “${p.name}”`,
        onSelect: () => void Promise.resolve(get()).then((t) => lp.addTracks(p.id, t)),
      })),
    ];
  };
  const fileMenu = (f: DriveFile): MenuItem[] => {
    const t = driveTrack(f, account);
    const have = downloaded.has(f.id);
    return [
      { label: "Play", onSelect: () => playFrom(f) },
      { label: "Play Next", onSelect: () => usePlayerStore.getState().playNext([t]) },
      { label: "Add to Queue", onSelect: () => usePlayerStore.getState().addToQueue([t]) },
      ...playlistItems(() => [t]),
      { separator: true },
      have
        ? {
            label: "Remove Download",
            onSelect: () => useDrive.getState().removeDownloads([f.id]),
          }
        : {
            label: f.id in progress ? "Downloading…" : "Download for Offline",
            disabled: f.id in progress,
            onSelect: () => download([t]),
          },
    ];
  };
  const folderMenu = (f: DriveFile): MenuItem[] => [
    { label: "Open", onSelect: () => setTrail([...trail, { id: f.id, name: f.name }]) },
    {
      label: "Play All",
      onSelect: () =>
        void allIn(f).then((t) => t.length && usePlayerStore.getState().setQueue(t, true)),
    },
    {
      label: "Add All to Queue",
      onSelect: () => void allIn(f).then((t) => usePlayerStore.getState().addToQueue(t)),
    },
    ...playlistItems(() => allIn(f)),
    { separator: true },
    { label: "Download All for Offline", onSelect: () => void allIn(f).then(download) },
  ];

  return (
    <div className="view drive-view">
      <div className="hist-head drive-head">
        <h2 className="lib-title">Google Drive</h2>
        {accounts.length > 1 ? (
          <div className="seg drive-accounts" role="tablist">
            {accounts.map((a) => (
              <b
                key={a.email}
                className={a.email === account ? "on" : ""}
                role="tab"
                aria-selected={a.email === account}
                title={a.email}
                onClick={() => useDrive.getState().setAccount(a.email)}
              >
                {a.name || a.email.split("@")[0]}
              </b>
            ))}
          </div>
        ) : (
          <span className="lib-count">{account}</span>
        )}
        <div className="spacer" />
        <button
          className="btn ghost"
          title="Connect another Google account"
          onClick={() => void useDrive.getState().connect()}
        >
          + Account
        </button>
      </div>

      <div className="drive-bar">
        <div className="drive-crumbs">
          {trail.map((c, i) => (
            <span key={c.id + i}>
              {i > 0 && <span className="drive-sep">›</span>}
              <button
                className={`drive-crumb${i === trail.length - 1 ? " on" : ""}`}
                onClick={() => setTrail(trail.slice(0, i + 1))}
              >
                {c.name}
              </button>
            </span>
          ))}
        </div>
        <div className="seg drive-roots">
          {(["root", "shared"] as const).map((r) => (
            <b
              key={r}
              className={trail[0].id === r ? "on" : ""}
              onClick={() => setTrail([{ id: r, name: ROOTS[r] }])}
            >
              {ROOTS[r]}
            </b>
          ))}
        </div>
      </div>

      {songs.length > 0 && (
        <div className="drive-actions">
          <button className="btn" onClick={() => playFrom(songs[0])}>
            Play
          </button>
          <button
            className="btn ghost"
            onClick={() => usePlayerStore.getState().addToQueue(tracksOf(songs))}
          >
            Add to Queue
          </button>
          <button className="btn ghost" onClick={() => download(tracksOf(songs))}>
            Download {songs.length === 1 ? "song" : `${songs.length} songs`}
          </button>
        </div>
      )}

      {busy && <div className="drive-note">Reading “{busy}”…</div>}
      {error && <div className="drive-note drive-error">{error}</div>}

      {files == null ? (
        <div className="empty">Loading…</div>
      ) : shown.length === 0 ? (
        <div className="empty">{query ? "No matches." : "No music in this folder."}</div>
      ) : (
        <div className="tracklist">
          {shown.map((f) => {
            const pct = progress[f.id];
            return (
              <div
                key={f.id}
                className={`trow drive-row${f.isFolder ? " is-folder" : ""}`}
                role="button"
                tabIndex={0}
                onClick={() =>
                  f.isFolder ? setTrail([...trail, { id: f.id, name: f.name }]) : playFrom(f)
                }
                onContextMenu={openMenu(f.isFolder ? folderMenu(f) : fileMenu(f))}
              >
                <span className="drive-ic" aria-hidden="true">
                  {f.isFolder ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M3 7l2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7z" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M9 18V5l12-2v13" />
                      <circle cx="6" cy="18" r="3" />
                      <circle cx="18" cy="16" r="3" />
                    </svg>
                  )}
                </span>
                <span className="tt">{f.name}</span>
                {!f.isFolder && (
                  <span className="drive-state">
                    {pct != null ? (
                      <span className="tag">{Math.round(pct * 100)}%</span>
                    ) : downloaded.has(f.id) ? (
                      <span className="tag tag--ok" title="Downloaded for offline play">
                        Offline
                      </span>
                    ) : null}
                  </span>
                )}
                <span className="du">{f.isFolder ? "" : fmtSize(f.size)}</span>
              </div>
            );
          })}
          {menu}
        </div>
      )}
    </div>
  );
}
