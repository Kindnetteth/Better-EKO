import type { PeqBand, PeqParams } from "../audio/nativeEngine";
import { DEFAULT_FX, FLAT_EQ, type FxSettings } from "./types";

/** A sound profile: the whole chain, EQ included. */
export interface SoundProfile {
  id: string;
  name: string;
  /** Shipped with EKO; read-only (duplicate it to change it). */
  builtIn?: boolean;
  /** Heading in the picker. */
  group?: "Vibes" | "Places" | "Devices";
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
/** A steep cut (12 / 24 / 48 dB per octave). */
const cut = (kind: "lowCut" | "highCut", freq: number, slope: 12 | 24 | 48): PeqBand => ({
  enabled: true,
  kind,
  freq,
  gain: 0,
  q: 0.71,
  slope,
});
const eq = (...bands: PeqBand[]): PeqParams => ({ enabled: true, preamp: 0, bands });
const fx = (patch: (f: FxSettings) => void): FxSettings => {
  const f: FxSettings = JSON.parse(JSON.stringify(DEFAULT_FX));
  patch(f);
  return f;
};

export const ORIGINAL_ID = "original";

/**
 * Built-in profiles. Each models what a real place or device does to sound — the EQ carries
 * the frequency response (steep cuts where physics is steep), the effects carry the space,
 * the speaker and the level. `profiles.test.ts` pins each one's defining traits.
 */
export const BUILT_IN_PROFILES: SoundProfile[] = [
  {
    id: ORIGINAL_ID,
    name: "Original",
    builtIn: true,
    blurb: "As mastered: nothing added",
    eq: FLAT_EQ,
    fx: DEFAULT_FX,
  },

  // ── Vibes ──
  {
    id: "slowed",
    name: "Slowed",
    builtIn: true,
    group: "Vibes",
    blurb: "Slower and lower, with a soft room",
    eq: eq(band("lowShelf", 120, 1.5)),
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
    group: "Vibes",
    blurb: "Hazy, wide and far away",
    eq: eq(band("highShelf", 8000, -3)),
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
    id: "sub-heavy",
    name: "Sub Heavy",
    builtIn: true,
    group: "Vibes",
    blurb: "Deep, warm low end",
    eq: eq(band("lowShelf", 90, 7), band("bell", 350, -2, 1)),
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.35, ratio: 3 };
      f.saturation = { ...f.saturation, enabled: true, drive: 6, tone: 0.3, mix: 0.5 };
    }),
  },
  {
    // A tape machine: the low "head bump", the gentle loss of the top octave, soft
    // saturation and the slow, even squeeze of tape compression.
    id: "tape",
    name: "Tape",
    builtIn: true,
    group: "Vibes",
    blurb: "Warm cassette / reel-to-reel character",
    eq: eq(
      band("bell", 70, 2.5, 1.1),
      band("bell", 200, 1, 0.8),
      band("highShelf", 11000, -4, 0.6),
    ),
    fx: fx((f) => {
      f.saturation = { ...f.saturation, enabled: true, drive: 8, tone: 0.3, mix: 0.75 };
      f.compressor = {
        ...f.compressor,
        enabled: true,
        amount: 0.2,
        ratio: 2,
        attackMs: 30,
        releaseMs: 300,
      };
      f.width = { ...f.width, enabled: true, width: 0.92 };
    }),
  },

  // ── Places ──
  {
    // Through a wall: drywall and doors block the highs steeply but let the bass through
    // (you hear the kick and the bassline, not the cymbals). The music lives in the other
    // room's reverb, collapsed to near-mono by the wall, and it's quieter.
    id: "next-room",
    name: "Next Room",
    builtIn: true,
    group: "Places",
    blurb: "Playing on the other side of the wall",
    eq: eq(cut("highCut", 420, 24), band("bell", 90, 3, 0.9), cut("lowCut", 32, 24)),
    fx: fx((f) => {
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.55,
        decay: 0.9,
        damping: 0.85,
        mix: 0.35,
        preDelayMs: 8,
        width: 0.4,
      };
      f.width = { ...f.width, enabled: true, width: 0.2 };
      f.outputDb = -5;
    }),
  },
  {
    // A car cabin: the small sealed space adds big low-end "cabin gain", door panels add a
    // low-mid boom, seats and the headliner soak up the top, the reflections arrive within a
    // few milliseconds, and door speakers distort a little when pushed.
    id: "car",
    name: "In the Car",
    builtIn: true,
    group: "Places",
    blurb: "Car stereo, windows up",
    eq: eq(
      cut("lowCut", 28, 24),
      band("lowShelf", 70, 7, 0.7),
      band("bell", 160, 2.5, 1.2),
      band("bell", 450, -2.5, 1),
      band("bell", 2500, 1.5, 1),
      band("highShelf", 9000, -4, 0.7),
    ),
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.25, ratio: 2.5 };
      f.saturation = { ...f.saturation, enabled: true, drive: 4, tone: 0.3, mix: 0.35 };
      f.width = { ...f.width, enabled: true, width: 0.8 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.05,
        decay: 0.25,
        damping: 0.4,
        mix: 0.12,
        preDelayMs: 2,
        width: 0.6,
      };
    }),
  },
  {
    // Out in the crowd at an open-air festival: a big, hard-compressed PA with heavy subs and
    // a pushed upper-mid "presence", the air soaking up the treble over ~40 m, a slap-back
    // off the stage and structures, and a short, wide open-air tail.
    id: "festival",
    name: "Festival",
    builtIn: true,
    group: "Places",
    blurb: "Out in the crowd at an open-air stage",
    eq: eq(
      cut("lowCut", 30, 24),
      band("lowShelf", 110, 6, 0.7),
      band("bell", 250, -2, 1),
      band("bell", 2800, 2, 0.8),
      band("highShelf", 6000, -6, 0.6),
    ),
    fx: fx((f) => {
      f.compressor = {
        ...f.compressor,
        enabled: true,
        amount: 0.6,
        ratio: 4,
        attackMs: 10,
        releaseMs: 150,
      };
      f.saturation = { ...f.saturation, enabled: true, drive: 7, tone: 0.4, mix: 0.5 };
      f.width = { ...f.width, enabled: true, width: 1.15 };
      f.delay = { ...f.delay, enabled: true, timeMs: 140, feedback: 0.1, mix: 0.1, tone: 0.7 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.9,
        decay: 1.6,
        damping: 0.75,
        mix: 0.2,
        preDelayMs: 70,
      };
    }),
  },
  {
    // A club: a sub-heavy system, scooped low mids, a hard limiter on the rig, and a
    // medium, fairly dead room.
    id: "club",
    name: "Club",
    builtIn: true,
    group: "Places",
    blurb: "On the dance floor",
    eq: eq(
      cut("lowCut", 25, 24),
      band("lowShelf", 95, 8, 0.7),
      band("bell", 300, -3, 1),
      band("bell", 3500, 2, 1),
      band("highShelf", 12000, -2, 0.7),
    ),
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.5, ratio: 4 };
      f.saturation = { ...f.saturation, enabled: true, drive: 8, tone: 0.3, mix: 0.5 };
      f.width = { ...f.width, enabled: true, width: 1.1 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.5,
        decay: 1.2,
        damping: 0.6,
        mix: 0.14,
        preDelayMs: 15,
      };
    }),
  },
  {
    // A seat mid-hall in a concert hall: a long (~2.3 s), even, wide reverb with a clear
    // pre-delay, the hall's warmth, and the air dulling the very top.
    id: "concert-hall",
    name: "Concert Hall",
    builtIn: true,
    group: "Places",
    blurb: "A good seat in a big hall",
    eq: eq(band("bell", 250, 1, 0.7), band("highShelf", 7000, -2.5, 0.7)),
    fx: fx((f) => {
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.95,
        decay: 2.3,
        damping: 0.5,
        mix: 0.32,
        preDelayMs: 28,
        width: 1,
      };
    }),
  },
  {
    // A tiled bathroom: hard surfaces barely absorb anything (no damping, bright), the room is
    // small (short pre-delay, dense reflections) and one low-mid room mode rings.
    id: "bathroom",
    name: "Bathroom",
    builtIn: true,
    group: "Places",
    blurb: "Phone on the sink, tiles everywhere",
    eq: eq(band("bell", 250, 2.5, 1.4), band("highShelf", 6000, 1.5, 0.7)),
    fx: fx((f) => {
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.22,
        decay: 1.3,
        damping: 0.08,
        mix: 0.38,
        preDelayMs: 3,
        width: 0.8,
      };
    }),
  },
  {
    // Underwater: water carries little above a few hundred hertz to your ears, so only a
    // dark, muffled body remains, smeared by a dense, fully damped wash.
    id: "underwater",
    name: "Underwater",
    builtIn: true,
    group: "Places",
    blurb: "Heard from under the surface",
    eq: eq(cut("highCut", 380, 48), band("bell", 120, 3, 0.9)),
    fx: fx((f) => {
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.7,
        decay: 2.2,
        damping: 1,
        mix: 0.45,
        preDelayMs: 10,
        width: 0.6,
      };
      f.width = { ...f.width, enabled: true, width: 0.5 };
      f.outputDb = -2;
    }),
  },

  // ── Devices ──
  {
    // A phone call: the classic narrowband voice channel (300 Hz – 3.4 kHz, mono), the
    // handset's presence peak, aggressive gain control and codec grit.
    id: "phone-call",
    name: "Phone Call",
    builtIn: true,
    group: "Devices",
    blurb: "Down a phone line",
    eq: eq(cut("lowCut", 300, 48), cut("highCut", 3400, 48), band("bell", 1500, 2, 0.8)),
    fx: fx((f) => {
      f.width = { ...f.width, enabled: true, width: 0 };
      f.compressor = {
        ...f.compressor,
        enabled: true,
        amount: 0.6,
        ratio: 6,
        attackMs: 2,
        releaseMs: 80,
      };
      f.saturation = { ...f.saturation, enabled: true, drive: 12, tone: 0.2, mix: 0.7 };
    }),
  },
  {
    // An old AM radio: about 150 Hz – 4.5 kHz, mono, a boxy cabinet resonance, tube
    // saturation, broadcast compression and a tiny cabinet ring.
    id: "old-radio",
    name: "Old Radio",
    builtIn: true,
    group: "Devices",
    blurb: "An AM set from the 1940s",
    eq: eq(
      cut("lowCut", 150, 24),
      cut("highCut", 4500, 48),
      band("bell", 1000, 3, 0.9),
      band("bell", 400, 2, 1),
    ),
    fx: fx((f) => {
      f.width = { ...f.width, enabled: true, width: 0 };
      f.saturation = { ...f.saturation, enabled: true, drive: 14, tone: 0.4, mix: 0.8 };
      f.compressor = { ...f.compressor, enabled: true, amount: 0.5, ratio: 4 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.1,
        decay: 0.3,
        damping: 0.5,
        mix: 0.08,
        preDelayMs: 1,
        width: 0,
      };
    }),
  },
  {
    // A phone's own speaker: a tiny driver with no bass below ~450 Hz, a strong resonance
    // around 2.8 kHz, near-mono, and the phone's limiter working hard.
    id: "phone-speaker",
    name: "Phone Speaker",
    builtIn: true,
    group: "Devices",
    blurb: "Playing out of a phone",
    eq: eq(
      cut("lowCut", 450, 24),
      band("bell", 2800, 5, 1),
      band("bell", 1000, -1, 1),
      cut("highCut", 11000, 12),
    ),
    fx: fx((f) => {
      f.width = { ...f.width, enabled: true, width: 0.15 };
      f.compressor = { ...f.compressor, enabled: true, amount: 0.45, ratio: 4 };
      f.saturation = { ...f.saturation, enabled: true, drive: 5, tone: 0.2, mix: 0.4 };
    }),
  },
];

/** Profiles in picker order, under their headings (`null` = no heading, e.g. Original). */
export function groupProfiles(all: SoundProfile[]): [string | null, SoundProfile[]][] {
  const groups: [string | null, SoundProfile[]][] = [
    [null, all.filter((p) => p.builtIn && !p.group)],
    ["Vibes", all.filter((p) => p.group === "Vibes")],
    ["Places", all.filter((p) => p.group === "Places")],
    ["Devices", all.filter((p) => p.group === "Devices")],
    ["Your profiles", all.filter((p) => !p.builtIn)],
  ];
  return groups.filter(([, list]) => list.length > 0);
}

/** Profiles that were renamed, so a saved choice still finds its profile. */
export const RENAMED_PROFILES: Record<string, string> = { distant: "next-room", warm: "tape" };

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
