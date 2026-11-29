import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (cmd === "export_song") return 5;
  if (cmd === "player_set_replaygain") return { engineDb: null, sealDb: null };
  if (cmd === "loudness_get") return [null];
  return null;
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invoke(...(a as [string, unknown])),
}));
let handler: ((e: { payload: unknown }) => void) | null = null;
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, h: (e: { payload: unknown }) => void) => {
    handler = h;
    return () => {};
  },
}));
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
};

import { useExport, soundName, startExportEvents } from "./useExport";
import { useSound } from "./useSound";
import { usePlayerStore } from "../store/usePlayerStore";
import type { Track } from "../types";

const song = {
  id: "a",
  path: "/music/Song.flac",
  title: "Song",
  artist: "Artist",
  album: "Album",
  duration: 200,
} as unknown as Track;

beforeEach(() => {
  invoke.mockClear();
  useExport.setState({ track: null, jobs: [] });
  usePlayerStore.setState({ tracks: [song], currentIndex: 0 });
  useSound.getState().apply("original");
});

describe("export", () => {
  it("names the sound: nothing for Original, the profile, or 'edited'", () => {
    expect(soundName()).toBe("");
    useSound.getState().apply("slowed");
    expect(soundName()).toBe("Slowed");
    useSound.getState().setFx((f) => ({ ...f, outputDb: -1 }));
    expect(soundName()).toBe("Slowed edited");
  });

  it("opens for the playing song and sends the exact sound to the engine", async () => {
    useSound.getState().apply("next-room");
    useExport.getState().show();
    expect(useExport.getState().track?.id).toBe("a");
    useExport.getState().setFormats({ mp3: true, wav: true });
    await useExport.getState().start();
    const call = invoke.mock.calls.find(([c]) => c === "export_song")!;
    const args = call[1] as { media: unknown; request: Record<string, unknown> };
    expect(args.media).toEqual({ kind: "file", path: "/music/Song.flac" });
    expect(args.request).toMatchObject({
      mp3: true,
      wav: true,
      title: "Song",
      artist: "Artist",
      profile: "Next Room",
      fx: useSound.getState().fx,
      eq: usePlayerStore.getState().peq,
    });
    expect(useExport.getState().track).toBeNull(); // the dialog closes at once
    expect(useExport.getState().jobs[0]).toMatchObject({ id: 5, name: "Song (Next Room)" });
  });

  it("follows progress to the saved files, and remembers the formats", async () => {
    const stop = startExportEvents();
    await Promise.resolve();
    useExport.getState().show();
    useExport.getState().setFormats({ mp3: false, wav: true });
    await useExport.getState().start();
    handler!({
      payload: { id: 5, progress: 0.4, done: false, error: null, cancelled: false, files: [] },
    });
    expect(useExport.getState().jobs[0].progress).toBe(0.4);
    handler!({
      payload: {
        id: 5,
        progress: 1,
        done: true,
        error: null,
        cancelled: false,
        files: ["/d/x.wav"],
      },
    });
    expect(useExport.getState().jobs[0]).toMatchObject({ done: true, files: ["/d/x.wav"] });
    expect(JSON.parse(mem.get("eko.export.formats")!)).toEqual({ mp3: false, wav: true });
    stop();
  });
});
