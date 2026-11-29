import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { usePlayerStore } from "../store/usePlayerStore";
import { toQueueItem } from "../store/queueItems";
import { useSound } from "./useSound";
import type { Track } from "../types";

/**
 * Export a song with the current sound. The dialog picks the formats; the job runs in the
 * engine on its own thread (playback carries on) and reports `export-progress` events,
 * shown as a small card until it is dismissed.
 */

export interface ExportFormats {
  mp3: boolean;
  wav: boolean;
}

export interface ExportJob {
  id: number;
  /** "Song (Slowed)" */
  name: string;
  progress: number;
  done: boolean;
  error: string | null;
  cancelled: boolean;
  files: string[];
}

interface ExportEvent {
  id: number;
  progress: number;
  done: boolean;
  error: string | null;
  cancelled: boolean;
  files: string[];
}

const FORMATS_KEY = "eko.export.formats";
function loadFormats(): ExportFormats {
  try {
    const v = JSON.parse(localStorage.getItem(FORMATS_KEY) ?? "null");
    if (v && typeof v.mp3 === "boolean" && typeof v.wav === "boolean" && (v.mp3 || v.wav))
      return { mp3: v.mp3, wav: v.wav };
  } catch {
    /* defaults */
  }
  return { mp3: true, wav: false };
}

/** The sound's name for the file ("" for the untouched Original). */
export function soundName(): string {
  const s = useSound.getState();
  const a = s.active();
  if (a.id === "original" && !s.edited()) return "";
  return s.edited() ? `${a.name} edited` : a.name;
}

/** What the engine needs to reproduce the sound exactly as it plays. */
export function exportRequest(t: Track, formats: ExportFormats) {
  const p = usePlayerStore.getState();
  const eq = p.eqMode === "advanced" && p.peq.enabled ? p.peq : null;
  return {
    fx: useSound.getState().fx,
    eq,
    mp3: formats.mp3,
    wav: formats.wav,
    title: t.title ?? "Untitled",
    artist: t.artist ?? "",
    profile: soundName(),
  };
}

interface ExportState {
  /** The song the dialog is open for. */
  track: Track | null;
  formats: ExportFormats;
  jobs: ExportJob[];
  show: (t?: Track | null) => void;
  hide: () => void;
  setFormats: (f: ExportFormats) => void;
  start: () => Promise<void>;
  cancel: (id: number) => void;
  dismiss: (id: number) => void;
}

export const useExport = create<ExportState>((set, get) => ({
  track: null,
  formats: loadFormats(),
  jobs: [],
  show: (t) => {
    const s = usePlayerStore.getState();
    const track = t ?? (s.currentIndex != null ? s.tracks[s.currentIndex] : null);
    if (track) set({ track });
  },
  hide: () => set({ track: null }),
  setFormats: (formats) => {
    set({ formats });
    try {
      localStorage.setItem(FORMATS_KEY, JSON.stringify(formats));
    } catch {
      /* per-viewer convenience only */
    }
  },
  start: async () => {
    const { track, formats } = get();
    if (!track || (!formats.mp3 && !formats.wav)) return;
    const request = exportRequest(track, formats);
    const sound = request.profile;
    const name = sound ? `${request.title} (${sound})` : request.title;
    set({ track: null });
    try {
      const id = await invoke<number>("export_song", {
        media: toQueueItem(track).media,
        request,
      });
      set((s) => ({
        jobs: [
          ...s.jobs.filter((j) => j.id !== id),
          { id, name, progress: 0, done: false, error: null, cancelled: false, files: [] },
        ],
      }));
    } catch (e) {
      const id = -Date.now();
      set((s) => ({
        jobs: [
          ...s.jobs,
          { id, name, progress: 1, done: true, error: String(e), cancelled: false, files: [] },
        ],
      }));
    }
  },
  cancel: (id) => void invoke("export_cancel", { id }).catch(() => {}),
  dismiss: (id) => set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) })),
}));

/** Follow the engine's export events. Call once at startup; returns the unlisten. */
export function startExportEvents(): () => void {
  let un: (() => void) | null = null;
  let stopped = false;
  void listen<ExportEvent>("export-progress", ({ payload: e }) => {
    useExport.setState((s) => ({
      jobs: s.jobs.map((j) =>
        j.id === e.id
          ? {
              ...j,
              progress: Math.max(j.progress, e.progress),
              done: e.done,
              error: e.error,
              cancelled: e.cancelled,
              files: e.files,
            }
          : j,
      ),
    }));
    // A cancelled export just disappears.
    if (e.done && e.cancelled) setTimeout(() => useExport.getState().dismiss(e.id), 600);
  }).then((f) => {
    if (stopped) f();
    else un = f;
  });
  return () => {
    stopped = true;
    un?.();
  };
}
