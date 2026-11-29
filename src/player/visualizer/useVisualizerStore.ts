/**
 * Visualizer overlay state — persisted to localStorage.
 *
 * open       : whether the full-window overlay is visible
 * presetId   : which VisualizerDef.id is active ("galaxy" by default)
 * openWith   : set preset + open in one call
 * close      : hide the overlay (renderer paused)
 * setPreset  : switch preset without changing open state
 * toggle     : toggle open/close with the current preset
 */

import { create } from "zustand";

const LS_KEY = "eko.viz.presetId";

function readPresetId(): string {
  try {
    return localStorage.getItem(LS_KEY) ?? "galaxy";
  } catch {
    return "galaxy";
  }
}

/** The visualizer's own window (see `viz.rs`). */
export type VizExternal = "popout" | "background" | "closed";

interface VisualizerState {
  open: boolean;
  /** Pop-out / background window state, kept in sync by `viz-window` events. */
  external: VizExternal;
  setExternal: (m: VizExternal) => void;
  /** V / the top-bar button: close whichever visualizer is showing, else open it. */
  toggleAny: () => void;
  presetId: string;
  openWith: (id: string) => void;
  close: () => void;
  setPreset: (id: string) => void;
  toggle: () => void;
}

export const useVisualizerStore = create<VisualizerState>((set, get) => ({
  open: false,
  external: "closed",
  setExternal: (external) => set({ external }),
  toggleAny: () => {
    if (get().external !== "closed") {
      void import("@tauri-apps/api/core").then(({ invoke }) =>
        invoke("viz_window", { mode: "close" }).catch(() => {}),
      );
      return;
    }
    set((s) => ({ open: !s.open }));
  },
  presetId: readPresetId(),

  openWith: (id: string) => {
    try {
      localStorage.setItem(LS_KEY, id);
    } catch {
      /* ignore */
    }
    set({ open: true, presetId: id });
  },

  close: () => set({ open: false }),

  setPreset: (id: string) => {
    try {
      localStorage.setItem(LS_KEY, id);
    } catch {
      /* ignore */
    }
    set({ presetId: id });
  },

  toggle: () => set((s) => ({ open: !s.open })),
}));
