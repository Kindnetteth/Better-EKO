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
  /**
   * Mark an area with an explanation. It is shown only after the pointer rests on the
   * area for a moment, and hides as soon as it leaves — no tooltips while just watching.
   */
  hint: (x: number, y: number, w: number, h: number, text: string) => void;
}

/** The pointer must rest this long, completely still, before a hint appears. */
const HINT_DELAY_MS = 850;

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
    // Hover hints
    let hints: { x: number; y: number; w: number; h: number; text: string }[] = [];
    let mouse: { x: number; y: number } | null = null;
    let hovered: string | null = null;
    let hoverSince = 0;
    let stillSince = 0;
    let lastPos = { x: -99, y: -99 };
    let tip: HTMLDivElement | null = null;
    const onMove = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
      // Any real movement restarts the wait and hides an open hint.
      if (Math.hypot(mouse.x - lastPos.x, mouse.y - lastPos.y) > 3) {
        stillSince = performance.now();
        lastPos = mouse;
      }
    };
    const onLeave = () => {
      mouse = null;
    };
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mouseleave", onLeave);
    const hint = (x: number, y: number, w: number, h: number, text: string) => {
      hints.push({ x, y, w, h, text });
    };
    const updateTip = () => {
      const m = mouse;
      const hit = m
        ? hints.find((r) => m.x >= r.x && m.x <= r.x + r.w && m.y >= r.y && m.y <= r.y + r.h)
        : undefined;
      const text = hit?.text ?? null;
      if (text !== hovered) {
        hovered = text;
        hoverSince = performance.now();
      }
      const now = performance.now();
      const show = !!(
        text &&
        m &&
        now - hoverSince > HINT_DELAY_MS &&
        now - stillSince > HINT_DELAY_MS
      );
      if (show && !tip) {
        tip = document.createElement("div");
        tip.className = "meter-tip";
        canvas.parentElement?.appendChild(tip);
      }
      if (!tip) return;
      if (!show || !m) {
        tip.style.opacity = "0";
        return;
      }
      if (tip.textContent !== text) tip.textContent = text;
      const pw = canvas.parentElement?.clientWidth ?? w;
      const left = Math.min(Math.max(4, canvas.offsetLeft + m.x + 12), pw - 244);
      tip.style.left = `${left}px`;
      tip.style.top = `${canvas.offsetTop + m.y + 14}px`;
      tip.style.opacity = "1";
    };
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
      hints = [];
      drawRef.current({ ctx, w, h, dt, ink, hint });
      updateTip();
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mouseleave", onLeave);
      tip?.remove();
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
