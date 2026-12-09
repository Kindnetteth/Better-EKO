import type { PeqBand, PeqParams } from "../audio/nativeEngine";

/**
 * Mirrors `eko_core::fx::FxSettings` (camelCase over IPC). The engine sanitizes every value,
 * and missing fields take their defaults on both sides, so older profiles keep loading.
 */
export interface FilterFx {
  enabled: boolean;
  lowCut: number;
  highCut: number;
  resonance: number;
}
export interface CompressorFx {
  enabled: boolean;
  amount: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
}
export interface SaturationFx {
  enabled: boolean;
  drive: number;
  tone: number;
  mix: number;
}
export interface WidthFx {
  enabled: boolean;
  width: number;
}
export interface DelayFx {
  enabled: boolean;
  timeMs: number;
  feedback: number;
  mix: number;
  tone: number;
}
export interface ReverbFx {
  enabled: boolean;
  size: number;
  decay: number;
  damping: number;
  mix: number;
  preDelayMs: number;
  width: number;
}
export interface PanFx {
  enabled: boolean;
  /** Orbits per second. */
  rate: number;
  depth: number;
}
export interface VinylFx {
  enabled: boolean;
  crackle: number;
  noise: number;
  wow: number;
}
export interface FxSettings {
  speed: number;
  /** The Output stage (loudness hold and final gain); off = both bypassed. */
  outputOn: boolean;
  keepLoudness: boolean;
  outputDb: number;
  filter: FilterFx;
  compressor: CompressorFx;
  saturation: SaturationFx;
  width: WidthFx;
  delay: DelayFx;
  reverb: ReverbFx;
  pan: PanFx;
  vinyl: VinylFx;
}

export type FxModuleKey =
  | "filter"
  | "compressor"
  | "saturation"
  | "vinyl"
  | "width"
  | "pan"
  | "delay"
  | "reverb";

export const DEFAULT_FX: FxSettings = {
  speed: 1,
  outputOn: true,
  keepLoudness: true,
  outputDb: 0,
  filter: { enabled: false, lowCut: 20, highCut: 20000, resonance: 0.707 },
  compressor: { enabled: false, amount: 0.4, ratio: 3, attackMs: 15, releaseMs: 180 },
  saturation: { enabled: false, drive: 6, tone: 0.2, mix: 1 },
  width: { enabled: false, width: 1.3 },
  delay: { enabled: false, timeMs: 320, feedback: 0.35, mix: 0.25, tone: 0.4 },
  reverb: {
    enabled: false,
    size: 0.5,
    decay: 2.2,
    damping: 0.45,
    mix: 0.25,
    preDelayMs: 15,
    width: 1,
  },
  pan: { enabled: false, rate: 0.1, depth: 1 },
  vinyl: { enabled: false, crackle: 0.4, noise: 0.5, wow: 0.3 },
};

export const FLAT_EQ: PeqParams = { enabled: true, preamp: 0, bands: [] };

/** Fill in anything missing (profiles saved by older versions). */
export function withDefaults(fx: Partial<FxSettings> | undefined): FxSettings {
  const f = (fx ?? {}) as Partial<FxSettings>;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const mod = <T extends object>(v: unknown, d: T): T =>
    v && typeof v === "object" ? { ...d, ...(v as Partial<T>) } : { ...d };
  return {
    speed: num(f.speed, 1),
    outputOn: typeof f.outputOn === "boolean" ? f.outputOn : true,
    keepLoudness: typeof f.keepLoudness === "boolean" ? f.keepLoudness : true,
    outputDb: num(f.outputDb, 0),
    filter: mod(f.filter, DEFAULT_FX.filter),
    compressor: mod(f.compressor, DEFAULT_FX.compressor),
    saturation: mod(f.saturation, DEFAULT_FX.saturation),
    width: mod(f.width, DEFAULT_FX.width),
    delay: mod(f.delay, DEFAULT_FX.delay),
    reverb: mod(f.reverb, DEFAULT_FX.reverb),
    pan: mod(f.pan, DEFAULT_FX.pan),
    vinyl: mod(f.vinyl, DEFAULT_FX.vinyl),
  };
}

/** Mirrors `FxSettings::audible` in Rust. */
export function fxAudible(f: FxSettings): boolean {
  return (
    Math.abs(f.speed - 1) > 1e-4 ||
    (f.outputOn && Math.abs(f.outputDb) > 1e-3) ||
    f.filter.enabled ||
    f.compressor.enabled ||
    f.saturation.enabled ||
    f.width.enabled ||
    f.delay.enabled ||
    f.reverb.enabled ||
    f.pan.enabled ||
    f.vinyl.enabled
  );
}

/** Mirrors `PeqParams::active` in Rust. */
export function eqAudible(eq: PeqParams): boolean {
  const audible = (b: PeqBand) =>
    b.enabled && (["lowCut", "highCut", "notch"].includes(b.kind) || Math.abs(b.gain) > 1e-3);
  return eq.enabled && (eq.preamp !== 0 || eq.bands.some(audible));
}

/** Deep equality for plain settings objects. */
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
