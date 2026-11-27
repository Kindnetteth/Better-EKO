import { create } from "zustand";

/**
 * App preferences that are not already owned by the player / UI stores, plus the open
 * state of the Settings panel. Persisted to localStorage under one key; every field has a
 * safe default so a missing or malformed blob just falls back.
 *
 * Settings that already had a home (volume, output device, ReplayGain, theme, accent,
 * scrobbling, music source) stay in their stores and are only *edited* from the panel.
 */
export type SettingsTab = "general" | "audio" | "library" | "playback" | "server" | "about";

/** What opening files from Finder ("Open With", double-click) does. */
export type OpenBehavior = "play" | "queue";

/** Analyzer colouring: one neutral colour, or lows/mids/highs split red/green/blue. */
export type SpectrumColors = "mono" | "split";
/** Display tilt in dB/octave around 1 kHz (0 = flat/raw, 3 = pink-flat, 4.5 = pro default). */
export type SpectrumSlope = 0 | 3 | 4.5;
export type VisualizerMode = "spectrum" | "spectrogram" | "waveform" | "loudness" | "stereo";
export type SpectrumStyle = "bars" | "line";
/** Common delivery targets, LUFS integrated. */
export type LoudnessTarget = -9 | -14 | -16 | -23;

interface Persisted {
  visualizer: VisualizerMode;
  spectrumStyle: SpectrumStyle;
  waveformLines: boolean;
  loudnessTarget: LoudnessTarget;
  spectrumColors: SpectrumColors;
  spectrumSlope: SpectrumSlope;
  spectrumPeaks: boolean;
  openBehavior: OpenBehavior;
  resumeSession: boolean;
  autoReconnect: boolean;
  recordHistory: boolean;
}

const KEY = "eko.settings.v1";

const VIS: VisualizerMode[] = ["spectrum", "spectrogram", "waveform", "loudness", "stereo"];

const DEFAULTS: Persisted = {
  visualizer: "spectrum",
  spectrumStyle: "bars",
  waveformLines: true,
  loudnessTarget: -14,
  spectrumColors: "mono",
  spectrumSlope: 3,
  spectrumPeaks: true,
  openBehavior: "play",
  resumeSession: true,
  autoReconnect: true,
  recordHistory: true,
};

function load(): Persisted {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Persisted> | null;
    if (!raw || typeof raw !== "object") return { ...DEFAULTS };
    return {
      visualizer: VIS.includes(raw.visualizer as VisualizerMode)
        ? (raw.visualizer as VisualizerMode)
        : "spectrum",
      spectrumStyle: raw.spectrumStyle === "line" ? "line" : "bars",
      waveformLines: raw.waveformLines !== false,
      loudnessTarget: [-9, -14, -16, -23].includes(raw.loudnessTarget as number)
        ? (raw.loudnessTarget as LoudnessTarget)
        : -14,
      spectrumColors: raw.spectrumColors === "split" ? "split" : "mono",
      spectrumSlope: raw.spectrumSlope === 0 || raw.spectrumSlope === 4.5 ? raw.spectrumSlope : 3,
      spectrumPeaks: raw.spectrumPeaks !== false,
      openBehavior: raw.openBehavior === "queue" ? "queue" : "play",
      resumeSession: raw.resumeSession !== false,
      autoReconnect: raw.autoReconnect !== false,
      recordHistory: raw.recordHistory !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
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
    const data: Persisted = {
      visualizer: s.visualizer,
      spectrumStyle: s.spectrumStyle,
      waveformLines: s.waveformLines,
      loudnessTarget: s.loudnessTarget,
      spectrumColors: s.spectrumColors,
      spectrumSlope: s.spectrumSlope,
      spectrumPeaks: s.spectrumPeaks,
      openBehavior: s.openBehavior,
      resumeSession: s.resumeSession,
      autoReconnect: s.autoReconnect,
      recordHistory: s.recordHistory,
    };
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      /* ignore quota errors */
    }
  },
}));
