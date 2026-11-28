import { useEffect } from "react";
import { COL_FIELDS, nativeEngine } from "../../audio/nativeEngine";
import { useSettingsStore } from "../../store/useSettingsStore";
import { BAND_RGB, useCanvasLoop } from "./canvas";

/**
 * Scrolling 3-band waveform. Each column is 10 ms of output (100 columns/s, from the
 * engine): the mid-signal min/max envelope, coloured by its low/mid/high balance (red /
 * green / blue, crossovers 250 Hz and 4 kHz, Linkwitz-Riley 24 dB/oct), with each band's
 * RMS level drawn as a line on a dBFS scale.
 */

const TOP_DB = 0;
const BOTTOM_DB = -60;
const DB_TICKS = [0, -12, -24, -36, -48];

export function BandWaveform() {
  useEffect(() => nativeEngine.useMeterFeed(), []);

  const ref = useCanvasLoop(({ ctx, w, h, ink, hint }) => {
    const { cols, colCount } = nativeEngine.meters();
    const cap = cols.length / COL_FIELDS;
    const showLines = useSettingsStore.getState().waveformLines;
    const padR = 30;
    const pw = Math.max(1, Math.floor(w - padR));
    const mid = h / 2;
    const half = h / 2 - 4;
    const yDb = (v: number) => {
      const db = v > 1e-6 ? 20 * Math.log10(v) : BOTTOM_DB;
      const t = (Math.min(TOP_DB, Math.max(BOTTOM_DB, db)) - BOTTOM_DB) / (TOP_DB - BOTTOM_DB);
      return 4 + (1 - t) * (h - 8);
    };

    ctx.clearRect(0, 0, w, h);
    // Centre line + dB ticks
    ctx.fillStyle = `rgba(${ink},0.08)`;
    ctx.fillRect(0, Math.round(mid), pw, 1);
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const d of DB_TICKS) {
      const y = yDb(10 ** (d / 20));
      ctx.fillStyle = `rgba(${ink},0.06)`;
      ctx.fillRect(0, Math.round(y), pw, 1);
      ctx.fillStyle = `rgba(${ink},0.4)`;
      ctx.fillText(`${d}`, pw + 6, y);
    }

    hint(
      0,
      0,
      pw,
      h,
      "3-band waveform, newest on the right (about 100 columns per second). Colour shows the balance: red = lows (below 250 Hz), green = mids, blue = highs (above 4 kHz). The lines are each band's RMS level on the dB scale at the right.",
    );
    const visible = Math.min(pw, colCount, cap);
    const lines: [number, number][][] = [[], [], []];
    for (let i = 0; i < visible; i++) {
      // Newest column at the right edge.
      const idx = ((colCount - 1 - i) % cap) * COL_FIELDS;
      const x = pw - 1 - i;
      const mn = cols[idx];
      const mx = cols[idx + 1];
      const lo = cols[idx + 2];
      const md = cols[idx + 3];
      const hi = cols[idx + 4];
      const peak = Math.max(lo, md, hi, 1e-9);
      // Balance → colour: pure red / green / blue weighted by each band's share, normalised so
      // the dominant band is at full intensity (no white mixed in, so colours stay saturated).
      const r = Math.round(255 * (lo / peak) ** 1.5);
      const g = Math.round(255 * (md / peak) ** 1.5);
      const b = Math.round(255 * (hi / peak) ** 1.5);
      ctx.fillStyle = `rgba(${r},${g},${b},0.8)`;
      const y0 = mid - Math.min(1, Math.max(-1, mx)) * half;
      const y1 = mid - Math.min(1, Math.max(-1, mn)) * half;
      ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      if (showLines) {
        lines[0].push([x, yDb(lo)]);
        lines[1].push([x, yDb(md)]);
        lines[2].push([x, yDb(hi)]);
      }
    }
    if (showLines) {
      // Light smoothing (±4 columns ≈ 40 ms) so the lines read as levels, not noise.
      ctx.lineWidth = 2.2;
      ctx.lineJoin = "round";
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = 3;
      lines.forEach((pts, k) => {
        if (pts.length < 2) return;
        const R = 4;
        ctx.strokeStyle = `rgb(${BAND_RGB[k]})`;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          let sum = 0;
          let n = 0;
          for (let j = Math.max(0, i - R); j <= Math.min(pts.length - 1, i + R); j++) {
            sum += pts[j][1];
            n++;
          }
          const y = sum / n;
          if (i === 0) ctx.moveTo(pts[i][0], y);
          else ctx.lineTo(pts[i][0], y);
        }
        ctx.stroke();
      });
      ctx.shadowBlur = 0;
    }
  });

  return <canvas ref={ref} role="img" aria-label="Three-band waveform" />;
}
