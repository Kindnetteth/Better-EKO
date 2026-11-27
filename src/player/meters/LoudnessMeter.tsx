import { useEffect, useRef, useState } from "react";
import { nativeEngine, type MeterFrame } from "../../audio/nativeEngine";
import { useSettingsStore } from "../../store/useSettingsStore";
import { fmtDb, useCanvasLoop } from "./canvas";

/**
 * Loudness per ITU-R BS.1770-4 / EBU R128, measured by the engine on what the output plays
 * (after EQ and ReplayGain, before the volume slider): momentary (400 ms), short-term (3 s),
 * integrated and loudness range since the track started, plus max true peak (4×
 * oversampled). Left: M/S bars with the target marker. Right: short-term history (60 s).
 */

const TOP = 0;
const BOTTOM = -48;
const HISTORY_S = 60;

export function LoudnessMeter() {
  useEffect(() => nativeEngine.useMeterFeed(), []);
  const target = useSettingsStore((s) => s.loudnessTarget);
  const [f, setF] = useState<MeterFrame | null>(null);
  const hist = useRef<{ t: number; v: number | null }[]>([]);
  const lastSeq = useRef(-1);

  // Numbers refresh at ~8 Hz — readable, and cheap.
  useEffect(() => {
    const t = setInterval(() => setF(nativeEngine.meters().frame), 125);
    return () => clearInterval(t);
  }, []);

  const ref = useCanvasLoop(({ ctx, w, h, ink }) => {
    const fr = nativeEngine.meters().frame;
    const now = performance.now() / 1000;
    if (fr && fr.seq !== lastSeq.current) {
      lastSeq.current = fr.seq;
      hist.current.push({ t: now, v: fr.shortTerm });
    }
    while (hist.current.length && now - hist.current[0].t > HISTORY_S) hist.current.shift();

    const yOf = (l: number) =>
      6 + ((TOP - Math.min(TOP, Math.max(BOTTOM, l))) / (TOP - BOTTOM)) * (h - 12);
    ctx.clearRect(0, 0, w, h);

    // Bars: M and S
    const barW = 16;
    const bars: [string, number | null | undefined][] = [
      ["M", fr?.momentary],
      ["S", fr?.shortTerm],
    ];
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    for (let d = TOP; d >= BOTTOM; d -= 6) {
      const y = yOf(d);
      ctx.fillStyle = `rgba(${ink},0.38)`;
      ctx.fillText(`${d}`, 22, y);
      ctx.fillStyle = `rgba(${ink},0.06)`;
      ctx.fillRect(28, Math.round(y), w - 28, 1);
    }
    bars.forEach(([, v], i) => {
      const x = 30 + i * (barW + 6);
      ctx.fillStyle = `rgba(${ink},0.08)`;
      ctx.fillRect(x, 6, barW, h - 12);
      if (v != null) {
        const y = yOf(v);
        const over = v > target;
        ctx.fillStyle = over ? "rgba(255,120,80,0.9)" : `rgba(${accent(ctx.canvas)},0.9)`;
        ctx.fillRect(x, y, barW, h - 6 - y);
      }
    });
    // Target line
    const ty = Math.round(yOf(target)) + 0.5;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = `rgba(${ink},0.55)`;
    ctx.beginPath();
    ctx.moveTo(28, ty);
    ctx.lineTo(w, ty);
    ctx.stroke();
    ctx.setLineDash([]);

    // Short-term history
    const gx = 30 + 2 * (barW + 6) + 8;
    const gw = w - gx - 4;
    ctx.strokeStyle = `rgba(${accent(ctx.canvas)},0.95)`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let pen = false;
    for (const p of hist.current) {
      const x = gx + gw - ((now - p.t) / HISTORY_S) * gw;
      if (p.v == null || p.v < BOTTOM) {
        pen = false;
        continue;
      }
      const y = yOf(p.v);
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    }
    ctx.stroke();
    ctx.fillStyle = `rgba(${ink},0.4)`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("short-term · 60 s", gx + 2, 8);
  });

  const tp = f?.truePeakMax ?? [];
  const tpMax = tp.length ? Math.max(...tp) : null;
  return (
    <div className="loud">
      <canvas ref={ref} role="img" aria-label="Loudness history" />
      <div className="loud-nums">
        <div className="loud-big">
          <span>{fmtDb(f?.integrated)}</span>
          <small>LUFS integrated</small>
        </div>
        <div className="loud-grid">
          <div>
            <b>{fmtDb(f?.shortTerm)}</b>
            <small>Short-term</small>
          </div>
          <div>
            <b>{fmtDb(f?.momentary)}</b>
            <small>Momentary</small>
          </div>
          <div>
            <b>{f?.lra != null ? f.lra.toFixed(1) : "—"}</b>
            <small>LRA (LU)</small>
          </div>
          <div className={tpMax != null && tpMax > -1 ? "hot" : ""}>
            <b>{fmtDb(tpMax)}</b>
            <small>True peak (dBTP)</small>
          </div>
        </div>
        <div className="loud-note">
          Target {target} LUFS · since track start · after EQ, before volume
        </div>
      </div>
    </div>
  );
}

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
