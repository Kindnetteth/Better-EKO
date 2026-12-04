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
/** EQ shape in dB at `hz` (without the automatic headroom preamp). */
const at = (p: SoundProfile, hz: number) => totalResponse({ ...p.eq, preamp: 0 }, [hz], FS)[0];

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

  it("leaves headroom for its boosts so peaks never hit the limiter", () => {
    const grid = Array.from({ length: 400 }, (_, i) => 20 * Math.pow(1000, i / 399));
    for (const p of BUILT_IN_PROFILES) {
      const max = Math.max(...totalResponse(p.eq, grid, FS));
      expect(max, p.id).toBeLessThanOrEqual(0.15);
    }
  });

  it("is grouped in the picker", () => {
    const groups = groupProfiles(BUILT_IN_PROFILES);
    expect(groups.map(([t]) => t)).toEqual([null, "Vibes", "Places", "Devices"]);
    expect(groups.flatMap(([, l]) => l)).toHaveLength(BUILT_IN_PROFILES.length);
  });
});

describe("Places", () => {
  it("Next Room: follows a drywall partition's measured transmission loss", () => {
    const p = get("next-room");
    expect(at(p, 60)).toBeGreaterThan(0); // the kick and bassline carry
    // Mass law: roughly 6 dB more loss per octave through the mids…
    expect(at(p, 250)).toBeLessThan(-6);
    expect(at(p, 500)).toBeLessThan(at(p, 250) - 3);
    expect(at(p, 1000)).toBeLessThan(at(p, 500) - 3);
    // …the coincidence dip near 2.5 kHz leaks a little top back…
    expect(at(p, 2500)).toBeGreaterThan(at(p, 1500));
    // …and the highs are faint, not gone (door gaps, flanking).
    for (const hz of [4000, 8000, 12000]) {
      expect(at(p, hz)).toBeLessThan(-20);
      expect(at(p, hz)).toBeGreaterThan(-35);
    }
    expect(p.fx.width.enabled && p.fx.width.width).toBeLessThanOrEqual(0.3); // near-mono
    expect(p.fx.reverb.enabled).toBe(true);
    expect(p.fx.reverb.damping).toBeGreaterThan(0.7); // a dark, muffled room
    expect(p.fx.outputDb).toBeLessThan(-3); // and it's quieter
  });

  it("In the Car: cabin gain lifts the lows, the cabin soaks the highs, tiny reflections", () => {
    const p = get("car");
    // ~12 dB/octave of cabin gain below the ~80 Hz transfer frequency.
    expect(at(p, 40)).toBeGreaterThan(8);
    expect(at(p, 40) - at(p, 80)).toBeGreaterThan(4);
    expect(Math.abs(at(p, 150))).toBeLessThan(1.5);
    expect(at(p, 250)).toBeLessThan(-1.5);
    expect(at(p, 12000)).toBeLessThan(-2);
    expect(p.fx.reverb.preDelayMs).toBeLessThanOrEqual(5);
    expect(p.fx.reverb.decay).toBeLessThan(0.5);
  });

  it("Festival: big subs, air absorption over distance, slap-back, hard PA compression", () => {
    const p = get("festival");
    expect(at(p, 60)).toBeGreaterThan(4);
    expect(at(p, 2800)).toBeGreaterThan(0);
    // ISO 9613-1 air absorption over ~40 m: ~−4 dB at 8 kHz, worse higher up.
    expect(at(p, 8000)).toBeLessThan(-2.5);
    expect(at(p, 8000)).toBeGreaterThan(-6);
    expect(at(p, 16000)).toBeLessThan(-7);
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
    expect(r.decay).toBeLessThanOrEqual(2.2);
    expect(r.size).toBeGreaterThan(0.8);
    expect(r.preDelayMs).toBeGreaterThanOrEqual(15);
    expect(r.preDelayMs).toBeLessThanOrEqual(30);
    expect(r.width).toBe(1);
  });

  it("Bathroom: small, bright and reflective", () => {
    const p = get("bathroom");
    expect(p.fx.reverb.damping).toBeLessThan(0.2);
    expect(p.fx.reverb.size).toBeLessThan(0.35);
    expect(p.fx.reverb.preDelayMs).toBeLessThanOrEqual(5);
    expect(at(p, 8000)).toBeGreaterThan(0);
  });

  it("Shower: the stall's room modes ring, a short bright tail, the door dulls the top", () => {
    const p = get("shower");
    expect(at(p, 180)).toBeGreaterThan(3.5); // ~c/2L for a 1 m stall
    expect(at(p, 180)).toBeGreaterThan(at(p, 120) + 2);
    expect(at(p, 360)).toBeGreaterThan(at(p, 500));
    expect(at(p, 8000)).toBeLessThan(-3);
    expect(at(p, 8000)).toBeGreaterThan(-9);
    const r = p.fx.reverb;
    expect(r.damping).toBeLessThan(0.2);
    expect(r.size).toBeLessThan(0.2);
    expect(r.preDelayMs).toBeLessThanOrEqual(3);
    expect(r.decay).toBeGreaterThan(0.6);
    expect(r.decay).toBeLessThan(1.5);
  });

  it("Underwater: the lows pass, the rest is muffled to a faint top", () => {
    const p = get("underwater");
    expect(at(p, 120)).toBeGreaterThan(0);
    expect(at(p, 1000)).toBeLessThan(-15);
    expect(at(p, 8000)).toBeLessThan(-25);
    expect(at(p, 8000)).toBeGreaterThan(-35);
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

  it("Old Radio: an AM set's ±3 kHz audio, a small boxy cabinet, mono, saturated", () => {
    const p = get("old-radio");
    expect(at(p, 1000)).toBeGreaterThan(0);
    expect(at(p, 2000)).toBeGreaterThan(-3);
    expect(at(p, 5000)).toBeLessThan(-15);
    expect(at(p, 220)).toBeGreaterThan(at(p, 500));
    expect(at(p, 60)).toBeLessThan(-10);
    expect(at(p, 10000)).toBeLessThan(-30);
    expect(p.fx.width.width).toBe(0);
    expect(p.fx.saturation.drive).toBeGreaterThanOrEqual(10);
  });

  it("Phone Speaker: no bass, a strong upper-mid resonance, near-mono", () => {
    const p = get("phone-speaker");
    expect(at(p, 100)).toBeLessThan(-40);
    expect(at(p, 250)).toBeLessThan(-20);
    expect(at(p, 950)).toBeGreaterThan(1); // the driver's resonance
    expect(at(p, 3200)).toBeGreaterThan(2);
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

  it("Sped Up runs faster and higher; 8D orbits the head", () => {
    expect(get("sped-up").fx.speed).toBeGreaterThan(1.15);
    const d = get("8d").fx;
    expect(d.pan.enabled && d.pan.depth).toBeGreaterThan(0.8);
    expect(1 / d.pan.rate).toBeGreaterThan(5); // a slow orbit, several seconds
  });

  it("Outside the Club: the bass carries through the walls, the rest is gone", () => {
    const p = get("outside-club");
    expect(at(p, 55) - at(p, 1000)).toBeGreaterThan(20);
    expect(at(p, 55) - at(p, 8000)).toBeGreaterThan(30);
    expect(p.fx.outputDb).toBeLessThan(0);
  });

  it("Parking Garage: a long, bright tail with flutter between parallel walls", () => {
    const f = get("parking-garage").fx;
    expect(f.reverb.decay).toBeGreaterThan(2);
    expect(f.reverb.damping).toBeLessThan(0.3);
    expect(f.delay.timeMs).toBeLessThan(80);
  });

  it("Stadium: air absorption over distance, a slap off the far stand, a huge tail", () => {
    const p = get("stadium");
    expect(at(p, 10000) - at(p, 1000)).toBeLessThan(-8);
    expect(p.fx.delay.timeMs).toBeGreaterThan(120);
    expect(p.fx.reverb.size).toBeGreaterThan(0.85);
    expect(p.fx.reverb.preDelayMs).toBeGreaterThan(40);
  });

  it("Vinyl: crackle and wow, a softened top", () => {
    const p = get("vinyl");
    expect(p.fx.vinyl.enabled).toBe(true);
    expect(at(p, 15000)).toBeLessThan(-3);
  });
});
