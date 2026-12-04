import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useVisualizerStore, type VizExternal } from "./useVisualizerStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { HIGHLIGHTS } from "./highlights";
import { N, loadLib } from "./lib";
import { setDisplayMode, type DisplayMode, type VizMonitor } from "./displays";
import {
  NO_FX,
  beat,
  detectBeat,
  drawMirror,
  frameFx,
  hookPreset,
  setFx,
  startVjSync,
  vj,
  type FrameFx,
} from "./vj";

/**
 * Full-screen MilkDrop visualizer (Butterchurn, MIT) — Visualizer ▸ On, or V.
 *
 * • Loaded lazily the first time it opens (the library and preset packs are their own
 *   chunks), and fully torn down on close: zero cost while closed.
 * • Fed from EKO's engine — the last 1024 output samples (post-EQ, pre-volume) as raw bytes
 *   per frame — so it reacts to exactly what you hear. No Web Audio graph is involved; the
 *   OfflineAudioContext Butterchurn requires never touches an audio device.
 * • Capped at 60 fps and rendered at a configurable fraction of the window's pixels.
 *
 * Keys: ←/→ previous/next · R random · S favourite · X hide preset · N show name ·
 * F full screen · P pop out · M cycle the modes · Esc close. Displays (the monitor button,
 * or right-click the top bar's visualizer button) puts it on any screen, each full screen
 * or as the background.
 */

const FRAME_MS = 1000 / 60;

/**
 * `standalone`: rendered as the whole of the visualizer's own window (pop-out / background,
 * see `viz.rs`) instead of as an overlay in the main window.
 */
