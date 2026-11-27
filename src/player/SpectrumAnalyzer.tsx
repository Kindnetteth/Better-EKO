import { useEffect, useRef } from "react";
import { nativeEngine } from "../audio/nativeEngine";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSettingsStore } from "../store/useSettingsStore";

/**
 * Real-time spectrum analyzer.
 *
 * Data: the engine's calibrated feed (`engine_spectrum`) — dBFS per band, 96 log-spaced
 * bands from 20 Hz to 20 kHz, from a 4096-point Hann FFT of what is audible right now.
 * The frequency axis is therefore true log frequency, and the dB axis is real dBFS
 * (a full-scale sine reads 0 dB with slope off).
 *
 * Display: optional slope (dB/octave about 1 kHz), instant attack with a 36 dB/s release,
 * optional peak hold (1 s, then falls at 20 dB/s). Plain filled bars on a canvas, so it
 * costs one IPC call every 33 ms and a few hundred rects per frame.
 */

const LO = 20;
const HI = 20000;
const TOP_DB = 6;
const BOTTOM_DB = -84;
const RELEASE_DB_S = 36;
const PEAK_HOLD_S = 1;
const PEAK_FALL_DB_S = 20;
/** Split-band crossovers (Hz). */
const X_LOW = 250;
const X_HIGH = 4000;
const SPLIT = { low: "255, 92, 92", mid: "74, 222, 128", high: "84, 160, 255" };

const GRID_HZ = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const GRID_DB = [0, -12, -24, -36, -48, -60, -72];
const hzLabel = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

export function SpectrumAnalyzer({ className }: { className?: string }) {
  const cvs = useRef<HTMLCanvasElement>(null);

  useEffect(() => nativeEngine.useSpectrumFeed(), []);

  useEffect(() => {
    const canvas = cvs.current!;
    const ctx = canvas.getContext("2d")!;
    let level = new Float32Array(0);
    let peak = new Float32Array(0);
    let peakAge = new Float32Array(0);
    let raf = 0;
    let last = performance.now();
    let w = 0;
    let h = 0;
    let ink = "230,233,236";
    let frames = 0;

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;

      const { spectrumColors, spectrumSlope, spectrumPeaks } = useSettingsStore.getState();
      const active = usePlayerStore.getState().engineActive;
      const rate = usePlayerStore.getState().engineInfo?.rate ?? 44100;
      const hi = Math.min(HI, rate / 2);
      const frame = active ? nativeEngine.getSpectrum() : [];
      const n = frame.length || level.length || 96;
      if (level.length !== n) {
        level = new Float32Array(n).fill(BOTTOM_DB);
        peak = new Float32Array(n).fill(BOTTOM_DB);
        peakAge = new Float32Array(n);
      }

      // Theme colour: re-read occasionally (theme switches), not every frame.
      if (frames++ % 30 === 0)
        ink = getComputedStyle(canvas).getPropertyValue("--spec-rgb").trim() || ink;

      // Layout: left gutter for dB labels, bottom gutter for Hz labels.
      const padL = 30;
      const padR = 8;
      const padT = 8;
      const padB = 18;
      const pw = Math.max(1, w - padL - padR);
      const ph = Math.max(1, h - padT - padB);
      const logSpan = Math.log(hi / LO);
      const xOf = (f: number) => padL + (Math.log(f / LO) / logSpan) * pw;
      const yOf = (db: number) =>
        padT + ((TOP_DB - Math.max(BOTTOM_DB, Math.min(TOP_DB, db))) / (TOP_DB - BOTTOM_DB)) * ph;

      ctx.clearRect(0, 0, w, h);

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
        ctx.lineTo(x, padT + ph);
        ctx.stroke();
        ctx.fillText(hzLabel(f), x, padT + ph + 5);
      }

      // Bars — one vertical gradient per colour per frame.
      const grads = new Map<string, CanvasGradient>();
      const gradFor = (rgb: string) => {
        let g = grads.get(rgb);
        if (!g) {
          g = ctx.createLinearGradient(0, padT, 0, padT + ph);
          g.addColorStop(0, `rgba(${rgb},0.95)`);
          g.addColorStop(1, `rgba(${rgb},0.3)`);
          grads.set(rgb, g);
        }
        return g;
      };
      const gap = pw / n > 5 ? 1.5 : 1;
      for (let b = 0; b < n; b++) {
        const f0 = LO * Math.exp((logSpan * b) / n);
        const f1 = LO * Math.exp((logSpan * (b + 1)) / n);
        const fc = Math.sqrt(f0 * f1);
        const tilt = spectrumSlope * Math.log2(fc / 1000);
        const target = frame.length ? frame[b] + tilt : BOTTOM_DB;

        // Ballistics: instant attack, linear-in-dB release.
        level[b] = target >= level[b] ? target : Math.max(target, level[b] - RELEASE_DB_S * dt);
        if (level[b] >= peak[b]) {
          peak[b] = level[b];
          peakAge[b] = 0;
        } else if ((peakAge[b] += dt) > PEAK_HOLD_S) {
          peak[b] = Math.max(level[b], peak[b] - PEAK_FALL_DB_S * dt);
        }

        const x0 = xOf(f0) + gap / 2;
        const bw = Math.max(1, xOf(f1) - xOf(f0) - gap);
        const rgb =
          spectrumColors === "split"
            ? fc < X_LOW
              ? SPLIT.low
              : fc < X_HIGH
                ? SPLIT.mid
                : SPLIT.high
            : ink;
        const y = yOf(level[b]);
        if (y < padT + ph) {
          ctx.fillStyle = gradFor(rgb);
          ctx.fillRect(x0, y, bw, padT + ph - y);
        }
        if (spectrumPeaks && peak[b] > BOTTOM_DB + 1) {
          ctx.fillStyle = `rgba(${rgb},0.95)`;
          ctx.fillRect(x0, Math.round(yOf(peak[b])) - 1, bw, 1.5);
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={cvs}
      className={className}
      role="img"
      aria-label="Spectrum analyzer, 20 hertz to 20 kilohertz"
    />
  );
}
