import { useEffect, useRef } from "react";
import { nativeEngine } from "../../audio/nativeEngine";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { BAND_RGB, BAND_SPLIT_HZ, hzLabel, noteOf, useCanvasLoop } from "./canvas";

/**
 * Real-time spectrum analyzer.
 *
 * Data: the engine's calibrated feed (`engine_spectrum`) — dBFS per band, 96 log-spaced
 * bands from 20 Hz to 20 kHz, from a 4096-point Hann FFT of what the output plays (after
 * EQ, before volume). True log frequency axis, real dBFS (a full-scale sine reads 0 dB with
 * slope off).
 *
 * Display: bars or a filled line, optional slope, instant attack with a 36 dB/s release,
 * optional peak hold (1 s, then 20 dB/s). Hover for a cursor readout: level, frequency and
 * nearest note with cents.
 */

const LO = 20;
const HI = 20000;
const TOP_DB = 6;
const BOTTOM_DB = -84;
const RELEASE_DB_S = 36;
const PEAK_HOLD_S = 1;
const PEAK_FALL_DB_S = 20;
const GRID_HZ = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const GRID_DB = [0, -12, -24, -36, -48, -60, -72];

export function SpectrumAnalyzer({ className }: { className?: string }) {
  const cursor = useRef<number | null>(null);
  const st = useRef({
    level: new Float32Array(0),
    peak: new Float32Array(0),
    age: new Float32Array(0),
    raw: [] as number[],
  });

  useEffect(() => nativeEngine.useSpectrumFeed(), []);

  const ref = useCanvasLoop(({ ctx, w, h, dt, ink, hint }) => {
    const s = st.current;
    const { spectrumColors, spectrumSlope, spectrumPeaks, spectrumStyle } =
      useSettingsStore.getState();
    const ps = usePlayerStore.getState();
    const rate = ps.engineInfo?.rate ?? 44100;
    const hi = Math.min(HI, rate / 2);
    const frame = ps.engineActive ? nativeEngine.getSpectrum() : [];
    const attack = 1 - Math.exp(-dt / 0.012);
    if (frame.length) s.raw = frame;
    const n = frame.length || s.level.length || 96;
    if (s.level.length !== n) {
      s.level = new Float32Array(n).fill(BOTTOM_DB);
      s.peak = new Float32Array(n).fill(BOTTOM_DB);
      s.age = new Float32Array(n);
    }

    const padL = 30;
    const padR = 8;
    const padT = 8;
    const padB = 18;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);
    const span = Math.log(hi / LO);
    const xOf = (f: number) => padL + (Math.log(f / LO) / span) * pw;
    const fOf = (x: number) => LO * Math.exp(((x - padL) / pw) * span);
    const yOf = (db: number) =>
      padT + ((TOP_DB - Math.max(BOTTOM_DB, Math.min(TOP_DB, db))) / (TOP_DB - BOTTOM_DB)) * ph;
    const bottom = padT + ph;

    ctx.clearRect(0, 0, w, h);

    if (spectrumSlope) {
      ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
      ctx.fillStyle = `rgba(${ink},0.35)`;
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText(`slope ${spectrumSlope} dB/oct`, padL + pw - 4, padT + 2);
      hint(
        padL + pw - 110,
        padT,
        110,
        14,
        `Display tilt of ${spectrumSlope} dB/octave around 1 kHz, so a balanced mix reads roughly flat. Levels at 1 kHz are unchanged. Set it in Settings ▸ Audio.`,
      );
    }
    // Grid
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${ink},0.07)`;
    ctx.fillStyle = `rgba(${ink},0.38)`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const db of GRID_DB) {
      const y = Math.round(yOf(db)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(`${db}`, padL - 6, y);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const f of GRID_HZ) {
      if (f >= hi) continue;
      const x = Math.round(xOf(f)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.fillText(hzLabel(f), x, bottom + 5);
    }

    // Ballistics + geometry per band
    const colorOf = (fc: number) => {
      if (spectrumColors === "split")
        return fc < BAND_SPLIT_HZ[0]
          ? BAND_RGB[0]
          : fc < BAND_SPLIT_HZ[1]
            ? BAND_RGB[1]
            : BAND_RGB[2];
      if (spectrumColors === "gradient") {
        // Same magenta → violet → cyan ramp as the line style, by log frequency.
        const t = Math.log(fc / LO) / span;
        const lerp = (a: number[], b: number[], u: number) =>
          a.map((v, k) => Math.round(v + (b[k] - v) * u)).join(",");
        return t < 0.5
          ? lerp([255, 70, 160], [150, 110, 255], t * 2)
          : lerp([150, 110, 255], [60, 210, 255], (t - 0.5) * 2);
      }
      return ink;
    };
    const grads = new Map<string, CanvasGradient>();
    const gradFor = (rgb: string) => {
      let g = grads.get(rgb);
      if (!g) {
        g = ctx.createLinearGradient(0, padT, 0, bottom);
        g.addColorStop(0, `rgba(${rgb},0.95)`);
        g.addColorStop(1, `rgba(${rgb},0.25)`);
        grads.set(rgb, g);
      }
      return g;
    };
    const xs: number[] = [];
    const ys: number[] = [];
    const fcs: number[] = [];
    for (let b = 0; b < n; b++) {
      const f0 = LO * Math.exp((span * b) / n);
      const f1 = LO * Math.exp((span * (b + 1)) / n);
      const fc = Math.sqrt(f0 * f1);
      const target = frame.length ? frame[b] + spectrumSlope * Math.log2(fc / 1000) : BOTTOM_DB;
      // A very short attack (~12 ms) so rises glide between analysis frames, not step.
      s.level[b] =
        target >= s.level[b]
          ? s.level[b] + (target - s.level[b]) * attack
          : Math.max(target, s.level[b] - RELEASE_DB_S * dt);
      if (s.level[b] >= s.peak[b]) {
        s.peak[b] = s.level[b];
        s.age[b] = 0;
      } else if ((s.age[b] += dt) > PEAK_HOLD_S) {
        s.peak[b] = Math.max(s.level[b], s.peak[b] - PEAK_FALL_DB_S * dt);
      }
      fcs.push(fc);
      xs.push(xOf(fc));
      ys.push(yOf(s.level[b]));

      if (spectrumStyle === "bars") {
        const gap = pw / n > 5 ? 1.5 : 1;
        const x0 = xOf(f0) + gap / 2;
        const bw = Math.max(1, xOf(f1) - xOf(f0) - gap);
        const rgb = colorOf(fc);
        const y = ys[b];
        if (y < bottom) {
          ctx.fillStyle = gradFor(rgb);
          ctx.fillRect(x0, y, bw, bottom - y);
        }
        if (spectrumPeaks && s.peak[b] > BOTTOM_DB + 1) {
          ctx.fillStyle = `rgba(${rgb},0.95)`;
          ctx.fillRect(x0, Math.round(yOf(s.peak[b])) - 1, bw, 1.5);
        }
      }
    }

    if (spectrumStyle === "line") {
      // Smooth curve through the band centres (quadratic segments via midpoints).
      const smooth = (ysArr: number[]) => {
        const path = new Path2D();
        path.moveTo(padL, ysArr[0]);
        path.lineTo(xs[0], ysArr[0]);
        for (let i = 1; i < n; i++) {
          const mx = (xs[i - 1] + xs[i]) / 2;
          const my = (ysArr[i - 1] + ysArr[i]) / 2;
          path.quadraticCurveTo(xs[i - 1], ysArr[i - 1], mx, my);
        }
        path.lineTo(xs[n - 1], ysArr[n - 1]);
        path.lineTo(padL + pw, ysArr[n - 1]);
        return path;
      };
      const path = smooth(ys);
      const fill = new Path2D(path);
      fill.lineTo(padL + pw, bottom);
      fill.lineTo(padL, bottom);
      fill.closePath();
      const peakPath = spectrumPeaks ? smooth(Array.from(s.peak, (v) => yOf(v))) : null;

      // Colour: one colour, three band regions, or a low→high frequency gradient.
      const regions: [number, number, string | null][] =
        spectrumColors === "split"
          ? [
              [padL, xOf(BAND_SPLIT_HZ[0]), BAND_RGB[0]],
              [xOf(BAND_SPLIT_HZ[0]), xOf(BAND_SPLIT_HZ[1]), BAND_RGB[1]],
              [xOf(BAND_SPLIT_HZ[1]), padL + pw, BAND_RGB[2]],
            ]
          : [[padL, padL + pw, spectrumColors === "gradient" ? null : ink]];
      for (const [x0, x1, rgb] of regions) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, padT, x1 - x0, ph);
        ctx.clip();
        if (rgb) {
          const g = ctx.createLinearGradient(0, padT, 0, bottom);
          g.addColorStop(0, `rgba(${rgb},0.42)`);
          g.addColorStop(1, `rgba(${rgb},0.04)`);
          ctx.fillStyle = g;
          ctx.fill(fill);
          ctx.strokeStyle = `rgba(${rgb},0.95)`;
        } else {
          // Frequency gradient (magenta lows → violet mids → cyan highs).
          const hg = (a: number) => {
            const g = ctx.createLinearGradient(padL, 0, padL + pw, 0);
            g.addColorStop(0, `rgba(255,70,160,${a})`);
            g.addColorStop(0.5, `rgba(150,110,255,${a})`);
            g.addColorStop(1, `rgba(60,210,255,${a})`);
            return g;
          };
          ctx.fillStyle = hg(0.32);
          ctx.fill(fill);
          ctx.strokeStyle = hg(1);
        }
        ctx.lineWidth = 1.6;
        ctx.lineJoin = "round";
        ctx.stroke(path);
        if (peakPath) {
          ctx.globalAlpha = 0.4;
          ctx.lineWidth = 1;
          ctx.stroke(peakPath);
          ctx.globalAlpha = 1;
        }
        ctx.restore();
      }
    }

    // Cursor readout: level at the cursor's band (raw dBFS, no slope), frequency, note.
    const cx = cursor.current;
    if (cx != null && cx >= padL && cx <= padL + pw) {
      const f = fOf(cx);
      const b = Math.min(n - 1, Math.max(0, Math.floor((Math.log(f / LO) / span) * n)));
      const db = s.raw[b];
      ctx.strokeStyle = `rgba(${ink},0.35)`;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, padT);
      ctx.lineTo(Math.round(cx) + 0.5, bottom);
      ctx.stroke();
      const text = `${db != null && db > -119 ? db.toFixed(1) : "−∞"} dB  |  ${
        f < 1000 ? f.toFixed(1) + " Hz" : (f / 1000).toFixed(2) + " kHz"
      }  |  ${noteOf(f)}`;
      ctx.font = "600 10.5px ui-monospace, SF Mono, Menlo, monospace";
      const tw = ctx.measureText(text).width + 14;
      const tx = Math.min(Math.max(cx - tw / 2, padL), padL + pw - tw);
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.beginPath();
      ctx.roundRect(tx, padT + 2, tw, 18, 5);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, tx + 7, padT + 11);
    }
  });

  return (
    <canvas
      ref={ref}
      className={className}
      role="img"
      aria-label="Spectrum analyzer, 20 hertz to 20 kilohertz"
      onMouseMove={(e) => {
        cursor.current = e.clientX - e.currentTarget.getBoundingClientRect().left;
      }}
      onMouseLeave={() => {
        cursor.current = null;
      }}
    />
  );
}
