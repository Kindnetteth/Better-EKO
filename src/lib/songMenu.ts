import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { MenuItem } from "../player/ContextMenu";
import { usePlayerStore } from "../store/usePlayerStore";
import { useLocal } from "../local/useLocal";
import { useLocalPlaylists } from "../local/useLocalPlaylists";
import { useExport } from "../fx/useExport";
import { useSound } from "../fx/useSound";
import { isFileTrack, type Track } from "../types";
import { fileManager } from "./platform";

/** Is this file already in the library (one of its folders, or added on its own)? */
export function inLibrary(path: string): boolean {
  const l = useLocal.getState();
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  const p = norm(path);
  return l.files.some((f) => norm(f) === p) || l.roots.some((r) => p.startsWith(norm(r) + "/"));
}

/** "Add to Playlist ▸": a new playlist, or any of EKO's playlists. */
export function addToPlaylistItems(tracks: Track[]): MenuItem[] {
  const lp = useLocalPlaylists.getState();
  const submenu: MenuItem[] = [
    { label: "New Playlist", onSelect: () => void lp.create(undefined, tracks) },
  ];
  if (lp.playlists.length) submenu.push({ separator: true });
  for (const p of lp.playlists)
    submenu.push({ label: p.name, onSelect: () => lp.addTracks(p.id, tracks) });
  return [{ label: "Add to Playlist", submenu }];
}

/**
 * The everyday menu for one song wherever it shows (Up Next, Now Playing): queue it,
 * add it to a playlist or the library, find the file, export it with the sound.
 * `queueIndex` is its slot in Up Next, when it has one.
 */
export function songMenuItems(t: Track, queueIndex?: number): MenuItem[] {
  const ps = usePlayerStore.getState;
  const playing = queueIndex != null && queueIndex === ps().currentIndex;
  const items: MenuItem[] = [];
  if (queueIndex != null && !playing)
    items.push({ label: "Play Now", onSelect: () => void ps().playAt(queueIndex) });
  if (!playing) {
    items.push({
      label: "Play Next",
      onSelect: () => {
        // Moving a queued song to right after the current one keeps the queue unique.
        const s = ps();
        if (queueIndex != null && s.currentIndex != null) {
          const to = queueIndex > s.currentIndex ? s.currentIndex + 1 : s.currentIndex;
          if (to !== queueIndex) s.reorder(queueIndex, to);
        } else s.playNext([t]);
      },
    });
  }
  if (queueIndex == null)
    items.push({ label: "Add to Queue", onSelect: () => ps().addToQueue([t]) });
  items.push({ separator: true }, ...addToPlaylistItems([t]));
  if (isFileTrack(t) && t.path && !inLibrary(t.path))
    items.push({
      label: "Add to Library",
      onSelect: () => void useLocal.getState().addFiles([t.path]),
    });
  if (isFileTrack(t) && t.path)
    items.push({
      label: `Show in ${fileManager}`,
      onSelect: () => void revealItemInDir(t.path).catch(() => {}),
    });
  items.push({ label: "Export with Sound…", onSelect: () => useExport.getState().show(t) });
  // The playing song can keep the current sound profile as its own.
  const snd = useSound.getState();
  if (snd.songKey && snd.songKey === (t.path || t.id)) {
    const own = snd.perSong[snd.songKey];
    if (!own)
      items.push({
        label: "Save This Sound for This Song",
        onSelect: () => snd.setForSong(true),
      });
    else {
      if (snd.songEdited())
        items.push({
          label: "Save Changes to This Song's Sound",
          onSelect: () => snd.setForSong(true),
        });
      items.push({
        label: "Stop Using This Song's Own Sound",
        onSelect: () => snd.setForSong(false),
      });
    }
  }
  if (queueIndex != null) {
    items.push(
      { separator: true },
      {
        label: "Remove from Up Next",
        danger: true,
        onSelect: () => ps().removeTrack(t.qid ?? t.id),
      },
    );
  }
  return items;
}
