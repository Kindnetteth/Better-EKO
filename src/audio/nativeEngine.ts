import { invoke } from "@tauri-apps/api/core";
import type { RepeatMode } from "../types";

export interface EngineStatus {
  playing: boolean;
  posMs: number;
  durMs: number;
  bufferedMs: number; // decode-buffered extent within the current track (== durMs once fully decoded)
  rate: number;
  channels: number;
  device: string;
  srcRate: number;
  devRate: number;
  bits: number;
  codec: string;
  seg: number; // playing-track index within the current gapless session (0 = first track)
  uid: string; // queue slot under the playhead ("" for a session the player did not start)
}

/** Filter type for one parametric EQ band. Mirrors the Rust `ParamBandType` enum. */
export type ParamBandType = "peaking" | "lowShelf" | "highShelf" | "lowPass" | "highPass" | "notch";

/** One parametric EQ band. Mirrors the Rust `ParamBand` struct. */
export interface ParamBand {
  filterType: ParamBandType;
  /** Centre / corner frequency in Hz. */
  freq: number;
  /** Gain in dB (peaking / shelf only; ignored for LP/HP/notch). */
  gainDb: number;
  /** Quality factor. 0.707 = Butterworth; 1.0 = broad bell. */
  q: number;
  /** Whether this band is active. */
  enabled: boolean;
}

/** Which EQ is routed to DSP. Mirrors the Rust `EqMode` enum. */
export type EqMode = "graphic" | "parametric" | "advanced";

/** Advanced (parametric) EQ band. Mirrors `eko_core::peq::PeqBand`. */
export type PeqKind = "bell" | "lowShelf" | "highShelf" | "lowCut" | "highCut" | "notch";
export interface PeqBand {
  enabled: boolean;
  kind: PeqKind;
  freq: number;
  gain: number;
  q: number;
  /** dB/oct for cuts: 12 | 24 | 48. */
  slope: 12 | 24 | 48;
}
export interface PeqParams {
  enabled: boolean;
  preamp: number;
  bands: PeqBand[];
}

/** Mirrors `eko_core::meters::MeterFrame`. */
export interface MeterFrame {
  seq: number;
  columns: number[];
  momentary: number | null;
  shortTerm: number | null;
  integrated: number | null;
  lra: number | null;
  truePeakMax: number[];
  peak: number[];
  correlation: number | null;
  scope: number[];
  /** Band-split scope frames: [lowL, lowR, midL, midR, highL, highR] × n. */
  scopeBands: number[];
  rate: number;
  channels: number;
}

/** Parsed AutoEQ result returned by `engine_parse_autoeq`. */
export interface AutoEqResult {
  preamp: number;
  bands: ParamBand[];
}

/** The `EngineStatus` fields the seal reads. Mirrors the Rust `StreamInfo` struct. */
export interface StreamInfo {
  rate: number;
  srcRate: number;
  devRate: number;
  bits: number;
  codec: string;
  device: string;
}

/** ReplayGain mode. Mirrors the Rust `RgMode` enum. */
export type RgMode = "off" | "track" | "album";

/** A track's ReplayGain tags. Mirrors the Rust `ReplayGainTags` struct. */
export interface ReplayGainTags {
  trackGain: number | null;
  trackPeak: number | null;
  albumGain: number | null;
  albumPeak: number | null;
}

/**
 * Both ReplayGain values, from one Rust derivation. Mirrors `ReplayGainDecision`.
 *
 * They are NOT interchangeable: `engineDb` is peak-limited, and `sealDb` additionally has
 * the ±0.01 dB dead-band applied. Computing one without the other is how one front end
 * ends up reporting REPLAYGAIN where another reports BIT-PERFECT for identical playback,
 * so they arrive together and the frontend derives neither.
 */
export interface ReplayGainDecision {
  engineDb: number | null;
  sealDb: number | null;
}

/**
 * Everything the seal derivation needs. Mirrors the Rust `SealInput` struct.
 *
 * Both EQs are always sent and Rust decides which one is routed — the frontend must
 * NOT pre-compute "is the EQ active", or the GUI and the CLI could disagree about
 * whether playback is bit-perfect.
 */
