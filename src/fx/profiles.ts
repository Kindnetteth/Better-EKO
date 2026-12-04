import type { PeqBand, PeqParams } from "../audio/nativeEngine";
import { DEFAULT_FX, FLAT_EQ, type FxSettings } from "./types";
import { totalResponse } from "../audio/peqMath";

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
/** Log-spaced 20 Hz – 20 kHz, for finding an EQ's biggest boost. */
const GRID = Array.from({ length: 160 }, (_, i) => 20 * Math.pow(1000, i / 159));
/**
 * An EQ with automatic headroom: the preamp cuts by the curve's largest boost, so a boost
 * never clips; Keep loudness then brings the profile back up to the original's loudness
 * (through the look-ahead limiter), so profiles don't just sound quieter.
 */
const eq = (...bands: PeqBand[]): PeqParams => {
  const peak = Math.max(0, ...totalResponse({ enabled: true, preamp: 0, bands }, GRID, 48_000));
  return { enabled: true, preamp: -Math.round(peak * 10) / 10, bands };
};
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
      band("bell", 65, 2.5, 1.1),
      band("bell", 200, 1, 0.8),
      band("highShelf", 10000, -5, 0.6),
      cut("highCut", 16000, 12),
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

  {
    // Nightcore / "sped up": the whole track faster and higher together (+25% ≈ +3.9
    // semitones), with a little extra snap in the lows and air on top, as the edits do.
    id: "sped-up",
    name: "Sped Up",
    builtIn: true,
    group: "Vibes",
    blurb: "Nightcore: faster, higher and brighter",
    eq: eq(band("lowShelf", 90, 2), band("highShelf", 9000, 2.5)),
    fx: fx((f) => {
      f.speed = 1.25;
      f.compressor = { ...f.compressor, enabled: true, amount: 0.2, ratio: 2.5 };
    }),
  },
  {
    // 8D audio: the centre of the mix circling you, rendered binaurally from a measured
    // Neumann KU100 head — its pinna and head-shadow shaping at every angle, the arrival
    // difference between the ears, and Blauert's directional bands (more ~500 Hz / 4 kHz
    // in front, ~1 kHz / 10 kHz behind) to make front and back unmistakable — in a still
    // room whose early reflections move with it, and a short tail outside your head.
    id: "8d",
    name: "8D Audio",
    builtIn: true,
    group: "Vibes",
    blurb: "Circles around your head (use headphones)",
    eq: FLAT_EQ,
    fx: fx((f) => {
      f.pan = { enabled: true, rate: 0.1, depth: 1 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.45,
        decay: 1.2,
        damping: 0.5,
        mix: 0.16,
        preDelayMs: 18,
        width: 1,
      };
    }),
  },

  // ── Places ──
  {
    // Through a wall, following measured transmission loss of a stud-and-drywall partition:
    // the wall's mass blocks ~6 dB more per octave above ~150 Hz, but the double-wall
    // resonance lets the 60–80 Hz bass through, the board's coincidence dip near 2.5 kHz
    // leaks a little top back, and the door gap keeps a faint high floor (−20 to −30 dB) —
    // you still catch the hats and vocals, dulled. It's quieter, and the room you're in
    // adds its own short, dark reflections.
    id: "next-room",
    name: "Next Room",
    builtIn: true,
    group: "Places",
    blurb: "Playing on the other side of the wall",
    eq: eq(
      cut("lowCut", 30, 24),
      band("bell", 70, 4, 1.2),
      band("highShelf", 200, -14, 0.6),
      band("highShelf", 900, -10, 0.6),
      band("bell", 2500, 5, 1.4),
      band("highShelf", 6000, -6, 0.6),
    ),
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
    // A car cabin: below its transfer frequency (~80 Hz in a sedan) the sealed cabin adds
    // ~12 dB/octave of "cabin gain" (+9 dB by 40 Hz); door cavities dip the low mids, the
    // windscreen lifts the upper mids, off-axis tweeters and the headliner soften the top,
    // reflections arrive within 1–3 ms, and door speakers distort a little when pushed.
    id: "car",
    name: "In the Car",
    builtIn: true,
    group: "Places",
    blurb: "Car stereo, windows up",
    eq: eq(
      cut("lowCut", 25, 24),
      band("lowShelf", 80, 10, 0.9),
      band("bell", 250, -3, 1),
      band("bell", 1500, -1.5, 1),
      band("bell", 3000, 2, 1.2),
      band("highShelf", 8000, -4, 0.7),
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
    // ~40 m from an open-air PA: a sub-heavy, hard-compressed rig with an upper-mid push;
    // air absorption (ISO 9613-1, 20 °C / 50 % RH: ~0.1 dB/m at 8 kHz) takes −4 dB at 8 kHz
    // and −9 dB at 16 kHz; a slap-back off the stage roof; no room, so only a faint tail.
    id: "festival",
    name: "Festival",
    builtIn: true,
    group: "Places",
    blurb: "Out in the crowd at an open-air stage",
    eq: eq(
      cut("lowCut", 30, 24),
      band("lowShelf", 100, 8, 0.8),
      band("bell", 300, -2.5, 1),
      band("bell", 2800, 2, 0.9),
      band("highShelf", 7000, -5, 0.7),
      band("highShelf", 13000, -6, 0.7),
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
        decay: 1.4,
        damping: 0.75,
        mix: 0.12,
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
        decay: 0.8,
        damping: 0.6,
        mix: 0.14,
        preDelayMs: 15,
      };
    }),
  },
  {
    // A seat mid-hall in a great shoebox hall (Musikverein / Boston class): ~2.0 s midband
    // reverb, a bass ratio over 1.1 (warmth), the top decaying faster, an initial time gap
    // around 20–25 ms, and you sit near the critical distance — about as much hall as stage.
    id: "concert-hall",
    name: "Concert Hall",
    builtIn: true,
    group: "Places",
    blurb: "A good seat in a big hall",
    eq: eq(band("lowShelf", 200, 1.5, 0.7), band("highShelf", 7000, -2.5, 0.7)),
    fx: fx((f) => {
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.95,
        decay: 2,
        damping: 0.45,
        mix: 0.4,
        preDelayMs: 22,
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
    // Inside a tiled shower stall (~0.9 × 1 × 2.2 m), the phone outside on the sink. The
    // stall's axial modes ring at c/2L: ~78 Hz (height), ~170–190 Hz (walls) and their
    // ~360 Hz harmonics — the "shower boost". Tile and glass absorb almost nothing, so the
    // tail is short (~1 s) but bright and very dense, with reflections every 2–3 ms. The
    // curtain / glass door between you and the phone dulls the top a little.
    id: "shower",
    name: "Shower",
    builtIn: true,
    group: "Places",
    blurb: "In the shower, phone on the sink",
    eq: eq(
      cut("lowCut", 45, 24),
      band("bell", 78, 2, 3),
      band("bell", 180, 4.5, 2),
      band("bell", 360, 2.5, 2.5),
      band("highShelf", 2500, -6, 0.7),
    ),
    fx: fx((f) => {
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.12,
        decay: 1,
        damping: 0.1,
        mix: 0.45,
        preDelayMs: 2,
        width: 0.7,
      };
      f.width = { ...f.width, enabled: true, width: 0.5 };
    }),
  },
  {
    // Under the surface: the air–water boundary and your water-filled ear canal pass the low
    // end but take ~6 dB more per octave above ~300 Hz, settling to a faint, bone-conducted
    // top ~30 dB down — muffled, not silent — smeared by a dense, fully damped wash.
    id: "underwater",
    name: "Underwater",
    builtIn: true,
    group: "Places",
    blurb: "Heard from under the surface",
    eq: eq(
      band("bell", 150, 3, 0.9),
      band("highShelf", 350, -18, 0.6),
      band("highShelf", 1800, -12, 0.6),
    ),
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
    }),
  },

  {
    // Outside the club: the building's walls pass the kick and bass and little else (a
    // brick façade loses 40–50 dB above 1 kHz), a door leaks some upper mids, and the
    // street adds short, dark reflections off the buildings around you.
    id: "outside-club",
    name: "Outside the Club",
    builtIn: true,
    group: "Places",
    blurb: "Queuing on the street, the bass through the walls",
    eq: eq(
      cut("lowCut", 30, 24),
      band("bell", 55, 5, 1),
      band("highShelf", 150, -16, 0.6),
      band("highShelf", 700, -12, 0.6),
      band("bell", 1800, 4, 1.5),
      band("highShelf", 5000, -8, 0.6),
    ),
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.5, ratio: 4 };
      f.width = { ...f.width, enabled: true, width: 0.3 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.4,
        decay: 1,
        damping: 0.7,
        mix: 0.25,
        preDelayMs: 20,
        width: 0.8,
      };
      f.outputDb = -6;
    }),
  },
  {
    // A parking garage / concrete stairwell: hard parallel surfaces, almost no absorption,
    // so a long bright tail (2.5–3 s) with a flutter echo between walls ~5 m apart (28 ms); concrete
    // swallows a little of the very top and the lowest bass doesn't build up in the open.
    id: "parking-garage",
    name: "Parking Garage",
    builtIn: true,
    group: "Places",
    blurb: "Concrete stairwell: long, bright and fluttery",
    eq: eq(cut("lowCut", 60, 12), band("bell", 2500, 2, 1), band("highShelf", 10000, -2)),
    fx: fx((f) => {
      f.delay = { ...f.delay, enabled: true, timeMs: 28, feedback: 0.5, mix: 0.12, tone: 0.75 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.7,
        decay: 2.8,
        damping: 0.15,
        mix: 0.35,
        preDelayMs: 12,
        width: 0.9,
      };
    }),
  },
  {
    // A stadium: a PA heard from the stands — air absorption over 60–100 m eats the top,
    // the subs carry, the far stand returns a ~180 ms slap, the bowl a huge, wide tail.
    id: "stadium",
    name: "Stadium",
    builtIn: true,
    group: "Places",
    blurb: "From the stands: huge, wide, with a slap off the far side",
    eq: eq(
      cut("lowCut", 35, 24),
      band("lowShelf", 100, 3),
      band("highShelf", 4000, -4),
      band("highShelf", 9000, -8),
      cut("highCut", 14000, 24),
    ),
    fx: fx((f) => {
      f.compressor = { ...f.compressor, enabled: true, amount: 0.35, ratio: 3 };
      f.width = { ...f.width, enabled: true, width: 1.2 };
      f.delay = { ...f.delay, enabled: true, timeMs: 180, feedback: 0.2, mix: 0.18, tone: 0.3 };
      f.reverb = {
        ...f.reverb,
        enabled: true,
        size: 0.95,
        decay: 3.5,
        damping: 0.6,
        mix: 0.3,
        preDelayMs: 60,
        width: 1,
      };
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
    eq: eq(cut("lowCut", 300, 24), cut("highCut", 3400, 48), band("bell", 1800, 2, 0.8)),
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
    // A mass-market AM set: the IF transformers pass about ±3 kHz, so the audio is flat to
    // ~2.5 kHz and gone by 5 kHz; a small speaker in a wooden cabinet gives up the bass below
    // ~130 Hz with a boxy boom around 220 Hz; mono, tube saturation, broadcast compression.
    id: "old-radio",
    name: "Old Radio",
    builtIn: true,
    group: "Devices",
    blurb: "An AM set from the 1940s",
    eq: eq(
      cut("lowCut", 130, 12),
      band("bell", 220, 3.5, 1.4),
      band("bell", 1000, 2, 0.9),
      cut("highCut", 3000, 24),
      cut("highCut", 4200, 12),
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
    // A phone's own speaker: a micro-driver resonating near 1 kHz, its output falling fast
    // below (an excursion-protecting high-pass at ~550 Hz), a bright 3 kHz port/grille peak,
    // near-mono, and the phone's limiter working hard.
    id: "phone-speaker",
    name: "Phone Speaker",
    builtIn: true,
    group: "Devices",
    blurb: "Playing out of a phone",
    eq: eq(
      cut("lowCut", 550, 24),
      band("bell", 950, 3, 1.4),
      band("bell", 3200, 4, 1.2),
      cut("highCut", 15000, 12),
    ),
    fx: fx((f) => {
      f.width = { ...f.width, enabled: true, width: 0.15 };
      f.compressor = { ...f.compressor, enabled: true, amount: 0.45, ratio: 4 };
      f.saturation = { ...f.saturation, enabled: true, drive: 5, tone: 0.2, mix: 0.4 };
    }),
  },
  {
    // A record: surface crackle and hiss, the platter's slow wow, the RIAA chain's warm
    // lows and softened top, a little cartridge saturation and ~25 dB channel separation.
    id: "vinyl",
    name: "Vinyl",
    builtIn: true,
    group: "Devices",
    blurb: "A record on a turntable: crackle, warmth and wow",
    eq: eq(
      band("lowShelf", 150, 1.5),
      band("bell", 3000, -1, 1),
      band("highShelf", 12000, -3),
      cut("highCut", 16000, 12),
    ),
    fx: fx((f) => {
      f.saturation = { ...f.saturation, enabled: true, drive: 3, tone: 0.3, mix: 0.3 };
      f.width = { ...f.width, enabled: true, width: 0.85 };
      f.vinyl = { enabled: true, crackle: 0.4, noise: 0.5, wow: 0.3 };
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
export const RENAMED_PROFILES: Record<string, string> = {
  distant: "next-room",
  warm: "tape",
  "8d-binaural": "8d",
};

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
