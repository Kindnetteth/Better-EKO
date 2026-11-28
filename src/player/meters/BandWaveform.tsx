import { useEffect } from "react";
import { COL_FIELDS, nativeEngine } from "../../audio/nativeEngine";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useCanvasLoop } from "./canvas";

/**
 * Scrolling 3-band waveform. Each column is 10 ms of output (100 columns/s, from the
 * engine): the mid-signal min/max envelope, coloured by its low/mid/high balance (red /
 * green / blue, crossovers 250 Hz and 4 kHz, Linkwitz-Riley 24 dB/oct), with each band's
 * RMS level drawn as a line on a dBFS scale.
 */

/** Line colours: pure, saturated red / green / blue (lows / mids / highs). */
const LINE_RGB = ["rgb(255, 38, 38)", "rgb(40, 255, 70)", "rgb(30, 110, 255)"];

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
      // Pastel mix (25 % white) keeps quiet bands visible without muddying the hue.
      const r = Math.round(64 + 191 * Math.sqrt(lo / peak));
      const g = Math.round(64 + 191 * Math.sqrt(md / peak));
      const b = Math.round(64 + 191 * Math.sqrt(hi / peak));
      ctx.fillStyle = `rgba(${r},${g},${b},0.62)`;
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
      ctx.lineJoin = "round";
      lines.forEach((pts, k) => {
        if (pts.length < 2) return;
        const R = 4;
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
        // Vivid, fully saturated lines with a thin dark edge so they stay crisp over the fill.
        ctx.strokeStyle = "rgba(0,0,0,0.55)";
        ctx.lineWidth = 4.2;
        ctx.stroke();
        ctx.strokeStyle = LINE_RGB[k];
        ctx.lineWidth = 2.6;
        ctx.stroke();
        // Legend (with the explanation on hover).
        ctx.font = "700 9px ui-monospace, SF Mono, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        const legend: [string, string][] = [
          ["LOW", LINE_RGB[0]],
          ["MID", LINE_RGB[1]],
          ["HIGH", LINE_RGB[2]],
        ];
        let lx = 8;
        for (const [lab, col] of legend) {
          ctx.fillStyle = col;
          ctx.fillText(lab, lx, 6);
          lx += ctx.measureText(lab).width + 10;
        }
        hint(
          4,
          2,
          lx,
          16,
          "3-band waveform, newest on the right (~100 columns/s). Lines: RMS level of lows (below 250 Hz), mids and highs (above 4 kHz) on the dB scale at the right. The fill's colour shows the balance.",
        );
      });
    }
    // Legend (with the explanation on hover).
    ctx.font = "700 9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const legend: [string, string][] = [
      ["LOW", LINE_RGB[0]],
      ["MID", LINE_RGB[1]],
      ["HIGH", LINE_RGB[2]],
    ];
    let lx = 8;
    for (const [lab, col] of legend) {
      ctx.fillStyle = col;
      ctx.fillText(lab, lx, 6);
      lx += ctx.measureText(lab).width + 10;
    }
    hint(
      4,
      2,
      lx,
      16,
      "3-band waveform, newest on the right (~100 columns/s). Lines: RMS level of lows (below 250 Hz), mids and highs (above 4 kHz) on the dB scale at the right. The fill's colour shows the balance.",
    );
  });

  return <canvas ref={ref} role="img" aria-label="Three-band waveform" />;
}
