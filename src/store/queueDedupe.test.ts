import { describe, expect, it } from "vitest";
import { dedupeQueue, makeRoom } from "./queueItems";
import type { Track } from "../types";

const t = (path: string) => ({ path, title: path, duration: 1 }) as unknown as Track;

describe("queue de-duplication", () => {
  it("moves a song that is already queued instead of adding it twice", () => {
    const [a, b, c] = [t("a"), t("b"), t("c")];
    const r = makeRoom([a, b, c], 0, [t("c")]);
    expect(r.tracks.map((x) => x.path)).toEqual(["a", "b"]);
    expect(r.currentIndex).toBe(0);
    expect(r.add.map((x) => x.path)).toEqual(["c"]);
  });

  it("never removes or re-adds the song that is playing", () => {
    const [a, b] = [t("a"), t("b")];
    const r = makeRoom([a, b], 1, [t("b"), t("a")]);
    expect(r.tracks.map((x) => x.path)).toEqual(["b"]);
    expect(r.currentIndex).toBe(0);
    expect(r.add.map((x) => x.path)).toEqual(["a"]);
  });

  it("cleans repeats from a saved queue, keeping the current entry", () => {
    const q = ["x", "y", "x", "z", "y", "x"].map(t);
    const r = dedupeQueue(q, 4);
    expect(r.tracks.map((x) => x.path)).toEqual(["x", "y", "z"]);
    expect(r.tracks[r.currentIndex!]).toBe(q[4]);
  });
});
