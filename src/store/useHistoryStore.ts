import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { isFileTrack, type Track } from "../types";

/**
 * Listening history: one entry per play event, newest first, persisted to localStorage.
 *
 * Lightweight on purpose — a capped array of small records (no audio data, no cover bytes).
 * Entries keep the track's own metadata so the list renders even when the file or server is
 * gone. History never touches the music files: "missing" is only ever a flag computed from
 * `paths_exist`, and removing an entry removes the record, not the file.
 */
export interface HistoryEntry {
  /** Unique per play event. */
  id: string;
  /** Epoch ms when playback of this event started. */
  playedAt: number;
  track: Track;
  /** How many times this song has been played (it appears once, at its latest play). */
  plays?: number;
}

/** Same song: same file, or same server track. */
const sameTrack = (a: Track, b: Track) =>
  a.subsonicId || b.subsonicId
    ? a.subsonicId === b.subsonicId && (a.server ?? "") === (b.server ?? "")
    : a.path === b.path;

const KEY = "eko.history.v1";
/** Keep the newest N events. ~500 bytes each → well under localStorage limits. */
const MAX_ENTRIES = 2000;

function load(): HistoryEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return dedupe(
      raw.filter(
        (e): e is HistoryEntry =>
          e && typeof e.id === "string" && typeof e.playedAt === "number" && e.track?.id,
      ),
    );
  } catch {
    return [];
  }
}

/** Merge older duplicate entries of the same song into its newest one (summing plays). */
function dedupe(list: HistoryEntry[]): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  for (const e of list) {
    const j = out.findIndex((o) => sameTrack(o.track, e.track));
    if (j >= 0) out[j] = { ...out[j], plays: (out[j].plays ?? 1) + (e.plays ?? 1) };
    else out.push(e);
  }
  return out;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save(entries: HistoryEntry[]) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      localStorage.setItem(KEY, JSON.stringify(entries));
    } catch {
      /* ignore quota errors */
    }
  }, 300);
}

/** Strip queue-only and bulky fields; keep what is needed to show and replay the track. */
function snapshot(t: Track): Track {
  // Drop the queue slot id: a replay gets a fresh one.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { qid, ...rest } = t;
  return rest;
}

let nextId = 0;

interface HistoryState {
  entries: HistoryEntry[];
  /** Local paths currently known to be missing on disk. */
  missing: Set<string>;
  record: (track: Track) => void;
  remove: (id: string) => void;
  clear: () => void;
  removeMissing: () => void;
  /** Re-check which local files in the history still exist. */
  checkAvailability: () => Promise<void>;
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  entries: load(),
  missing: new Set(),

  record: (track) => {
    // One entry per song: playing it again moves it to the top with the new time and
    // play count, instead of listing the same file over and over.
    const all = get().entries;
    const i = all.findIndex((e) => sameTrack(e.track, track));
    if (i >= 0) {
      const prev = all[i];
      const entries = [
        { ...prev, track: snapshot(track), playedAt: Date.now(), plays: (prev.plays ?? 1) + 1 },
        ...all.slice(0, i),
        ...all.slice(i + 1),
      ];
      set({ entries });
      save(entries);
      return;
    }
    const entry: HistoryEntry = {
      id: `h${Date.now().toString(36)}${(++nextId).toString(36)}`,
      playedAt: Date.now(),
      track: snapshot(track),
    };
    const entries = [entry, ...get().entries].slice(0, MAX_ENTRIES);
    set({ entries });
    save(entries);
  },

  remove: (id) => {
    const entries = get().entries.filter((e) => e.id !== id);
    set({ entries });
    save(entries);
  },

  clear: () => {
    set({ entries: [], missing: new Set() });
    save([]);
  },

  removeMissing: () => {
    const missing = get().missing;
    const entries = get().entries.filter(
      (e) => !isFileTrack(e.track) || !missing.has(e.track.path),
    );
    set({ entries, missing: new Set() });
    save(entries);
  },

  checkAvailability: async () => {
    const paths = [
      ...new Set(
        get()
          .entries.filter((e) => isFileTrack(e.track))
          .map((e) => e.track.path),
      ),
    ];
    if (paths.length === 0) {
      set({ missing: new Set() });
      return;
    }
    try {
      const exists = await invoke<boolean[]>("paths_exist", { paths });
      set({ missing: new Set(paths.filter((_, i) => !exists[i])) });
    } catch {
      /* outside Tauri (tests) — leave as is */
    }
  },
}));
