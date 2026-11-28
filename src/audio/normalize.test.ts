import { describe, it, expect, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

import { __test } from "./normalize";
import type { Track } from "../types";

const t = (path: string, album = "A"): Track => ({
  id: path,
  path,
  title: path,
  artist: "X",
  album,
  duration: 200,
  bitrate: null,
  sampleRate: 44100,
  channels: 2,
});

describe("volume normalization gains", () => {
  it("brings loud tracks down to the target", () => {
    __test.measured.set("/m/A/loud.flac", { lufs: -10, truePeakDb: -0.3 });
    const g = __test.computeGains([t("/m/A/loud.flac")], -16).get("/m/A/loud.flac")!;
    expect(g.track).toBe(-6);
  });

  it("raises quiet tracks only as far as the −1 dBTP ceiling allows", () => {
    __test.measured.set("/m/B/quiet.flac", { lufs: -24, truePeakDb: -6 });
    const g = __test.computeGains([t("/m/B/quiet.flac", "B")], -16).get("/m/B/quiet.flac")!;
    // Wanted +8 dB, but the peak would hit −6 + 8 = +2 dBTP: capped at +5.
    expect(g.track).toBe(5);
  });

  it("uses one power-averaged gain for an album", () => {
    __test.measured.set("/m/C/1.flac", { lufs: -10, truePeakDb: -8 });
    __test.measured.set("/m/C/2.flac", { lufs: -20, truePeakDb: -12 });
    const gains = __test.computeGains([t("/m/C/1.flac", "C"), t("/m/C/2.flac", "C")], -16);
    const albumLufs = 10 * Math.log10((10 ** -1 + 10 ** -2) / 2); // ≈ −12.6
    const expected = Math.round((-16 - albumLufs) * 100) / 100;
    expect(gains.get("/m/C/1.flac")!.album).toBe(expected);
    expect(gains.get("/m/C/2.flac")!.album).toBe(expected);
  });

  it("leaves unmeasured tracks alone", () => {
    const g = __test.computeGains([t("/m/D/x.flac", "D")], -16).get("/m/D/x.flac")!;
    expect(g.track).toBeNull();
  });
});
