import { invoke } from "@tauri-apps/api/core";

/** A display's visualizer mode (see `viz_mirror` in viz.rs). */
export type DisplayMode = "off" | "full" | "background";
export interface VizMonitor {
  index: number;
  name: string;
  width: number;
  height: number;
  mirrored: boolean;
  mode: DisplayMode;
}

/** Set one display's mode, keeping the others as they are. */
export function setDisplayMode(mons: VizMonitor[], index: number, mode: DisplayMode) {
  const monitors = mons
    .map((m) => ({ index: m.index, mode: m.index === index ? mode : m.mode }))
    .filter((m) => m.mode !== "off");
  return invoke("viz_mirror", { monitors }).catch(() => {});
}
