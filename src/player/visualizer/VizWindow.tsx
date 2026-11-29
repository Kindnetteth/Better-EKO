import { MilkdropOverlay } from "./MilkdropOverlay";
import "../neu.css";
import "../eko.css";

/** The visualizer's own window (pop-out / background): just the visualizer, edge to edge. */
export function VizWindow() {
  return (
    <div className="app viz-window" data-theme="dark">
      <MilkdropOverlay standalone />
    </div>
  );
}
