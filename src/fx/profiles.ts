import type { PeqBand, PeqParams } from "../audio/nativeEngine";
import { DEFAULT_FX, FLAT_EQ, type FxSettings } from "./types";

/** A sound profile: the whole chain, EQ included. */
export interface SoundProfile {
  id: string;
  name: string;
  /** Shipped with EKO; read-only (duplicate it to change it). */
  builtIn?: boolean;
  /** One line shown in the picker. */
  blurb?: string;
  eq: PeqParams;
  fx: FxSettings;
}

const band = (kind: PeqBand["kind"], freq: number, gain: number, q = 0.71): PeqBand => ({
  enabled: true,
  kind,
  freq,
  gain,
  q,
  slope: 12,
});
const fx = (patch: (f: FxSettings) => void): FxSettings => {
  const f: FxSettings = JSON.parse(JSON.stringify(DEFAULT_FX));
  patch(f);
  return f;
};

export const ORIGINAL_ID = "original";

export const BUILT_IN_PROFILES: SoundProfile[] = [
  {
    id: ORIGINAL_ID,
    name: "Original",
    builtIn: true,
    blurb: "As mastered: nothing added",
    eq: FLAT_EQ,
    fx: DEFAULT_FX,
  },
  {
    id: "slowed",
    name: "Slowed",
    builtIn: true,
    blurb: "Slower and lower, with a soft room",
    eq: { enabled: true, preamp: 0, bands: [band("lowShelf", 120, 1.5)] },
    fx: fx((f) => {
      f.speed = 0.85;
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.55,
        decay: 2.6,
        damping: 0.5,
        mix: 0.22,
        preDelayMs: 20,
      };
      f.filter = { ...f.filter, enabled: true, highCut: 14000 };
    }),
  },
  {
    id: "dreamcore",
    name: "Dreamcore",
    builtIn: true,
    blurb: "Hazy, wide and far away",
    eq: { enabled: true, preamp: 0, bands: [band("highShelf", 8000, -3)] },
    fx: fx((f) => {
      f.speed = 0.92;
      f.filter = { ...f.filter, enabled: true, lowCut: 60, highCut: 6500 };
      f.saturation = { ...f.saturation, enabled: true, drive: 4, tone: 0.4, mix: 0.6 };
      f.width = { ...f.width, enabled: true, width: 1.4 };
      f.delay = { ...f.delay, enabled: true, timeMs: 380, feedback: 0.3, mix: 0.15, tone: 0.6 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.85,
        decay: 5,
        damping: 0.35,
        mix: 0.4,
        preDelayMs: 30,
      };
    }),
  },
  {
    id: "distant",
    name: "Distant",
    builtIn: true,
    blurb: "Like it's playing in the next room",
    eq: FLAT_EQ,
    fx: fx((f) => {
      f.filter = { ...f.filter, enabled: true, lowCut: 300, highCut: 3500, resonance: 0.9 };
      f.width = { ...f.width, enabled: true, width: 0.7 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.7,
        decay: 3,
        damping: 0.6,
        mix: 0.35,
        preDelayMs: 40,
      };
      f.outputDb = -3;
    }),
  },
  {
    id: "sub-heavy",
    name: "Sub Heavy",
    builtIn: true,
    blurb: "Deep, warm low end",
    eq: {
      enabled: true,
      preamp: 0,
      bands: [band("lowShelf", 90, 7), band("bell", 350, -2, 1)],
    },
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.35, ratio: 3 };
      f.saturation = { ...f.saturation, enabled: true, drive: 6, tone: 0.3, mix: 0.5 };
    }),
  },
  {
    id: "warm",
    name: "Warm",
    builtIn: true,
    blurb: "Rounder, gentler, a touch of tape",
    eq: {
      enabled: true,
      preamp: 0,
      bands: [band("lowShelf", 150, 2), band("highShelf", 9000, -2.5)],
    },
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.2, ratio: 2 };
      f.saturation = { ...f.saturation, enabled: true, drive: 5, tone: 0.35, mix: 0.7 };
    }),
  },
];

/** The old 10-band Simple EQ as Advanced EQ bands (used once, to migrate). */
const GRAPHIC_FREQS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];
export function graphicToPeq(enabled: boolean, preamp: number, gains: number[]): PeqParams {
  const bands: PeqBand[] = [];
  GRAPHIC_FREQS.slice(0, 7).forEach((f, i) => {
    if (Math.abs(gains[i] ?? 0) > 0.05) bands.push(band("bell", f, gains[i], 1));
  });
  const top = (gains.slice(7, 10).reduce((a, b) => a + (b ?? 0), 0) || 0) / 3;
  if (Math.abs(top) > 0.05) bands.push(band("highShelf", 12000, top));
  return { enabled, preamp, bands };
}
