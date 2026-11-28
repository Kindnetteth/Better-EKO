import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useVisualizerStore } from "./useVisualizerStore";
import { useSettingsStore } from "../../store/useSettingsStore";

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
 * Keys: ←/→ previous/next · R random · F favourite · X hide preset · N show name · Esc close.
 */

type Butterchurn = {
  createVisualizer: (
    ctx: BaseAudioContext,
    canvas: HTMLCanvasElement,
    opts: { width: number; height: number; pixelRatio?: number; textureRatio?: number },
  ) => {
    loadPreset: (preset: object, blendTime: number) => void;
    setRendererSize: (w: number, h: number) => void;
    render: (opts: {
      audioLevels: {
        timeByteArray: Uint8Array;
        timeByteArrayL: Uint8Array;
        timeByteArrayR: Uint8Array;
      };
    }) => void;
  };
};

type PresetMap = Record<string, object>;
const N = 1024;
const FRAME_MS = 1000 / 60;

/** Load Butterchurn + the preset packs once, on first open. */
let libPromise: Promise<{ bc: Butterchurn; presets: PresetMap }> | null = null;
function loadLib() {
  libPromise ??= (async () => {
    const unwrap = <T,>(m: unknown): T => ((m as { default?: T }).default ?? (m as T)) as T;
    const [bcMod, base, extra, extra2] = await Promise.all([
      import("butterchurn"),
      import("butterchurn-presets"),
      import("butterchurn-presets/lib/butterchurnPresetsExtra.min.js"),
      import("butterchurn-presets/lib/butterchurnPresetsExtra2.min.js"),
    ]);
    const presets: PresetMap = {};
    for (const pack of [base, extra, extra2]) {
      const p = unwrap<{ getPresets: () => PresetMap }>(pack);
      Object.assign(presets, p.getPresets());
    }
    return { bc: unwrap<Butterchurn>(bcMod), presets };
  })();
  return libPromise;
}

export function MilkdropOverlay() {
  const open = useVisualizerStore((s) => s.open);
  const close = useVisualizerStore((s) => s.close);
  const favorites = useSettingsStore((s) => s.vizFavorites);
  const [name, setName] = useState<string | null>(null);
  const [nameVisible, setNameVisible] = useState(false);
  const [controls, setControls] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const api = useRef<{
    next: () => void;
    prev: () => void;
    random: () => void;
    current: () => string | null;
  } | null>(null);

  // Native menu bridge + global V toggle (stays mounted while closed).
  useEffect(() => {
    void invoke("sync_visualizer", { open, preset: "milkdrop" }).catch(() => {});
  }, [open]);
  useEffect(() => {
    const un = listen<string>("menu-action", (e) => {
      if (e.payload.startsWith("visualizer:")) useVisualizerStore.getState().toggle();
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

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

  // Mouse movement shows the controls; they hide again after 2.5 s of stillness.
  useEffect(() => {
    if (!controls) return;
    const t = setTimeout(() => setControls(false), 2500);
    return () => clearTimeout(t);
  }, [controls]);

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
        const quality = () => useSettingsStore.getState().vizQuality;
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
          if (s.vizFavoritesOnly) {
            const fav = names.filter((n) => s.vizFavorites.includes(n));
            if (fav.length) names = fav;
          }
          return names.length ? names : Object.keys(presets);
        };
        const history: string[] = [];
        let hi = -1;
        const show = (n: string, blend = useSettingsStore.getState().vizBlend) => {
          viz.loadPreset(presets[n], blend);
          flashName(n);
        };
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
        api.current = { next, prev, random, current: () => history[hi] ?? null };
        random();

        const resetCycle = () => {
          if (cycleTimer) clearInterval(cycleTimer);
          const secs = useSettingsStore.getState().vizCycle;
          cycleTimer = secs > 0 ? setInterval(next, secs * 1000) : null;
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
        const loop = (now: number) => {
          raf = requestAnimationFrame(loop);
          if (now - last < FRAME_MS - 2) return; // 60 fps cap (ProMotion renders every other frame)
          last = now;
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
          viz.render({
            audioLevels: { timeByteArray: mono, timeByteArrayL: left, timeByteArrayR: right },
          });
        };
        raf = requestAnimationFrame(loop);

        cleanupRef.current = () => {
          unSettings();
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
  }, [open, flashName]);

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
        case "n":
        case "N":
          setNameVisible((v) => !v);
          return true;
        default:
          return false;
      }
    },
    [close],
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

  if (!open) return null;
  const fav = !!name && favorites.includes(name);
  const press = (key: string) => void act(key);
  return (
    <div
      className={`mdv${controls ? " mdv--controls" : ""}`}
      onMouseMove={() => setControls(true)}
      onDoubleClick={close}
    >
      <canvas ref={canvasRef} className="mdv-canvas" />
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
          title="Favourite (F)"
          onClick={() => press("f")}
        >
          {fav ? "★" : "☆"}
        </button>
        <button className="mdv-btn" title="Hide this preset (X)" onClick={() => press("x")}>
          ⊘
        </button>
        <button className="mdv-btn" title="Close (Esc)" onClick={close}>
          ✕
        </button>
      </div>
    </div>
  );
}
