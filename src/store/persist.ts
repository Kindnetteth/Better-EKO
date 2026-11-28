import { usePlayerStore } from "./usePlayerStore";
import type { EqMode, ParamBand } from "./usePlayerStore";
import type { PeqParams } from "../audio/nativeEngine";
import { useUiStore } from "./useUiStore";
import { dedupeQueue, withQids } from "./queueItems";
import { useSettingsStore } from "./useSettingsStore";
import type { ReplayGainMode, Track } from "../types";

const KEY = "eko.state.v1";

interface Persisted {
  volume: number;
  muted?: boolean;
  outputDevice: string | null;
  eqEnabled: boolean;
  preamp: number;
  gains: number[];
  presetName: string | null;
  // Parametric EQ (Pro feature)
  eqMode?: EqMode;
  peq?: PeqParams;
  paramEqEnabled?: boolean;
  paramEqPreamp?: number;
  paramEqBands?: ParamBand[];
  repeat: "off" | "all" | "one";
  shuffle: boolean;
  replayGainMode: ReplayGainMode;
  timeDisplay: "elapsed" | "remaining";
  zoom: number;
  eqVisible: boolean;
  plVisible: boolean;
  mainShade: boolean;
  alwaysOnTop: boolean;
  scrobbleEnabled?: boolean;
  // Resume: the last LOCAL queue + position. Server (Navidrome) sessions are not resumed
  // here because their stream URLs depend on a live connection (see resume-session.md).
  lastSession?: { tracks: Track[]; index: number; positionSec: number } | null;
}

/** Snapshot both stores to localStorage. */
export function saveState() {
  const ps = usePlayerStore.getState();
  const ui = useUiStore.getState();
  // Only persist a resumable session for a LOCAL current track (server URLs need a live login).
  const cur = ps.currentIndex != null ? ps.tracks[ps.currentIndex] : null;
  const lastSession =
    cur && !cur.subsonicId
      ? { tracks: ps.tracks, index: ps.currentIndex as number, positionSec: ps.currentTime }
      : null;
  const data: Persisted = {
    volume: ps.volume,
    muted: ps.muted,
    outputDevice: ps.outputDevice,
    eqEnabled: ps.eqEnabled,
    preamp: ps.preamp,
    gains: ps.gains,
    presetName: ps.presetName,
    eqMode: ps.eqMode,
    peq: ps.peq,
    paramEqEnabled: ps.paramEqEnabled,
    paramEqPreamp: ps.paramEqPreamp,
    paramEqBands: ps.paramEqBands,
    repeat: ps.repeat,
    shuffle: ps.shuffle,
    replayGainMode: ps.replayGainMode,
    timeDisplay: ps.timeDisplay,
    zoom: ui.zoom,
    eqVisible: ui.eqVisible,
    plVisible: ui.plVisible,
    mainShade: ui.mainShade,
    alwaysOnTop: ui.alwaysOnTop,
    scrobbleEnabled: ps.scrobbleEnabled,
    lastSession,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* ignore quota errors */
  }
}

