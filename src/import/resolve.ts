import { invoke } from "@tauri-apps/api/core";
import { useLocal } from "../local/useLocal";
import { useDrive, driveTrack, type DriveFile } from "../gdrive/useDrive";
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
  fromDrive: number;
  /** Google Drive songs kept in the playlist; they play once Drive is connected. */
  waitingForDrive: number;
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

/** Drive songs whose ids no connected account can see yet. */
export function driveIdsIn(playlists: ImportPlaylist[]): string[] {
  return [
    ...new Set(playlists.flatMap((p) => p.items.flatMap((i) => (i.driveId ? [i.driveId] : [])))),
  ];
}

/**
 * Match every song to something EKO can play, in this order:
 * 1. its Google Drive file, by id, through any connected account;
 * 2. its own file on this computer, if that still exists;
 * 3. the same song in EKO's local library (title + artist, or file name; length within 3 s).
 * Anything else is reported as missing — never silently dropped.
 */
export async function resolvePlaylists(
  playlists: ImportPlaylist[],
  onProgress?: (text: string) => void,
): Promise<Resolved[]> {
  // 1. Google Drive.
  const drive = new Map<string, { account: string; file: DriveFile }>();
  const ids = driveIdsIn(playlists);
  if (ids.length && useDrive.getState().accounts.length) {
    onProgress?.(`Finding ${ids.length} songs in Google Drive…`);
    const found = await invoke<({ account: string; file: DriveFile } | null)[]>("gdrive_find", {
      ids,
    }).catch(() => []);
    ids.forEach((id, i) => {
      const f = found[i];
      if (f) drive.set(id, f);
    });
  }

  // 2. Files on this computer.
  const paths = [
    ...new Set(playlists.flatMap((p) => p.items.flatMap((i) => (i.path ? [i.path] : [])))),
  ];
  const exists = new Set<string>();
  if (paths.length) {
    onProgress?.("Checking files on this computer…");
    const ok = await invoke<boolean[]>("paths_exist", { paths }).catch(() => []);
    paths.forEach((p, i) => ok[i] && exists.add(p));
  }

  // 3. EKO's library, by song and by file name.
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

  const driveConnected = useDrive.getState().accounts.length > 0;
  return playlists.map((p) => {
    const tracks: Track[] = [];
    const missing: ImportItem[] = [];
    let fromDrive = 0;
    let waitingForDrive = 0;
    for (const it of p.items) {
      const d = it.driveId ? drive.get(it.driveId) : undefined;
      if (!d && it.driveId && !driveConnected && !(it.path && exists.has(it.path))) {
        // Drive isn't connected yet: keep the song. Which account can read it is worked
        // out when it plays (an empty account), so it just starts working once connected.
        const name = it.title || it.driveId;
        tracks.push({
          ...driveTrack(
            { id: it.driveId, name, mimeType: "", size: null, isFolder: false, modified: null },
            "",
          ),
          title: it.title || name,
          artist: it.artist || null,
          album: it.album || null,
          duration: it.duration || 0,
        });
        waitingForDrive++;
      } else if (d) {
        const t = driveTrack(d.file, d.account);
        tracks.push({
          ...t,
          title: it.title || t.title,
          artist: it.artist || null,
          album: it.album || null,
          duration: it.duration || 0,
        });
        fromDrive++;
      } else if (it.path && exists.has(it.path)) {
        tracks.push(fileTrack(it.path, it));
      } else {
        const lib = inLibrary(it);
        if (lib) tracks.push(lib);
        else missing.push(it);
      }
    }
    return { name: p.name, tracks, fromDrive, waitingForDrive, missing };
  });
}
