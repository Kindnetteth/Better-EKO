import { useEffect, useRef, type RefObject } from "react";

/** Colours for the three bands (low / mid / high) used by every split view. */
export const BAND_RGB = ["255, 82, 82", "72, 220, 120", "70, 140, 255"] as const;
/** Crossovers the engine uses for the split views (Hz). */
export const BAND_SPLIT_HZ = [250, 4000] as const;

export interface Frame {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** Seconds since the previous frame (capped). */
  dt: number;
  /** Theme ink colour as "r, g, b". */
  ink: string;
}

/**
 * Run `draw` every animation frame on a DPR-aware canvas. Skips frames while the page is
 * hidden, re-reads the theme colour periodically, and cleans up on unmount.
 */
export function useCanvasLoop(
  draw: (f: Frame) => void,
  deps: unknown[] = [],
): RefObject<HTMLCanvasElement | null> {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  useEffect(() => {
    drawRef.current = draw;
  });

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    let w = 0;
    let h = 0;
    let ink = "230,233,236";
    let n = 0;
    let last = performance.now();
    let raf = 0;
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
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || w === 0) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (n++ % 30 === 0)
        ink = getComputedStyle(canvas).getPropertyValue("--spec-rgb").trim() || ink;
      drawRef.current({ ctx, w, h, dt, ink });
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return ref;
}

export const hzLabel = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

const NOTES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
/** Nearest note (A4 = 440 Hz) and the deviation in cents. */
export function noteOf(f: number): string {
  if (!(f > 0)) return "";
  const midi = 69 + 12 * Math.log2(f / 440);
  const n = Math.round(midi);
  const cents = Math.round((midi - n) * 100);
  const name = NOTES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
  return `${name} ${cents >= 0 ? "+" : "−"}${Math.abs(cents)}¢`;
}

export const fmtDb = (v: number | null | undefined, digits = 1) =>
  v == null || !Number.isFinite(v) || v <= -99 ? "−∞" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
