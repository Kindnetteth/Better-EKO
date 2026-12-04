import { useEffect, useMemo, useState } from "react";
import { baseName, dirName, fileManager } from "../lib/platform";
import { useUiStore } from "../store/useUiStore";
import { useSubsonic } from "../subsonic/useSubsonic";
import { inLibrary } from "../lib/songMenu";
import { useLocal } from "../local/useLocal";
import { useLocalPlaylists } from "../local/useLocalPlaylists";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  useSmartPlaylistStore,
  useIsPro,
  offlineTrackMenuItems,
  offlineAlbumMenuItems,
} from "@pro";
import { coverAt } from "../subsonic/nativeSubsonic";
import { isFileTrack, type Track } from "../types";
import type { MenuItem } from "../player/ContextMenu";

/**
 * Headless library logic — the shared "brain" for any theme's library surface. ALL
 * `source === "server" | "local"` branching, normalisation, capability flags, navigation
 * and the play / queue / playlist actions live HERE, once. The view renders pixels only.
 *
 * Navigation is a stack: each section (Albums, Artists, Tracks, Folders, Playlists) is the
 * root, and opening an album, artist, playlist or folder pushes onto it. Back pops one
 * level; clicking a sidebar section (even the current one) returns to its root.
 */

export interface LibraryCard {
  id: string;
  name: string;
  artist: string;
  sub: string;
  cover: string | null;
  localPath?: string;
  /** Local: songs to take the cover from (the first one that has art). */
  coverPaths?: string[];
  year?: number;
}
export type DetailKind = "album" | "playlist" | "folder";
export interface LibraryDetail {
  kind: DetailKind;
  name: string;
  artist: string;
  cover: string | null;
  coverPath?: string;
  coverPaths?: string[];
  /** Up to four cover sources for a playlist mosaic (local paths or server URLs). */
  mosaic?: MosaicItem[];
  tracks: Track[];
  /** Set when the detail is a LOCAL playlist (editable, reorderable). */
  localPlaylistId?: string;
  /** Folder path, for "Show in Finder". */
  folderPath?: string;
}
export interface LibraryFolder {
  path: string;
  name: string;
  tracks: Track[];
}
export interface LibraryArtist {
  name: string;
  albums: number;
  songs: number;
  cover: string | null;
  coverPath?: string;
  coverPaths?: string[];
}
export interface LibraryPlaylist {
  id: string;
  name: string;
  songCount: number;
  mosaic: MosaicItem[];
}
/** What the current source can actually show — a theme can't silently lose a feature. */
export interface LibraryCapabilities {
  tracksIndex: boolean;
  folders: boolean;
  playlists: boolean;
}

type NavEntry = { kind: "artist"; name: string } | { kind: "detail"; detail: LibraryDetail };

const SECTION_LABEL: Record<string, string> = {
  albums: "Albums",
  artists: "Artists",
  tracks: "Tracks",
  folders: "Folders",
  playlists: "Playlists",
};

/** Replace the queue with `tracks` and start at `i` (shared by rows + menus). */
function playFrom(tracks: Track[], i: number) {
  usePlayerStore.getState().playList(tracks, i);
}
/** Play `tracks` in a random order. */
function playShuffled(tracks: Track[]) {
  const t = [...tracks];
  for (let i = t.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [t[i], t[j]] = [t[j], t[i]];
  }
  playFrom(t, 0);
}
const playNext = (t: Track[]) => t.length && usePlayerStore.getState().playNext(t);
const addToQueue = (t: Track[]) => t.length && usePlayerStore.getState().addToQueue(t);

/** Distinct album covers among `tracks`: candidates for a 2×2 mosaic. The view keeps the
 *  first four that actually have artwork (see `Mosaic`). */
