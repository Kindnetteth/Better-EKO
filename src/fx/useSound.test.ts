import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (cmd === "player_set_replaygain") return { engineDb: null, sealDb: null };
  if (cmd === "loudness_get") return [null];
  return null;
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invoke(...(a as [string, unknown])),
}));

// A minimal localStorage for the node test environment.
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
};

import { useSound, startSound } from "./useSound";
import { BUILT_IN_PROFILES, ORIGINAL_ID, graphicToPeq } from "./profiles";
import { DEFAULT_FX, fxAudible, withDefaults } from "./types";
import { usePlayerStore } from "../store/usePlayerStore";

const fxCalls = () => invoke.mock.calls.filter(([c]) => c === "engine_set_fx");

beforeEach(() => {
  mem.clear();
  invoke.mockClear();
  useSound.setState({
    custom: [],
    activeId: ORIGINAL_ID,
    fx: structuredClone(DEFAULT_FX),
    eq: { enabled: true, preamp: 0, bands: [] },
  });
});

describe("sound profiles", () => {
  it("switching applies the whole profile at once and tells the engine", async () => {
    useSound.getState().apply("slowed");
    const s = useSound.getState();
    const slowed = BUILT_IN_PROFILES.find((p) => p.id === "slowed")!;
    expect(s.activeId).toBe("slowed");
    expect(s.fx).toEqual(slowed.fx);
    expect(s.eq).toEqual(slowed.eq);
    expect(usePlayerStore.getState().peq).toEqual(slowed.eq);
    expect(usePlayerStore.getState().eqMode).toBe("advanced");
    expect(s.edited()).toBe(false);
    expect(fxCalls()[fxCalls().length - 1]?.[1]).toEqual({ fx: slowed.fx });
    expect(usePlayerStore.getState().fxAudible).toBe(true);
  });

  it("edits mark the profile Edited until saved or reverted", () => {
    useSound.getState().apply("tape");
    useSound.getState().setFx((f) => ({ ...f, outputDb: -2 }));
    expect(useSound.getState().edited()).toBe(true);
    useSound.getState().revert();
    expect(useSound.getState().edited()).toBe(false);
    expect(useSound.getState().fx.outputDb).toBe(0);
  });

  it("built-ins are read-only; Save As makes an editable copy", () => {
    useSound.getState().apply("dreamcore");
    useSound.getState().setFx((f) => ({ ...f, speed: 0.8 }));
    useSound.getState().save();
    expect(BUILT_IN_PROFILES.find((p) => p.id === "dreamcore")!.fx.speed).toBe(0.92);
    const id = useSound.getState().saveAs("My dream");
    const s = useSound.getState();
    expect(s.activeId).toBe(id);
    expect(s.active().name).toBe("My dream");
    expect(s.active().fx.speed).toBe(0.8);
    expect(s.edited()).toBe(false);
  });

  it("create, duplicate, rename, save and delete custom profiles", () => {
    const st = useSound.getState;
    const copy = st().duplicate("sub-heavy");
    expect(st().custom.find((p) => p.id === copy)?.name).toBe("Sub Heavy copy");
    st().rename(copy, "Bass");
    expect(st().custom.find((p) => p.id === copy)?.name).toBe("Bass");
    st().apply(copy);
    st().setFx((f) => ({ ...f, outputDb: 3 }));
    st().save();
    expect(st().custom.find((p) => p.id === copy)?.fx.outputDb).toBe(3);
    expect(st().edited()).toBe(false);
    // Deleting the active profile falls back to Original.
    st().remove(copy);
    expect(st().custom).toHaveLength(0);
    expect(st().activeId).toBe(ORIGINAL_ID);
  });

  it("profiles and the live sound survive a restart", () => {
    useSound.getState().apply("next-room");
    useSound.getState().setFx((f) => ({ ...f, outputDb: -8 }));
    const saved = JSON.parse(mem.get("eko.sound.v1")!);
    expect(saved.activeId).toBe("next-room");
    expect(saved.fx.outputDb).toBe(-8);
    // Simulate the next launch.
    useSound.setState({ activeId: ORIGINAL_ID, fx: structuredClone(DEFAULT_FX) });
    const stop = startSound();
    expect(useSound.getState().activeId).toBe("next-room");
    expect(useSound.getState().fx.outputDb).toBe(-8);
    expect(useSound.getState().edited()).toBe(true);
    stop();
  });

  it("Slowed's speed is stored and restored like any other setting", () => {
    useSound.getState().setFx((f) => ({ ...f, speed: 0.78 }));
    expect(fxAudible(useSound.getState().fx)).toBe(true);
    const saved = JSON.parse(mem.get("eko.sound.v1")!);
    expect(saved.fx.speed).toBe(0.78);
  });

  it("cycles through every profile in order", () => {
    useSound.getState().apply(ORIGINAL_ID);
    useSound.getState().cycle(1);
    expect(useSound.getState().activeId).toBe(BUILT_IN_PROFILES[1].id);
    useSound.getState().cycle(-1);
    useSound.getState().cycle(-1);
    expect(useSound.getState().activeId).toBe(BUILT_IN_PROFILES[BUILT_IN_PROFILES.length - 1].id);
  });
});