export interface SealInput {
  engineActive: boolean;
  info: StreamInfo | null;
  eq: {
    mode: EqMode;
    enabled: boolean;
    preamp: number;
    gains: number[];
    paramEnabled: boolean;
    paramPreamp: number;
    paramBands: ParamBand[];
    advanced: PeqParams;
  };
  volume: number;
  replaygainDb: number | null;
  /** Effects or speed from a sound profile are audible. */
  effects?: boolean;
  replaygainMode: RgMode;
}

/**
 * The reported signal path. Mirrors the Rust `SignalPath` struct — the ONE derivation
 * of EKO's central claim, shared with the terminal client.
 */
export interface SignalPathReport {
  active: boolean;
  pure: boolean;
  eqActive: boolean;
  attenuated: boolean;
  rgActive: boolean;
  resampled: boolean;
  osResampled: boolean;
  codec: string;
  src: string;
  output: string;
  engineLabel: string;
  sealLabel: string;
  rgLabel: string;
}

export interface NowPlaying {
  title: string;
  artist: string;
  coverUrl: string;
  coverPath: string;
  theme: string;
  index: number;
  total: number;
}

/** Where a queued track's audio comes from. Mirrors the Rust `ItemMedia` enum. */
export type ItemMedia =
  | { kind: "file"; path: string }
  | { kind: "remote"; id: string; server: string };

/** One slot in the engine's play queue. Mirrors the Rust `QueueItem` struct. */
export interface QueueItem {
  uid: string;
  media: ItemMedia;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl: string;
  rg: ReplayGainTags;
}

/** What the engine's player reports. Mirrors the Rust `PlayerSnapshot` struct. */
export interface PlayerSnapshot {
  uid: string | null;
  index: number | null;
  active: boolean;
  playing: boolean;
  error: string | null;
  rgEngineDb: number | null;
  rgSealDb: number | null;
  stopAfterCurrent: boolean;
  sleepRemainingMs: number | null;
}

/** One `engine_poll`: the session and the player in a single round trip. */
export interface Poll {
  status: EngineStatus | null;
  player: PlayerSnapshot;
}

const ms = (n: number) => Math.max(0, Math.round(n));

/**
 * The engine-owned player. The engine decides what plays next and advances on its own, so
 * playback carries on while this webview is hidden and throttled. The frontend sends the
 * queue and the user's intent, and reads everything else from `poll`.
 */
export const player = {
  sync: (items: QueueItem[]) => invoke<PlayerSnapshot>("queue_sync", { items }),
  restore: (items: QueueItem[], index: number, posMs: number) =>
    invoke<PlayerSnapshot>("queue_restore", { items, index, posMs: ms(posMs) }),
  clear: () => invoke<PlayerSnapshot>("queue_clear"),
  play: (uid: string) => invoke<PlayerSnapshot>("player_play", { uid }),
  next: () => invoke<PlayerSnapshot>("player_next"),
  prev: () => invoke<PlayerSnapshot>("player_prev"),
  toggle: () => invoke<PlayerSnapshot>("player_toggle"),
  pause: () => invoke<PlayerSnapshot>("player_pause"),
  resume: () => invoke<PlayerSnapshot>("player_resume"),
  stop: () => invoke<PlayerSnapshot>("player_stop"),
  seek: (atMs: number) => invoke<PlayerSnapshot>("player_seek", { ms: ms(atMs) }),
  setModes: (repeat: RepeatMode, shuffle: boolean) =>
    invoke<PlayerSnapshot>("player_set_modes", { repeat, shuffle }),
  setReplayGain: (mode: RgMode) => invoke<ReplayGainDecision>("player_set_replaygain", { mode }),
  setScrobble: (on: boolean) => invoke<PlayerSnapshot>("player_set_scrobble", { on }),
  sleepAfterTrack: () => invoke<PlayerSnapshot>("player_sleep_after_track"),
  sleepIn: (inMs: number) => invoke<PlayerSnapshot>("player_sleep_in", { ms: ms(inMs) }),
  cancelSleep: () => invoke<PlayerSnapshot>("player_cancel_sleep"),
  restart: () => invoke<PlayerSnapshot>("player_restart"),
  poll: () => invoke<Poll>("engine_poll"),
};

