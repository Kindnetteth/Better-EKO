import { describe, it, expect } from "vitest";
import { BUILT_IN_PROFILES, groupProfiles, type SoundProfile } from "./profiles";
import { totalResponse } from "../audio/peqMath";

/**
 * Each built-in profile must actually do what its name promises. These pin the defining,
 * physical traits of every profile using the same filter maths the engine runs: where the
 * energy is cut or kept, how wide the image is, what kind of space surrounds it.
 */

const FS = 48_000;
const get = (id: string): SoundProfile => {
  const p = BUILT_IN_PROFILES.find((x) => x.id === id);
  if (!p) throw new Error(`no profile ${id}`);
  return p;
};
/** EQ response in dB at `hz`. */
const at = (p: SoundProfile, hz: number) => totalResponse(p.eq, [hz], FS)[0];

describe("every built-in profile", () => {
  it("fits the engine's limits and has a description", () => {
    for (const p of BUILT_IN_PROFILES) {
      expect(p.eq.bands.length, p.id).toBeLessThanOrEqual(8);
      expect(p.blurb, p.id).toBeTruthy();
      for (const b of p.eq.bands) expect(b.freq, p.id).toBeLessThan(FS / 2);
    }
    const ids = BUILT_IN_PROFILES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is grouped in the picker", () => {
    const groups = groupProfiles(BUILT_IN_PROFILES);
    expect(groups.map(([t]) => t)).toEqual([null, "Vibes", "Places", "Devices"]);
    expect(groups.flatMap(([, l]) => l)).toHaveLength(BUILT_IN_PROFILES.length);
  });
});

describe("Places", () => {
  it("Next Room: the wall blocks the highs steeply but lets the bass through", () => {
    const p = get("next-room");
    expect(at(p, 90)).toBeGreaterThan(0); // the kick and bassline carry
    expect(at(p, 1000)).toBeLessThan(-10);
    expect(at(p, 4000)).toBeLessThan(-30); // no cymbals, no air
    expect(p.fx.width.enabled && p.fx.width.width).toBeLessThanOrEqual(0.3); // near-mono
    expect(p.fx.reverb.enabled).toBe(true);
    expect(p.fx.reverb.damping).toBeGreaterThan(0.7); // a dark, muffled room
    expect(p.fx.outputDb).toBeLessThan(-3); // and it's quieter
  });

  it("In the Car: cabin gain lifts the lows, the cabin soaks the highs, tiny reflections", () => {
    const p = get("car");
    expect(at(p, 50)).toBeGreaterThan(5);
    expect(at(p, 160)).toBeGreaterThan(at(p, 450));
    expect(at(p, 12000)).toBeLessThan(-2);
    expect(p.fx.reverb.preDelayMs).toBeLessThanOrEqual(5);
    expect(p.fx.reverb.decay).toBeLessThan(0.5);
  });

  it("Festival: big subs, air absorption over distance, slap-back, hard PA compression", () => {
    const p = get("festival");
    expect(at(p, 60)).toBeGreaterThan(4);
    expect(at(p, 2800)).toBeGreaterThan(0);
    expect(at(p, 12000)).toBeLessThan(-4);
    expect(p.fx.delay.enabled).toBe(true);
    expect(p.fx.delay.timeMs).toBeGreaterThanOrEqual(80);
    expect(p.fx.compressor.ratio).toBeGreaterThanOrEqual(4);
    expect(p.fx.reverb.preDelayMs).toBeGreaterThanOrEqual(40); // far from the stage
  });

  it("Club: sub-heavy with a scooped low-mid", () => {
    const p = get("club");
    expect(at(p, 50)).toBeGreaterThan(6);
    expect(at(p, 300)).toBeLessThan(0);
    expect(p.fx.compressor.enabled).toBe(true);
  });

  it("Concert Hall: a long, wide hall tail with a clear pre-delay", () => {
    const r = get("concert-hall").fx.reverb;
    expect(r.decay).toBeGreaterThanOrEqual(1.8);
    expect(r.decay).toBeLessThanOrEqual(2.8);
    expect(r.size).toBeGreaterThan(0.8);
    expect(r.preDelayMs).toBeGreaterThanOrEqual(20);
    expect(r.width).toBe(1);
  });

  it("Bathroom: small, bright and reflective", () => {
    const p = get("bathroom");
    expect(p.fx.reverb.damping).toBeLessThan(0.2);
    expect(p.fx.reverb.size).toBeLessThan(0.35);
    expect(p.fx.reverb.preDelayMs).toBeLessThanOrEqual(5);
    expect(at(p, 8000)).toBeGreaterThan(0);
  });

  it("Underwater: almost nothing above a few hundred hertz", () => {
    const p = get("underwater");
    expect(at(p, 120)).toBeGreaterThan(0);
    expect(at(p, 1500)).toBeLessThan(-40);
    expect(p.fx.reverb.damping).toBe(1);
  });
});

describe("Devices", () => {
  it("Phone Call: the 300 Hz – 3.4 kHz telephone band, in mono", () => {
    const p = get("phone-call");
    expect(Math.abs(at(p, 1000))).toBeLessThan(4); // the voice band passes
    expect(at(p, 100)).toBeLessThan(-30);
    expect(at(p, 8000)).toBeLessThan(-30);
    expect(p.fx.width.width).toBe(0);
    expect(p.fx.compressor.enabled).toBe(true);
  });

  it("Old Radio: about 150 Hz – 4.5 kHz, mono, saturated", () => {
    const p = get("old-radio");
    expect(at(p, 1000)).toBeGreaterThan(0);
    expect(at(p, 60)).toBeLessThan(-12);
    expect(at(p, 10000)).toBeLessThan(-30);
    expect(p.fx.width.width).toBe(0);
    expect(p.fx.saturation.drive).toBeGreaterThanOrEqual(10);
  });

  it("Phone Speaker: no bass, a strong upper-mid resonance, near-mono", () => {
    const p = get("phone-speaker");
    expect(at(p, 100)).toBeLessThan(-20);
    expect(at(p, 2800)).toBeGreaterThan(at(p, 1000) + 3);
    expect(p.fx.width.width).toBeLessThan(0.3);
  });
});

describe("Vibes", () => {
  it("Tape: a low head bump and a softened top octave, with saturation", () => {
    const p = get("tape");
    expect(at(p, 70)).toBeGreaterThan(1.5);
    expect(at(p, 15000)).toBeLessThan(-2);
    expect(Math.abs(at(p, 1500))).toBeLessThan(1);
    expect(p.fx.saturation.enabled).toBe(true);
  });

  it("Slowed slows down; Original changes nothing", () => {
    expect(get("slowed").fx.speed).toBeLessThan(1);
    const o = get("original");
    expect(o.eq.bands).toHaveLength(0);
    expect(o.fx.speed).toBe(1);
  });
});
