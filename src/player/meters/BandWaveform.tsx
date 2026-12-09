import { useEffect, useRef } from "react";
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

/** Columns per second (10 ms each). */
const COLS_PER_S = 100;
/** How far the display trails the newest column, so it never runs dry between polls. */
const LAG = 8;

/** One column's colour (balance → hue, rekordbox-style; 25 % white keeps quiet bands visible). */
function colColour(lo: number, md: number, hi: number) {
  const peak = Math.max(lo, md, hi, 1e-9);
  const r = Math.round(64 + 191 * Math.sqrt(lo / peak));
  const g = Math.round(64 + 191 * Math.sqrt(md / peak));
  const b = Math.round(64 + 191 * Math.sqrt(hi / peak));
  return `rgba(${r},${g},${b},0.62)`;
}

export function BandWaveform() {
  useEffect(() => nativeEngine.useMeterFeed(), []);
  // Columns are painted once into a strip; each frame only slides it (sub-pixel, by time),
  // so the scroll is continuous at any refresh rate and cheap at full screen.
  const strip = useRef<{ c: HTMLCanvasElement; upTo: number; key: string } | null>(null);
  const head = useRef(-1);

  const ref = useCanvasLoop(({ ctx, w, h, dt, ink, hint }) => {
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

    // Display head: advances with time, gently pulled toward LAG columns behind the feed.
    let hd = head.current;
    const lag = colCount - hd;
    if (hd < 0 || lag > 60 || lag < 0) hd = Math.max(0, colCount - LAG);
    else {
      // Exactly 100 columns/s. The feed is clocked by the audio itself, so the lag stays
      // in band on its own; only if it drifts out (a stall, a hiccup) is it eased back.
      const ease = lag < 2 ? -0.1 : lag > 24 ? 0.1 : 0;
      hd += dt * COLS_PER_S * (1 + ease);
    }
    hd = Math.max(0, Math.min(colCount, hd));
    head.current = hd;
    const whole = Math.floor(hd);
    const oldest = Math.max(0, colCount - cap);

    const dpr = ctx.getTransform().a || 1;
    // Scroll in whole device pixels: a fractional offset re-blends every column across two
    // pixels differently each frame, which reads as a faint flicker in the fill.
    const frac = Math.round((hd - whole) * dpr) / dpr;
    const sw = pw + 2;
    const key = `${sw}x${Math.round(h)}@${dpr}`;
    let st = strip.current;
    if (!st || st.key !== key) {
      const c = document.createElement("canvas");
      c.width = Math.round(sw * dpr);
      c.height = Math.round(h * dpr);
      st = { c, upTo: whole - sw, key };
      strip.current = st;
    }
    const sx = st.c.getContext("2d")!;
    let k = whole - st.upTo;
    if (k < 0 || k >= sw) {
      sx.clearRect(0, 0, st.c.width, st.c.height);
      st.upTo = whole - sw;
      k = sw;
    } else if (k > 0) {
      sx.globalCompositeOperation = "copy";
      sx.drawImage(st.c, -k * dpr, 0);
      sx.globalCompositeOperation = "source-over";
      sx.clearRect((sw - k) * dpr, 0, k * dpr, st.c.height);
    }
    for (let j = st.upTo; j < whole; j++) {
      if (j < oldest) continue;
      const idx = (j % cap) * COL_FIELDS;
      const y0 = mid - Math.min(1, Math.max(-1, cols[idx + 1])) * half;
      const y1 = mid - Math.min(1, Math.max(-1, cols[idx])) * half;
      // Colour from this column and the 3 before it: the balance changes far faster than
      // the eye follows, and column-to-column hue jumps shimmer as they scroll.
      let lo = 0;
      let md = 0;
      let hi = 0;
      for (let q = j; q >= Math.max(oldest, j - 3); q--) {
        const qi = (q % cap) * COL_FIELDS;
        lo += cols[qi + 2];
        md += cols[qi + 3];
        hi += cols[qi + 4];
      }
      sx.fillStyle = colColour(lo, md, hi);
      sx.fillRect((sw - (whole - j)) * dpr, y0 * dpr, dpr, Math.max(1, y1 - y0) * dpr);
    }
    st.upTo = whole;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, pw, h);
    ctx.clip();
    ctx.drawImage(st.c, pw - sw - frac, 0, sw, h);
    ctx.restore();

    const visible = Math.min(pw, whole - oldest);
    if (showLines) {
      // Each point averages its own column with the 8 before it (≈80 ms, all already on
      // screen), so a point is fixed the moment it appears and never reshapes afterwards.
      const R = 8;
      ctx.lineJoin = "round";
      for (let k = 0; k < 3; k++) {
        if (visible < 2) break;
        ctx.beginPath();
        for (let i = 0; i < visible; i++) {
          let sum = 0;
          let n = 0;
          for (let j = whole - 1 - i; j >= Math.max(oldest, whole - 1 - i - R); j--) {
            sum += cols[(j % cap) * COL_FIELDS + 2 + k];
            n++;
          }
          const x = pw - 1 - i - frac + 0.5;
          const y = yDb(sum / n);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        // Vivid, fully saturated lines with a thin dark edge so they stay crisp over the fill.
        ctx.strokeStyle = "rgba(0,0,0,0.55)";
        ctx.lineWidth = 4.2;
        ctx.stroke();
        ctx.strokeStyle = LINE_RGB[k];
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }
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
