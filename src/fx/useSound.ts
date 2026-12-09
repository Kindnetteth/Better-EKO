import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { PeqParams } from "../audio/nativeEngine";
import { usePlayerStore } from "../store/usePlayerStore";
import { isFileTrack } from "../types";
import {
  BUILT_IN_PROFILES,
  ORIGINAL_ID,
  RENAMED_PROFILES,
  graphicToPeq,
  type SoundProfile,
} from "./profiles";
import { eqAudible, fxAudible, same, withDefaults, type FxSettings } from "./types";

/**
 * Sound profiles: the one place the EQ + effects chain is decided. The simple picker and the
 * Advanced editor both read and write `live` here (the EQ part lives in `usePlayerStore.peq`,
 * which the Advanced EQ edits directly and this store mirrors).
 *
 * Switching updates this store at once (so the UI changes immediately) and hands the engine
 * one snapshot; the audio glides into it on its own.
 */

const KEY = "eko.sound.v1";

interface Persisted {
  custom: SoundProfile[];
  activeId: string;
  fx: FxSettings;
  eq?: PeqParams;
}

interface SoundState {
  /** Your own profiles (built-ins come from code). */
  custom: SoundProfile[];
  activeId: string;
  /** What's playing now (may differ from the active profile: "Edited"). */
  fx: FxSettings;
  eq: PeqParams;
  ready: boolean;

  profiles: () => SoundProfile[];
  active: () => SoundProfile;
  edited: () => boolean;
  apply: (id: string) => void;
  cycle: (dir?: 1 | -1) => void;
  setFx: (patch: (f: FxSettings) => FxSettings) => void;
  /** Save the live sound into the active (custom) profile. */
  save: () => void;
  /** Save the live sound as a new profile and switch to it. */
  saveAs: (name: string) => string;
  duplicate: (id: string) => string;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  revert: () => void;
  /** Sounds saved for single songs (song key → a snapshot of the sound). */
  perSong: Record<string, SongSound>;
  /** The profile for every song without its own. */
  baseId: string;
  /** Key of the playing song (its file path or id), or null. */
  songKey: string | null;
  /** Save the sound playing now (profile and any edits) for the playing song (on), or
   *  forget the song's own sound (off). Saving again replaces it. */
  setForSong: (on: boolean) => void;
  /** The playing song has its own sound and the live sound differs from it. */
  songEdited: () => boolean;
}