/**
 * Poll `fn` about once per display frame (16 ms), never overlapping: the next request goes
 * out only after the last one answered, so a slow moment can't pile requests up. Faster
 * than the views' redraws, so every frame has fresh data and nothing steps.
 */
function poller(fn: () => Promise<void>, ms = 16) {
  let on = true;
  let t: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    if (!on) return;
    if (typeof document === "undefined" || !document.hidden) await fn().catch(() => {});
    if (on) t = setTimeout(() => void tick(), ms);
  };
  void tick();
  return () => {
    on = false;
    if (t) clearTimeout(t);
  };
}

let bandData: number[] = [];
let bandTimer: (() => void) | null = null;
// The calibrated dBFS analyzer feed is only fetched while an analyzer is on screen.
let specData: number[] = [];
let specTimer: (() => void) | null = null;
let specUsers = 0;
/** Analyzer frames received so far (lets scrolling views stay time-correct). */
let specSeq = 0;

// ── Meter feed (loudness, peaks, stereo, 3-band waveform columns) ──────────────────────
/** Waveform column history: [min, max, low, mid, high] × COL_CAP, as a ring. */
export const COL_FIELDS = 5;
const COL_CAP = 4096;
const meterState = {
  frame: null as MeterFrame | null,
  cols: new Float32Array(COL_FIELDS * COL_CAP),
  /** Total columns ever received (ring head = colCount % COL_CAP). */
  colCount: 0,
  lastSeq: 0,
};
let meterTimer: (() => void) | null = null;
let meterUsers = 0;
/** Columns per second the engine sends (each is 10 ms of output). */
const COLS_PER_S = 100;
let meterFilledTo = 0;
function pushCol(v: ArrayLike<number> | null, i = 0) {
  const at = (meterState.colCount % COL_CAP) * COL_FIELDS;
  for (let k = 0; k < COL_FIELDS; k++) meterState.cols[at + k] = v ? v[i * COL_FIELDS + k] : 0;
  meterState.colCount++;
}

