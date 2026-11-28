/**
 * Listening history, mute and queue-removal behaviour of the player store.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (cmd === "player_set_replaygain") return { engineDb: null, sealDb: null };
  if (cmd === "signal_path") return null;
  return null;
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invoke(...(a as [string, unknown])),
}));

import { applyPoll, usePlayerStore } from "./usePlayerStore";
import { useHistoryStore } from "./useHistoryStore";
import { useSettingsStore } from "./useSettingsStore";
import type { EngineStatus, PlayerSnapshot } from "../audio/nativeEngine";
import type { Track } from "../types";

const IDLE: PlayerSnapshot = {
  uid: null,
  index: null,
  active: false,
  playing: false,
  error: null,
  rgEngineDb: null,
  rgSealDb: null,
  stopAfterCurrent: false,
  sleepRemainingMs: null,
};

const status = (posMs: number, durMs = 100_000): EngineStatus => ({
  playing: true,
  posMs,
  durMs,
  bufferedMs: durMs,
  rate: 44100,
  channels: 2,
  device: "Test",
  srcRate: 44100,
  devRate: 44100,
  bits: 16,
  codec: "flac",
  seg: 0,
  uid: "",
});

const track = (id: string): Track => ({
  id,
  path: `/music/${id}.flac`,
  title: id,
  artist: "A",
  album: "B",
  duration: 100,
  bitrate: null,
  sampleRate: null,
  channels: 2,
});

const playing = (uid: string): PlayerSnapshot => ({ ...IDLE, uid, active: true, playing: true });

beforeEach(() => {
  applyPoll({ status: null, player: IDLE });
  usePlayerStore.getState().clearPlaylist();
  useHistoryStore.getState().clear();
  useSettingsStore.getState().set("recordHistory", true);
  usePlayerStore.setState({ muted: false, volume: 0.8 });
});

describe("listening history", () => {
  it("records one event per track start, however many polls report it", () => {
    usePlayerStore.getState().setQueue([track("one"), track("two")], false);
    const [a, b] = usePlayerStore.getState().tracks;
    for (let i = 0; i < 10; i++) applyPoll({ status: status(i * 120), player: playing(a.qid!) });
    expect(useHistoryStore.getState().entries).toHaveLength(1);
    // The engine moves on by itself (gapless / auto-advance): a second event.
    applyPoll({ status: status(0), player: playing(b.qid!) });
    applyPoll({ status: status(120), player: playing(b.qid!) });
    const titles = useHistoryStore.getState().entries.map((e) => e.track.title);
    expect(titles).toEqual(["two", "one"]); // newest first
  });

  it("does not record a restored-but-paused track", () => {
    usePlayerStore.getState().setQueue([track("one")], false);
    const [a] = usePlayerStore.getState().tracks;
    applyPoll({ status: status(0), player: { ...IDLE, uid: a.qid!, active: true } });
    expect(useHistoryStore.getState().entries).toHaveLength(0);
  });

  it("keeps one entry per song, newest play first", async () => {
    usePlayerStore.getState().setQueue([track("one"), track("two")], false);
    await usePlayerStore.getState().playAt(0);
    await usePlayerStore.getState().playAt(0);
    let e = useHistoryStore.getState().entries;
    expect(e).toHaveLength(1);
    expect(e[0].plays).toBe(2);
    // After something else, the same track is a new listen again.
    // Playing it again later moves its single entry to the top (no duplicate rows).
    await usePlayerStore.getState().playAt(1);
    await usePlayerStore.getState().playAt(0);
    e = useHistoryStore.getState().entries;
    expect(e.map((x) => x.track.title)).toEqual(["one", "two"]);
    expect(e[0].plays).toBe(3);
  });

  it("records a repeat-one loop back to the start", () => {
    usePlayerStore.getState().setQueue([track("one")], false);
    const [a] = usePlayerStore.getState().tracks;
    applyPoll({ status: status(1_000), player: playing(a.qid!) });
    applyPoll({ status: status(99_500), player: playing(a.qid!) });
    applyPoll({ status: status(200), player: playing(a.qid!) });
    const e = useHistoryStore.getState().entries;
    expect(e).toHaveLength(1);
    expect(e[0].plays).toBe(2);
  });

  it("stores no queue slot id, so a replay gets a fresh one", async () => {
    usePlayerStore.getState().setQueue([track("one")], false);
    await usePlayerStore.getState().playAt(0);
    expect(useHistoryStore.getState().entries[0].track.qid).toBeUndefined();
  });

  it("records nothing while history is turned off", async () => {
    useSettingsStore.getState().set("recordHistory", false);
    usePlayerStore.getState().setQueue([track("one")], false);
    await usePlayerStore.getState().playAt(0);
    expect(useHistoryStore.getState().entries).toHaveLength(0);
  });
});

describe("mute", () => {
  it("sends 0 to the engine but keeps the slider level for unmute", () => {
    invoke.mockClear();
    usePlayerStore.getState().toggleMute();
    const s = usePlayerStore.getState();
    expect(s.muted).toBe(true);
    expect(s.volume).toBe(0.8);
    const sent = invoke.mock.calls.filter(([c]) => c === "engine_set_volume");
    expect(sent[sent.length - 1]?.[1]).toEqual({ vol: 0 });
  });

  it("unmuting from a zero level comes back audible", () => {
    usePlayerStore.setState({ volume: 0, muted: false });
    usePlayerStore.getState().toggleMute();
    expect(usePlayerStore.getState().muted).toBe(false);
    expect(usePlayerStore.getState().volume).toBeGreaterThan(0);
  });
});

describe("queue removal", () => {
  it("removes only the chosen copy of a track queued twice", () => {
    const one = track("one");
    usePlayerStore.getState().setQueue([one, one], false);
    const [first, second] = usePlayerStore.getState().tracks;
    usePlayerStore.getState().removeTrack(first.qid!);
    const left = usePlayerStore.getState().tracks;
    expect(left).toHaveLength(1);
    expect(left[0].qid).toBe(second.qid);
  });
});