/** Restore persisted settings (and playlist, without auto-playing). */
export async function restoreState() {
  let data: Persisted | null = null;
  try {
    data = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    /* malformed state — fall back to defaults */
  }
  if (!data) return;

  const ps = usePlayerStore.getState();
  // Restore the saved software volume (applied to the engine on the next track).
  usePlayerStore.setState({ muted: !!data.muted });
  ps.syncSystemVolume(data.volume ?? 0.8);
  ps.setOutputDevice(data.outputDevice ?? null);
  ps.setEqEnabled(data.eqEnabled ?? true);
  ps.setPreamp(data.preamp ?? 0);
  if (Array.isArray(data.gains)) ps.setAllGains(data.gains);
  // setPreamp/setAllGains mark the EQ "Custom"; restore the real preset name last.
  usePlayerStore.setState({ presetName: data.presetName ?? null });
  // Restore parametric EQ (Pro feature). Defaults are safe values if absent.
  if (data.peq && Array.isArray(data.peq.bands)) ps.setPeq(data.peq);
  // "parametric" is the Pro engine's mode; a free build can't run it.
  if (data.eqMode && (data.eqMode !== "parametric" || import.meta.env.VITE_PRO))
    ps.setEqMode(data.eqMode);
  if (data.paramEqEnabled !== undefined) ps.setParamEqEnabled(data.paramEqEnabled);
  if (typeof data.paramEqPreamp === "number") ps.setParamEqPreamp(data.paramEqPreamp);
  if (Array.isArray(data.paramEqBands)) ps.setParamEqBands(data.paramEqBands);
  usePlayerStore.setState({
    repeat: data.repeat ?? "off",
    shuffle: !!data.shuffle,
    timeDisplay: data.timeDisplay ?? "elapsed",
  });
  useUiStore.setState({
    eqVisible: data.eqVisible ?? true,
    plVisible: data.plVisible ?? true,
    mainShade: !!data.mainShade,
    alwaysOnTop: !!data.alwaysOnTop,
  });
  // Route zoom through setZoom so old/out-of-range values get clamped + snapped.
  useUiStore.getState().setZoom(data.zoom ?? 2);

  // Normalization is on/off now; the old album mode becomes on.
  const rg = data.replayGainMode ?? "off";
  usePlayerStore.setState({ replayGainMode: rg === "album" ? "track" : rg });
  if (data.scrobbleEnabled !== undefined) {
    usePlayerStore.setState({ scrobbleEnabled: data.scrobbleEnabled });
  }

  // Resume the last LOCAL session — paused, never auto-playing. The first play of the
  // restored track seeks to `pendingResumeSec` (see usePlayerStore.playAt). Server queues
  // are not restored (their stream URLs need a live connection).
  const ls = useSettingsStore.getState().resumeSession ? data.lastSession : null;
  if (ls && Array.isArray(ls.tracks) && ls.tracks.length > 0) {
    // Validate each track: must have a non-empty path and a finite numeric duration.
    const allValid = ls.tracks.every(
      (t) =>
        typeof t.path === "string" &&
        t.path.length > 0 &&
        typeof t.duration === "number" &&
        Number.isFinite(t.duration),
    );
    if (allValid) {
      // Older versions could queue the same song several times; restore it once.
      const clean = dedupeQueue(
        ls.tracks,
        Math.min(Math.max(0, ls.index ?? 0), ls.tracks.length - 1),
      );
      const idx = clean.currentIndex ?? 0;
      const pos = Math.max(0, ls.positionSec || 0);
      usePlayerStore.setState({
        tracks: withQids(clean.tracks),
        currentIndex: idx,
        currentTime: pos,
        duration: clean.tracks[idx]?.duration || 0,
        pendingResumeSec: pos > 1 ? pos : null,
        isPlaying: false,
        engineActive: false,
      });
    }
  }
}

/** Subscribe to both stores and persist (debounced). Returns an unsubscribe fn. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Max wait: playback ticks the store ~8×/s, which keeps resetting the debounce, so without
  // this nothing would be saved while music plays — and closing the window no longer quits,
  // so ⌘Q mid-playback would lose the session. Save at least every 10 s.
  let firstPending = 0;
  const schedule = () => {
    const now = Date.now();
    if (!timer) firstPending = now;
    else if (now - firstPending > 10_000) {
      clearTimeout(timer);
      timer = null;
      saveState();
      return;
    }
    if (timer) clearTimeout(timer);
    // 2500 ms debounce: the poll fires ~8×/sec updating currentTime; serialising the full
    // tracks array on every tick wastes CPU. Structural changes (track add/remove, EQ, etc.)
    // still land within a few seconds rather than the old 400 ms.
    timer = setTimeout(() => {
      timer = null;
      saveState();
    }, 2500);
  };
  const u1 = usePlayerStore.subscribe(schedule);
  const u2 = useUiStore.subscribe(schedule);
  return () => {
    u1();
    u2();
    // Flush rather than discard: a pending debounced write means state changed since the
    // last save, and dropping it silently loses that change (see App.tsx's onCloseRequested,
    // which is the primary fix for the quit case — this covers any other teardown path).
    if (timer) {
      clearTimeout(timer);
      saveState();
    }
  };
}