/** Native bit-perfect playback (local files) — symphonia → cpal in Rust. */
export const nativeEngine = {
  pause: () => invoke("engine_pause"),
  resume: () => invoke("engine_resume"),
  seek: (secs: number) => invoke("engine_seek", { secs }),
  setEq: (enabled: boolean, preamp: number, gains: number[]) =>
    invoke("engine_set_eq", { enabled, preamp, gains }),
  /** Switch the active EQ mode (graphic = free 10-band; parametric = Pro N-band). */
  setEqMode: (mode: EqMode) => invoke("engine_set_eq_mode", { mode }),
  /** Push the parametric EQ configuration to the engine. */
  setParamEq: (enabled: boolean, preamp: number, bands: ParamBand[]) =>
    invoke("engine_set_param_eq", { enabled, preamp, bands }),
  /**
   * Compute the parametric EQ frequency-response curve for the on-screen preview.
   * Returns dB values over a log-spaced grid (20 Hz–20 kHz), computed from the SAME
   * biquad coefficients the audio path uses — so the curve can't drift from the sound.
   */
  eqCurve: (bands: ParamBand[], preamp: number) =>
    invoke<number[]>("engine_eq_curve", { bands, preamp }),
  /** Parse an AutoEQ ParametricEQ.txt text. Throws on parse failure. */
  parseAutoEq: (text: string) => invoke<AutoEqResult>("engine_parse_autoeq", { text }),
  /** Read + parse an AutoEQ ParametricEQ.txt file at an absolute path. Throws on I/O or parse failure. */
  importAutoEqFile: (path: string) => invoke<AutoEqResult>("engine_import_autoeq_file", { path }),
  setVolume: (vol: number) => invoke("engine_set_volume", { vol }),
  // ReplayGain (off by default): pass the chosen gain in dB, or null/0 to disable.
  // Any non-zero value takes playback off the bit-perfect path (honestly reflected in the seal).
  setReplayGain: (gainDb: number | null) => invoke("engine_set_replaygain", { gainDb }),
  setNowPlaying: (np: NowPlaying) => invoke("engine_set_now_playing", { np }),
  nowPlaying: () => invoke<NowPlaying>("engine_now_playing"),
  listDevices: () => invoke<string[]>("engine_list_devices"),
  setDevice: (name: string | null) => invoke("engine_set_device", { name }),
  stop: () => invoke("engine_stop"),
  status: () => invoke<EngineStatus | null>("engine_status"),
  /**
   * Derive the bit-perfect seal in Rust (`eko_core::signal_path::derive`). The GUI does
   * NOT derive the seal itself — see `useSignalPath`.
   */
  signalPath: (input: SealInput) => invoke<SignalPathReport>("signal_path", { input }),
  /**
   * Decide a track's ReplayGain in Rust: the peak-limited dB for the engine and the
   * dead-banded dB for the seal. The frontend computes neither — the ±0.01 dB dead-band
   * is the boundary that settles whether EKO claims bit-perfect.
   */
  replaygain: (tags: ReplayGainTags, mode: RgMode) =>
    invoke<ReplayGainDecision>("signal_replaygain", { tags, mode }),
  /** Latest meter frame and the waveform column ring (see `useMeterFeed`). */
  meters: () => meterState,
  /** Reference-counted: poll `engine_meters` while at least one meter view is visible. */
  useMeterFeed: () => {
    if (meterUsers++ === 0) {
      meterTimer = poller(async () => {
        const f = await invoke<MeterFrame>("engine_meters", { since: meterState.lastSeq });
        // A new engine session restarts its numbering.
        if (f.seq < meterState.lastSeq) meterState.lastSeq = 0;
        const n = Math.floor(f.columns.length / COL_FIELDS);
        for (let i = 0; i < n; i++) pushCol(f.columns, i);
        // Columns are owed by the clock: when the engine sends none (paused, stopped,
        // between songs), fill the gap with silence straight away, so the scrolling views
        // never stall — they just go quiet, like a hardware meter.
        const now = performance.now();
        if (n > 0 || !meterFilledTo) meterFilledTo = now;
        else if (now - meterFilledTo > 60) {
          const due = Math.floor(((now - meterFilledTo) * COLS_PER_S) / 1000);
          for (let i = 0; i < Math.min(due, 400); i++) pushCol(null);
          meterFilledTo += (due * 1000) / COLS_PER_S;
        }
        meterState.lastSeq = f.seq;
        meterState.frame = f;
      });
    }
    return () => {
      if (--meterUsers === 0 && meterTimer) {
        meterTimer();
        meterTimer = null;
        meterState.frame = null;
      }
    };
  },
  setAdvancedEq: (params: PeqParams) => invoke("engine_set_advanced_eq", { params }),
  /** Latest analyzer frame: dBFS per log band (20 Hz–20 kHz), empty with no session. */
  getSpectrum: () => specData,
  getSpectrumSeq: () => specSeq,
  /** Reference-counted: start polling the analyzer feed while at least one view shows it. */
  useSpectrumFeed: () => {
    if (specUsers++ === 0) {
      specTimer = poller(async () => {
        specData = await invoke<number[]>("engine_spectrum");
        specSeq++;
      });
    }
    return () => {
      if (--specUsers === 0 && specTimer) {
        specTimer();
        specTimer = null;
        specData = [];
      }
    };
  },
  // Live spectrum bands (0..1) computed in Rust; polled while native playback is active.
  getBands: () => bandData,
  startBands: () => {
    if (bandTimer) return;
    bandTimer = poller(async () => {
      bandData = await invoke<number[]>("engine_bands");
    });
  },
  stopBands: () => {
    if (bandTimer) {
      bandTimer();
      bandTimer = null;
    }
    bandData = [];
  },
};
