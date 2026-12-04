import { formatTime } from "../lib/format";
import { LocalCover, FirstCover } from "./LocalCover";
import type { MosaicItem } from "../hooks/useLibrary";
import { hasCover } from "../lib/coverCache";
import { Marquee } from "./Marquee";
import { useContextMenu, type MenuItem } from "./ContextMenu";
import {
  useLibrary,
  type LibraryCard,
  type LibraryDetail,
  type LibraryPlaylist,
} from "../hooks/useLibrary";
import { OfflineView, SmartPlaylistsView } from "@pro";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePointerReorder } from "../hooks/usePointerReorder";
import { addToPlaylistItems, inLibrary } from "../lib/songMenu";
import { invoke } from "@tauri-apps/api/core";
import { HistoryView } from "./HistoryView";
import { useLocal } from "../local/useLocal";
import { useLocalPlaylists } from "../local/useLocalPlaylists";
import { useSubsonic } from "../subsonic/useSubsonic";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { coverAt } from "../subsonic/nativeSubsonic";
import { baseName } from "../lib/platform";
import { isFileTrack, type Track } from "../types";

// ── helpers ─────────────────────────────────────────────────────────────────────────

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

/** Remember each screen's scroll position, so Back lands where you were. */
const scrollMemo = new Map<string, number>();
function scrollMemory(key: string) {
  return {
    ref: (el: HTMLElement | null) => {
      if (!el || el.dataset.memo === key) return;
      el.dataset.memo = key;
      const y = scrollMemo.get(key) ?? 0;
      requestAnimationFrame(() => (el.scrollTop = y));
    },
    onScroll: (e: React.UIEvent<HTMLElement>) => scrollMemo.set(key, e.currentTarget.scrollTop),
  };
}

const songs = (n: number) => `${n} ${n === 1 ? "song" : "songs"}`;
const totalTime = (tracks: Track[]) => {
  const s = tracks.reduce((a, t) => a + (t.duration || 0), 0);
  if (s >= 3600) return `${Math.floor(s / 3600)} hr ${Math.round((s % 3600) / 60)} min`;
  return `${Math.max(1, Math.round(s / 60))} min`;
};

/** Cover art: a server URL or a local file's embedded art (the slot draws the default). */
function Art({ url, path, paths }: { url?: string | null; path?: string; paths?: string[] }) {
  if (url) return <img src={url} alt="" />;
  if (paths?.length) return <FirstCover paths={paths} />;
  return path ? <LocalCover path={path} /> : null;
}

/** Up to four of `items` that actually have artwork, from different albums when possible. */
function useCovered(items: MosaicItem[]) {
  const key = items.map((m) => m.url ?? m.path ?? "").join("|");
  const [found, setFound] = useState<{ key: string; list: MosaicItem[] }>({ key: "", list: [] });
  useEffect(() => {
    let alive = true;
    void (async () => {
      const list: MosaicItem[] = [];
      const extra: MosaicItem[] = [];
      const groups = new Set<string>();
      for (const m of items) {
        if (list.length === 4) break;
        if (!(m.url || (m.path && (await hasCover(m.path))))) continue;
        if (m.group && groups.has(m.group)) extra.push(m);
        else {
          if (m.group) groups.add(m.group);
          list.push(m);
        }
      }
      // Fewer than four albums: other covered songs before the default.
      while (list.length < 4 && extra.length) list.push(extra.shift()!);
      if (alive) setFound({ key, list });
    })();
    return () => {
      alive = false;
    };
    // `key` captures `items`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return found.key === key ? found.list : [];
}

/** A playlist cover: a 2×2 of songs that have art; missing tiles show the default art. */
function Mosaic({ items }: { items: MosaicItem[] }) {
  const covered = useCovered(items);
  if (covered.length === 0) return null;
  return (
    <div className="mosaic">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="mosaic-cell">
          {covered[i] && <Art url={covered[i].url} path={covered[i].path} />}
        </div>
      ))}
    </div>
  );
}

