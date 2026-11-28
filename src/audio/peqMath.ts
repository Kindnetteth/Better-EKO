/**
 * Advanced EQ response math for drawing the curve.
 *
 * A line-for-line mirror of `eko_core::biquad` (RBJ cookbook) and `eko_core::peq`
 * (band → sections, Butterworth cascades for steep cuts), so the curve on screen is the
 * response of the exact filters the engine runs. `peqMath.test.ts` pins the same reference
 * values the Rust tests in `peq.rs` check.
 */
import type { PeqBand, PeqParams } from "./nativeEngine";

interface Bq {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const TAU = 2 * Math.PI;

function peaking(f: number, q: number, g: number, fs: number): Bq {
  const a = 10 ** (g / 40);
  const w = (TAU * f) / fs;
  const sw = Math.sin(w);
  const cw = Math.cos(w);
  const al = sw / (2 * q);
  const a0 = 1 + al / a;
  return {
    b0: (1 + al * a) / a0,
    b1: (-2 * cw) / a0,
    b2: (1 - al * a) / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - al / a) / a0,
  };
}

function shelf(low: boolean, f: number, q: number, g: number, fs: number): Bq {
  const a = 10 ** (g / 40);
  const w = (TAU * f) / fs;
  const sw = Math.sin(w);
  const cw = Math.cos(w);
  const al = (sw / 2) * Math.sqrt((a + 1 / a) * (1 / q - 1) + 2);
  const s = 2 * al * Math.sqrt(a);
  if (low) {
    const a0 = a + 1 + (a - 1) * cw + s;
    return {
      b0: (a * (a + 1 - (a - 1) * cw + s)) / a0,
      b1: (2 * a * (a - 1 - (a + 1) * cw)) / a0,
      b2: (a * (a + 1 - (a - 1) * cw - s)) / a0,
      a1: (-2 * (a - 1 + (a + 1) * cw)) / a0,
      a2: (a + 1 + (a - 1) * cw - s) / a0,
    };
  }
  const a0 = a + 1 - (a - 1) * cw + s;
  return {
    b0: (a * (a + 1 + (a - 1) * cw + s)) / a0,
    b1: (-2 * a * (a - 1 + (a + 1) * cw)) / a0,
    b2: (a * (a + 1 + (a - 1) * cw - s)) / a0,
    a1: (2 * (a - 1 - (a + 1) * cw)) / a0,
    a2: (a + 1 - (a - 1) * cw - s) / a0,
  };
}

function pass(high: boolean, f: number, q: number, fs: number): Bq {
  const w = (TAU * f) / fs;
  const sw = Math.sin(w);
  const cw = Math.cos(w);
  const al = sw / (2 * q);
  const a0 = 1 + al;
  const k = high ? 1 + cw : 1 - cw;
  return {
    b0: k / 2 / a0,
    b1: (high ? -k : k) / a0,
    b2: k / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - al) / a0,
  };
}

function notch(f: number, q: number, fs: number): Bq {
  const w = (TAU * f) / fs;
  const sw = Math.sin(w);
  const cw = Math.cos(w);
  const al = sw / (2 * q);
  const a0 = 1 + al;
  return { b0: 1 / a0, b1: (-2 * cw) / a0, b2: 1 / a0, a1: (-2 * cw) / a0, a2: (1 - al) / a0 };
}

function magDb(c: Bq, f: number, fs: number): number {
  const w = (TAU * f) / fs;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const br = c.b0 + c.b1 * cw + c.b2 * c2;
  const bi = -c.b1 * sw - c.b2 * s2;
  const ar = 1 + c.a1 * cw + c.a2 * c2;
  const ai = -c.a1 * sw - c.a2 * s2;
  const den = ar * ar + ai * ai;
  if (den < 1e-30) return 0;
  const r = (br * br + bi * bi) / den;
  return r <= 0 ? -120 : Math.max(-120, 10 * Math.log10(r));
}

/** Largest valid shelf Q for the gain (mirror of `eko_core::peq::shelf_q`). */
export function shelfQ(q: number, gainDb: number): number {
  const a = 10 ** (gainDb / 40);
  const s = a + 1 / a;
  const qMax = s > 2 + 1e-6 ? 0.98 / (1 - 2 / s) : 4;
  return Math.min(q, qMax, 4);
}

const BUTTERWORTH: Record<number, number[]> = {
  12: [Math.SQRT1_2],
  24: [0.5411961, 1.306563],
  48: [0.5097956, 0.6013449, 0.8999762, 2.5629154],
};

export function bandAudible(b: PeqBand): boolean {
  if (!b.enabled) return false;
  return b.kind === "lowCut" || b.kind === "highCut" || b.kind === "notch"
    ? true
    : Math.abs(b.gain) > 1e-3;
}

/** The band's biquad sections at `fs` (same clamping as Rust). */
export function sections(b: PeqBand, fs: number): Bq[] {
  if (!bandAudible(b)) return [];
  const f = Math.min(Math.max(b.freq, 10), fs * 0.49);
  const q = Math.min(Math.max(b.q, 0.025), 40);
  switch (b.kind) {
    case "bell":
      return [peaking(f, q, b.gain, fs)];
    case "lowShelf":
      return [shelf(true, f, shelfQ(q, b.gain), b.gain, fs)];
    case "highShelf":
      return [shelf(false, f, shelfQ(q, b.gain), b.gain, fs)];
    case "notch":
      return [notch(f, q, fs)];
    default: {
      const qs = BUTTERWORTH[b.slope] ?? BUTTERWORTH[12];
      return qs.map((bq, i) => {
        const sq = i === qs.length - 1 ? (bq * q) / Math.SQRT1_2 : bq;
        return pass(b.kind === "lowCut", f, sq, fs);
      });
    }
  }
}

/** Response of one band, dB, at each frequency. */
export function bandResponse(b: PeqBand, freqs: number[], fs: number): number[] {
  const s = sections(b, fs);
  return freqs.map((f) => s.reduce((acc, c) => acc + magDb(c, f, fs), 0));
}

/** Total response including preamp, dB. Flat 0 when the EQ is off. */
export function totalResponse(p: PeqParams, freqs: number[], fs: number): number[] {
  if (!p.enabled) return freqs.map(() => 0);
  const all = p.bands.flatMap((b) => sections(b, fs));
  return freqs.map((f) => p.preamp + all.reduce((acc, c) => acc + magDb(c, f, fs), 0));
}

/** Kinds that have a gain parameter. */
export const hasGain = (k: PeqBand["kind"]) =>
  k === "bell" || k === "lowShelf" || k === "highShelf";
