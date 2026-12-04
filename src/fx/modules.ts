import type { FxModuleKey, FxSettings } from "./types";

/**
 * What the Advanced Sound editor shows for each effect, in processing order. Adding an
 * effect = one entry here (plus its engine processor); the card is generated from it.
 * `more` controls sit behind "More" so each card stays simple.
 */
export interface FxControl {
  key: string;
  label: string;
  min: number;
  max: number;
  /** Log-scaled slider (frequencies, times). */
  log?: boolean;
  more?: boolean;
  fmt: (v: number) => string;
}

export interface FxModule {
  key: FxModuleKey;
  title: string;
  blurb: string;
  controls: FxControl[];
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const hz = (v: number) =>
  v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`;
const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const dB = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`;

export const FX_MODULES: FxModule[] = [
  {
    key: "filter",
    title: "Filter",
    blurb: "Trim the lows or the highs",
    controls: [
      {
        key: "lowCut",
        label: "Low cut",
        min: 20,
        max: 2000,
        log: true,
        fmt: (v) => (v <= 21 ? "Off" : hz(v)),
      },
      {
        key: "highCut",
        label: "High cut",
        min: 1000,
        max: 20000,
        log: true,
        fmt: (v) => (v >= 19900 ? "Off" : hz(v)),
      },
      {
        key: "resonance",
        label: "Resonance",
        min: 0.5,
        max: 4,
        more: true,
        fmt: (v) => v.toFixed(2),
      },
    ],
  },
  {
    key: "compressor",
    title: "Compressor",
    blurb: "Evens out loud and quiet parts",
    controls: [
      { key: "amount", label: "Amount", min: 0, max: 1, fmt: pct },
      {
        key: "ratio",
        label: "Ratio",
        min: 1.2,
        max: 10,
        log: true,
        fmt: (v) => `${v.toFixed(1)}:1`,
      },
      { key: "attackMs", label: "Attack", min: 0.5, max: 100, log: true, more: true, fmt: ms },
      { key: "releaseMs", label: "Release", min: 20, max: 1000, log: true, more: true, fmt: ms },
    ],
  },
  {
    key: "saturation",
    title: "Saturation",
    blurb: "Warmth and grit",
    controls: [
      { key: "drive", label: "Drive", min: 0, max: 24, fmt: dB },
      { key: "mix", label: "Mix", min: 0, max: 1, fmt: pct },
      { key: "tone", label: "Darken", min: 0, max: 1, more: true, fmt: pct },
    ],
  },
  {
    key: "vinyl",
    title: "Vinyl",
    blurb: "Crackle, surface hiss and platter wow",
    controls: [
      { key: "crackle", label: "Crackle", min: 0, max: 1, fmt: pct },
      { key: "noise", label: "Surface noise", min: 0, max: 1, fmt: pct },
      { key: "wow", label: "Wow", min: 0, max: 1, more: true, fmt: pct },
    ],
  },
  {
    key: "width",
    title: "Stereo width",
    blurb: "Narrower or wider (bass stays centred)",
    controls: [{ key: "width", label: "Width", min: 0, max: 2, fmt: pct }],
  },
  {
    key: "pan",
    title: "8D",
    blurb: "The sound circles your head (best on headphones)",
    controls: [
      {
        key: "rate",
        label: "Speed",
        min: 0.02,
        max: 1,
        log: true,
        fmt: (v) => `${(1 / v).toFixed(1)} s / orbit`,
      },
      { key: "depth", label: "Depth", min: 0, max: 1, fmt: pct },
    ],
  },
  {
    key: "delay",
    title: "Delay",
    blurb: "Echoes",
    controls: [
      { key: "timeMs", label: "Time", min: 20, max: 1000, log: true, fmt: ms },
      { key: "feedback", label: "Repeats", min: 0, max: 0.9, fmt: pct },
      { key: "mix", label: "Mix", min: 0, max: 1, fmt: pct },
      { key: "tone", label: "Darken", min: 0, max: 1, more: true, fmt: pct },
    ],
  },
  {
    key: "reverb",
    title: "Reverb",
    blurb: "Room and space",
    controls: [
      { key: "size", label: "Room size", min: 0, max: 1, fmt: pct },
      {
        key: "decay",
        label: "Decay",
        min: 0.2,
        max: 12,
        log: true,
        fmt: (v) => `${v.toFixed(1)} s`,
      },
      { key: "mix", label: "Wet / dry", min: 0, max: 1, fmt: pct },
      { key: "damping", label: "Damping", min: 0, max: 1, more: true, fmt: pct },
      { key: "preDelayMs", label: "Pre-delay", min: 0, max: 250, more: true, fmt: ms },
      { key: "width", label: "Width", min: 0, max: 1, more: true, fmt: pct },
    ],
  },
];

/** Speed: semitones the pitch drops at a speed. */
export const semitones = (speed: number) => 12 * Math.log2(speed);
export const SPEED_MIN = 0.7;
export const SPEED_MAX = 1.5;
export const SLOWED_DEFAULT = 0.85;

export const fmtSpeed = (v: number) =>
  `${Math.round(v * 100)}% · ${v > 1 ? "+" : ""}${semitones(v).toFixed(1)} st`;
export const fmtDb = dB;

/** A module's settings object, read generically. */
export const moduleOf = (fx: FxSettings, key: FxModuleKey) =>
  fx[key] as unknown as Record<string, number | boolean>;
