import { create } from "zustand";
import type { Track } from "../types";

/**
 * Playlists for local files, persisted to localStorage. Server playlists stay on the server
 * (Subsonic); these exist so the Playlists section works in Local mode too. Entries store
 * the track metadata, so a playlist still lists a file that was moved — the view marks it
 * unavailable instead of failing to play.
 */
export interface LocalPlaylist {
  id: string;
  name: string;
  tracks: Track[];
  createdAt: number;
}

const KEY = "eko.localPlaylists.v1";

function load(): LocalPlaylist[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter((p) => p && typeof p.id === "string" && Array.isArray(p.tracks))
      : [];
  } catch {
    return [];
  }
}

function save(list: LocalPlaylist[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* ignore quota errors */
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const strip = ({ qid, ...t }: Track): Track => t;

interface LocalPlaylistState {
  playlists: LocalPlaylist[];
  create: (name?: string, tracks?: Track[]) => string;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  addTracks: (id: string, tracks: Track[]) => void;
  /** Replace a playlist's songs (re-importing the same playlist). */
  setTracks: (id: string, tracks: Track[]) => void;
  removeAt: (id: string, index: number) => void;
  move: (id: string, from: number, to: number) => void;
}

export const useLocalPlaylists = create<LocalPlaylistState>((set, get) => {
  const commit = (playlists: LocalPlaylist[]) => {
    set({ playlists });
    save(playlists);
  };
  const update = (id: string, fn: (p: LocalPlaylist) => LocalPlaylist) =>
    commit(get().playlists.map((p) => (p.id === id ? fn(p) : p)));

  return {
    playlists: load(),

    create: (name, tracks = []) => {
      const n = get().playlists.length + 1;
      const pl: LocalPlaylist = {
        id: `lp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name: name?.trim() || `Playlist ${n}`,
        tracks: tracks.map(strip),
        createdAt: Date.now(),
      };
      commit([...get().playlists, pl]);
      return pl.id;
    },
    rename: (id, name) => {
      const v = name.trim();
      if (v) update(id, (p) => ({ ...p, name: v }));
    },
    remove: (id) => commit(get().playlists.filter((p) => p.id !== id)),
    setTracks: (id, tracks) => update(id, (p) => ({ ...p, tracks: tracks.map(strip) })),
    addTracks: (id, tracks) =>
      update(id, (p) => ({ ...p, tracks: [...p.tracks, ...tracks.map(strip)] })),
    removeAt: (id, index) =>
      update(id, (p) => ({ ...p, tracks: p.tracks.filter((_, i) => i !== index) })),
    move: (id, from, to) =>
      update(id, (p) => {
        const tracks = [...p.tracks];
        const [m] = tracks.splice(from, 1);
        if (m) tracks.splice(to, 0, m);
        return { ...p, tracks };
      }),
  };
});
