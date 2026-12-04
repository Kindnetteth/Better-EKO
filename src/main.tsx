import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { MiniWindow } from "./player/MiniWindow";
import { VizWindow } from "./player/visualizer/VizWindow";
import { VjBoard } from "./player/visualizer/VjBoard";
import { startVjSync } from "./player/visualizer/vj";
import { installRoundRectPolyfill } from "./lib/roundRectPolyfill";
import { isMac } from "./lib/platform";
import { syncSettingsAcrossWindows } from "./store/useSettingsStore";
// Populate the theme + component-variant registries before first render (variants are the Pro
// themes' rendering plumbing; the user-facing customization picker is tracked separately — issue #1).
import "./skin/registerThemes";
import "./skin/registerVariants";

// Must run before any canvas draws (Spectrum/Meter) so older macOS WebKit (< 13.3) doesn't
// throw on the missing CanvasRenderingContext2D.roundRect.
installRoundRectPolyfill();

// Platform hook for CSS (Windows gets its own title-bar spacing, scrollbars, …).
document.documentElement.dataset.platform = isMac ? "mac" : "win";

// No browser right-click menu ("Reload", "Inspect"…) anywhere in the app: EKO's own menus
// open on their own elements, and text fields keep the native one for copy / paste.
document.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement | null;
  const editable =
    !!t &&
    (t.isContentEditable ||
      t.tagName === "TEXTAREA" ||
      (t.tagName === "INPUT" &&
        !["button", "checkbox", "radio", "range", "submit"].includes(
          (t as HTMLInputElement).type,
        )));
  if (!editable) e.preventDefault();
});

syncSettingsAcrossWindows();

const label = getCurrentWindow().label;
const isMini = label === "mini";
// The VJ board's live values: the main window holds them and maps MIDI (see vj.ts).
if (label === "main") startVjSync();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isMini ? (
      <MiniWindow />
    ) : label.startsWith("visualizer") ? (
      <VizWindow />
    ) : label === "vj" ? (
      <VjBoard />
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
