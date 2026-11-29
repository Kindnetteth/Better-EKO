import { formatTime, trackLabel } from "../lib/format";
import { LocalCover } from "./LocalCover";
import { Marquee } from "./Marquee";
import { useContextMenu } from "./ContextMenu";
import { useLibrary, type LibraryCard } from "../hooks/useLibrary";
import { OfflineView, SmartPlaylistsView } from "@pro";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { HistoryView } from "./HistoryView";
import { DriveView } from "./DriveView";
import { useLocal } from "../local/useLocal";
import { useLocalPlaylists } from "../local/useLocalPlaylists";
import { useSubsonic } from "../subsonic/useSubsonic";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";
import { isFileTrack, type Track } from "../types";

/** Local paths among `tracks` that are missing on disk (moved / deleted). Read-only check. */
function useMissing(tracks: Track[] | undefined): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(new Set());
  useEffect(() => {
    const paths = (tracks ?? []).filter(isFileTrack).map((t) => t.path);
    if (paths.length === 0) {
      setMissing(new Set());
      return;
    }
    let alive = true;
    invoke<boolean[]>("paths_exist", { paths })
      .then((ok) => alive && setMissing(new Set(paths.filter((_, i) => !ok[i]))))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [tracks]);
  return missing;
}

/** Server unreachable / not configured — inline, never a blocking popup. */
function ServerEmptyState() {
  const status = useSubsonic((s) => s.status);
  const error = useSubsonic((s) => s.error);
  const servers = useSubsonic((s) => s.serverList);
  const autoReconnect = useSettingsStore((s) => s.autoReconnect);
  const active = servers.servers.find((x) => x.id === servers.activeId);
  const openServer = () => useSettingsStore.getState().openSettings("server");
  const useLocalFiles = () => useUiStore.getState().setSource("local");
  return (
    <div className="empty-state">
      <div className="es-title">
        {!active
          ? "No server configured"
          : status === "connecting"
            ? `Connecting to ${active.name}…`
            : `${active.name} is unavailable`}
      </div>
      <div className="es-sub">
        {!active
          ? "Add a Navidrome or OpenSubsonic server in Settings, or keep using local files."
          : status === "connecting"
            ? active.baseUrl
            : `${error ?? "The server could not be reached."}${
                autoReconnect ? " EKO will keep retrying in the background." : ""
              }`}
      </div>
      <div className="es-actions">
        {active && status !== "connecting" && (
          <button
            className="btn"
            onClick={() => void useSubsonic.getState().connectById(active.id)}
          >
            Retry now
          </button>
        )}
        <button className={`btn${active ? " ghost" : ""}`} onClick={openServer}>
          {active ? "Server Settings" : "Add Server…"}
        </button>
        <button className="btn ghost" onClick={useLocalFiles}>
          Use Local Files
        </button>
      </div>
    </div>
  );
}