function EqBars({ paused }: { paused: boolean }) {
  return (
    <span className={`eqglyph${paused ? " paused" : ""}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

// ── rows ────────────────────────────────────────────────────────────────────────────

type RowVariant = "album" | "list";

function TrackRow({
  t,
  index,
  variant,
  playing,
  paused,
  gone,
  albumArtist,
  coverPath,
  albumName,
  onPlay,
  onMenu,
  reorder,
  dropOver,
  selecting,
  selected,
}: {
  t: Track;
  index: number;
  variant: RowVariant;
  playing: boolean;
  paused: boolean;
  gone?: boolean;
  albumArtist?: string;
  coverPath?: string;
  albumName?: string;
  onPlay: (e: React.MouseEvent) => void;
  onMenu: (e: React.MouseEvent) => void;
  /** Pointer-reorder props (a playlist's songs). */
  reorder?: object;
  dropOver?: boolean;
  /** Select mode: the row toggles instead of playing. */
  selecting?: boolean;
  selected?: boolean;
}) {
  const title = t.title ?? baseName(t.path) ?? "Unknown";
  const showArtist = variant === "list" || (t.artist && t.artist !== albumArtist);
  return (
    <div
      className={`trow lrow lrow--${variant}${playing ? " playing" : ""}${gone ? " unavailable" : ""}${dropOver ? " drop-over" : ""}${selecting ? " selecting" : ""}${selected ? " selected" : ""}`}
      {...reorder}
      onClick={(e) => (selecting || !gone) && onPlay(e)}
      onContextMenu={onMenu}
      title={gone ? "File not found — it was moved or deleted" : undefined}
    >
      {selecting && (
        <span className="lrow-check" aria-hidden="true">
          {selected ? "✓" : ""}
        </span>
      )}
      {variant === "album" ? (
        <span className="n">{playing ? <EqBars paused={paused} /> : String(index + 1)}</span>
      ) : (
        <span className="lrow-art">
          <Art
            url={coverAt(t.coverUrl, 80)}
            path={coverPath ?? (isFileTrack(t) ? t.path : undefined)}
          />
          {playing && (
            <span className="lrow-playing">
              <EqBars paused={paused} />
            </span>
          )}
        </span>
      )}
      <span className="lrow-main">
        <span className="tt">{title}</span>
        {showArtist && <span className="ar">{t.artist || "Unknown artist"}</span>}
      </span>
      {variant === "list" && <span className="lrow-album">{albumName ?? t.album ?? ""}</span>}
      {gone && <span className="tag">File not found</span>}
      <span className="du">{t.duration ? formatTime(t.duration) : ""}</span>
    </div>
  );
}

function ListHeader() {
  return (
    <div className="lrow-head">
      <span className="lrow-art" />
      <span className="lrow-main">Title</span>
      <span className="lrow-album">Album</span>
      <span className="du">Time</span>
    </div>
  );
}

// ── page chrome ─────────────────────────────────────────────────────────────────────

function BackBar({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button className="lib-back" onClick={onBack} aria-label={`Back to ${label}`}>
      <span aria-hidden="true">‹</span> {label}
    </button>
  );
}

function PageHeader({
  kicker,
  title,
  sub,
  art,
  round,
  onPlay,
  onShuffle,
  onMore,
  extra,
}: {
  kicker: string;
  title: React.ReactNode;
  sub: React.ReactNode;
  art: React.ReactNode;
  round?: boolean;
  onPlay?: () => void;
  onShuffle?: () => void;
  onMore?: (e: React.MouseEvent) => void;
  extra?: React.ReactNode;
}) {
  return (
    <header className="ph">
      <div className={`ph-art${round ? " round" : ""}`}>{art}</div>
      <div className="ph-info">
        <div className="ph-kicker">{kicker}</div>
        <div className="ph-title">{title}</div>
        <div className="ph-sub">{sub}</div>
        <div className="ph-actions">
          {onPlay && (
            <button className="btn ph-play" onClick={onPlay}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 5v14l12-7z" fill="currentColor" />
              </svg>
              Play
            </button>
          )}
          {onShuffle && (
            <button className="btn ghost" onClick={onShuffle}>
              <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" aria-hidden="true">
                <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
              </svg>
              Shuffle
            </button>
          )}
          {extra}
          {onMore && (
            <button className="btn ghost ph-more" onClick={onMore} aria-label="More">
              ⋯
            </button>
          )}
        </div>
      </div>
    </header>
  );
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

/** Editable title of a LOCAL playlist. */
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

// ── the view ────────────────────────────────────────────────────────────────────────

/**
 * Library surface — pure presentation over the shared `useLibrary()` brain.
 */
/** Select mode's actions for the chosen songs of an album / playlist / folder page. */
function EditBar({
  tracks,
  sel,
  setSel,
  playlistId,
  openAt,
  onDone,
}: {
  tracks: Track[];
  sel: Set<number>;
  setSel: (s: Set<number>) => void;
  playlistId?: string;
  openAt: (items: MenuItem[]) => (e: React.MouseEvent) => void;
  onDone: () => void;
}) {
  const picked = tracks.filter((_, i) => sel.has(i));
  const outside = picked.filter((t) => isFileTrack(t) && !inLibrary(t.path));
  const none = picked.length === 0;
  const all = sel.size === tracks.length;
  const ps = usePlayerStore.getState;
  return (
    <div className="lib-edit" role="toolbar" aria-label="Selected songs">
      <span className="lib-edit__count">{none ? "Select songs" : `${picked.length} selected`}</span>
      <button
        className="set-link"
        onClick={() => setSel(all ? new Set() : new Set(tracks.map((_, i) => i)))}
      >
        {all ? "Select None" : "Select All"}
      </button>
      <div className="spacer" />
      <button className="btn ghost" disabled={none} onClick={() => ps().setQueue(picked, true)}>
        Play
      </button>
      <button className="btn ghost" disabled={none} onClick={() => ps().playNext(picked)}>
        Play Next
      </button>
      <button className="btn ghost" disabled={none} onClick={() => ps().addToQueue(picked)}>
        Add to Queue
      </button>
      <button
        className="btn ghost"
        disabled={none}
        onClick={(e) => {
          const items = addToPlaylistItems(picked);
          const sub = items[0] && "submenu" in items[0] ? items[0].submenu : items;
          openAt(sub ?? items)(e);
        }}
      >
        Add to Playlist…
      </button>
      {outside.length > 0 && (
        <button
          className="btn ghost"
          onClick={() => void useLocal.getState().addFiles(outside.map((t) => t.path))}
        >
          Add to Library
        </button>
      )}
      {playlistId && (
        <button
          className="btn ghost danger"
          disabled={none}
          onClick={() => {
            useLocalPlaylists.getState().setTracks(
              playlistId,
              tracks.filter((_, i) => !sel.has(i)),
            );
            setSel(new Set());
          }}
        >
          Remove
        </button>
      )}
      <button className="btn" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

export function LibraryView() {
  const lib = useLibrary();
  const localError = useLocal((s) => s.error);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const missing = useMissing(lib.detail?.localPlaylistId ? lib.detail.tracks : undefined);
  const { open: openMenu, openAt, menu } = useContextMenu();
  const [trackSort, setTrackSort] = useState<"title" | "artist" | "album" | "time">("artist");
  const plNow = lib.detail?.localPlaylistId;
  const reorder = usePointerReorder((from, to) => {
    if (plNow) useLocalPlaylists.getState().move(plNow, from, to);
  });
  // Select mode on an album / playlist / folder page: pick songs, then act on them all.
  const [editing, setEditing] = useState(false);
  const [sel, setSel] = useState<Set<number>>(() => new Set());
  const anchor = useRef<number | null>(null);
  useEffect(() => {
    setEditing(false);
    setSel(new Set());
  }, [lib.screenKey]);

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

  const sortedTracks = useMemo(() => {
    const list =
      query && !serverSearchActive
        ? tracksIndex.filter((t) =>
            `${t.title ?? ""} ${t.artist ?? ""} ${t.album ?? ""} ${baseName(t.path)}`
              .toLowerCase()
              .includes(query),
          )
        : tracksIndex;
    const by = (f: (t: Track) => string) => (a: Track, b: Track) =>
      f(a).localeCompare(f(b), undefined, { sensitivity: "base" });
    const s = [...list];
    if (trackSort === "title") s.sort(by((t) => t.title ?? baseName(t.path)));
    else if (trackSort === "album") s.sort(by((t) => `${t.album ?? ""}\u0000${t.artist ?? ""}`));
    else if (trackSort === "time") s.sort((a, b) => (a.duration || 0) - (b.duration || 0));
    // Stable sort: songs keep their album order (track numbers) within each album.
    else s.sort(by((t) => `${t.artist ?? ""}\u0000${t.album ?? ""}`));
    return s;
  }, [tracksIndex, query, serverSearchActive, trackSort]);

  // ---- independent sections ----
  if (section === "history") return <HistoryView />;
  if (section === "offline") return <OfflineView />;
  if (section === "smart-playlists") return <SmartPlaylistsView />;

  // ---- empty states ----
  if (source === "server" && !connected) return <ServerEmptyState />;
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
          Add a folder of music on your computer or an external drive — EKO reads the tags and
          builds your library. You can also add individual files, or just drop them onto the window.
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
  if (source === "local" && localStatus === "scanning" && cards.length === 0)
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

  const mem = scrollMemory(lib.screenKey);
  const rowsFor = (list: Track[], variant: RowVariant, d?: LibraryDetail) =>
    list.map((t, i) => {
      const gone = missing.has(t.path);
      const plId = d?.localPlaylistId;
      return (
        <TrackRow
          key={`${t.id}-${i}`}
          t={t}
          index={i}
          variant={variant}
          playing={t.id === curId}
          paused={!isPlaying}
          gone={gone}
          albumArtist={d?.kind === "album" ? d.artist : undefined}
          albumName={lib.albumNameOf(t)}
          selecting={editing && !!d}
          selected={editing && sel.has(i)}
          onPlay={(e) => {
            if (editing && d) {
              if (reorder.consumeClick()) return;
              const next = new Set(sel);
              if (e.shiftKey && anchor.current != null) {
                const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
                for (let k = a; k <= b; k++) next.add(k);
              } else if (next.has(i)) next.delete(i);
              else next.add(i);
              anchor.current = i;
              setSel(next);
              return;
            }
            if (plId && reorder.consumeClick()) return;
            // Skip unavailable files so one moved file can't break the run.
            const playable = list.filter((x) => !missing.has(x.path));
            lib.playFrom(playable, playable.indexOf(t));
          }}
          onMenu={openMenu(lib.trackMenuItems(list, i))}
          reorder={plId ? reorder.rowProps(i) : undefined}
          dropOver={plId != null && reorder.over === i && reorder.drag !== i}
        />
      );
    });

  const albumCard = (c: LibraryCard) => (
    <div
      key={c.id}
      className="card"
      onClick={() => void lib.openAlbum(c.id)}
      onContextMenu={openMenu(lib.albumMenuItems(c))}
    >
      <div className="cover">
        <Art url={c.cover} path={c.localPath} paths={c.coverPaths} />
        <button
          className="card-play"
          aria-label={`Play ${c.name}`}
          onClick={(e) => {
            e.stopPropagation();
            const m = lib.albumMenuItems(c)[0];
            if (m && "onSelect" in m) m.onSelect();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5v14l11-7z" fill="currentColor" />
          </svg>
        </button>
      </div>
      <Marquee className="ct" text={c.name} hover />
      <div className="ca">{c.artist}</div>
    </div>
  );

  // ---- an open album / playlist / folder ----
  if (detail) {
    const isPl = detail.kind === "playlist";
    const variant: RowVariant = detail.kind === "album" ? "album" : "list";
    const canGoArtist = detail.kind === "album" && artists.some((a) => a.name === detail.artist);
    return (
      <div className="view lib-page">
        <div className="lib-scroll" {...mem}>
          <BackBar label={lib.backLabel} onBack={lib.back} />
          <PageHeader
            kicker={detail.kind === "album" ? "Album" : isPl ? "Playlist" : "Folder"}
            title={
              detail.localPlaylistId ? (
                <LocalPlaylistTitle id={detail.localPlaylistId} name={detail.name} />
              ) : (
                <h2>{detail.name}</h2>
              )
            }
            sub={
              <>
                {detail.kind === "album" &&
                  (canGoArtist ? (
                    <button className="ph-link" onClick={() => lib.goToArtist(detail.artist)}>
                      {detail.artist}
                    </button>
                  ) : (
                    <span>{detail.artist}</span>
                  ))}
                {detail.kind === "album" && <span className="dot">·</span>}
                <span>{songs(detail.tracks.length)}</span>
                {detail.tracks.length > 0 && (
                  <>
                    <span className="dot">·</span>
                    <span>{totalTime(detail.tracks)}</span>
                  </>
                )}
              </>
            }
            art={
              isPl ? (
                <Mosaic items={detail.mosaic ?? []} />
              ) : (
                <Art url={detail.cover} path={detail.coverPath} paths={detail.coverPaths} />
              )
            }
            onPlay={detail.tracks.length ? () => lib.playFrom(detail.tracks, 0) : undefined}
            onShuffle={detail.tracks.length ? () => lib.playShuffled(detail.tracks) : undefined}
            onMore={openAt(lib.detailMenuItems())}
            extra={
              detail.tracks.length > 0 && (
                <button
                  className={`btn ghost${editing ? " on" : ""}`}
                  onClick={() => {
                    setEditing(!editing);
                    setSel(new Set());
                  }}
                >
                  {editing ? "Done" : "Select"}
                </button>
              )
            }
          />
          {editing && detail.tracks.length > 0 && (
            <EditBar
              tracks={detail.tracks}
              sel={sel}
              setSel={setSel}
              playlistId={detail.localPlaylistId}
              openAt={openAt}
              onDone={() => {
                setEditing(false);
                setSel(new Set());
              }}
            />
          )}
          {detail.tracks.length === 0 ? (
            <div className="empty">
              {isPl
                ? "This playlist is empty. Right-click songs, albums or artists and choose Add to Playlist."
                : "Nothing here."}
            </div>
          ) : (
            <div className="tracks">
              {variant === "list" && <ListHeader />}
              {rowsFor(detail.tracks, variant, detail)}
            </div>
          )}
          {detail.localPlaylistId && detail.tracks.length > 1 && !editing && (
            <div className="lib-hint">
              Drag songs to reorder · Select to remove or copy several.
            </div>
          )}
        </div>
        {menu}
      </div>
    );
  }

  // ---- an artist ----
  if (artist) {
    const albums = lib.sortCards(lib.albumsOfArtist(artist));
    const artistSongs = lib.localArtistTracks(artist);
    const info = artists.find((a) => a.name === artist);
    const more: MenuItem[] = lib
      .artistMenuItems(artist)
      .filter((m) => !("label" in m) || m.label !== "Open");
    return (
      <div className="view lib-page">
        <div className="lib-scroll" {...mem}>
          <BackBar label={lib.backLabel} onBack={lib.back} />
          <PageHeader
            kicker="Artist"
            round
            title={<h2>{artist}</h2>}
            sub={
              <>
                <span>
                  {albums.length} {albums.length === 1 ? "album" : "albums"}
                </span>
                {artistSongs.length > 0 && (
                  <>
                    <span className="dot">·</span>
                    <span>{songs(artistSongs.length)}</span>
                  </>
                )}
              </>
            }
            art={<Art url={info?.cover} path={info?.coverPath} paths={info?.coverPaths} />}
            onPlay={() => void lib.tracksOfArtist(artist).then((t) => lib.playFrom(t, 0))}
            onShuffle={() => void lib.tracksOfArtist(artist).then(lib.playShuffled)}
            onMore={openAt(more.slice(2))}
          />
          {albums.length > 0 && (
            <>
              <h3 className="lib-h3">Albums</h3>
              <div className="grid grid--inline">{albums.map(albumCard)}</div>
            </>
          )}
          {artistSongs.length > 0 && (
            <>
              <h3 className="lib-h3">Songs</h3>
              <div className="tracks">
                <ListHeader />
                {rowsFor(artistSongs, "list")}
              </div>
            </>
          )}
        </div>
        {menu}
      </div>
    );
  }

  // ---- ARTISTS ----
  if (section === "artists") {
    const list = query ? artists.filter((a) => a.name.toLowerCase().includes(query)) : artists;
    return (
      <div className="view">
        <div className="lib-head">
          <h2 className="lib-title">Artists</h2>
          <span className="lib-count">{artists.length}</span>
        </div>
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No artists found."}</div>
        ) : (
          <div className="grid grid--artists" {...mem}>
            {list.map((a) => (
              <div
                key={a.name}
                className="card artist-card"
                onClick={() => lib.openArtist(a.name)}
                onContextMenu={openMenu(lib.artistMenuItems(a.name))}
              >
                <div className="cover round">
                  <Art url={a.cover} path={a.coverPath} paths={a.coverPaths} />
                </div>
                <Marquee className="ct" text={a.name} hover />
                <div className="ca">
                  {a.albums} {a.albums === 1 ? "album" : "albums"}
                  {a.songs ? ` · ${songs(a.songs)}` : ""}
                </div>
              </div>
            ))}
          </div>
        )}
        {menu}
      </div>
    );
  }

  // ---- TRACKS ----
  if (section === "tracks") {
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
    return (
      <div className="view">
        <div className="lib-head">
          <h2 className="lib-title">Tracks</h2>
          <span className="lib-count">{tracksIndex.length}</span>
          <div className="spacer" />
          <div className="lib-bar lib-bar--inline">
            <span className="lib-sort-lbl">SORT</span>
            {(
              [
                ["artist", "Artist"],
                ["title", "Title"],
                ["album", "Album"],
                ["time", "Time"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                className={`seg-btn${trackSort === k ? " on" : ""}`}
                onClick={() => setTrackSort(k)}
              >
                {label}
              </button>
            ))}
          </div>
          {sortedTracks.length > 0 && (
            <button className="btn ghost" onClick={() => lib.playShuffled(sortedTracks)}>
              Shuffle
            </button>
          )}
        </div>
        {searching && sortedTracks.length === 0 ? (
          <div className="empty">Searching…</div>
        ) : songsLoading && sortedTracks.length === 0 ? (
          <div className="empty">Building the track index…</div>
        ) : sortedTracks.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No tracks."}</div>
        ) : (
          <div className="tracklist" {...mem}>
            <ListHeader />
            {rowsFor(sortedTracks, "list")}
          </div>
        )}
        {menu}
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
        <div className="lib-head">
          <h2 className="lib-title">Folders</h2>
          <span className="lib-count">{folders.length}</span>
        </div>
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No folders."}</div>
        ) : (
          <div className="tracklist" {...mem}>
            {list.map((f) => (
              <div
                key={f.path}
                className="trow lrow lrow--folder"
                onClick={() => lib.openFolder(f)}
                onContextMenu={openMenu(lib.folderMenuItems(f))}
              >
                <span className="lrow-art">
                  <Art path={f.tracks[0]?.path} />
                </span>
                <span className="lrow-main">
                  <span className="tt">{f.name}</span>
                  <span className="ar">{f.path}</span>
                </span>
                <span className="du">{songs(f.tracks.length)}</span>
              </div>
            ))}
          </div>
        )}
        {menu}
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
    const card = (p: LibraryPlaylist) => (
      <div
        key={p.id}
        className="card"
        onClick={() => void lib.openPlaylist(p.id)}
        onContextMenu={openMenu(lib.playlistMenuItems(p))}
      >
        <div className="cover">
          <Mosaic items={p.mosaic} />
        </div>
        <Marquee className="ct" text={p.name} hover />
        <div className="ca">{songs(p.songCount)}</div>
      </div>
    );
    return (
      <div className="view">
        <div className="lib-head">
          <h2 className="lib-title">Playlists</h2>
          <span className="lib-count">{playlists.length}</span>
        </div>
        {list.length === 0 && (query || source === "server") ? (
          <div className="empty">{query ? "No matches." : "No playlists on your server."}</div>
        ) : (
          <div className="grid" {...mem}>
            {source === "local" && !query && (
              <div className="card card--new" onClick={newLocal}>
                <div className="cover">
                  <span className="card-new-plus" aria-hidden="true">
                    +
                  </span>
                </div>
                <div className="ct">New Playlist</div>
                <div className="ca">
                  {playlists.length ? "" : "Or right-click any song to add it"}
                </div>
              </div>
            )}
            {list.map(card)}
          </div>
        )}
        {menu}
      </div>
    );
  }

  // ---- ALBUMS (default) ----
  const list = query ? cards.filter(lib.matchesQuery) : cards;
  return (
    <div className="view">
      {notice}
      <div className="lib-head">
        <h2 className="lib-title">Albums</h2>
        <span className="lib-count">{cards.length}</span>
        <div className="spacer" />
        {cards.length > 1 && (
          <div className="lib-bar lib-bar--inline">
            <span className="lib-sort-lbl">SORT</span>
            {(
              [
                ["artist", "Artist"],
                ["name", "Title"],
                ["year", "Year"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                className={`seg-btn${sort === k ? " on" : ""}`}
                onClick={() => setSort(k)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {searching && list.length === 0 ? (
        <div className="empty">Searching…</div>
      ) : list.length === 0 ? (
        <div className="empty">{query ? "No matches." : "No albums found."}</div>
      ) : (
        <div className="grid" {...mem}>
          {lib.sortCards(list).map(albumCard)}
        </div>
      )}
      {albumsLoading && !query && (
        <div className="loading-more">Loading more albums… ({cards.length} so far)</div>
      )}
      {menu}
    </div>
  );
}
