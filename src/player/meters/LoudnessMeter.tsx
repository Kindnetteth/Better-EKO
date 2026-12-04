import { useEffect, useRef } from "react";
import { nativeEngine } from "../../audio/nativeEngine";
import { useSettingsStore } from "../../store/useSettingsStore";
import { fmtDb, useCanvasLoop } from "./canvas";

/**
 * Loudness per ITU-R BS.1770-4 / EBU R128, measured by the engine on what the output plays
 * (after EQ and ReplayGain, before the volume slider).
 *
 * Layout scales with the box: M / S / I bars on a LUFS scale (left), short-term + momentary
 * history over 60 s with the target line (middle), and the readout (right): integrated,
 * short-term, momentary, loudness range and max true peak. Everything is drawn inside the
 * canvas, so nothing can spill out of the panel.
 */

const TOP = 0;
const BOTTOM = -48;
const HISTORY_S = 60;

const TIPS: Record<string, string> = {
  M: "Momentary loudness (M): the last 400 ms, in LUFS. Reacts quickly — good for spotting loud moments.",
  S: "Short-term loudness (S): the last 3 seconds, in LUFS. Smoother; closest to how loud a passage feels.",
  I: "Integrated loudness (I): the whole track since it started, in LUFS (gated, per EBU R128). This is the number streaming services normalise to.",
  Integrated:
    "Integrated loudness: the whole track since it started, in LUFS (gated, per EBU R128). This is the number streaming services normalise to.",
  "Short-term": "Short-term loudness: the last 3 seconds, in LUFS.",
  Momentary: "Momentary loudness: the last 400 ms, in LUFS.",
  Range:
    "Loudness range (LRA): how much the loudness varies over the track, in LU. Low = consistent/compressed, high = dynamic.",
  "True peak":
    "True peak: the highest level reached, including peaks between samples (4× oversampled), in dBTP. Above −1 dBTP can distort after MP3/AAC encoding.",
  history: "Short-term loudness (accent) and momentary loudness (grey) over the last 60 seconds.",
};
const targetTip = (t: number) =>
  `Target ${t} LUFS. −14 is typical for Spotify/YouTube, −16 Apple Music and podcasts, −23 EBU broadcast. Bars turn red above it. Change it in Settings ▸ Audio.`;

let accentCache = { at: 0, v: "120,110,255" };
function accent(el: HTMLCanvasElement): string {
  const now = performance.now();
  if (now - accentCache.at > 1000) {
    accentCache = {
      at: now,
      v: getComputedStyle(el).getPropertyValue("--accent-rgb").trim() || accentCache.v,
    };
  }
  return accentCache.v;
}

