import type { QueueItem } from "../audio/nativeEngine";
import type { Track } from "../types";

// A counter, not `crypto.randomUUID`: EKO runs on WebKit builds that predate it.
let nextQid = 0;

/**
 * Give each track entering the queue its own slot id. The same song queued twice gets two,
 * which is what lets the engine tell them apart: a server track's `id` is the song's id, so
 * it repeats.
 */
export function withQids(tracks: Track[]): Track[] {
  return tracks.map((t) => ({ ...t, qid: `q${++nextQid}` }));
}

/** The same song: same server id, or the same local file. */
export function sameSong(a: Track, b: Track): boolean {
  if (a.subsonicId || b.subsonicId) return !!a.subsonicId && a.subsonicId === b.subsonicId;
  if (a.drive || b.drive) return !!a.drive && a.drive.id === b.drive?.id;
  return !!a.path && a.path === b.path;
}

/**
 * Make room for `add` without duplicating anything: songs already in the queue are taken
 * out (they move to where `add` puts them), except the one playing, which stays put and is
 * dropped from `add` instead. Returns the trimmed queue, where the current entry now is,
 * and what is left to insert.
 */
export function makeRoom(
  tracks: Track[],
  currentIndex: number | null,
  add: Track[],
): { tracks: Track[]; currentIndex: number | null; add: Track[] } {
  const cur = currentIndex != null ? tracks[currentIndex] : undefined;
  const fresh: Track[] = [];
  for (const t of add) {
    if (cur && sameSong(t, cur)) continue;
    if (fresh.some((f) => sameSong(f, t))) continue;
    fresh.push(t);
  }
  const kept = tracks.filter((q) => q === cur || !fresh.some((t) => sameSong(t, q)));
  return { tracks: kept, currentIndex: cur ? kept.indexOf(cur) : null, add: fresh };
}

/** Remove repeats of a song from a queue (the current entry wins, then the first one). */
export function dedupeQueue(
  tracks: Track[],
  currentIndex: number | null,
): { tracks: Track[]; currentIndex: number | null } {
  const cur = currentIndex != null ? tracks[currentIndex] : undefined;
  const out: Track[] = [];
  for (const t of tracks) {
    const dup = out.findIndex((o) => sameSong(o, t));
    if (dup < 0) out.push(t);
    else if (t === cur) out[dup] = t;
  }
  return { tracks: out, currentIndex: cur ? out.indexOf(cur) : null };
}

/**
 * The engine's copy of a queued track: how to play it, and what to show while it plays.
 *
 * A server track travels as its id and server, never its signed URL. The engine mints the
 * URL when the track starts (see `eko_core::player::ItemMedia`).
 */
/** Gains the engine should apply to a track (normalization). Set by `audio/normalize.ts`;
 *  by default the track's own tags are sent unchanged. */
export type GainResolver = (t: Track) => QueueItem["rg"];
let gainResolver: GainResolver | null = null;
export function setGainResolver(fn: GainResolver | null) {
  gainResolver = fn;
}

export function toQueueItem(t: Track): QueueItem {
  return {
    uid: t.qid ?? t.id,
    media: t.subsonicId
      ? { kind: "remote", id: t.subsonicId, server: t.server ?? "" }
      : t.drive
        ? { kind: "drive", id: t.drive.id, account: t.drive.account }
        : { kind: "file", path: t.path },
    title: t.title ?? "Unknown",
    artist: t.artist ?? "",
    album: t.album ?? "",
    durationMs: Math.max(0, Math.round((t.duration || 0) * 1000)),
    coverUrl: t.coverUrl ?? "",
    rg: gainResolver
      ? gainResolver(t)
      : {
          trackGain: t.rgTrackGain ?? null,
          trackPeak: t.rgTrackPeak ?? null,
          albumGain: t.rgAlbumGain ?? null,
          albumPeak: t.rgAlbumPeak ?? null,
        },
  };
}