/** A song's own sound: a snapshot, so later profile edits or picks don't change it. */
export interface SongSound {
  /** The profile it started from (shown as its name). */
  from: string;
  fx: FxSettings;
  eq: PeqParams;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const newId = () => `sp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function load(): Persisted | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!raw || typeof raw !== "object") return null;
    const custom = Array.isArray(raw.custom)
      ? (raw.custom as SoundProfile[])
          .filter((p) => p && typeof p.id === "string" && typeof p.name === "string")
          .map((p) => ({
            id: p.id,
            name: p.name,
            eq: p.eq && Array.isArray(p.eq.bands) ? p.eq : { enabled: true, preamp: 0, bands: [] },
            fx: withDefaults(p.fx),
          }))
      : [];
    return {
      custom,
      activeId: typeof raw.activeId === "string" ? raw.activeId : ORIGINAL_ID,
      fx: withDefaults(raw.fx),
      eq: raw.eq && Array.isArray(raw.eq.bands) ? raw.eq : undefined,
    };
  } catch {
    return null;
  }
}

let fxTimer: ReturnType<typeof setTimeout> | null = null;
let fxPending: FxSettings | null = null;
/** Hand the effects to the engine (throttled while a control is dragged). */
function pushFx(fx: FxSettings, now = false) {
  usePlayerStore.getState().setFxAudible(fxAudible(fx));
  fxPending = fx;
  if (now && fxTimer) {
    clearTimeout(fxTimer);
    fxTimer = null;
  }
  if (fxTimer) return;
  void invoke("engine_set_fx", { fx }).catch(() => {});
  fxPending = null;
  fxTimer = setTimeout(() => {
    fxTimer = null;
    if (fxPending) pushFx(fxPending);
  }, 40);
}

function setEq(eq: PeqParams) {
  const p = usePlayerStore.getState();
  if (p.eqMode !== "advanced") p.setEqMode("advanced");
  p.setPeq(clone(eq));
}

const SONG_KEY = "eko.soundPerSong";
function loadPerSong(): { perSong: Record<string, SongSound | string>; baseId?: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(SONG_KEY) ?? "null");
    return {
      perSong: raw?.perSong && typeof raw.perSong === "object" ? raw.perSong : {},
      baseId: typeof raw?.baseId === "string" ? raw.baseId : undefined,
    };
  } catch {
    return { perSong: {} };
  }
}
function storePerSong() {
  const { perSong, baseId } = useSound.getState();
  try {
    localStorage.setItem(SONG_KEY, JSON.stringify({ perSong, baseId }));
  } catch {
    /* ignore */
  }
}
function savePerSong(perSong: Record<string, SongSound>) {
  useSound.setState({ perSong });
  storePerSong();
}
function saveBase(baseId: string) {
  useSound.setState({ baseId });
  storePerSong();
}
/** True while a song change is applying a profile (not a choice for every song). */
let songFollow = false;

export const useSound = create<SoundState>((set, get) => {
  const persist = () => {
    const { custom, activeId, fx, eq } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ custom, activeId, fx, eq } satisfies Persisted));
    } catch {
      /* ignore quota errors */
    }
  };
  const find = (id: string) =>
    get()
      .profiles()
      .find((p) => p.id === id);

  return {
    custom: [],
    activeId: ORIGINAL_ID,
    fx: clone(BUILT_IN_PROFILES[0].fx),
    eq: clone(BUILT_IN_PROFILES[0].eq),
    ready: false,

    profiles: () => [...BUILT_IN_PROFILES, ...get().custom],
    active: () => find(get().activeId) ?? BUILT_IN_PROFILES[0],
    edited: () => {
      const a = get().active();
      const { fx, eq } = get();
      // An EQ that does nothing equals any other EQ that does nothing.
      const eqSame = same(eq, a.eq) || (!eqAudible(eq) && !eqAudible(a.eq));
      // Likewise effects: switching off a stage that was doing nothing (Output at 0 dB on
      // Original) is not a change.
      const fxSame = same(fx, a.fx) || (!fxAudible(fx) && !fxAudible(a.fx));
      return !fxSame || !eqSame;
    },

    apply: (id) => {
      const p = find(id);
      if (!p) return;
      // A pick becomes the profile for every song — except while a song with its own sound
      // plays: then it's only tried out, and the song's saved sound stays as it was.
      const { songKey, perSong } = get();
      if (!songFollow && !(songKey && perSong[songKey])) saveBase(id);
      set({ activeId: id, fx: clone(p.fx), eq: clone(p.eq) });
      setEq(p.eq);
      pushFx(p.fx, true);
      persist();
    },
    cycle: (dir = 1) => {
      const list = get().profiles();
      const i = list.findIndex((p) => p.id === get().activeId);
      get().apply(list[(i + dir + list.length) % list.length].id);
    },
    // Older versions stored a profile id; startSound turns those into snapshots.
    perSong: loadPerSong().perSong as Record<string, SongSound>,
    baseId: loadPerSong().baseId ?? ORIGINAL_ID,
    songKey: null,
    setForSong: (on) => {
      const { songKey, perSong, activeId, baseId, fx, eq } = get();
      if (!songKey) return;
      const next = { ...perSong };
      if (on) next[songKey] = { from: activeId, fx: clone(fx), eq: clone(eq) };
      else delete next[songKey];
      savePerSong(next);
      if (!on) get().apply(baseId);
    },
    songEdited: () => {
      const { songKey, perSong, fx, eq } = get();
      const own = songKey ? perSong[songKey] : undefined;
      return !!own && (!same(fx, own.fx) || !same(eq, own.eq));
    },
    setFx: (patch) => {
      const fx = patch(clone(get().fx));
      set({ fx });
      pushFx(fx);
      persist();
    },
    save: () => {
      const a = get().active();
      if (a.builtIn) return;
      const { fx, eq } = get();
      set({
        custom: get().custom.map((p) =>
          p.id === a.id ? { ...p, fx: clone(fx), eq: clone(eq) } : p,
        ),
      });
      persist();
    },
    saveAs: (name) => {
      const id = newId();
      const { fx, eq } = get();
      set({
        custom: [
          ...get().custom,
          { id, name: name.trim() || "My sound", fx: clone(fx), eq: clone(eq) },
        ],
        activeId: id,
      });
      persist();
      return id;
    },
    duplicate: (id) => {
      const p = find(id);
      if (!p) return id;
      const copy: SoundProfile = {
        id: newId(),
        name: `${p.name} copy`,
        fx: clone(p.fx),
        eq: clone(p.eq),
      };
      set({ custom: [...get().custom, copy] });
      persist();
      return copy.id;
    },
    rename: (id, name) => {
      const n = name.trim();
      if (!n) return;
      set({ custom: get().custom.map((p) => (p.id === id ? { ...p, name: n } : p)) });
      persist();
    },
    remove: (id) => {
      const wasActive = get().activeId === id;
      set({ custom: get().custom.filter((p) => p.id !== id) });
      if (wasActive) get().apply(ORIGINAL_ID);
      else persist();
    },
    revert: () => get().apply(get().activeId),
  };
});

/**
 * Start the sound system once the saved session is restored: load profiles (migrating the
 * old EQ into "My EQ" the first time), push the sound to the engine, mirror EQ edits, and
 * keep the effects' level matching told the playing track's loudness.
 */
export function startSound(): () => void {
  const saved = load();
  const ps = usePlayerStore.getState();
  if (saved) {
    useSound.setState({
      custom: saved.custom,
      activeId: saved.activeId,
      fx: saved.fx,
      eq: saved.eq ?? clone(ps.peq),
    });
  } else {
    // First run with profiles: keep whatever EQ was set up, as a profile of its own.
    const gains = ps.gains ?? [];
    const old: PeqParams =
      ps.eqMode === "graphic" ? graphicToPeq(ps.eqEnabled, ps.preamp, gains) : clone(ps.peq);
    if (eqAudible(old)) {
      const id = "my-eq";
      useSound.setState({
        custom: [{ id, name: "My EQ", eq: old, fx: clone(BUILT_IN_PROFILES[0].fx) }],
        activeId: id,
        fx: clone(BUILT_IN_PROFILES[0].fx),
        eq: old,
      });
    }
  }
  // Songs saved by older versions point at a profile: keep that profile's sound as theirs.
  {
    const st = useSound.getState();
    const raw = st.perSong as Record<string, SongSound | string>;
    if (Object.values(raw).some((v) => typeof v === "string")) {
      const out: Record<string, SongSound> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v !== "string") out[k] = v;
        else {
          const p = st.profiles().find((x) => x.id === v);
          if (p) out[k] = { from: p.id, fx: clone(p.fx), eq: clone(p.eq) };
        }
      }
      savePerSong(out);
    }
  }
  const s = useSound.getState();
  const renamed = RENAMED_PROFILES[s.activeId];
  if (!renamed && !s.profiles().some((p) => p.id === s.activeId))
    useSound.setState({ activeId: ORIGINAL_ID });
  useSound.setState({ ready: true });
  if (renamed) {
    // A built-in that was renamed (and rebuilt): switch to the new version.
    useSound.getState().apply(renamed);
  } else {
    setEq(useSound.getState().eq);
    pushFx(useSound.getState().fx, true);
  }

  // The Advanced EQ edits the player store directly: mirror it here.
  const unEq = usePlayerStore.subscribe((st, prev) => {
    if (st.peq !== prev.peq && !same(st.peq, useSound.getState().eq)) {
      useSound.setState({ eq: clone(st.peq) });
      try {
        const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
        localStorage.setItem(KEY, JSON.stringify({ ...raw, eq: st.peq }));
      } catch {
        /* ignore */
      }
    }
  });

  // Level matching: the playing track's loudness after normalization.
  let lastKey = "";
  const updateLoudness = async () => {
    const st = usePlayerStore.getState();
    const t = st.currentIndex != null ? st.tracks[st.currentIndex] : undefined;
    const { fx } = useSound.getState();
    const needs = fx.compressor.enabled || fx.saturation.enabled;
    const key = `${t?.path ?? ""}|${st.rgAppliedDb ?? ""}|${needs}`;
    if (key === lastKey) return;
    lastKey = key;
    if (!t || !needs || !isFileTrack(t)) {
      void invoke("engine_set_fx_loudness", { lufs: null }).catch(() => {});
      return;
    }
    const [m] = await invoke<({ lufs: number | null } | null)[]>("loudness_get", {
      paths: [t.path],
      analyze: true,
    }).catch(() => [null]);
    const lufs = m?.lufs != null ? m.lufs + (st.rgAppliedDb ?? 0) : null;
    void invoke("engine_set_fx_loudness", { lufs }).catch(() => {});
  };
  // Per-song profiles: a song with its own profile switches to it; leaving it goes back
  // to the profile every other song uses.
  const followSong = () => {
    const st = usePlayerStore.getState();
    const t = st.currentIndex != null ? st.tracks[st.currentIndex] : undefined;
    const key = t ? t.path || t.id : null;
    const s = useSound.getState();
    if (key === s.songKey) return;
    const prevOwn = s.songKey ? s.perSong[s.songKey] : undefined;
    useSound.setState({ songKey: key });
    const own = key ? s.perSong[key] : undefined;
    if (own) {
      // The song's saved sound, exactly as it was saved.
      const from = s.profiles().some((p) => p.id === own.from) ? own.from : ORIGINAL_ID;
      useSound.setState({ activeId: from, fx: clone(own.fx), eq: clone(own.eq) });
      setEq(own.eq);
      pushFx(own.fx, true);
      return;
    }
    const want = prevOwn ? s.baseId : null;
    if (want && s.profiles().some((p) => p.id === want)) {
      songFollow = true;
      try {
        s.apply(want);
      } finally {
        songFollow = false;
      }
    }
  };
  followSong();
  const unTrack = usePlayerStore.subscribe((st, prev) => {
    if (st.currentIndex !== prev.currentIndex || st.tracks !== prev.tracks) followSong();
    if (st.currentIndex !== prev.currentIndex || st.rgAppliedDb !== prev.rgAppliedDb)
      void updateLoudness();
  });
  const unFx = useSound.subscribe((st, prev) => {
    if (st.fx !== prev.fx) void updateLoudness();
  });
  void updateLoudness();

  return () => {
    unEq();
    unTrack();
    unFx();
  };
}
