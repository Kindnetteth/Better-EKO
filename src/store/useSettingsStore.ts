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

interface Persisted {
  openBehavior: OpenBehavior;
  resumeSession: boolean;
  autoReconnect: boolean;
  recordHistory: boolean;
}

const KEY = "eko.settings.v1";

const DEFAULTS: Persisted = {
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
