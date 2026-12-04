import { create } from "zustand";

/**
 * App preferences that are not already owned by the player / UI stores, plus the open
 * state of the Settings panel. Persisted to localStorage under one key. Each setting is
 * declared once in `SCHEMA` with its default and the values it may take, so a missing or
 * malformed blob simply falls back.
 *
 * Settings that already had a home (volume, output device, normalization mode, theme,
 * accent, scrobbling, music source) stay in their stores and are only *edited* from the panel.
 */
export type SettingsTab =
  | "general"
  | "audio"
  | "meters"
  | "visualizer"
  | "library"
  | "playback"
  | "server"
  | "about";

/** What opening files from Finder ("Open With", double-click) does. */
export type OpenBehavior = "play" | "queue";
/** Analyzer colouring: one neutral colour, lows/mids/highs split, or by frequency. */
export type SpectrumColors = "mono" | "split" | "gradient";
/** Display tilt in dB/octave around 1 kHz (0 = flat/raw, 3 = pink-flat, 4.5 = pro default). */
export type SpectrumSlope = 0 | 3 | 4.5;
export type VisualizerMode = "spectrum" | "spectrogram" | "waveform" | "loudness" | "stereo";
export type SpectrumStyle = "bars" | "line";
/** Common delivery targets, LUFS integrated. */
export type LoudnessTarget = -9 | -14 | -16 | -23;
/** Advanced EQ graph range (± dB). */
export type EqRange = 6 | 12 | 18 | 30;
export type StereoStyle = "polar" | "lissajous";
/** Volume-normalization target (integrated LUFS). */
export type NormalizeTarget = -14 | -16 | -18;
/** Visualizer auto-advance (seconds; 0 = manual only). */
export type VizCycle = 0 | 15 | 30 | 60 | 120;
/** Visualizer render scale (fraction of the window's pixels). */
export type VizQuality = 0.5 | 0.75 | 1;

type Spec<T> = { def: T; ok: (v: unknown) => boolean };
const oneOf =
  <T>(...vals: T[]) =>
  (v: unknown) =>
    vals.includes(v as T);
const isBool = (v: unknown) => typeof v === "boolean";
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isStrings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string");
const isStringMap = (v: unknown) =>
  !!v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.values(v as object).every((s) => typeof s === "string");

const SCHEMA = {
  npSimple: { def: false, ok: isBool } as Spec<boolean>,
  eqRange: { def: 18, ok: oneOf(6, 12, 18, 30) } as Spec<EqRange>,
  stereoStyle: { def: "polar", ok: oneOf("polar", "lissajous") } as Spec<StereoStyle>,
  visualizer: {
    def: "spectrum",
    ok: oneOf("spectrum", "spectrogram", "waveform", "loudness", "stereo"),
  } as Spec<VisualizerMode>,
  spectrumStyle: { def: "line", ok: oneOf("bars", "line") } as Spec<SpectrumStyle>,
  waveformLines: { def: true, ok: isBool } as Spec<boolean>,
  loudnessTarget: { def: -14, ok: oneOf(-9, -14, -16, -23) } as Spec<LoudnessTarget>,
  spectrumColors: { def: "mono", ok: oneOf("mono", "split", "gradient") } as Spec<SpectrumColors>,
  spectrumSlope: { def: 3, ok: oneOf(0, 3, 4.5) } as Spec<SpectrumSlope>,
  spectrumPeaks: { def: true, ok: isBool } as Spec<boolean>,
  openBehavior: { def: "play", ok: oneOf("play", "queue") } as Spec<OpenBehavior>,
  resumeSession: { def: true, ok: isBool } as Spec<boolean>,
  autoReconnect: { def: true, ok: isBool } as Spec<boolean>,
  recordHistory: { def: true, ok: isBool } as Spec<boolean>,
  // Audio
  softClip: { def: true, ok: isBool } as Spec<boolean>,
  normalizeTarget: { def: -14, ok: oneOf(-14, -16, -18) } as Spec<NormalizeTarget>,
  /** Set once the −14 LUFS default has been applied over the old −16 default. */
  normDefault14: { def: false, ok: isBool } as Spec<boolean>,
  // Visualizer
  vizCycle: { def: 30, ok: oneOf(0, 15, 30, 60, 120) } as Spec<VizCycle>,
  vizBlend: { def: 2.7, ok: isNum } as Spec<number>,
  vizQuality: { def: 0.75, ok: oneOf(0.5, 0.75, 1) } as Spec<VizQuality>,
  vizFavoritesOnly: { def: false, ok: isBool } as Spec<boolean>,
  /** Rotate through the hand-picked standout presets (see highlights.ts) rather than all. */
  vizHighlights: { def: true, ok: isBool } as Spec<boolean>,
  vizFavorites: { def: [], ok: isStrings } as Spec<string[]>,
  vizHidden: { def: [], ok: isStrings } as Spec<string[]>,
  vizShowName: { def: true, ok: isBool } as Spec<boolean>,
  /** VJ board MIDI mappings: "cc:<ch>:<num>" | "note:<ch>:<num>" → control id (vj.ts). */
  vjMidi: { def: {}, ok: isStringMap } as Spec<Record<string, string>>,
};

type Persisted = { [K in keyof typeof SCHEMA]: (typeof SCHEMA)[K]["def"] };
const KEYS = Object.keys(SCHEMA) as (keyof Persisted)[];
const KEY = "eko.settings.v1";

function load(): Persisted {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (parsed && typeof parsed === "object") raw = parsed;
  } catch {
    /* malformed → defaults */
  }
  const out = {} as Record<string, unknown>;
  for (const k of KEYS) {
    const spec = SCHEMA[k] as Spec<unknown>;
    out[k] = spec.ok(raw[k]) ? raw[k] : spec.def;
  }
  // −14 LUFS (the streaming standard) replaced −16 as the default: move anyone still on
  // the old default over, once.
  if (!out.normDefault14) {
    if (out.normalizeTarget === -16) out.normalizeTarget = -14;
    out.normDefault14 = true;
  }
  return out as Persisted;
}

interface SettingsState extends Persisted {
  open: boolean;
  tab: SettingsTab;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setTab: (tab: SettingsTab) => void;
  set: <K extends keyof Persisted>(key: K, value: Persisted[K]) => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...load(),
  open: false,
  tab: "general",
  openSettings: (tab) => set({ open: true, ...(tab ? { tab } : {}) }),
  closeSettings: () => set({ open: false }),
  setTab: (tab) => set({ tab }),
  set: (key, value) => {
    set({ [key]: value } as Pick<Persisted, typeof key>);
    const s = get();
    const data = Object.fromEntries(KEYS.map((k) => [k, s[k]]));
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      /* ignore quota errors */
    }
    // Tell EKO's other windows (the visualizer windows run their own copy of this store).
    void import("@tauri-apps/api/event")
      .then(({ emit }) => emit("settings-sync", { key, value }))
      .catch(() => {});
  },
}));

/** Apply settings changed in EKO's other windows. Call once per window. */
export function syncSettingsAcrossWindows() {
  void import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<{ key: keyof Persisted; value: unknown }>("settings-sync", (e) => {
        const { key, value } = e.payload;
        if (!KEYS.includes(key)) return;
        const cur = useSettingsStore.getState()[key];
        if (JSON.stringify(cur) === JSON.stringify(value)) return;
        useSettingsStore.setState({ [key]: value } as Partial<Persisted>);
      }),
    )
    .catch(() => {});
}