export function LoudnessMeter() {
  useEffect(() => nativeEngine.useMeterFeed(), []);
  const hist = useRef<{ t: number; s: number | null; m: number | null }[]>([]);
  const lastSeq = useRef(-1);
  const shown = useRef({ at: 0, frame: nativeEngine.meters().frame });

  const bar = useRef<{ m: number; s: number }>({ m: BOTTOM, s: BOTTOM });

  const ref = useCanvasLoop(({ ctx, w, h, dt, ink, hint }) => {
    const fr = nativeEngine.meters().frame;
    // Bars glide (~40 ms) between meter frames instead of stepping.
    const glide = (cur: number, v: number | null | undefined) =>
      cur + ((v ?? BOTTOM) - cur) * (1 - Math.exp(-dt / 0.04));
    bar.current = {
      m: glide(bar.current.m, fr?.momentary),
      s: glide(bar.current.s, fr?.shortTerm),
    };
    const target = useSettingsStore.getState().loudnessTarget;
    const now = performance.now() / 1000;
    if (fr && fr.seq !== lastSeq.current) {
      lastSeq.current = fr.seq;
      hist.current.push({ t: now, s: fr.shortTerm, m: fr.momentary });
    } else if (now - (hist.current[hist.current.length - 1]?.t ?? 0) > 0.2) {
      // Paused or stopped: the graph keeps moving, with a gap.
      hist.current.push({ t: now, s: null, m: null });
    }
    while (hist.current.length && now - hist.current[0].t > HISTORY_S) hist.current.shift();
    // Numbers update ~8×/s so they stay readable; bars and graph run every frame.
    if (now - shown.current.at > 0.125) shown.current = { at: now, frame: fr };
    const num = shown.current.frame;
    const acc = accent(ctx.canvas);

    ctx.clearRect(0, 0, w, h);
    const s = Math.max(0.75, Math.min(1.4, h / 190)); // text scale
    const mono = (px: number, weight = 500) =>
      `${weight} ${Math.round(px * s)}px ui-monospace, SF Mono, Menlo, monospace`;
    const padT = 8;
    const padB = Math.round(16 * s);
    const plotH = Math.max(10, h - padT - padB);
    const yOf = (l: number) =>
      padT + ((TOP - Math.min(TOP, Math.max(BOTTOM, l))) / (TOP - BOTTOM)) * plotH;

    // ── Readout column width / bars column width ───────────────────────────
    const readW = Math.min(Math.max(150, w * 0.26), 260);
    const scaleW = Math.round(24 * s);
    const barW = Math.max(10, Math.min(22, w * 0.018));
    const barGap = Math.round(barW * 0.45);
    const barsX = scaleW + 4;
    const barsW = 3 * barW + 2 * barGap;
    const graphX = barsX + barsW + 14;
    const graphW = Math.max(20, w - readW - graphX - 14);

    // Scale + grid across bars and graph
    ctx.font = mono(9);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let d = TOP; d >= BOTTOM; d -= 6) {
      const y = Math.round(yOf(d)) + 0.5;
      ctx.fillStyle = `rgba(${ink},0.4)`;
      ctx.fillText(`${d}`, scaleW, y);
      ctx.fillStyle = `rgba(${ink},0.06)`;
      ctx.fillRect(graphX, y, graphW, 1);
    }

    // Bars: M, S, I
    const bars: [string, number | null | undefined][] = [
      ["M", fr?.momentary == null ? null : bar.current.m],
      ["S", fr?.shortTerm == null ? null : bar.current.s],
      ["I", fr?.integrated],
    ];
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    bars.forEach(([lab, v], i) => {
      const x = barsX + i * (barW + barGap);
      hint(x - 3, padT + plotH, barW + 6, 16, TIPS[lab]);
      ctx.fillStyle = `rgba(${ink},0.07)`;
      ctx.beginPath();
      ctx.roundRect(x, padT, barW, plotH, 3);
      ctx.fill();
      if (v != null && v > BOTTOM) {
        const y = yOf(v);
        const over = v > target + 1;
        const g = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        g.addColorStop(0, over ? "rgba(255,110,80,1)" : `rgba(${acc},1)`);
        g.addColorStop(1, over ? "rgba(255,110,80,0.5)" : `rgba(${acc},0.45)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, padT + plotH - y, 3);
        ctx.fill();
      }
      ctx.fillStyle = `rgba(${ink},0.5)`;
      ctx.font = mono(9, 700);
      ctx.fillText(lab, x + barW / 2, padT + plotH + 3);
    });

    // Target line across bars + graph
    const ty = Math.round(yOf(target)) + 0.5;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = `rgba(${ink},0.55)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(barsX - 2, ty);
    ctx.lineTo(graphX + graphW, ty);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = mono(9);
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = `rgba(${ink},0.55)`;
    ctx.fillText(`target ${target}`, graphX + graphW, ty - 2);
    hint(graphX + graphW - 70, ty - 14, 70, 18, targetTip(target));

    // History: momentary (faint) + short-term (accent, filled)
    const xAt = (t: number) => graphX + graphW - ((now - t) / HISTORY_S) * graphW;
    const series = (key: "s" | "m", stroke: string, fill: boolean) => {
      ctx.beginPath();
      let started = false;
      let firstX = 0;
      let lastX = 0;
      for (const p of hist.current) {
        const v = p[key];
        if (v == null || v < BOTTOM) continue;
        const x = xAt(p.t);
        const y = yOf(v);
        if (!started) {
          ctx.moveTo(x, y);
          firstX = x;
          started = true;
        } else ctx.lineTo(x, y);
        lastX = x;
      }
      if (!started) return;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = key === "s" ? 1.8 : 1;
      ctx.stroke();
      if (fill) {
        ctx.lineTo(lastX, padT + plotH);
        ctx.lineTo(firstX, padT + plotH);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        g.addColorStop(0, `rgba(${acc},0.28)`);
        g.addColorStop(1, `rgba(${acc},0)`);
        ctx.fillStyle = g;
        ctx.fill();
      }
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(graphX, padT, graphW, plotH);
    ctx.clip();
    series("m", `rgba(${ink},0.35)`, false);
    series("s", `rgba(${acc},1)`, true);
    ctx.restore();
    ctx.font = mono(9);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = `rgba(${ink},0.4)`;
    ctx.fillText("60 s", graphX, padT + plotH + 3);
    hint(graphX, padT + plotH, 40, 14, TIPS.history);

    // Readout
    const rx = w - readW;
    const tp = num?.truePeakMax ?? [];
    const tpMax = tp.length ? Math.max(...tp) : null;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const big = Math.max(18, Math.min(44, h * 0.24));
    let y = padT + big * 0.95;
    ctx.font = `700 ${Math.round(big)}px ui-monospace, SF Mono, Menlo, monospace`;
    ctx.fillStyle = `rgba(${ink},0.95)`;
    ctx.fillText(fmtDb(num?.shortTerm), rx, y);
    hint(rx, y - big, readW, big + 4, TIPS["Short-term"]);
    const iw = ctx.measureText(fmtDb(num?.shortTerm)).width;
    ctx.font = mono(10, 600);
    ctx.fillStyle = `rgba(${ink},0.5)`;
    ctx.fillText("LUFS S", rx + iw + 6, y);
    y += Math.round(18 * s);
    const rows: [string, string, boolean][] = [
      ["Integrated", fmtDb(num?.integrated), false],
      ["Momentary", fmtDb(num?.momentary), false],
      ["Range", num?.lra != null ? `${num.lra.toFixed(1)} LU` : "—", false],
      ["True peak", `${fmtDb(tpMax)} dBTP`, tpMax != null && tpMax > -1],
    ];
    const rowH = Math.max(13, Math.min(22, (h - y - 4) / rows.length));
    for (const [k, v, hot] of rows) {
      y += rowH;
      if (y > h - 2) break;
      hint(rx, y - rowH + 3, readW, rowH, TIPS[k]);
      ctx.font = mono(10);
      ctx.fillStyle = `rgba(${ink},0.5)`;
      ctx.fillText(k, rx, y);
      ctx.font = mono(12, 600);
      ctx.fillStyle = hot ? "rgba(255,110,80,1)" : `rgba(${ink},0.92)`;
      ctx.textAlign = "right";
      ctx.fillText(v, w - 4, y);
      ctx.textAlign = "left";
    }
  });

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Loudness meter: momentary, short-term and integrated LUFS, loudness range and true peak"
    />
  );
}