describe("migration and compatibility", () => {
  it("the first run keeps an old Simple EQ as a 'My EQ' profile", () => {
    usePlayerStore.setState({
      eqMode: "graphic",
      eqEnabled: true,
      preamp: -2,
      gains: [4, 0, 0, -3, 0, 0, 0, 2, 2, 2],
    });
    useSound.setState({ custom: [], activeId: ORIGINAL_ID });
    const stop = startSound();
    const s = useSound.getState();
    expect(s.activeId).toBe("my-eq");
    expect(s.active().name).toBe("My EQ");
    expect(s.eq.preamp).toBe(-2);
    expect(s.eq.bands.map((b) => [b.kind, b.freq, b.gain])).toEqual([
      ["bell", 60, 4],
      ["bell", 600, -3],
      ["highShelf", 12000, 2],
    ]);
    expect(usePlayerStore.getState().eqMode).toBe("advanced");
    stop();
  });

  it("a saved choice of a renamed profile moves to its new version", () => {
    mem.set("eko.sound.v1", JSON.stringify({ custom: [], activeId: "distant", fx: DEFAULT_FX }));
    const stop = startSound();
    expect(useSound.getState().activeId).toBe("next-room");
    expect(useSound.getState().edited()).toBe(false);
    stop();
  });

  it("a flat old EQ doesn't create a profile", () => {
    usePlayerStore.setState({
      eqMode: "graphic",
      eqEnabled: true,
      preamp: 0,
      gains: new Array(10).fill(0),
    });
    const stop = startSound();
    expect(useSound.getState().custom).toHaveLength(0);
    expect(useSound.getState().activeId).toBe(ORIGINAL_ID);
    stop();
  });

  it("profiles saved before a setting existed load with its default", () => {
    const old = { speed: 0.9, reverb: { enabled: true, size: 0.3 } };
    const f = withDefaults(old as never);
    expect(f.speed).toBe(0.9);
    expect(f.reverb.size).toBe(0.3);
    expect(f.reverb.decay).toBe(DEFAULT_FX.reverb.decay);
    expect(f.delay).toEqual(DEFAULT_FX.delay);
    expect(f.keepLoudness).toBe(true);
  });

  it("converts the graphic EQ's top three bands into one high shelf", () => {
    const eq = graphicToPeq(true, 0, [0, 0, 0, 0, 0, 0, 0, 3, 6, 9]);
    expect(eq.bands).toHaveLength(1);
    expect(eq.bands[0]).toMatchObject({ kind: "highShelf", freq: 12000, gain: 6 });
  });
});
