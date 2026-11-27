import { useEffect, useRef } from "react";
import { nativeEngine } from "../../audio/nativeEngine";
import { useCanvasLoop } from "./canvas";

/**
 * Stereo image: goniometer (vectorscope in M/S orientation — mono is vertical, L and R on
 * the diagonals, out-of-phase content spreads horizontally), with phosphor-style fade,
 * plus the phase-correlation meter (−1 … +1, ~300 ms) and L/R sample-peak bars.
 */
export function StereoMeter() {
  useEffect(() => nativeEngine.useMeterFeed(), []);
  const phosphor = useRef<HTMLCanvasElement | null>(null);
  const corr = useRef(0);
  const lastSeq = useRef(-1);

  const ref = useCanvasLoop(({ ctx, w, h, dt, ink }) => {
    const fr = nativeEngine.meters().frame;
    const size = Math.max(10, Math.min(h - 8, w * 0.6));
    let ph = phosphor.current;
    if (!ph || ph.width !== Math.round(size)) {
      ph = document.createElement("canvas");
      ph.width = ph.height = Math.round(size);
      phosphor.current = ph;
    }
    const p = ph.getContext("2d")!;
    // Fade previous points (time-based so the trail length is frame-rate independent).
    p.globalCompositeOperation = "destination-out";
    p.fillStyle = `rgba(0,0,0,${Math.min(1, dt * 7)})`;
    p.fillRect(0, 0, ph.width, ph.height);
    p.globalCompositeOperation = "source-over";
    if (fr && fr.seq !== lastSeq.current) {
      lastSeq.current = fr.seq;
      const s = fr.scope;
      const r = ph.width / 2;
      p.fillStyle = `rgba(${ink},0.55)`;
      for (let i = 0; i + 1 < s.length; i += 2) {
        const l = s[i];
        const rr = s[i + 1];
        const x = r + ((rr - l) / Math.SQRT2) * r;
        const y = r - ((l + rr) / Math.SQRT2) * r;
        p.fillRect(x, y, 1.2, 1.2);
      }
    }
    const target = fr?.correlation ?? 0;
    corr.current += (target - corr.current) * Math.min(1, dt * 8);

    ctx.clearRect(0, 0, w, h);
    const gx = 6;
    const gy = (h - size) / 2;
    // Guides: diamond + axes
    ctx.strokeStyle = `rgba(${ink},0.1)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const c = { x: gx + size / 2, y: gy + size / 2 };
    ctx.moveTo(c.x, gy);
    ctx.lineTo(gx + size, c.y);
    ctx.lineTo(c.x, gy + size);
    ctx.lineTo(gx, c.y);
    ctx.closePath();
    ctx.moveTo(c.x, gy);
    ctx.lineTo(c.x, gy + size);
    ctx.moveTo(gx, c.y);
    ctx.lineTo(gx + size, c.y);
    ctx.stroke();
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.fillStyle = `rgba(${ink},0.4)`;
    ctx.textAlign = "center";
    ctx.fillText("M", c.x, gy + 9);
    ctx.fillText("L", gx + size * 0.2, gy + size * 0.22);
    ctx.fillText("R", gx + size * 0.8, gy + size * 0.22);
    ctx.drawImage(ph, gx, gy, size, size);

    // Correlation + peaks panel
    const px = gx + size + 24;
    const pw = Math.max(40, w - px - 10);
    const barY = h / 2 - 30;
    ctx.textAlign = "left";
    ctx.fillStyle = `rgba(${ink},0.45)`;
    ctx.fillText("CORRELATION", px, barY - 8);
    ctx.fillStyle = `rgba(${ink},0.08)`;
    ctx.fillRect(px, barY, pw, 10);
    const cx = px + ((corr.current + 1) / 2) * pw;
    ctx.fillStyle = corr.current < 0 ? "rgba(255,110,90,0.95)" : "rgba(90,220,130,0.95)";
    const zero = px + pw / 2;
    ctx.fillRect(Math.min(zero, cx), barY, Math.abs(cx - zero), 10);
    ctx.fillStyle = `rgba(${ink},0.5)`;
    ctx.fillRect(Math.round(zero), barY - 2, 1, 14);
    ctx.fillText("−1", px, barY + 22);
    ctx.textAlign = "right";
    ctx.fillText("+1", px + pw, barY + 22);
    ctx.textAlign = "center";
    ctx.fillText(fr?.correlation != null ? corr.current.toFixed(2) : "—", zero, barY + 22);

    // Sample peaks L/R (dBFS, −60…0)
    const peaks = fr?.peak ?? [];
    const py = barY + 44;
    ["L", "R"].forEach((lab, i) => {
      const v = peaks[i] ?? -120;
      const t = Math.max(0, Math.min(1, (v + 60) / 60));
      const y = py + i * 16;
      ctx.textAlign = "left";
      ctx.fillStyle = `rgba(${ink},0.45)`;
      ctx.fillText(lab, px, y + 5);
      ctx.fillStyle = `rgba(${ink},0.08)`;
      ctx.fillRect(px + 12, y, pw - 12, 8);
      ctx.fillStyle = v > -1 ? "rgba(255,110,90,0.95)" : `rgba(${ink},0.8)`;
      ctx.fillRect(px + 12, y, (pw - 12) * t, 8);
    });
  });

  return <canvas ref={ref} role="img" aria-label="Stereo goniometer and correlation" />;
}
