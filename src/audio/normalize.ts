import { invoke } from "@tauri-apps/api/core";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSettingsStore } from "../store/useSettingsStore";
import type { Track } from "../types";

/**
 * Volume normalization (replaces tag-based ReplayGain).
 *
 * Every queued local file is measured once — integrated loudness (ITU-R BS.1770-4, the
 * same measurement as the Loudness meter) and 4× oversampled true peak — and the result is
 * cached on disk. Each track then gets the gain that brings it to the chosen target (−14,
 * −16 or −18 LUFS), capped so its true peak never exceeds −1 dBTP: quiet songs come up only
 * as far as they can without clipping, loud songs come down. Album mode uses one gain for a
 * whole album (power-averaged loudness, album peak), keeping its internal dynamics intact.
 *
 * Server tracks use the server's ReplayGain 2.0 analysis (referenced to −18 LUFS), shifted
 * to the same target with the same peak cap. The gain is applied by the engine as a single,
 * smoothed multiply; nothing else in the signal changes.
 */

interface Loudness {
  lufs: number | null;
  truePeakDb: number;
}

/** Peak ceiling after normalization (dBTP). */
const CEILING_DB = -1;
/** ReplayGain 2.0 reference loudness (LUFS) for server-provided tags. */
const RG2_REF = -18;

const measured = new Map<string, Loudness | null>();
const serverTags = new Map<
  string,
  { tg: number | null; ag: number | null; tp: number | null; ap: number | null }
>();

const isLocal = (t: Track) => !t.subsonicId && !!t.path;
const albumKey = (t: Track) => {
  const dir = t.path.slice(0, Math.max(t.path.lastIndexOf("/"), t.path.lastIndexOf("\\")));
  return `${dir}|${t.album ?? ""}`;
};
const capped = (gain: number, peakDb: number | null) =>
  peakDb == null ? gain : Math.min(gain, CEILING_DB - peakDb);
const round = (v: number) => Math.round(v * 100) / 100;

function computeGains(tracks: Track[], target: number) {
  const out = new Map<string, { track: number | null; album: number | null }>();
  // Album loudness from the measured tracks of each album in the queue.
  const albums = new Map<string, { energy: number; n: number; peak: number }>();
  for (const t of tracks) {
    if (!isLocal(t)) continue;
    const m = measured.get(t.path);
    if (!m || m.lufs == null) continue;
    const k = albumKey(t);
    const a = albums.get(k) ?? { energy: 0, n: 0, peak: -120 };
    a.energy += 10 ** (m.lufs / 10);
    a.n += 1;
    a.peak = Math.max(a.peak, m.truePeakDb);
    albums.set(k, a);
  }
  for (const t of tracks) {
    if (isLocal(t)) {
      const m = measured.get(t.path);
      if (!m || m.lufs == null) {
        out.set(t.id, { track: null, album: null });
        continue;
      }
      const a = albums.get(albumKey(t));
      const albumLufs = a ? 10 * Math.log10(a.energy / a.n) : m.lufs;
      out.set(t.id, {
        track: round(capped(target - m.lufs, m.truePeakDb)),
        album: round(capped(target - albumLufs, a ? a.peak : m.truePeakDb)),
      });
    } else if (t.subsonicId) {
      // Remember the server's original tags the first time we see this song.
      if (!serverTags.has(t.id))
        serverTags.set(t.id, {
          tg: t.rgTrackGain ?? null,
          ag: t.rgAlbumGain ?? null,
          tp: t.rgTrackPeak ?? null,
          ap: t.rgAlbumPeak ?? null,
        });
      const o = serverTags.get(t.id)!;
      const shift = target - RG2_REF;
      const pk = (p: number | null) => (p && p > 0 ? 20 * Math.log10(p) : null);
      out.set(t.id, {
        track: o.tg == null ? null : round(capped(o.tg + shift, pk(o.tp))),
        album: o.ag == null ? null : round(capped(o.ag + shift, pk(o.ap ?? o.tp))),
      });
    }
  }
  return out;
}

let running = false;
let again = false;

async function run() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      if (usePlayerStore.getState().replayGainMode === "off") break;
      const target = useSettingsStore.getState().normalizeTarget;
      const { tracks, currentIndex } = usePlayerStore.getState();
      // Measure what's missing — the playing track first, then the ones after it.
      const order = [
        ...tracks.slice(currentIndex ?? 0),
        ...tracks.slice(0, currentIndex ?? 0),
      ].filter(isLocal);
      const missing = [...new Set(order.map((t) => t.path))].filter((p) => !measured.has(p));
      usePlayerStore.getState().setTrackGains(computeGains(tracks, target));
      for (let i = 0; i < missing.length; i += 3) {
        const batch = missing.slice(i, i + 3);
        const res = await invoke<(Loudness | null)[]>("loudness_get", {
          paths: batch,
          analyze: true,
        }).catch(() => batch.map(() => null));
        batch.forEach((p, k) => measured.set(p, res[k] ?? null));
        const s = usePlayerStore.getState();
        if (s.replayGainMode === "off") break;
        s.setTrackGains(computeGains(s.tracks, useSettingsStore.getState().normalizeTarget));
      }
    } while (again);
  } finally {
    running = false;
  }
}

/** Keep the queue's normalization gains up to date. Returns an unsubscribe function. */
export function startNormalization(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), 250);
  };
  const u1 = usePlayerStore.subscribe((s, p) => {
    if (s.tracks !== p.tracks || s.replayGainMode !== p.replayGainMode) schedule();
  });
  const u2 = useSettingsStore.subscribe((s, p) => {
    if (s.normalizeTarget !== p.normalizeTarget) schedule();
  });
  schedule();
  return () => {
    u1();
    u2();
    if (timer) clearTimeout(timer);
  };
}

/** Exposed for unit tests only. */
export const __test = { computeGains, measured };
