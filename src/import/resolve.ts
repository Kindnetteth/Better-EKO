import { invoke } from "@tauri-apps/api/core";
import { useLocal } from "../local/useLocal";
import type { Track } from "../types";

/** A song as another player listed it (see `src-tauri/crates/eko-tauri/src/import.rs`). */
export interface ImportItem {
  title: string;
  artist: string;
  album: string;
  duration: number;
  path: string | null;
  driveId: string | null;
}

export interface ImportPlaylist {
  name: string;
  items: ImportItem[];
}

export interface ImportSource {
  id: "evermusic" | "apple" | "musicbee" | "files";
  name: string;
  found: boolean;
  detail: string;
  paths: string[];
}

export interface Resolved {
  name: string;
  tracks: Track[];
  missing: ImportItem[];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const fileStem = (p: string) => (p.split(/[\\/]/).pop() ?? p).replace(/\.[^.]+$/, "");

/** A playable local track from what the importing player knew (no tag reads needed). */
function fileTrack(path: string, it: ImportItem): Track {
  return {
    id: path,
    path,
    title: it.title || fileStem(path),
    artist: it.artist || null,
    album: it.album || null,
    duration: it.duration || 0,
    bitrate: null,
    sampleRate: null,
    channels: null,
  };
}

/**
 * Match every song to a file EKO can play, in this order:
 * 1. its own file on this computer, if that still exists;
 * 2. the same song in EKO's local library (title + artist, or file name; length within 3 s).
 * Anything else is reported as missing — never silently dropped.
 */
export async function resolvePlaylists(
  playlists: ImportPlaylist[],
  onProgress?: (text: string) => void,
): Promise<Resolved[]> {
  // 1. Files on this computer.
  const paths = [
    ...new Set(playlists.flatMap((p) => p.items.flatMap((i) => (i.path ? [i.path] : [])))),
  ];
  const exists = new Set<string>();
  if (paths.length) {
    onProgress?.("Checking files on this computer…");
    const ok = await invoke<boolean[]>("paths_exist", { paths }).catch(() => []);
    paths.forEach((p, i) => ok[i] && exists.add(p));
  }

  // 2. EKO's library, by song and by file name.
  const bySong = new Map<string, Track[]>();
  const byName = new Map<string, Track[]>();
  for (const a of useLocal.getState().albums)
    for (const t of a.tracks) {
      const k = `${norm(t.title ?? "")}|${norm(t.artist ?? "")}`;
      bySong.set(k, [...(bySong.get(k) ?? []), t]);
      const n = norm(fileStem(t.path));
      byName.set(n, [...(byName.get(n) ?? []), t]);
    }
  const closest = (cands: Track[] | undefined, dur: number) =>
    cands?.find((t) => !dur || !t.duration || Math.abs(t.duration - dur) <= 3);
  const inLibrary = (it: ImportItem): Track | undefined =>
    (it.title && it.artist
      ? closest(bySong.get(`${norm(it.title)}|${norm(it.artist)}`), it.duration)
      : undefined) ??
    closest(byName.get(norm(it.path ? fileStem(it.path) : it.title)), it.duration) ??
    closest(byName.get(norm(it.title)), it.duration);

  return playlists.map((p) => {
    const tracks: Track[] = [];
    const missing: ImportItem[] = [];
    for (const it of p.items) {
      if (it.path && exists.has(it.path)) {
        tracks.push(fileTrack(it.path, it));
      } else {
        const lib = inLibrary(it);
        if (lib) tracks.push(lib);
        else missing.push(it);
      }
    }
    return { name: p.name, tracks, missing };
  });
}
