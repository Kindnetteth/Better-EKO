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

  const ref = useCanvasLoop(({ ctx, w, h, ink }) => {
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
      // Balance → colour (rekordbox-style), brightness from the loudest band.
      const r = Math.round(255 * Math.sqrt(lo / peak));
      const g = Math.round(255 * Math.sqrt(md / peak));
      const b = Math.round(255 * Math.sqrt(hi / peak));
      ctx.fillStyle = `rgba(${r},${g},${b},0.55)`;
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
      ctx.lineWidth = 1.6;
      lines.forEach((pts, k) => {
        if (pts.length < 2) return;
        ctx.strokeStyle = `rgb(${BAND_RGB[k]})`;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
      });
    }
  });

  return <canvas ref={ref} role="img" aria-label="Three-band waveform" />;
}