/** Editable header bits for a LOCAL playlist detail. */
function LocalPlaylistTitle({ id, name }: { id: string; name: string }) {
  const [v, setV] = useState(name);
  useEffect(() => setV(name), [name]);
  return (
    <input
      className="pl-title-input"
      value={v}
      aria-label="Playlist name"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => useLocalPlaylists.getState().rename(id, v)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setV(name);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/**
 * Porcelain library surface — pure presentation over the shared `useLibrary()` brain.
 * All source/normalisation/nav/menu logic lives in the hook; this file renders pixels and
 * never touches `useSubsonic` / `useLocal` directly (Phase 1 / Gate 2 of the theming plan).
 */
export function LibraryView() {
  const lib = useLibrary();
  const localError = useLocal((s) => s.error);
  const missing = useMissing(lib.detail?.localPlaylistId ? lib.detail.tracks : undefined);
  const { open: openMenu, menu } = useContextMenu();

  const albumMenu = (c: LibraryCard) => openMenu(lib.albumMenuItems(c));
  const trackMenu = (tracks: Parameters<typeof lib.trackMenuItems>[0], i: number) =>
    openMenu(lib.trackMenuItems(tracks, i));

  const {
    source,
    section,
    sort,
    setSort,
    query,
    connected,
    localRoot,
    localStatus,
    capabilities,
    currentTrackId: curId,
    albumsLoading,
    searching,
    serverSearchActive,
    songsLoading,
    songsLoaded,
    cards,
    folders,
    playlists,
    artists,
    tracksIndex,
    detail,
    artist,
  } = lib;

  // ---- history (independent of the source) ----
  if (section === "history") return <HistoryView />;
  if (section === "drive") return <DriveView />;

  // ---- offline section (Pro) ----
  if (section === "offline") return <OfflineView />;

  // ---- smart playlists section (Pro creation, free viewing) ----
  if (section === "smart-playlists") return <SmartPlaylistsView />;

  // ---- empty states ----
  if (source === "server" && !connected) return <ServerEmptyState />;
  // No music folder yet: albums/artists/tracks/folders have nothing to show, but playlists
  // (imported ones, Google Drive songs) and an open playlist still do.
  if (source === "local" && !localRoot && section !== "playlists" && !detail) {
    return (
      <div className="empty-state">
        <div className="es-icon">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 7l2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7z" />
            <path d="M11 18v-4.5l4-1V17" />
            <circle cx="9.6" cy="18" r="1.4" />
            <circle cx="13.6" cy="17" r="1.4" />
          </svg>
        </div>
        <div className="es-title">Your library is empty</div>
        <div className="es-sub">
          Add a folder of music on your Mac or an external drive — EKO reads the tags and builds
          your library. You can also add individual files, or just drop them onto the window.
        </div>
        <div className="es-actions">
          <button className="btn" onClick={lib.pickFolder}>
            Add Folder…
          </button>
          <button className="btn ghost" onClick={() => void useLocal.getState().pickFiles()}>
            Add Files…
          </button>
        </div>
      </div>
    );
  }
  if (source === "local" && localStatus === "scanning" && lib.cards.length === 0)
    return <div className="empty">Scanning {localRoot}…</div>;
  const notice =
    source === "local" && localError ? (
      <div className="notice" role="status">
        {localError}
        <div className="spacer" />
        <button className="set-link" onClick={() => useLocal.getState().rescan()}>
          Rescan
        </button>
      </div>
    ) : null;

  // ---- album detail ----
  if (detail) {
    return (
      <div className="view detail">
        <div
          className="back"
          onClick={lib.closeDetail}
          role="button"
          tabIndex={0}
          aria-label={`Back to ${detail.from ?? "Albums"}`}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? lib.closeDetail() : undefined)}
        >
          ‹ {detail.from ?? "Albums"}
        </div>
        <div className="detail-head">
          <div className="art">
            {detail.cover ? (
              <img src={detail.cover} alt="" />
            ) : detail.coverPath ? (
              <LocalCover path={detail.coverPath} />
            ) : null}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            {detail.localPlaylistId ? (
              <LocalPlaylistTitle id={detail.localPlaylistId} name={detail.name} />
            ) : (
              <h2>{detail.name}</h2>
            )}
            <div className="meta">
              {detail.artist} · {detail.tracks.length} tracks ·{" "}
              {formatTime(detail.tracks.reduce((a, t) => a + (t.duration || 0), 0))}
            </div>
            <div className="detail-actions">
              <div
                className="btn"
                onClick={() => lib.playDetail(0)}
                role="button"
                tabIndex={0}
                aria-label="Play all tracks"
                onKeyDown={(e) =>
                  e.key === "Enter" || e.key === " " ? lib.playDetail(0) : undefined
                }
              >
                ▸ Play all
              </div>
              <div
                className="btn ghost"
                onClick={lib.playDetailNext}
                role="button"
                tabIndex={0}
                aria-label="Play next"
                title="Play after the current track"
                onKeyDown={(e) =>
                  e.key === "Enter" || e.key === " " ? lib.playDetailNext() : undefined
                }
              >
                Play Next
              </div>
              <div
                className="btn ghost"
                onClick={lib.addDetailToQueue}
                role="button"
                tabIndex={0}
                aria-label="Add to queue"
                title="Add to the end of the queue"
                onKeyDown={(e) =>
                  e.key === "Enter" || e.key === " " ? lib.addDetailToQueue() : undefined
                }
              >
                + Queue
              </div>
              {detail.localPlaylistId && (
                <button
                  className="btn ghost danger"
                  onClick={() => {
                    useLocalPlaylists.getState().remove(detail.localPlaylistId!);
                    lib.closeDetail();
                  }}
                >
                  Delete Playlist
                </button>
              )}
            </div>
          </div>
        </div>
        <div className="tracklist">
          {detail.tracks.length === 0 && (
            <div className="empty">
              Empty playlist — right-click tracks or albums and choose “Add to …”.
            </div>
          )}
          {detail.tracks.map((t, i) => {
            const gone = missing.has(t.path);
            return (
              <div
                key={`${t.id}-${i}`}
                className={`trow${t.id === curId ? " playing" : ""}${gone ? " unavailable" : ""}`}
                onClick={() => {
                  if (gone) return;
                  // Skip unavailable files so one moved file can't break the run.
                  const playable = detail.tracks.filter((x) => !missing.has(x.path));
                  lib.playFrom(playable, playable.indexOf(t));
                }}
                onContextMenu={trackMenu(detail.tracks, i)}
                title={gone ? "File not found — it was moved or deleted" : undefined}
              >
                <span className="n">{String(i + 1).padStart(2, "0")}</span>
                <span className="tt">{trackLabel(t)}</span>
                {gone && <span className="tag">File not found</span>}
                <span className="du">{formatTime(t.duration)}</span>
              </div>
            );
          })}
        </div>
        {menu}
      </div>
    );
  }

  const sortBar = (
    <div className="lib-bar">
      <span className="lib-sort-lbl">SORT</span>
      {(
        [
          ["artist", "Artist"],
          ["name", "Title"],
          ["year", "Year"],
        ] as const
      ).map(([k, label]) => (
        <button key={k} className={`seg-btn${sort === k ? " on" : ""}`} onClick={() => setSort(k)}>
          {label}
        </button>
      ))}
    </div>
  );

  const albumGrid = (list: LibraryCard[]) =>
    list.length === 0 ? (
      <div className="empty">{query ? "No matches." : "No albums found."}</div>
    ) : (
      <div className="grid">
        {menu}
        {lib.sortCards(list).map((c) => (
          <div
            key={c.id}
            className="card"
            onClick={() => void lib.openAlbum(c.id)}
            onContextMenu={albumMenu(c)}
          >
            <div className="cover">
              {c.cover ? (
                <img src={c.cover} alt="" />
              ) : c.localPath ? (
                <LocalCover path={c.localPath} />
              ) : null}
            </div>
            <Marquee className="ct" text={c.name} hover />
            <div className="ca">{c.artist}</div>
          </div>
        ))}
      </div>
    );

  // ---- ARTISTS ----
  if (section === "artists") {
    if (artist) {
      const list = cards.filter((c) => c.artist === artist);
      return (
        <div className="view">
          <div
            className="back"
            onClick={lib.closeArtist}
            role="button"
            tabIndex={0}
            aria-label="Back to Artists"
            onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? lib.closeArtist() : undefined)}
          >
            ‹ Artists
          </div>
          <div className="lib-head">
            <h2 className="lib-title">{artist}</h2>
            <span className="lib-count">
              {list.length} {list.length === 1 ? "album" : "albums"}
            </span>
          </div>
          {albumGrid(list)}
        </div>
      );
    }
    const list = query ? artists.filter((a) => a.name.toLowerCase().includes(query)) : artists;
    return (
      <div className="view">
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No artists found."}</div>
        ) : (
          <div className="tracklist">
            {list.map((a) => (
              <div key={a.name} className="trow" onClick={() => lib.openArtist(a.name)}>
                <span className="tt">{a.name}</span>
                <span className="du">
                  {a.n} {a.n === 1 ? "album" : "albums"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- TRACKS ----
  if (section === "tracks") {
    // Server-only branch: a local library always has an index. Three distinct states, because
    // "not yet walked" and "walked, and this server can't do it" are not the same thing — the
    // old copy collapsed them into one message that read as a fault in the user's server.
    if (!capabilities.tracksIndex)
      return (
        <div className="empty">
          {searching
            ? "Searching…"
            : !songsLoaded
              ? "Building the track index…"
              : "Your server doesn't serve a full track list — browse via Albums or Artists, or search to find tracks by title."}
        </div>
      );
    // Server results are already filtered by `search3`; only filter a local index here.
    const tracks =
      query && !serverSearchActive
        ? tracksIndex.filter((t) => trackLabel(t).toLowerCase().includes(query))
        : tracksIndex;
    return (
      <div className="view">
        {searching && tracks.length === 0 ? (
          <div className="empty">Searching…</div>
        ) : songsLoading && tracks.length === 0 ? (
          // The walk streams pages in, so this only shows before page 1 lands.
          <div className="empty">Building the track index…</div>
        ) : tracks.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No tracks."}</div>
        ) : (
          <div className="tracklist">
            {tracks.map((t, i) => (
              <div
                key={t.id}
                className={`trow${t.id === curId ? " playing" : ""}`}
                onClick={() => lib.playFrom(tracks, i)}
                onContextMenu={trackMenu(tracks, i)}
              >
                <span className="tt">{trackLabel(t)}</span>
                <span className="du">{formatTime(t.duration)}</span>
              </div>
            ))}
            {menu}
          </div>
        )}
      </div>
    );
  }

  // ---- FOLDERS ----
  if (section === "folders") {
    if (!capabilities.folders)
      return (
        <div className="empty">
          Your server organises music by tags — browse via Albums or Artists.
        </div>
      );
    const list = query ? folders.filter((f) => f.name.toLowerCase().includes(query)) : folders;
    return (
      <div className="view">
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No folders."}</div>
        ) : (
          <div className="tracklist">
            {list.map((f) => (
              <div key={f.path} className="trow" onClick={() => lib.openFolder(f)}>
                <span className="tt">{f.name}</span>
                <span className="du">{f.tracks.length} tracks</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- PLAYLISTS ----
  if (section === "playlists") {
    const list = query ? playlists.filter((p) => p.name.toLowerCase().includes(query)) : playlists;
    const newLocal = () => {
      const id = useLocalPlaylists.getState().create();
      void lib.openPlaylist(id);
    };
    return (
      <div className="view">
        {source === "local" && (
          <div className="lib-bar">
            <button className="seg-btn" onClick={newLocal}>
              + New Playlist
            </button>
          </div>
        )}
        {list.length === 0 ? (
          <div className="empty">
            {query
              ? "No matches."
              : source === "server"
                ? "No playlists on your server."
                : "No playlists yet. Create one, or right-click tracks and albums to add them."}
          </div>
        ) : (
          <div className="tracklist">
            {list.map((p) => (
              <div key={p.id} className="trow" onClick={() => void lib.openPlaylist(p.id)}>
                <span className="tt">{p.name}</span>
                <span className="du">
                  {p.songCount ?? ""} {p.songCount ? "tracks" : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- ALBUMS (default) ----
  const list = query ? cards.filter(lib.matchesQuery) : cards;
  return (
    <div className="view">
      {notice}
      {cards.length > 1 && sortBar}
      {searching && list.length === 0 ? <div className="empty">Searching…</div> : albumGrid(list)}
      {/* Large libraries stream in page by page — say so, so a partial grid doesn't read as
          "these are all my albums". */}
      {albumsLoading && !query && (
        <div className="loading-more">Loading more albums… ({cards.length} so far)</div>
      )}
    </div>
  );
}
