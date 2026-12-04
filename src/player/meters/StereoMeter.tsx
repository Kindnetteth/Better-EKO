import { useEffect, useRef } from "react";
import { nativeEngine } from "../../audio/nativeEngine";
import { useSettingsStore } from "../../store/useSettingsStore";
import { BAND_RGB, useCanvasLoop } from "./canvas";

/**
 * Stereometer.
 *
 * Points are coloured by band — lows red, mids green, highs blue (Linkwitz-Riley split at
 * 250 Hz / 4 kHz, done in the engine) — so you can see *which* part of the mix is wide.
 *  • Polar: mono points straight up, hard L/R on the diagonals, out-of-phase content toward
 *    the horizon (folded into the upper half); radius = level on a −48…0 dBFS scale.
 *  • Lissajous: the classic M/S goniometer.
 * Below: phase correlation (−1…+1, ~300 ms). Right: L/R sample peaks (dBFS).
 * The layout scales to the panel.
 */
export function StereoMeter() {
  useEffect(() => nativeEngine.useMeterFeed(), []);
  const phosphor = useRef<HTMLCanvasElement | null>(null);
  const corr = useRef(0);
  const peaks = useRef([-120, -120]);
  const lastSeq = useRef(-1);

  const ref = useCanvasLoop(({ ctx, w, h, dt, ink, hint }) => {
    const fr = nativeEngine.meters().frame;
    const style = useSettingsStore.getState().stereoStyle;
    const s = Math.max(0.8, Math.min(1.3, h / 190));
    const font = (px: number, wgt = 500) =>
      `${wgt} ${Math.round(px * s)}px ui-monospace, SF Mono, Menlo, monospace`;

    // Layout
    const meterW = Math.round(54 * s);
    const corrH = Math.round(26 * s);
    const availW = w - meterW - 16;
    const availH = h - corrH - 8;
    const polar = style === "polar";
    // Polar is a half-disc (2R × R); Lissajous a square.
    const R = polar
      ? Math.max(10, Math.min(availH - 4, availW / 2 - 4))
      : Math.max(10, Math.min(availH, availW) / 2 - 2);
    const scopeW = 2 * R;
    const scopeH = polar ? R : 2 * R;
    const sx = 4 + (availW - scopeW) / 2;
    const sy = 4 + (availH - scopeH) / 2;
    const cx = sx + R;
    const cy = polar ? sy + R : sy + R;

    // Phosphor layer
    let ph = phosphor.current;
    const pw = Math.max(1, Math.round(scopeW));
    const phh = Math.max(1, Math.round(scopeH));
    // At the screen's pixel density (a 1× layer stretched on a Retina screen looked soft).
    const dpr = ctx.getTransform().a || 1;
    if (!ph || ph.width !== Math.round(pw * dpr) || ph.height !== Math.round(phh * dpr)) {
      ph = document.createElement("canvas");
      ph.width = Math.round(pw * dpr);
      ph.height = Math.round(phh * dpr);
      phosphor.current = ph;
    }
    const p = ph.getContext("2d")!;
    p.setTransform(dpr, 0, 0, dpr, 0, 0);
    p.globalCompositeOperation = "destination-out";
    p.fillStyle = `rgba(0,0,0,${Math.min(1, dt * 6)})`;
    p.fillRect(0, 0, pw, phh);
    p.globalCompositeOperation = "lighter";

    if (fr && fr.seq !== lastSeq.current) {
      lastSeq.current = fr.seq;
      const pts = fr.scopeBands?.length ? fr.scopeBands : null;
      const plot = (l: number, r: number, rgb: string) => {
        let m = (l + r) / Math.SQRT2;
        let sd = (r - l) / Math.SQRT2;
        let x: number;
        let y: number;
        if (polar) {
          if (m < 0) {
            m = -m;
            sd = -sd;
          }
          // Radius on a dB scale (−48…0 dBFS) so normal programme fills the dome.
          const lin = Math.hypot(m, sd) / Math.SQRT2;
          const amp = lin > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(lin) + 48) / 48)) : 0;
          const th = Math.atan2(sd, m); // 0 = mono, ±π/2 = out of phase
          x = R + Math.sin(th) * amp * R;
          y = R - Math.cos(th) * amp * R;
        } else {
          x = R + (sd / Math.SQRT2) * R;
          y = R - (m / Math.SQRT2) * R;
        }
        p.fillStyle = `rgba(${rgb},0.55)`;
        p.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
      };
      if (pts) {
        for (let i = 0; i + 5 < pts.length; i += 6) {
          plot(pts[i], pts[i + 1], BAND_RGB[0]);
          plot(pts[i + 2], pts[i + 3], BAND_RGB[1]);
          plot(pts[i + 4], pts[i + 5], BAND_RGB[2]);
        }
      } else if (fr.scope) {
        for (let i = 0; i + 1 < fr.scope.length; i += 2) plot(fr.scope[i], fr.scope[i + 1], ink);
      }
    }

    // Smoothed readings
    const tc = Math.min(1, dt * 8);
    corr.current += ((fr?.correlation ?? 0) - corr.current) * tc;
    const pk = fr?.peak ?? [];
    for (let c = 0; c < 2; c++) {
      const v = pk[c] ?? -120;
      // Instant attack, ~20 dB/s fall.
      peaks.current[c] = v > peaks.current[c] ? v : Math.max(v, peaks.current[c] - 20 * dt);
    }

    ctx.clearRect(0, 0, w, h);
    // Guides
    ctx.strokeStyle = `rgba(${ink},0.1)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (polar) {
      ctx.arc(cx, cy, R, Math.PI, 0);
      for (const db of [-12, -24, -36]) {
        const rr = ((db + 48) / 48) * R;
        ctx.moveTo(cx + rr, cy);
        ctx.arc(cx, cy, rr, 0, Math.PI, true);
      }
      ctx.moveTo(cx - R, cy);
      ctx.lineTo(cx + R, cy);
      for (const a of [-45, 0, 45]) {
        const t = (a * Math.PI) / 180;
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.sin(t) * R, cy - Math.cos(t) * R);
      }
    } else {
      ctx.moveTo(cx, sy);
      ctx.lineTo(sx + scopeW, cy);
      ctx.lineTo(cx, sy + scopeH);
      ctx.lineTo(sx, cy);
      ctx.closePath();
      ctx.moveTo(cx, sy);
      ctx.lineTo(cx, sy + scopeH);
      ctx.moveTo(sx, cy);
      ctx.lineTo(sx + scopeW, cy);
    }
    ctx.stroke();
    ctx.font = font(9, 700);
    ctx.fillStyle = `rgba(${ink},0.4)`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (polar) {
      ctx.font = font(8);
      for (const db of [-12, -24, -36]) {
        ctx.fillText(`${db}`, cx + ((db + 48) / 48) * R - 9, cy - 6);
      }
      ctx.font = font(9, 700);
      ctx.fillText("M", cx, cy - R - 0 + 8);
      ctx.fillText("L", cx - R * 0.74, cy - R * 0.74);
      ctx.fillText("R", cx + R * 0.74, cy - R * 0.74);
    } else {
      ctx.fillText("M", cx, sy + 8);
      ctx.fillText("L", sx + R * 0.45, sy + R * 0.45);
      ctx.fillText("R", sx + R * 1.55, sy + R * 0.45);
    }
    ctx.drawImage(ph, sx, sy, scopeW, scopeH);
    hint(
      cx - 14,
      polar ? cy - R : sy,
      28,
      18,
      polar
        ? "Polar stereometer. Straight up = mono (centre). Toward L / R = panned. Toward the flat edge = out of phase (cancels in mono). Distance from the centre = level (−48…0 dBFS). Red = lows, green = mids, blue = highs."
        : "Goniometer (Lissajous). Vertical line = mono, horizontal line = out of phase, round cloud = wide stereo. Red = lows, green = mids, blue = highs.",
    );

    // Correlation bar under the scope
    const by = h - corrH + 2;
    hint(
      sx + scopeW / 2 - 50,
      by + 6,
      100,
      16,
      "Phase correlation. +1 = mono / fully in phase. 0 = wide, unrelated left and right. Below 0 = out of phase: parts of the mix will cancel when played in mono (phone speakers, clubs).",
    );
    const bx = sx;
    const bw = scopeW;
    ctx.fillStyle = `rgba(${ink},0.08)`;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, 6, 3);
    ctx.fill();
    const zero = bx + bw / 2;
    const cpos = bx + ((corr.current + 1) / 2) * bw;
    ctx.fillStyle = corr.current < 0 ? "rgba(255,110,90,0.95)" : "rgba(90,220,130,0.95)";
    ctx.fillRect(Math.min(zero, cpos), by, Math.abs(cpos - zero), 6);
    ctx.fillStyle = `rgba(${ink},0.7)`;
    ctx.fillRect(Math.round(zero), by - 2, 1, 10);
    ctx.font = font(9);
    ctx.textBaseline = "top";
    ctx.fillStyle = `rgba(${ink},0.45)`;
    ctx.textAlign = "left";
    ctx.fillText("−1", bx, by + 9);
    ctx.textAlign = "right";
    ctx.fillText("+1", bx + bw, by + 9);
    ctx.textAlign = "center";
    ctx.fillStyle = `rgba(${ink},0.85)`;
    ctx.font = font(10, 600);
    ctx.fillText(
      fr?.correlation != null ? `corr ${corr.current.toFixed(2)}` : "corr —",
      zero,
      by + 9,
    );

    // L/R peak meters (−60…0 dBFS)
    const mx = w - meterW + 4;
    hint(
      mx,
      0,
      meterW,
      h,
      "Sample peak per channel (dBFS). Red near the top means within 1 dB of full scale.",
    );
    const mTop = 6;
    const mH = h - mTop - Math.round(16 * s);
    const yOf = (db: number) => mTop + (Math.min(0, -Math.max(-60, db)) / 60) * mH;
    const colW = Math.round((meterW - 20) / 2);
    ctx.font = font(8);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const d of [0, -6, -12, -24, -36, -48]) {
      const y = yOf(d);
      ctx.fillStyle = `rgba(${ink},0.35)`;
      ctx.fillText(`${-d}`, mx + 12, y);
    }
    ["L", "R"].forEach((lab, c) => {
      const x = mx + 16 + c * (colW + 2);
      ctx.fillStyle = `rgba(${ink},0.08)`;
      ctx.fillRect(x, mTop, colW, mH);
      const v = peaks.current[c];
      if (v > -60) {
        const y = yOf(v);
        const g = ctx.createLinearGradient(0, mTop, 0, mTop + mH);
        g.addColorStop(0, "rgba(255,90,80,1)");
        g.addColorStop(0.1, "rgba(240,200,80,1)");
        g.addColorStop(0.3, "rgba(90,220,130,1)");
        g.addColorStop(1, "rgba(90,220,130,0.6)");
        ctx.fillStyle = g;
        ctx.fillRect(x, y, colW, mTop + mH - y);
      }
      ctx.fillStyle = `rgba(${ink},0.5)`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.font = font(9, 700);
      ctx.fillText(lab, x + colW / 2, mTop + mH + 3);
      ctx.font = font(8);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
    });
  });

  return <canvas ref={ref} role="img" aria-label="Stereometer and phase correlation" />;
}
