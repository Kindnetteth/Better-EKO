import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { MiniWindow } from "./player/MiniWindow";
import { VizWindow } from "./player/visualizer/VizWindow";
import { installRoundRectPolyfill } from "./lib/roundRectPolyfill";
import { isMac } from "./lib/platform";
// Populate the theme + component-variant registries before first render (variants are the Pro
// themes' rendering plumbing; the user-facing customization picker is tracked separately — issue #1).
import "./skin/registerThemes";
import "./skin/registerVariants";

// Must run before any canvas draws (Spectrum/Meter) so older macOS WebKit (< 13.3) doesn't
// throw on the missing CanvasRenderingContext2D.roundRect.
installRoundRectPolyfill();

// Platform hook for CSS (Windows gets its own title-bar spacing, scrollbars, …).
document.documentElement.dataset.platform = isMac ? "mac" : "win";

const label = getCurrentWindow().label;
const isMini = label === "mini";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isMini ? <MiniWindow /> : label === "visualizer" ? <VizWindow /> : <App />}
  </React.StrictMode>,
);
