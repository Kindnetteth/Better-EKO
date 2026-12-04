import { describe, it, expect, vi, beforeEach } from "vitest";

const emitted: [string, unknown][] = [];
const handlers = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string, payload: unknown) => void emitted.push([name, payload]),
  listen: async (name: string, h: (e: { payload: unknown }) => void) => {
    handlers.set(name, h);
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => [] }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
};

import * as V from "./vj";
import { useSettingsStore } from "../../store/useSettingsStore";

const midi = (s: number, a: number, b: number) =>
  handlers.get("midi")!({ payload: [s, a, b] as [number, number, number] });

beforeEach(() => {
  V.setVj(V.defaults());
  V.setLearn(null);
  useSettingsStore.getState().set("vjMidi", {});
  emitted.length = 0;
});

describe("VJ board", () => {
  it("pads toggle, cycle, hold and fire", () => {
    V.pad("invert", true);
    V.pad("invert", false);
    expect(V.vj.invert).toBe(1);
    V.pad("invert", true);
    expect(V.vj.invert).toBe(0);
    for (const want of [1, 2, 3, 0]) {
      V.pad("mirror", true);
      expect(V.vj.mirror).toBe(want);
    }
    V.pad("flash", true);
    expect(V.vj.flash).toBe(1);
    V.pad("flash", false);
    expect(V.vj.flash).toBe(0);
    V.pad("next", true);
    expect(emitted).toContainEqual(["viz-command", "ArrowRight"]);
    // Every change reaches the other windows.
    expect(emitted.some(([n]) => n === "vj-set")).toBe(true);
  });

  it("learns a knob and a pad, then follows them", () => {
    V.startVjSync();
    V.setLearn("zoom");
    midi(0xb0, 21, 10); // CC 21, channel 1
    expect(useSettingsStore.getState().vjMidi).toEqual({ "cc:1:21": "zoom" });
    expect(V.useVj.getState().learn).toBe(""); // still learning, nothing picked
    V.setLearn("strobe");
    midi(0x99, 36, 100); // note 36 on channel 10
    V.setLearn(null);

    midi(0xb0, 21, 127);
    expect(V.vj.zoom).toBeCloseTo(1);
    midi(0xb0, 21, 0);
    expect(V.vj.zoom).toBeCloseTo(-1);
    midi(0x99, 36, 90);
    midi(0x89, 36, 0);
    expect(V.vj.strobe).toBe(1);
    midi(0x99, 36, 90);
    expect(V.vj.strobe).toBe(0);
    // A CC button toggles on its press edge only.
    useSettingsStore.getState().set("vjMidi", { "cc:1:64": "invert" });
    midi(0xb0, 64, 127);
    midi(0xb0, 64, 127);
    midi(0xb0, 64, 0);
    expect(V.vj.invert).toBe(1);
    V.forget("invert");
    expect(useSettingsStore.getState().vjMidi).toEqual({});
  });

  it("bends the preset's per-frame values, and per-point ones after the preset's own", () => {
    const frame = (a: Record<string, number>) => ({
      ...a,
      zoom: 1,
      rot: 0,
      warp: 1,
      decay: 0.9,
      wave_a: 0.5,
      wave_scale: 1,
      seen_bass: a.bass,
    });
    const preset = { frame_eqs: frame, pixel_eqs: "" as const };
    V.hookPreset({ presetEquationRunner: { preset } });
    const vars = { frame: 1, time: 1, bass: 1, bass_att: 1, mid: 1, treb: 1 };
    V.setFx(V.NO_FX);
    // Untouched: exactly the preset's own output.
    expect(preset.frame_eqs({ ...vars })).toMatchObject({ zoom: 1, rot: 0, decay: 0.9 });
    V.setVj({ zoom: 0.5, spin: -1, warp: 2, trails: 1, react: 2, wave: 3 });
    // The picture glides to the new values over a few frames.
    let f = V.frameFx();
    expect(f.z).toBeGreaterThan(1);
    expect(f.z).toBeLessThan(1.05);
    for (let i = 0; i < 80; i++) f = V.frameFx();
    V.setFx(f);
    const o = preset.frame_eqs({ ...vars });
    expect(o.zoom).toBeCloseTo(1.05);
    expect(o.rot).toBeCloseTo(-0.1);
    expect(o.warp).toBeCloseTo(2);
    expect(o.decay).toBeCloseTo(0.997);
    expect(o.seen_bass).toBeCloseTo(2);
    expect(o.wave_a).toBeCloseTo(1);
    expect(o.wave_scale).toBeCloseTo(3);

    // A preset that sets zoom / spin per point: the motion lands after its own.
    const perPoint = {
      frame_eqs: frame,
      pixel_eqs: (a: Record<string, number>) => ({ ...a, zoom: 1.01, rot: 0.02 }),
    };
    V.hookPreset({ presetEquationRunner: { preset: perPoint } });
    expect(perPoint.frame_eqs({ ...vars }).zoom).toBe(1); // not twice
    const pt = (perPoint.pixel_eqs as (a: Record<string, number>) => Record<string, number>)({});
    expect(pt.zoom).toBeCloseTo(1.01 * 1.05);
    expect(pt.rot).toBeCloseTo(0.02 - 0.1);
  });

  it("colours with a CSS filter only when touched", () => {
    expect(V.cssFilter(V.defaults())).toBe("");
    expect(V.cssFilter({ ...V.defaults(), hue: 90, invert: 1 })).toBe(
      "hue-rotate(90deg) invert(1)",
    );
  });

  it("hears beats in a kick pattern and holds a steady tempo", () => {
    V.resetTempo();
    const at0 = V.beat.count;
    // 126 BPM with some timing wobble, an off-beat hat now and then, one missed kick.
    const period = 60 / 126;
    let t = 0;
    for (let f = 0; f < 60 * 16; f++) {
      t = f / 60;
      const sinceKick = t % period;
      const bar = Math.floor(t / period);
      let bass = 0.8 + 0.05 * Math.sin(f);
      if (sinceKick < 0.03 && bar !== 9) bass = 2.2;
      if (Math.abs(sinceKick - period / 2) < 0.016 && bar % 3 === 0) bass = 1.6;
      V.detectBeat(bass, t);
    }
    expect(V.beat.count - at0).toBeGreaterThanOrEqual(25);
    expect(Math.round(V.beat.bpm)).toBeGreaterThanOrEqual(125);
    expect(Math.round(V.beat.bpm)).toBeLessThanOrEqual(127);
  });

  it("Beat Flash and Kick hit on the beat; Strobe flashes fast and steady", () => {
    V.setVj({ ...V.defaults(), beatflash: 1, kick: 1 });
    const b = V.beat.at;
    let f = V.frameFx(b + 0.01);
    expect(f.l).toBeGreaterThan(0.9);
    expect(f.k).toMatch(/scale\(1\.0[5-7]/);
    f = V.frameFx(b + 0.4);
    expect(f.l).toBe(0);
    expect(f.k).toBe("");
    // Strobe: count the flashes over one second.
    V.setVj({ ...V.defaults(), strobe: 1 });
    let flashes = 0;
    let was = false;
    for (let i = 0; i < 240; i++) {
      const on = V.frameFx(b + 1 + i / 240).l > 0.5;
      if (on && !was) flashes++;
      was = on;
    }
    expect(flashes).toBeGreaterThanOrEqual(6);
    expect(flashes).toBeLessThanOrEqual(17);
  });

  it("flash snaps on and fades out when let go", () => {
    V.setVj(V.defaults());
    V.pad("flash", true);
    expect(V.frameFx().l).toBe(1);
    V.pad("flash", false);
    const a = V.frameFx().l;
    expect(a).toBeGreaterThan(0.5);
    expect(a).toBeLessThan(1);
    for (let i = 0; i < 30; i++) V.frameFx();
    expect(V.frameFx().l).toBe(0);
  });

  it("Shake moves the whole screen", () => {
    V.setVj({ ...V.defaults(), shake: 1 });
    for (let i = 0; i < 30; i++) V.frameFx();
    expect(V.frameFx(3.21).k).toMatch(/translate\(.+\) scale/);
  });
});