function mosaicOf(tracks: Track[]): MosaicItem[] {
  const seen = new Set<string>();
  const out: MosaicItem[] = [];
  for (const t of tracks) {
    const key = t.coverUrl ?? t.path;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    // Songs, not albums: a song without art never borrows another song's cover.
    const group = `${(t.album ?? "").trim().toLowerCase()}|${(t.artist ?? "").trim().toLowerCase()}`;
    out.push(t.coverUrl ? { url: coverAt(t.coverUrl, 300), group } : { path: t.path, group });
    if (out.length === 64) break;
  }
  return out;
}
export interface MosaicItem {
  path?: string;
  url?: string | null;
  /** Album identity: the mosaic prefers four different albums. */
  group?: string;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export function useLibrary() {
  const source = useUiStore((s) => s.source);
  const section = useUiStore((s) => s.libSection);
  const navKey = useUiStore((s) => s.libNavKey);
  const isPro = useIsPro();
  const sort = useUiStore((s) => s.librarySort);
  const setSort = useUiStore((s) => s.setLibrarySort);
  const query = useUiStore((s) => s.query)
    .trim()
    .toLowerCase();

  const subAlbums = useSubsonic((s) => s.albums);
  const serverPlaylists = useSubsonic((s) => s.playlists);
  const localPlaylists = useLocalPlaylists((s) => s.playlists);
  const connected = useSubsonic((s) => s.connected);
  const albumsLoading = useSubsonic((s) => s.albumsLoading);
  const searchResults = useSubsonic((s) => s.searchResults);
  const searching = useSubsonic((s) => s.searching);
  const serverSongs = useSubsonic((s) => s.songs);
  const songsLoading = useSubsonic((s) => s.songsLoading);
  const songsLoaded = useSubsonic((s) => s.songsLoaded);

  // Debounced server-side search (local filters in memory). See git history for rationale.
  useEffect(() => {
    if (source !== "server" || !connected) return;
    const { runSearch, clearSearch } = useSubsonic.getState();
    if (!query) {
      clearSearch();
      return;
    }
    const t = setTimeout(() => void runSearch(query), 350);
    return () => clearTimeout(t);
  }, [query, source, connected]);

  // Build the server's track index the first time Tracks is opened (idempotent).
  useEffect(() => {
    if (source !== "server" || !connected || section !== "tracks") return;
    void useSubsonic.getState().loadSongs();
  }, [source, connected, section]);

  const serverSearchActive = source === "server" && !!query && searchResults !== null;
  const localAlbums = useLocal((s) => s.albums);
  const localRoots = useLocal((s) => s.roots);
  const localStatus = useLocal((s) => s.status);
  const localRoot = useLocal((s) => s.rootName);

  const curIdx = usePlayerStore((s) => s.currentIndex);
  const queue = usePlayerStore((s) => s.tracks);
  const currentTrackId = curIdx !== null ? queue[curIdx]?.id : undefined;

  // ---- navigation stack ----
  const [stack, setStack] = useState<NavEntry[]>([]);
  useEffect(() => setStack([]), [source, section, navKey]);
  const top = stack[stack.length - 1];
  const detail = top?.kind === "detail" ? top.detail : null;
  const artist = top?.kind === "artist" ? top.name : null;
  /** Where Back goes, as a label. */
  const backLabel = (() => {
    const prev = stack[stack.length - 2];
    if (!prev) return SECTION_LABEL[section] ?? "Library";
    return prev.kind === "artist" ? prev.name : prev.detail.name;
  })();
  const push = (e: NavEntry) => setStack((s) => [...s, e]);
  const back = () => setStack((s) => s.slice(0, -1));
  /** A key for the current screen (scroll memory). */
  const screenKey = `${source}:${section}:${stack
    .map((e) => (e.kind === "artist" ? `a:${e.name}` : `d:${e.detail.kind}:${e.detail.name}`))
    .join("/")}`;

  // Local: the album a file was grouped into (its folder, for files without an album tag).
  const albumNameByPath = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of localAlbums) for (const t of a.tracks) m.set(t.path, a.name);
    return m;
  }, [localAlbums]);
  const albumNameOf = (t: Track) => t.album || albumNameByPath.get(t.path) || "";

  const cards: LibraryCard[] = useMemo(() => {
    if (source === "server") {
      const list = serverSearchActive ? searchResults!.albums : subAlbums;
      return list.map((a) => ({
        id: a.id,
        name: a.name,
        artist: a.artist,
        year: a.year,
        sub: `${a.year ? a.year + " · " : ""}${a.songCount ?? ""} ${a.songCount ? "songs" : ""}`.trim(),
        cover: coverAt(a.coverUrl, 300),
      }));
    }
    return localAlbums.map((a) => ({
      id: a.id,
      name: a.name,
      artist: a.artist,
      sub: `${a.songCount} ${a.songCount === 1 ? "song" : "songs"}`,
      cover: null,
      localPath: a.tracks[0]?.path,
      coverPaths: a.tracks.slice(0, 16).map((t) => t.path),
    }));
  }, [source, subAlbums, localAlbums, serverSearchActive, searchResults]);

  const folders: LibraryFolder[] = useMemo(() => {
    if (source !== "local") return [];
    // The folders you added, each holding everything inside it (subfolders included) —
    // never its subfolders listed as folders of their own. Songs added on their own are
    // grouped by the folder they're in.
    const slash = (p: string) => p.replace(/\\/g, "/").toLowerCase();
    const roots = [...localRoots].sort((a, b) => b.length - a.length);
    const rootOf = (path: string) => {
      const p = slash(path);
      return roots.find((r) => p.startsWith(slash(r).replace(/\/$/, "") + "/"));
    };
    const m = new Map<string, Track[]>();
    for (const a of localAlbums)
      for (const t of a.tracks) {
        const dir = rootOf(t.path) ?? dirName(t.path);
        const arr = m.get(dir) ?? [];
        arr.push(t);
        m.set(dir, arr);
      }
    return [...m.entries()]
      .map(([path, tracks]) => ({ path, name: baseName(path) || path, tracks }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [source, localAlbums, localRoots]);

  const tracksIndex: Track[] = useMemo(() => {
    if (source === "local") return localAlbums.flatMap((a) => a.tracks);
    if (serverSearchActive) return searchResults!.tracks;
    return serverSongs;
  }, [source, localAlbums, serverSearchActive, searchResults, serverSongs]);

  // Artists from album artists, with their song counts and a cover.
  const artists: LibraryArtist[] = useMemo(() => {
    const m = new Map<string, LibraryArtist>();
    for (const c of cards) {
      const a = m.get(c.artist) ?? {
        name: c.artist,
        albums: 0,
        songs: 0,
        cover: c.cover,
        coverPath: c.localPath,
        coverPaths: c.coverPaths,
      };
      if (a.albums > 0 && c.coverPaths)
        a.coverPaths = [...(a.coverPaths ?? []), ...c.coverPaths].slice(0, 32);
      a.albums++;
      m.set(c.artist, a);
    }
    if (source === "local")
      for (const a of localAlbums) {
        const e = m.get(a.artist);
        if (e) e.songs += a.tracks.length;
      }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [cards, source, localAlbums]);

  const capabilities: LibraryCapabilities = {
    tracksIndex: source === "local" || serverSearchActive || songsLoading || serverSongs.length > 0,
    folders: source === "local",
    playlists: true,
  };

  const playlists: LibraryPlaylist[] = useMemo(
    () =>
      source === "server"
        ? serverPlaylists.map((p) => ({
            id: p.id,
            name: p.name,
            songCount: p.songCount ?? 0,
            mosaic: [],
          }))
        : localPlaylists.map((p) => ({
            id: p.id,
            name: p.name,
            songCount: p.tracks.length,
            mosaic: mosaicOf(p.tracks),
          })),
    [source, serverPlaylists, localPlaylists],
  );

  // Keep an open local playlist in step with edits (remove / rename / reorder).
  useEffect(() => {
    if (!detail?.localPlaylistId) return;
    const pl = localPlaylists.find((p) => p.id === detail.localPlaylistId);
    if (!pl) {
      setStack((s) => s.slice(0, -1));
    } else if (pl.tracks !== detail.tracks || pl.name !== detail.name) {
      setStack((s) =>
        s.map((e) =>
          e.kind === "detail" && e.detail.localPlaylistId === pl.id
            ? {
                kind: "detail",
                detail: {
                  ...e.detail,
                  name: pl.name,
                  tracks: pl.tracks,
                  mosaic: mosaicOf(pl.tracks),
                },
              }
            : e,
        ),
      );
    }
  }, [localPlaylists, detail]);

  // ---- data lookups ----
  const tracksForCard = async (c: LibraryCard | string): Promise<Track[]> => {
    const id = typeof c === "string" ? c : c.id;
    if (source === "server") return (await useSubsonic.getState().openAlbum(id)).tracks;
    return useLocal.getState().openAlbum(id)?.tracks ?? [];
  };
  const albumsOfArtist = (name: string) => cards.filter((c) => c.artist === name);
  /** Every song by `name`: their albums' songs, plus local songs they appear on. */
  const tracksOfArtist = async (name: string): Promise<Track[]> => {
    const albums = albumsOfArtist(name);
    if (source === "server") {
      const lists = await Promise.all(albums.map((c) => tracksForCard(c)));
      return lists.flat();
    }
    const out: Track[] = [];
    const seen = new Set<string>();
    for (const a of localAlbums)
      for (const t of a.tracks) {
        if ((a.artist === name || norm(t.artist) === norm(name)) && !seen.has(t.path)) {
          seen.add(t.path);
          out.push(t);
        }
      }
    return out;
  };
  /** Local songs of an artist (shown on the artist page). */
  const localArtistTracks = (name: string): Track[] => {
    if (source !== "local") return [];
    const out: Track[] = [];
    for (const a of localAlbums)
      for (const t of a.tracks) if (a.artist === name || norm(t.artist) === norm(name)) out.push(t);
    return out;
  };
  const localPlaylistTracks = (id: string) =>
    useLocalPlaylists.getState().playlists.find((p) => p.id === id)?.tracks ?? [];
  const tracksOfPlaylist = async (id: string): Promise<Track[]> =>
    source === "local"
      ? localPlaylistTracks(id)
      : (await useSubsonic.getState().openPlaylist(id)).tracks;

  // ---- navigation ----
  const openAlbum = async (id: string) => {
    if (source === "server") {
      const { album, tracks } = await useSubsonic.getState().openAlbum(id);
      push({
        kind: "detail",
        detail: {
          kind: "album",
          name: album.name,
          artist: album.artist,
          cover: coverAt(album.coverUrl, 600),
          tracks,
        },
      });
    } else {
      const a = useLocal.getState().openAlbum(id);
      if (a)
        push({
          kind: "detail",
          detail: {
            kind: "album",
            name: a.name,
            artist: a.artist,
            cover: null,
            coverPath: a.tracks[0]?.path,
            coverPaths: a.tracks.slice(0, 16).map((t) => t.path),
            tracks: a.tracks,
          },
        });
    }
  };
  const openPlaylist = async (id: string) => {
    if (source === "local") {
      const pl = useLocalPlaylists.getState().playlists.find((p) => p.id === id);
      if (pl)
        push({
          kind: "detail",
          detail: {
            kind: "playlist",
            name: pl.name,
            artist: "Playlist",
            cover: null,
            mosaic: mosaicOf(pl.tracks),
            tracks: pl.tracks,
            localPlaylistId: pl.id,
          },
        });
      return;
    }
    const { name, tracks } = await useSubsonic.getState().openPlaylist(id);
    push({
      kind: "detail",
      detail: {
        kind: "playlist",
        name,
        artist: "Playlist",
        cover: null,
        mosaic: mosaicOf(tracks),
        tracks,
      },
    });
  };
  const openFolder = (folder: LibraryFolder) =>
    push({
      kind: "detail",
      detail: {
        kind: "folder",
        name: folder.name,
        artist: "Folder",
        cover: null,
        coverPath: folder.tracks[0]?.path,
        coverPaths: folder.tracks.slice(0, 24).map((t) => t.path),
        tracks: folder.tracks,
        folderPath: folder.path,
      },
    });
  const openArtist = (name: string) => push({ kind: "artist", name });
  /** The album a track belongs to, as a card id (local by file; server by album + artist). */
  const albumIdOf = (t: Track): string | null => {
    if (source === "local") {
      const a = localAlbums.find((x) => x.tracks.some((y) => y.path === t.path));
      return a?.id ?? null;
    }
    const c = cards.find(
      (x) => norm(x.name) === norm(t.album) && (!t.artist || norm(x.artist) === norm(t.artist)),
    );
    return c?.id ?? cards.find((x) => norm(x.name) === norm(t.album))?.id ?? null;
  };
  /** The artist page that matches a track's artist (album artist, else track artist). */
  const artistOf = (t: Track): string | null => {
    const id = albumIdOf(t);
    const c = id ? cards.find((x) => x.id === id) : undefined;
    if (c && artists.some((a) => a.name === c.artist)) return c.artist;
    const a = artists.find((x) => norm(x.name) === norm(t.artist));
    return a?.name ?? null;
  };
  const goToAlbum = (t: Track) => {
    const id = albumIdOf(t);
    if (id) void openAlbum(id);
  };
  const goToArtist = (name: string) => openArtist(name);
  const pickFolder = () => void useLocal.getState().pickFolder();

  // ---- selectors ----
  const sortCards = (list: LibraryCard[]) => {
    const s = [...list];
    if (sort === "name") s.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "year")
      s.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.artist.localeCompare(b.artist));
    else
      s.sort(
        (a, b) =>
          a.artist.localeCompare(b.artist) ||
          (a.year ?? 0) - (b.year ?? 0) ||
          a.name.localeCompare(b.name),
      );
    return s;
  };
  const matchesQuery = (c: LibraryCard) =>
    serverSearchActive ||
    !query ||
    c.name.toLowerCase().includes(query) ||
    c.artist.toLowerCase().includes(query);

  // ---- menu builders ----
  /** "Add to Playlist ▸" (EKO's own playlists; local library). */
  const addToPlaylistItem = (
    get: () => Track[] | Promise<Track[]>,
    exceptId?: string,
  ): MenuItem[] => {
    if (source !== "local") return [];
    const lp = useLocalPlaylists.getState();
    const submenu: MenuItem[] = [
      {
        label: "New Playlist",
        onSelect: () => void Promise.resolve(get()).then((t) => lp.create(undefined, t)),
      },
    ];
    const others = lp.playlists.filter((p) => p.id !== exceptId);
    if (others.length) submenu.push({ separator: true });
    for (const p of others)
      submenu.push({
        label: p.name,
        onSelect: () => void Promise.resolve(get()).then((t) => lp.addTracks(p.id, t)),
      });
    return [{ label: "Add to Playlist", submenu }];
  };
  const queueItems = (get: () => Track[] | Promise<Track[]>): MenuItem[] => [
    { label: "Play Next", onSelect: () => void Promise.resolve(get()).then(playNext) },
    { label: "Add to Queue", onSelect: () => void Promise.resolve(get()).then(addToQueue) },
  ];
  const removeFromLibraryItem = (get: () => Track[] | Promise<Track[]>): MenuItem[] =>
    source !== "local"
      ? []
      : [
          {
            label: "Remove from Library",
            danger: true,
            onSelect: () =>
              void Promise.resolve(get()).then((t) =>
                useLocal.getState().removeTracks(t.map((x) => x.path)),
              ),
          },
        ];

  const albumMenuItems = (c: LibraryCard): MenuItem[] => {
    const get = () => tracksForCard(c);
    const items: MenuItem[] = [
      { label: "Play", onSelect: () => void get().then((t) => playFrom(t, 0)) },
      { label: "Shuffle", onSelect: () => void get().then(playShuffled) },
      ...queueItems(get),
      { separator: true },
      ...addToPlaylistItem(get),
    ];
    if (artist !== c.artist && artists.some((a) => a.name === c.artist))
      items.push({ label: "Go to Artist", onSelect: () => goToArtist(c.artist) });
    if (source === "server" && isPro) {
      items.push({ separator: true });
      items.push({
        label: "Instant Mix from Album",
        onSelect: () =>
          void get().then((tracks) => {
            const seed = tracks[0];
            if (seed?.subsonicId)
              void useSmartPlaylistStore.getState().instantMixFromTrack(seed.subsonicId, undefined);
          }),
      });
    }
    if (source === "server") items.push(...offlineAlbumMenuItems(c.id));
    if (source === "local") {
      items.push({ separator: true });
      if (c.localPath)
        items.push({
          label: `Show in ${fileManager}`,
          onSelect: () => void revealItemInDir(c.localPath!).catch(() => {}),
        });
      items.push(...removeFromLibraryItem(get));
    }
    return items;
  };

  const artistMenuItems = (name: string): MenuItem[] => {
    const get = () => tracksOfArtist(name);
    return [
      { label: "Play", onSelect: () => void get().then((t) => playFrom(t, 0)) },
      { label: "Shuffle", onSelect: () => void get().then(playShuffled) },
      ...queueItems(get),
      { separator: true },
      ...addToPlaylistItem(get),
      { label: "Open", onSelect: () => openArtist(name) },
    ];
  };

  const playlistMenuItems = (p: LibraryPlaylist): MenuItem[] => {
    const get = () => tracksOfPlaylist(p.id);
    const items: MenuItem[] = [
      { label: "Play", onSelect: () => void get().then((t) => playFrom(t, 0)) },
      { label: "Shuffle", onSelect: () => void get().then(playShuffled) },
      ...queueItems(get),
      { separator: true },
      ...addToPlaylistItem(get, p.id),
    ];
    if (source === "local") {
      const lp = useLocalPlaylists.getState();
      items.push(
        {
          label: "Duplicate",
          onSelect: () => lp.create(`${p.name} copy`, localPlaylistTracks(p.id)),
        },
        { separator: true },
        { label: "Delete Playlist", danger: true, onSelect: () => lp.remove(p.id) },
      );
    }
    return items;
  };

  const folderMenuItems = (f: LibraryFolder): MenuItem[] => {
    const get = () => f.tracks;
    return [
      { label: "Play", onSelect: () => playFrom(f.tracks, 0) },
      { label: "Shuffle", onSelect: () => playShuffled(f.tracks) },
      ...queueItems(get),
      { separator: true },
      ...addToPlaylistItem(get),
      {
        label: `Show in ${fileManager}`,
        onSelect: () => void revealItemInDir(f.path).catch(() => {}),
      },
      ...(localRoots.includes(f.path)
        ? [
            {
              label: "Remove Folder from Library",
              danger: true,
              onSelect: () => void useLocal.getState().removeFolder(f.path),
            },
          ]
        : removeFromLibraryItem(get)),
    ];
  };

  /**
   * A song's menu. `tracks` is the list it was clicked in (Play starts there, keeping the
   * rest queued after it). Inside a local playlist it also offers Remove from Playlist.
   */
  const trackMenuItems = (tracks: Track[], i: number): MenuItem[] => {
    const track = tracks[i];
    const items: MenuItem[] = [
      { label: "Play", onSelect: () => playFrom(tracks, i) },
      ...queueItems(() => [track]),
      { separator: true },
      ...addToPlaylistItem(() => [track], detail?.localPlaylistId),
    ];
    if (detail?.localPlaylistId) {
      const plId = detail.localPlaylistId;
      items.push({
        label: "Remove from Playlist",
        onSelect: () => useLocalPlaylists.getState().removeAt(plId, i),
      });
    }
    // Navigation: to this song's album / artist (unless already there).
    const nav: MenuItem[] = [];
    if (!(detail?.kind === "album") && albumIdOf(track))
      nav.push({ label: "Go to Album", onSelect: () => goToAlbum(track) });
    const ar = artistOf(track);
    if (ar && artist !== ar) nav.push({ label: "Go to Artist", onSelect: () => goToArtist(ar) });
    if (nav.length) items.push({ separator: true }, ...nav);
    if (source === "server" && track.subsonicId && isPro) {
      items.push({ separator: true });
      items.push({
        label: "Instant Mix from Song",
        onSelect: () =>
          void useSmartPlaylistStore.getState().instantMixFromTrack(track.subsonicId!, undefined),
      });
    }
    items.push(...offlineTrackMenuItems(track));
    if (source === "local") {
      items.push({ separator: true });
      if (track.path)
        items.push({
          label: `Show in ${fileManager}`,
          onSelect: () => void revealItemInDir(track.path).catch(() => {}),
        });
      items.push(...removeFromLibraryItem(() => [track]));
    }
    return items;
  };

  /** The "⋯" menu of an open album / playlist / folder. */
  const detailMenuItems = (): MenuItem[] => {
    if (!detail) return [];
    const get = () => detail.tracks;
    const items: MenuItem[] = [...queueItems(get), { separator: true }];
    items.push(...addToPlaylistItem(get, detail.localPlaylistId));
    if (detail.kind === "album" && artists.some((a) => a.name === detail.artist))
      items.push({ label: "Go to Artist", onSelect: () => goToArtist(detail.artist) });
    if (detail.folderPath)
      items.push({
        label: `Show in ${fileManager}`,
        onSelect: () => void revealItemInDir(detail.folderPath!).catch(() => {}),
      });
    if (detail.localPlaylistId) {
      const id = detail.localPlaylistId;
      const lp = useLocalPlaylists.getState();
      const outside = detail.tracks.filter((t) => isFileTrack(t) && !inLibrary(t.path));
      if (outside.length)
        items.push({
          label: `Add ${outside.length === 1 ? "1 Song" : `${outside.length} Songs`} to Library`,
          onSelect: () => void useLocal.getState().addFiles(outside.map((t) => t.path)),
        });
      items.push(
        { label: "Duplicate", onSelect: () => lp.create(`${detail.name} copy`, detail.tracks) },
        { separator: true },
        { label: "Delete Playlist", danger: true, onSelect: () => lp.remove(id) },
      );
    }
    return items;
  };

  return {
    // state
    source,
    section,
    sort,
    setSort,
    query,
    connected,
    localRoot,
    localStatus,
    capabilities,
    currentTrackId,
    isPro,
    albumsLoading,
    searching,
    serverSearchActive,
    songsLoading,
    songsLoaded,
    // data
    cards,
    folders,
    playlists,
    artists,
    tracksIndex,
    albumNameOf,
    // nav
    detail,
    artist,
    depth: stack.length,
    backLabel,
    screenKey,
    back,
    openAlbum,
    openArtist,
    openPlaylist,
    openFolder,
    goToAlbum,
    goToArtist,
    pickFolder,
    albumsOfArtist,
    localArtistTracks,
    tracksOfArtist,
    // selectors
    sortCards,
    matchesQuery,
    // actions
    playFrom,
    playShuffled,
    // menus
    albumMenuItems,
    artistMenuItems,
    playlistMenuItems,
    folderMenuItems,
    trackMenuItems,
    detailMenuItems,
  };
}