/** This window's label; mirrors (one per screen, see `viz_mirror`) are "visualizer-m<i>". */
const LABEL = (() => {
  try {
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
})();
const IS_MIRROR = LABEL.startsWith("visualizer-m");
/** Who leads when several visualizer windows run (lowest wins): the main window's overlay,
 * then the pop-out / background window, then the mirrors by screen. */
/** Display index of a mirror window ("visualizer-m<display>g<generation>"). */
const DISPLAY = IS_MIRROR ? Number(LABEL.slice(12).split("g")[0] || 0) : -1;
const RANK = IS_MIRROR ? 10 + DISPLAY : LABEL === "visualizer" ? 1 : 0;

/** Seeded random (mulberry32). Swapped in for Math.random only while Butterchurn runs, so
 * every window's presets draw the same "random" numbers. */
let seedState = 1;
const seeded = () => {
  seedState = (seedState + 0x6d2b79f5) | 0;
  let t = seedState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
function withSeed<T>(fn: () => T): T {
  const orig = Math.random;
  Math.random = seeded;
  try {
    return fn();
  } finally {
    Math.random = orig;
  }
}
const toB64 = (a: Uint8Array) => {
  let s = "";
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s);
};
const fromB64 = (s: string, out: Uint8Array) => {
  const b = atob(s);
  for (let i = 0; i < out.length && i < b.length; i++) out[i] = b.charCodeAt(i);
};
interface Clock {
  time: number;
  frameNum: number;
  fps: number;
}
/** One frame from the leading window: its audio, clock and the VJ board's effects. */
type FramePayload = Clock & { from: string; rank: number; a: string; fx: FrameFx };
/** "What are you showing?" — with what the asker shows, so a leader already in step
 *  doesn't restart for nothing. */
type AskPayload = { from: string; name: string | null; seed: number };
type PresetPayload = {
  from: string;
  rank: number;
  name: string;
  seed: number;
  blend: number;
} & Clock;

const MODES: [DisplayMode, string, string][] = [
  ["off", "Off", "Not on this display"],
  ["full", "Full screen", "Full screen on this display"],
  ["background", "Background", "Behind all your windows, like a live wallpaper"],
];

/** The Displays menu: per screen, off / full screen / background. */
function DisplaysMenu({ onClose }: { onClose: () => void }) {
  const [mons, setMons] = useState<VizMonitor[]>([]);
  useEffect(() => {
    const load = () =>
      void invoke<VizMonitor[]>("viz_monitors")
        .then(setMons)
        .catch(() => {});
    load();
    const un = listen("viz-mirrors", load);
    return () => {
      void un.then((f) => f());
    };
  }, []);
  const setAll = (mode: DisplayMode) =>
    void invoke("viz_mirror", {
      monitors: mode === "off" ? [] : mons.map((m) => ({ index: m.index, mode })),
    }).catch(() => {});
  const any = mons.some((m) => m.mode !== "off");
  return (
    <div
      className="mdv-displays"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="mdv-displays__h">
        Show on displays
        <button className="mdv-displays__x" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      {mons.map((m) => (
        <div key={m.index} className={`mdv-displays__row${m.mode !== "off" ? " on" : ""}`}>
          <div className="mdv-displays__label">
            <span className="mdv-displays__name">{m.name}</span>
            <span className="mdv-displays__res">
              {m.width}×{m.height}
            </span>
          </div>
          <div className="mdv-displays__seg" role="radiogroup" aria-label={m.name}>
            {MODES.map(([mode, label, title]) => (
              <button
                key={mode}
                role="radio"
                aria-checked={m.mode === mode}
                className={m.mode === mode ? "on" : undefined}
                title={title}
                onClick={() => void setDisplayMode(mons, m.index, mode)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ))}
      {mons.length > 1 && (
        <div className="mdv-displays__foot">
          <button onClick={() => setAll("full")}>All full screen</button>
          <button onClick={() => setAll("background")}>All background</button>
          <button disabled={!any} onClick={() => setAll("off")}>
            None
          </button>
        </div>
      )}
    </div>
  );
}

export function MilkdropOverlay({ standalone = false }: { standalone?: boolean }) {
  const storeOpen = useVisualizerStore((s) => s.open);
  const external = useVisualizerStore((s) => s.external);
  const open = standalone || storeOpen;
  const [full, setFull] = useState(false);
  // In the background the visualizer is glanced at, not watched: half the frame rate and
  // half the pixels, so it costs little.
  const [lowPower, setLowPower] = useState(false);
  const close = useCallback(() => {
    if (IS_MIRROR) {
      void invoke("viz_close_self").catch(() => {});
      return;
    }
    if (standalone) {
      void invoke("viz_window", { mode: "close" }).catch(() => {});
      return;
    }
    if (full) void invoke("viz_fullscreen", { on: false }).catch(() => {});
    setFull(false);
    useVisualizerStore.getState().close();
  }, [standalone, full]);
  const toggleFull = useCallback(() => {
    void invoke<boolean>("viz_fullscreen", {})
      .then(setFull)
      .catch(() => {});
  }, []);
  /** Move the visualizer into its own window. */
  const detach = useCallback(
    (mode: "popout") => {
      if (!standalone) {
        if (full) void invoke("viz_fullscreen", { on: false }).catch(() => {});
        setFull(false);
        useVisualizerStore.getState().close();
      }
      void invoke("viz_window", { mode }).catch(() => {});
    },
    [standalone, full],
  );
  const favorites = useSettingsStore((s) => s.vizFavorites);
  const [name, setName] = useState<string | null>(null);
  const [nameVisible, setNameVisible] = useState(false);
  const [controls, setControls] = useState(false);
  const [displays, setDisplays] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // VJ board effects: the mirrored copy, and the white flash over the picture.
  const mirrorRef = useRef<HTMLCanvasElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const blackRef = useRef<HTMLDivElement>(null);
  useEffect(() => startVjSync(), []);
  const lastMouse = useRef<{ x: number; y: number } | null>(null);
  const api = useRef<{
    next: () => void;
    prev: () => void;
    random: () => void;
    current: () => string | null;
    leading: () => boolean;
  } | null>(null);

  // Native menu bridge + global V toggle (stays mounted while closed). Main window only.
  useEffect(() => {
    if (standalone) return;
    void invoke("sync_visualizer", {
      open: open || external !== "closed",
      preset: "milkdrop",
    }).catch(() => {});
  }, [open, external, standalone]);
  useEffect(() => {
    if (standalone) return;
    const un = listen<string>("menu-action", (e) => {
      if (e.payload.startsWith("visualizer:")) useVisualizerStore.getState().toggleAny();
    });
    // The pop-out asks to come back into the player.
    const unIn = listen("viz-popin", () => {
      const v = useVisualizerStore.getState();
      void invoke("viz_window", { mode: "close" })
        .catch(() => {})
        .finally(() => {
          v.setExternal("closed");
          if (!useVisualizerStore.getState().open) v.toggle();
        });
    });
    return () => {
      void un.then((f) => f());
      void unIn.then((f) => f());
    };
  }, [standalone]);
  // A display in background mode renders at low power.
  useEffect(() => {
    if (!IS_MIRROR) return;
    const me = DISPLAY;
    const load = () =>
      void invoke<VizMonitor[]>("viz_monitors")
        .then((m) => setLowPower(m.find((x) => x.index === me)?.mode === "background"))
        .catch(() => {});
    load();
    const un = listen("viz-mirrors", load);
    return () => {
      void un.then((f) => f());
    };
  }, []);
  // Follow the pop-out window (the main window's controls).
  useEffect(() => {
    const apply = (m: string) => {
      if (!standalone) useVisualizerStore.getState().setExternal(m as VizExternal);
    };
    void invoke<string>("viz_window_mode")
      .then(apply)
      .catch(() => {});
    const un = listen<string>("viz-window", (e) => apply(e.payload));
    return () => {
      void un.then((f) => f());
    };
  }, [standalone]);

  const flashName = useCallback((n: string) => {
    setName(n);
    if (!useSettingsStore.getState().vizShowName) return;
    setNameVisible(true);
  }, []);
  useEffect(() => {
    if (!nameVisible) return;
    const t = setTimeout(() => setNameVisible(false), 2800);
    return () => clearTimeout(t);
  }, [nameVisible, name]);

  // Mouse movement shows the controls; they hide again after 2.5 s of stillness, counted
  // from the last real movement (checked on a timer, so stray events can't keep them up).
  const lastMove = useRef(0);
  useEffect(() => {
    if (!controls || displays) return;
    const t = setInterval(() => {
      if (performance.now() - lastMove.current > 2500) setControls(false);
    }, 250);
    return () => clearInterval(t);
  }, [controls, displays]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let raf = 0;
    let cycleTimer: ReturnType<typeof setInterval> | null = null;
    const mono = new Uint8Array(N).fill(128);
    const left = new Uint8Array(N).fill(128);
    const right = new Uint8Array(N).fill(128);
    let pending = false;
    const cleanupRef = { current: () => {} };

    void loadLib()
      .then(({ bc, presets }) => {
        if (disposed) return;
        const quality = () =>
          lowPower
            ? Math.min(0.5, useSettingsStore.getState().vizQuality)
            : useSettingsStore.getState().vizQuality;
        const size = () => {
          const dpr = Math.min(2, window.devicePixelRatio || 1) * quality();
          canvas.width = Math.max(2, Math.round(window.innerWidth * dpr));
          canvas.height = Math.max(2, Math.round(window.innerHeight * dpr));
        };
        size();
        const viz = bc.createVisualizer(new OfflineAudioContext(2, 1, 44100), canvas, {
          width: canvas.width,
          height: canvas.height,
          pixelRatio: 1,
          textureRatio: 1,
        });

        const pool = () => {
          const s = useSettingsStore.getState();
          const hidden = new Set(s.vizHidden);
          let names = Object.keys(presets).filter((n) => !hidden.has(n));
          const fav = s.vizFavoritesOnly ? names.filter((n) => s.vizFavorites.includes(n)) : [];
          if (fav.length) names = fav;
          else if (s.vizHighlights) {
            const hl = HIGHLIGHTS.filter((n) => presets[n] && !hidden.has(n));
            if (hl.length) names = hl;
          }
          return names.length ? names : Object.keys(presets);
        };
        const history: string[] = [];
        let hi = -1;
        // Every visualizer window shows the same preset: each change is announced, and the
        // others follow (mirrors on other screens, the pop-out, the overlay).
        // Perfect mirroring: the leading window sends each frame's inputs (audio, clock) and
        // each preset's random seed; the others render exactly those, so every screen draws
        // the same frames — and followers skip their own audio reads.
        const rnd = (viz as unknown as { renderer: Clock }).renderer;
        const clock = (): Clock => ({ time: rnd.time, frameNum: rnd.frameNum, fps: rnd.fps });
        const setClock = (c: Clock) => {
          rnd.time = c.time;
          rnd.frameNum = c.frameNum;
          rnd.fps = c.fps;
        };
        let lastRemote = 0;
        let followUntil = 0;
        let curSeed = 1;
        const load = (n: string, blend: number, seed: number) => {
          curSeed = seed;
          seedState = seed;
          withSeed(() => viz.loadPreset(presets[n], blend));
          hookPreset(rnd);
        };
        // Every window keeps the same clock: Butterchurn would measure its own frame rate
        // (and from it the audio levels' smoothing and the preset's time), which differs a
        // little per window and adds up. The leader measures it; the others take its value.
        (rnd as unknown as { calcTimeAndFPS: () => void }).calcTimeAndFPS = function (this: {
          time: number;
          fps: number;
          blending: boolean;
          blendStartTime: number;
          blendDuration: number;
          blendProgress: number;
        }) {
          this.time += 1 / this.fps;
          if (this.blending) {
            this.blendProgress = (this.time - this.blendStartTime) / this.blendDuration;
            if (this.blendProgress > 1) this.blending = false;
          }
        };
        /** Show one frame's VJ effects (`fx`), drawn or not (frozen). */
        let lastFilter = "";
        let lastTransform = "";
        let lastMirror = 0;
        const showFx = (f: FrameFx, rendered: boolean) => {
          const m = mirrorRef.current;
          if (m && f.m !== lastMirror) {
            lastMirror = f.m;
            m.style.display = f.m ? "block" : "none";
          }
          if (rendered && f.m && m) drawMirror(canvas, m, f.m);
          const st = stageRef.current;
          if (st) {
            if (f.f !== lastFilter) st.style.filter = lastFilter = f.f;
            if (f.k !== lastTransform) st.style.transform = lastTransform = f.k;
          }
          if (flashRef.current) flashRef.current.style.opacity = f.l.toFixed(3);
          if (blackRef.current) blackRef.current.style.opacity = f.b.toFixed(3);
        };
        const announce = (n: string, blend: number) =>
          void emit("viz-preset", {
            from: LABEL,
            rank: RANK,
            name: n,
            seed: curSeed,
            blend,
            ...clock(),
          } satisfies PresetPayload).catch(() => {});
        // Set once the cycle timer exists: a preset change restarts its countdown.
        let resetCycle = () => {};
        const show = (n: string, blend = useSettingsStore.getState().vizBlend) => {
          if (performance.now() < followUntil) {
            // Following another window: ask it to change instead, so all stay identical.
            void emit("viz-preset-request", n).catch(() => {});
            return;
          }
          load(n, blend, (Math.random() * 2 ** 31) | 0);
          flashName(n);
          announce(n, blend);
          resetCycle();
        };
        // Opening: join whatever the other windows already show, rather than picking a new
        // preset. For a moment after opening this window takes any window's preset.
        let joining = true;
        const unPreset = listen<PresetPayload>("viz-preset", (e) => {
          const p = e.payload;
          if (p.from === LABEL || !presets[p.name]) return;
          if (joining) {
            // Joined: the answering window restarted the preset and sent its clock, so
            // loading it here leaves both in the same state — this one can lead at once.
            joining = false;
            setClock(p);
            load(p.name, 0, p.seed);
            history.splice(hi + 1);
            history.push(p.name);
            hi = history.length - 1;
            flashName(p.name);
            resetCycle();
            return;
          }
          if (p.rank > RANK) return;
          lastRemote = Date.now();
          followUntil = performance.now() + 600;
          setClock(p);
          load(p.name, p.blend, p.seed);
          if (history[hi] !== p.name) {
            history.splice(hi + 1);
            history.push(p.name);
            hi = history.length - 1;
            flashName(p.name);
          }
        });
        const unRequest = listen<string>("viz-preset-request", (e) => {
          if (performance.now() >= followUntil && presets[e.payload]) {
            history.splice(hi + 1);
            history.push(e.payload);
            hi = history.length - 1;
            show(e.payload);
          }
        });
        // A window joined (or asked): restart the current preset here and send it with the
        // clock, so every window starts it from the same state at the same moment.
        // Presets carry state from frame to frame (feedback, per-frame variables); a
        // window that started it later would otherwise stay out of step until the next one.
        const resync = () => {
          const cur = history[hi];
          if (!cur) return;
          load(cur, 0, curSeed);
          announce(cur, 0);
        };
        const unAsk = listen<AskPayload>("viz-preset-ask", (e) => {
          const a = e.payload;
          if (a.from === LABEL || joining || performance.now() < followUntil) return;
          // Already in step (same preset, same seed)? Nothing to restart.
          if (a.name === history[hi] && a.seed === curSeed) return;
          resync();
        });
        const unFrame = listen<FramePayload>("viz-frame", (e) => {
          const p = e.payload;
          if (p.from === LABEL || p.rank > RANK) return;
          if (performance.now() >= followUntil)
            void emit("viz-preset-ask", {
              from: LABEL,
              name: history[hi] ?? null,
              seed: curSeed,
            } satisfies AskPayload).catch(() => {});
          followUntil = performance.now() + 600;
          fromB64(p.a.slice(0, 1368), mono);
          fromB64(p.a.slice(1368, 2736), left);
          fromB64(p.a.slice(2736), right);
          setClock(p);
          // Exactly the leader's effects for this frame.
          const f = p.fx ?? NO_FX;
          setFx(f);
          if (!f.fr) {
            seedState = (curSeed + p.frameNum) | 0;
            withSeed(() =>
              viz.render({
                audioLevels: { timeByteArray: mono, timeByteArrayL: left, timeByteArrayR: right },
              }),
            );
          }
          showFx(f, !f.fr);
        });
        // Only send frames while another window is there to use them.
        let others = 0;
        const countOthers = () =>
          void invoke<{ mirrored: boolean }[]>("viz_monitors")
            .then((m) => {
              others = m.filter((x) => x.mirrored).length;
            })
            .catch(() => {});
        countOthers();
        const unMirrors = listen("viz-mirrors", countOthers);
        const random = () => {
          const names = pool();
          let n = names[Math.floor(Math.random() * names.length)];
          if (names.length > 1 && n === history[hi])
            n = names[(names.indexOf(n) + 1) % names.length];
          history.splice(hi + 1);
          history.push(n);
          hi = history.length - 1;
          show(n);
        };
        const next = () => {
          if (hi < history.length - 1) show(history[++hi]);
          else random();
        };
        const prev = () => {
          if (hi > 0) show(history[--hi]);
        };
        api.current = {
          next,
          prev,
          random,
          current: () => history[hi] ?? null,
          leading: () => performance.now() >= followUntil,
        };
        // A new window asks what the others are showing; with no answer, it picks one.
        void emit("viz-preset-ask", {
          from: LABEL,
          name: null,
          seed: 0,
        } satisfies AskPayload).catch(() => {});
        const joinTimer = setTimeout(() => {
          if (!joining) return;
          joining = false;
          random();
        }, 450);

        resetCycle = () => {
          if (cycleTimer) clearInterval(cycleTimer);
          const secs = useSettingsStore.getState().vizCycle;
          // Mirrors follow; one cycles on its own only when nothing else is leading.
          const tick = () => {
            if (performance.now() < followUntil || vj.hold) return;
            if (IS_MIRROR && Date.now() - lastRemote < secs * 1500) return;
            next();
          };
          cycleTimer = secs > 0 ? setInterval(tick, secs * 1000) : null;
        };
        resetCycle();
        const unSettings = useSettingsStore.subscribe((s, p) => {
          if (s.vizCycle !== p.vizCycle) resetCycle();
          if (s.vizQuality !== p.vizQuality) {
            size();
            viz.setRendererSize(canvas.width, canvas.height);
          }
        });
        const onResize = () => {
          size();
          viz.setRendererSize(canvas.width, canvas.height);
        };
        window.addEventListener("resize", onResize);

        let last = 0;
        let lastAt = 0;
        let fps = 60;
        let wasFollowing = false;
        const loop = (now: number) => {
          raf = requestAnimationFrame(loop);
          // 60 fps cap (ProMotion renders every other frame); 30 in the background.
          if (now - last < (lowPower ? 2 * FRAME_MS : FRAME_MS) - 2) return;
          last = now;
          // A follower renders from the leader's frames instead (see "viz-frame").
          if (now < followUntil) {
            wasFollowing = true;
            return;
          }
          // The leader went away and this window leads now: restart the preset everywhere
          // from here, so the windows that follow this one match it exactly.
          if (wasFollowing) {
            wasFollowing = false;
            if (others > (IS_MIRROR ? 1 : 0)) resync();
          }
          if (!pending) {
            pending = true;
            invoke<ArrayBuffer>("engine_waveform")
              .then((buf) => {
                const b = new Uint8Array(buf);
                if (b.length >= N * 3) {
                  mono.set(b.subarray(0, N));
                  left.set(b.subarray(N, 2 * N));
                  right.set(b.subarray(2 * N, 3 * N));
                }
              })
              .catch(() => {})
              .finally(() => {
                pending = false;
              });
          }
          // This window's frame rate, smoothed (Butterchurn's own measure is replaced, see
          // calcTimeAndFPS): the followers use the same value.
          if (lastAt)
            fps = Math.min(144, Math.max(15, fps * 0.93 + (0.07 * 1000) / (now - lastAt)));
          lastAt = now;
          rnd.fps = fps;
          const before = clock();
          const f = frameFx();
          setFx(f);
          // Frozen: the picture holds (the followers hold too, from these same frames).
          if (!f.fr) {
            seedState = (curSeed + before.frameNum) | 0;
            withSeed(() =>
              viz.render({
                audioLevels: { timeByteArray: mono, timeByteArrayL: left, timeByteArrayR: right },
              }),
            );
            // Speed: the preset's clock runs faster or slower than real time.
            if (vj.speed !== 1) rnd.time += (vj.speed - 1) / Math.max(1, rnd.fps);
            const lv = (rnd as unknown as { audioLevels?: { bass: number } }).audioLevels;
            if (lv && detectBeat(lv.bass))
              void emit("vj-beat", { bpm: Math.round(beat.bpm), n: beat.count }).catch(() => {});
          }
          showFx(f, !f.fr);
          if (others > (IS_MIRROR ? 1 : 0))
            void emit("viz-frame", {
              from: LABEL,
              rank: RANK,
              a: toB64(mono) + toB64(left) + toB64(right),
              fx: f,
              ...before,
            } satisfies FramePayload).catch(() => {});
        };
        raf = requestAnimationFrame(loop);

        cleanupRef.current = () => {
          clearTimeout(joinTimer);
          unSettings();
          void unPreset.then((f) => f());
          void unAsk.then((f) => f());
          void unRequest.then((f) => f());
          void unFrame.then((f) => f());
          void unMirrors.then((f) => f());
          window.removeEventListener("resize", onResize);
        };
      })
      .catch((e) => setError(String(e)));

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      if (cycleTimer) clearInterval(cycleTimer);
      cleanupRef.current();
      api.current = null;
      // Free the GPU context right away instead of waiting for GC.
      canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [open, flashName, lowPower]);

  /** One visualizer action, shared by the keyboard and the on-screen buttons. Returns
   *  false for keys it does not use. The buttons call this directly: a synthetic keydown on
   *  window would also reach the app's own shortcuts (→ would seek the track). */
  const act = useCallback(
    (key: string): boolean => {
      const a = api.current;
      const s = useSettingsStore.getState();
      const cur = a?.current();
      switch (key) {
        case "Escape":
          close();
          return true;
        case "ArrowRight":
          a?.next();
          return true;
        case "ArrowLeft":
          a?.prev();
          return true;
        case "r":
        case "R":
          a?.random();
          return true;
        case "f":
        case "F":
          // A display window is already full screen (its mode is set in Displays).
          if (!IS_MIRROR) toggleFull();
          return true;
        case "p":
        case "P":
          // Out of the player, or (in the pop-out) back into it.
          if (IS_MIRROR) return true;
          if (standalone) void emit("viz-popin").catch(() => {});
          else detach("popout");
          return true;
        case "m":
        case "M":
          // Cycle: in window → full screen → pop-out.
          if (IS_MIRROR || standalone) return true;
          if (!full) toggleFull();
          else detach("popout");
          return true;
        case "s":
        case "S":
          if (cur)
            s.set(
              "vizFavorites",
              s.vizFavorites.includes(cur)
                ? s.vizFavorites.filter((n) => n !== cur)
                : [...s.vizFavorites, cur],
            );
          setNameVisible(true);
          return true;
        case "x":
        case "X":
          if (cur) {
            s.set("vizHidden", [...new Set([...s.vizHidden, cur])]);
            a?.next();
          }
          return true;
        case "j":
        case "J":
          void invoke("vj_window").catch(() => {});
          return true;
        case "n":
        case "N":
          setNameVisible((v) => !v);
          return true;
        default:
          return false;
      }
    },
    [close, toggleFull, detach, standalone, full],
  );

  // Keyboard (only while open).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (act(e.key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    // Capture phase, so these keys don't also seek / skip tracks underneath.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, act]);

  // Commands from the top bar's visualizer menu: only the leading window acts (the others
  // follow it), so a command happens once.
  useEffect(() => {
    if (!open) return;
    // The VJ board asks what's showing.
    const unName = listen("viz-name-ask", () => {
      const a = api.current;
      const n = a?.leading() ? a.current() : null;
      if (n) void emit("viz-name", n).catch(() => {});
    });
    const un = listen<string>("viz-command", (e) => {
      if (api.current?.leading()) act(e.payload);
    });
    return () => {
      void un.then((f) => f());
      void unName.then((f) => f());
    };
  }, [open, act]);

  if (!open) return null;
  const fav = !!name && favorites.includes(name);
  const press = (key: string) => void act(key);
  return (
    <div
      className={`mdv${controls && !lowPower ? " mdv--controls" : ""}${standalone ? " mdv--window" : ""}`}
      onMouseMove={(e) => {
        // Only real movement: Chromium (Windows' WebView2) fires a synthetic mousemove when
        // the cursor style changes, which kept re-showing the controls as they hid.
        const m = lastMouse.current;
        if (m && Math.abs(m.x - e.screenX) < 4 && Math.abs(m.y - e.screenY) < 4) return;
        lastMouse.current = { x: e.screenX, y: e.screenY };
        lastMove.current = performance.now();
        setControls(true);
      }}
      onDoubleClick={close}
    >
      {/* Keyed by power mode: a restart gets a fresh canvas, because teardown releases the
          old one's WebGL context (reusing it made the background window fail to start). */}
      <div ref={stageRef} className="mdv-stage">
        <canvas key={lowPower ? "low" : "full"} ref={canvasRef} className="mdv-canvas" />
        <canvas ref={mirrorRef} className="mdv-canvas mdv-mirror" />
      </div>
      <div ref={blackRef} className="mdv-black" />
      {/* Above the colour filter (stays white with Invert on) and above Blackout (flash
          and strobe out of the dark). */}
      <div ref={flashRef} className="mdv-flash" />
      {/* It covers the title bar: keep the window draggable by its top edge. */}
      {!standalone && (
        <div
          className="viz-drag"
          data-tauri-drag-region
          onDoubleClick={(e) => e.stopPropagation()}
        />
      )}
      {error && <div className="mdv-error">Visualizer unavailable: {error}</div>}
      <div className={`mdv-name${nameVisible ? " show" : ""}`}>
        {fav && <span className="mdv-star">★</span>}
        {name}
      </div>
      <div className="mdv-bar" onDoubleClick={(e) => e.stopPropagation()}>
        <button className="mdv-btn" title="Previous preset (←)" onClick={() => press("ArrowLeft")}>
          ‹
        </button>
        <button className="mdv-btn" title="Random preset (R)" onClick={() => press("r")}>
          ⤨
        </button>
        <button className="mdv-btn" title="Next preset (→)" onClick={() => press("ArrowRight")}>
          ›
        </button>
        <button
          className={`mdv-btn${fav ? " on" : ""}`}
          title="Favourite (S)"
          onClick={() => press("s")}
        >
          {fav ? "★" : "☆"}
        </button>
        <button className="mdv-btn" title="Hide this preset (X)" onClick={() => press("x")}>
          ⊘
        </button>
        <span className="mdv-sep" />
        <button
          className="mdv-btn mdv-btn--text"
          title="VJ Board: live faders, pads and MIDI (J)"
          onClick={() => press("j")}
        >
          VJ
        </button>
        {!IS_MIRROR && (
          <button
            className={`mdv-btn${full ? " on" : ""}`}
            title={full ? "Exit full screen (F)" : "Full screen (F)"}
            onClick={toggleFull}
          >
            ⛶
          </button>
        )}
        {!IS_MIRROR && (
          <button
            className={`mdv-btn${displays ? " on" : ""}`}
            title="Displays: full screen or background on any screen"
            aria-label="Displays"
            onClick={() => setDisplays(!displays)}
          >
            <svg
              viewBox="0 0 24 24"
              width="17"
              height="17"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2.5" y="4" width="13" height="9" rx="1.5" />
              <path d="M7 16.5h4M9 13v3.5" />
              <rect x="13.5" y="9" width="8" height="6" rx="1.2" fill="rgba(0,0,0,.6)" />
              <path d="M16 18h3M17.5 15v3" />
            </svg>
          </button>
        )}
        {!IS_MIRROR && (
          <button
            className="mdv-btn"
            title={standalone ? "Back into the player (P)" : "Pop out into its own window (P)"}
            onClick={() => press("p")}
          >
            {standalone ? "⇲" : "⧉"}
          </button>
        )}
        <button className="mdv-btn" title="Close (Esc)" onClick={close}>
          ✕
        </button>
      </div>
      {displays && controls && <DisplaysMenu onClose={() => setDisplays(false)} />}
    </div>
  );
}
