import { useEffect, useRef } from "react";
import { nativeEngine } from "../../audio/nativeEngine";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { hzLabel, useCanvasLoop } from "./canvas";

/**
 * Scrolling spectrogram ("heat" view): time runs right→left, log frequency bottom→top,
 * colour = dBFS (with the analyzer slope applied) on a perceptual dark→hot map. Built from
 * the same calibrated 96-band feed as the analyzer.
 */

const LO = 20;
const HI = 20000;
const RANGE_TOP = 0;
const RANGE_BOTTOM = -96;
/** Scroll speed (px/s): steady, by time, whether or not new analysis has arrived. */
const PX_PER_S = 60;
const GRID_HZ = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

/** 256-entry map: black → purple → magenta → orange → yellow-white (inferno-like). */
const LUT: Uint8ClampedArray = (() => {
  const stops: [number, number, number, number][] = [
    [0, 0, 0, 4],
    [0.25, 66, 10, 104],
    [0.5, 147, 38, 103],
    [0.75, 237, 105, 37],
    [1, 252, 255, 164],
  ];
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, r0, g0, b0] = stops[k];
    const [t1, r1, g1, b1] = stops[k + 1];
    const u = (t - t0) / (t1 - t0);
    out[i * 3] = r0 + (r1 - r0) * u;
    out[i * 3 + 1] = g0 + (g1 - g0) * u;
    out[i * 3 + 2] = b0 + (b1 - b0) * u;
  }
  return out;
})();

const SILENT = new Array<number>(96).fill(-200);

export function Spectrogram() {
  const buf = useRef<HTMLCanvasElement | null>(null);
  const acc = useRef(0);
  useEffect(() => nativeEngine.useSpectrumFeed(), []);

  const ref = useCanvasLoop(({ ctx, w, h, dt, ink, hint }) => {
    const padL = 30;
    const padB = 16;
    const pw = Math.max(1, Math.floor(w - padL - 6));
    const ph = Math.max(1, Math.floor(h - padB - 6));
    let off = buf.current;
    if (!off || off.width !== pw || off.height !== ph) {
      off = document.createElement("canvas");
      off.width = pw;
      off.height = ph;
      const o = off.getContext("2d")!;
      o.fillStyle = "rgb(0,0,4)";
      o.fillRect(0, 0, pw, ph);
      buf.current = off;
    }
    const octx = off.getContext("2d")!;
    const ps = usePlayerStore.getState();
    // Paused or stopped: keep scrolling, with silence (like a hardware analyser).
    const live = ps.engineActive && ps.isPlaying ? nativeEngine.getSpectrum() : [];
    acc.current += dt * PX_PER_S;
    const step = Math.min(pw, Math.floor(acc.current));
    acc.current -= step;
    if (step > 0) {
      const frame = live.length ? live : SILENT;
      const slope = useSettingsStore.getState().spectrumSlope;
      const hi = Math.min(HI, (ps.engineInfo?.rate ?? 44100) / 2);
      const span = Math.log(hi / LO);
      octx.drawImage(off, -step, 0);
      const col = octx.createImageData(step, ph);
      const n = frame.length;
      for (let y = 0; y < ph; y++) {
        const f = LO * Math.exp(((ph - 1 - y) / (ph - 1)) * span);
        const b = Math.min(n - 1, Math.floor((Math.log(f / LO) / span) * n));
        const db = frame[b] + slope * Math.log2(f / 1000);
        const t = (db - RANGE_BOTTOM) / (RANGE_TOP - RANGE_BOTTOM);
        const li = Math.round(Math.min(1, Math.max(0, t)) * 255) * 3;
        for (let x = 0; x < step; x++) {
          const p = (y * step + x) * 4;
          col.data[p] = LUT[li];
          col.data[p + 1] = LUT[li + 1];
          col.data[p + 2] = LUT[li + 2];
          col.data[p + 3] = 255;
        }
      }
      octx.putImageData(col, pw - step, 0);
    }

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, 6, pw, ph);
    ctx.clip();
    ctx.drawImage(off, padL - acc.current, 6);
    ctx.restore();
    // Frequency axis
    const hi = Math.min(HI, (ps.engineInfo?.rate ?? 44100) / 2);
    const span = Math.log(hi / LO);
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.fillStyle = `rgba(${ink},0.45)`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const f of GRID_HZ) {
      if (f >= hi) continue;
      const y = 6 + ph - 1 - (Math.log(f / LO) / span) * (ph - 1);
      ctx.fillText(hzLabel(f), padL - 6, y);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(padL, Math.round(y), pw, 1);
      ctx.fillStyle = `rgba(${ink},0.45)`;
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(`${RANGE_BOTTOM} … ${RANGE_TOP} dBFS`, padL, 6 + ph + 4);
    hint(
      padL,
      6 + ph + 2,
      110,
      14,
      "Spectrogram: time runs right to left, frequency bottom to top, brightness = level (−96…0 dBFS, with the analyzer slope).",
    );
  });

  return <canvas ref={ref} role="img" aria-label="Spectrogram" />;
}
