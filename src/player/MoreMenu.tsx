import { useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { shortcut } from "../lib/platform";
import { usePlayerStore } from "../store/usePlayerStore";

/**
 * Windows / Linux: the commands macOS keeps in its menu bar (File, Controls ▸ Sleep Timer,
 * Visualizer, Window, About) in one "⋯" menu in the title bar, the way modern Windows apps
 * do it. Each item fires the same `menu-action` the native macOS menu sends, so both
 * platforms run exactly the same handlers.
 */
const ITEMS: ([string, string, string?] | "sep" | ["label", string])[] = [
  ["file:open", "Open files…", shortcut("O")],
  ["file:add-folder", "Add folder to library…", shortcut("Shift+O")],
  ["file:import", "Import playlists…"],
  "sep",
  ["visualizer:on", "Visualizer", "V"],
  ["window:mini", "Mini player"],
  "sep",
  ["label", "Sleep timer"],
  ["sleep:15", "15 minutes"],
  ["sleep:30", "30 minutes"],
  ["sleep:45", "45 minutes"],
  ["sleep:60", "1 hour"],
  ["sleep:eot", "End of this song"],
  ["sleep:off", "Off"],
  "sep",
  ["settings:open", "Settings…", shortcut(",")],
  ["settings:about", "About EKO"],
];

export function MoreMenu() {
  const [open, setOpen] = useState(false);
  const sleeping = usePlayerStore((s) => s.sleepTimer != null);
  const run = (id: string) => {
    setOpen(false);
    void emit("menu-action", id);
  };
  return (
    <div className="more-menu">
      <div
        className="icon-btn"
        title="More"
        role="button"
        tabIndex={0}
        aria-label="More commands"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </div>
      {open && (
        <>
          <div className="backdrop" onClick={() => setOpen(false)} />
          <div className="menu more-menu__list" role="menu">
            {ITEMS.map((it, i) =>
              it === "sep" ? (
                <div key={i} className="more-menu__sep" />
              ) : it[0] === "label" ? (
                <div key={i} className="more-menu__label">
                  {it[1]}
                  {sleeping ? " · on" : ""}
                </div>
              ) : (
                <button key={it[0]} className="mi" role="menuitem" onClick={() => run(it[0])}>
                  <span>{it[1]}</span>
                  {it[2] && <kbd>{it[2]}</kbd>}
                </button>
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}
