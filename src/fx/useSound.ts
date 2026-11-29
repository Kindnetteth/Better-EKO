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
      return !same(fx, a.fx) || !eqSame;
    },

    apply: (id) => {
      const p = find(id);
      if (!p) return;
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
  const unTrack = usePlayerStore.subscribe((st, prev) => {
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
