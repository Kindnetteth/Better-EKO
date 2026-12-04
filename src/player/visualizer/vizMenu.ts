import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import type { MenuItem } from "../ContextMenu";
import { useSettingsStore, type VizCycle, type VizQuality } from "../../store/useSettingsStore";
import { useVisualizerStore } from "./useVisualizerStore";
import { setDisplayMode, type DisplayMode, type VizMonitor } from "./displays";

/**
 * The visualizer's tools as a menu (right-click the top bar's visualizer button), so they
 * don't need the visualizer opened in the player first. Preset commands go to whichever
 * visualizer window is leading (see `viz-command` in MilkdropOverlay).
 */
export async function vizMenu(): Promise<MenuItem[]> {
  const mons = await invoke<VizMonitor[]>("viz_monitors").catch(() => [] as VizMonitor[]);
  const v = useVisualizerStore.getState();
  const s = useSettingsStore.getState();
  const running = v.open || v.external !== "closed" || mons.some((m) => m.mode !== "off");
  const cmd = (key: string) => () => void emit("viz-command", key).catch(() => {});
  const tick = (on: boolean, label: string) => (on ? `✓ ${label}` : label);
  const pick = <T>(cur: T, opts: [T, string][], set: (v: T) => void): MenuItem[] =>
    opts.map(([val, label]) => ({ label: tick(cur === val, label), onSelect: () => set(val) }));
  const MODES: [DisplayMode, string][] = [
    ["off", "Off"],
    ["full", "Full Screen"],
    ["background", "Background"],
  ];
  return [
    {
      label: running ? "Close Visualizer Everywhere" : "Open Visualizer",
      onSelect: () => {
        if (!running) return v.toggleAny();
        // Every visualizer: the player's, the pop-out and every display.
        v.close();
        void invoke("viz_window", { mode: "close" }).catch(() => {});
        void invoke("viz_mirror", { monitors: [] }).catch(() => {});
      },
    },
    {
      label: "VJ Board…",
      onSelect: () => void invoke("vj_window").catch(() => {}),
    },
    {
      label: v.external === "popout" ? "Pop Back In" : "Pop Out",
      onSelect: () => {
        if (v.external === "popout") return void emit("viz-popin").catch(() => {});
        useVisualizerStore.getState().close();
        void invoke("viz_window", { mode: "popout" }).catch(() => {});
      },
    },
    {
      label: "Displays",
      disabled: mons.length === 0,
      submenu: mons.map((m) => ({
        label: `${m.name} — ${MODES.find(([k]) => k === m.mode)?.[1] ?? "Off"}`,
        submenu: MODES.map(([mode, label]) => ({
          label: tick(m.mode === mode, label),
          onSelect: () => void setDisplayMode(mons, m.index, mode),
        })),
      })),
    },
    { separator: true },
    { label: "Next Preset", disabled: !running, onSelect: cmd("ArrowRight") },
    { label: "Previous Preset", disabled: !running, onSelect: cmd("ArrowLeft") },
    { label: "Random Preset", disabled: !running, onSelect: cmd("r") },
    { label: "Favourite This Preset", disabled: !running, onSelect: cmd("s") },
    { label: "Hide This Preset", disabled: !running, onSelect: cmd("x") },
    { separator: true },
    {
      label: "Change Preset",
      submenu: pick<VizCycle>(
        s.vizCycle,
        [
          [15, "Every 15 Seconds"],
          [30, "Every 30 Seconds"],
          [60, "Every Minute"],
          [120, "Every 2 Minutes"],
          [0, "Never"],
        ],
        (x) => s.set("vizCycle", x),
      ),
    },
    {
      label: "Crossfade",
      submenu: pick<number>(
        s.vizBlend,
        [
          [0, "Cut"],
          [1.5, "Short"],
          [2.7, "Normal"],
          [5, "Long"],
        ],
        (x) => s.set("vizBlend", x),
      ),
    },
    {
      label: "Quality",
      submenu: pick<VizQuality>(
        s.vizQuality,
        [
          [0.5, "Low"],
          [0.75, "Medium"],
          [1, "High"],
        ],
        (x) => s.set("vizQuality", x),
      ),
    },
    {
      label: tick(s.vizHighlights, "Highlights Only"),
      onSelect: () => s.set("vizHighlights", !s.vizHighlights),
    },
    {
      label: tick(s.vizFavoritesOnly, "Favourites Only"),
      onSelect: () => s.set("vizFavoritesOnly", !s.vizFavoritesOnly),
    },
    {
      label: tick(s.vizShowName, "Show Preset Names"),
      onSelect: () => s.set("vizShowName", !s.vizShowName),
    },
    { separator: true },
    { label: "Visualizer Settings…", onSelect: () => s.openSettings("visualizer") },
  ];
}
