import { describe, it, expect } from "vitest";
import { totalResponse } from "./peqMath";
import type { PeqBand } from "./nativeEngine";

const band = (
  kind: PeqBand["kind"],
  freq: number,
  gain: number,
  q: number,
  slope: 12 | 24 | 48 = 12,
): PeqBand => ({
  enabled: true,
  kind,
  freq,
  gain,
  q,
  slope,
});

// Same reference values as the Rust tests in crates/eko-core/src/peq.rs.
describe("advanced EQ curve math mirrors the engine", () => {
  it("a bell peaks at its gain and frequency", () => {
    const [at, lo, hi] = totalResponse(
      { enabled: true, preamp: 0, bands: [band("bell", 1000, 6, 1)] },
      [1000, 100, 10000],
      48000,
    );
    expect(Math.abs(at - 6)).toBeLessThan(0.01);
    expect(Math.abs(lo)).toBeLessThan(0.5);
    expect(Math.abs(hi)).toBeLessThan(0.5);
  });

  it("cuts are Butterworth: -3 dB corner, ~6 dB/oct per order", () => {
    for (const [slope, perOct] of [
      [12, 12.3],
      [24, 24.1],
      [48, 48.2],
    ] as const) {
      const [corner, twoDown, pass] = totalResponse(
        { enabled: true, preamp: 0, bands: [band("lowCut", 1000, 0, Math.SQRT1_2, slope)] },
        [1000, 250, 10000],
        96000,
      );
      expect(Math.abs(corner + 3.01)).toBeLessThan(0.15);
      expect(Math.abs(twoDown + 2 * perOct)).toBeLessThan(2);
      expect(Math.abs(pass)).toBeLessThan(0.1);
    }
  });

  it("is flat when the EQ is off, and includes the preamp", () => {
    const off = totalResponse(
      { enabled: false, preamp: 3, bands: [band("bell", 1000, 6, 1)] },
      [1000],
      48000,
    );
    expect(off[0]).toBe(0);
    const pre = totalResponse({ enabled: true, preamp: -2, bands: [] }, [1000], 48000);
    expect(pre[0]).toBe(-2);
  });
});
