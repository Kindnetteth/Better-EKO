import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { useSettingsStore } from "../../store/useSettingsStore";
import { HIGHLIGHTS } from "./highlights";
import { N, loadLib, type PresetMap } from "./lib";

type Filter = "highlights" | "favourites" | "all";

/**
 * The VJ board's preset browser: pick a preset and it plays in the preview with the music
 * (the cue), without touching what's on screen; Take sends it live.
 */
export function PresetBrowser({ live }: { live: string | null }) {
  const [presets, setPresets] = useState<PresetMap | null>(null);
  const [cue, setCue] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("highlights");
  const favs = useSettingsStore((s) => s.vizFavorites);
  const hidden = useSettingsStore((s) => s.vizHidden);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loadRef = useRef<((name: string) => void) | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // The preview: its own small visualizer, fed the same audio as the screens.
  useEffect(() => {
    let disposed = false;
    let raf = 0;
    const canvas = canvasRef.current;
    if (!canvas) return;
    void loadLib().then(({ bc, presets }) => {
      if (disposed) return;
      setPresets(presets);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      const viz = bc.createVisualizer(new OfflineAudioContext(2, 1, 44100), canvas, {
        width: canvas.width,
        height: canvas.height,
        pixelRatio: 1,
        textureRatio: 1,
      });
      loadRef.current = (n) => presets[n] && viz.loadPreset(presets[n], 0);
      const mono = new Uint8Array(N).fill(128);
      const left = new Uint8Array(N).fill(128);
      const right = new Uint8Array(N).fill(128);
      let pending = false;
      let last = 0;
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (now - last < 1000 / 30 - 2) return; // 30 fps is plenty for a preview
        last = now;
        if (!pending) {
          pending = true;
          void invoke<ArrayBuffer>("engine_waveform")
            .then((buf) => {
              const b = new Uint8Array(buf);
              if (b.length >= N * 3) {
                mono.set(b.subarray(0, N));
                left.set(b.subarray(N, 2 * N));
                right.set(b.subarray(2 * N, 3 * N));
              }
            })
            .catch(() => {})
            .finally(() => (pending = false));
        }
        viz.render({
          audioLevels: { timeByteArray: mono, timeByteArrayL: left, timeByteArrayR: right },
        });
      };
      raf = requestAnimationFrame(loop);
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      loadRef.current = null;
      canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, []);

  // Cue what's live when opened, so the preview isn't empty.
  useEffect(() => {
    if (!cue && live && presets) setCue(live);
  }, [cue, live, presets]);
  useEffect(() => {
    if (cue && presets) loadRef.current?.(cue);
  }, [cue, presets]);

  const names = useMemo(() => {
    if (!presets) return [];
    const hide = new Set(hidden);
    let n =
      filter === "highlights"
        ? HIGHLIGHTS.filter((x) => presets[x])
        : filter === "favourites"
          ? favs.filter((x) => presets[x])
          : Object.keys(presets).sort((a, b) => a.localeCompare(b));
    n = n.filter((x) => !hide.has(x));
    const q = query.trim().toLowerCase();
    return q ? n.filter((x) => x.toLowerCase().includes(q)) : n;
  }, [presets, filter, favs, hidden, query]);

  const take = (n = cue) => {
    if (n) void emit("viz-preset-request", n).catch(() => {});
  };
  const step = (d: number) => {
    if (!names.length) return;
    const i = cue ? names.indexOf(cue) : -1;
    const n = names[Math.min(names.length - 1, Math.max(0, i + d))];
    setCue(n);
    listRef.current
      ?.querySelector(`[data-name="${CSS.escape(n)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const toggleFav = (n: string) => {
    const s = useSettingsStore.getState();
    s.set(
      "vizFavorites",
      s.vizFavorites.includes(n) ? s.vizFavorites.filter((x) => x !== n) : [...s.vizFavorites, n],
    );
  };

  return (
    <aside className="vj-browser">
      <div className="vj-preview">
        <canvas ref={canvasRef} />
        <span className="vj-preview__tag">CUE</span>
        <span className="vj-preview__name" title={cue ?? ""}>
          {cue ?? "Pick a preset"}
        </span>
      </div>
      <div className="vj-browser__actions">
        <button className="vj-take" disabled={!cue || cue === live} onClick={() => take()}>
          {cue && cue === live ? "On screen" : "Take ⏎"}
        </button>
        <button
          className={`vj-btn${cue && favs.includes(cue) ? " on" : ""}`}
          disabled={!cue}
          title="Favourite"
          onClick={() => cue && toggleFav(cue)}
        >
          {cue && favs.includes(cue) ? "★" : "☆"}
        </button>
      </div>
      <input
        className="vj-search"
        placeholder="Search presets"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            step(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") take();
        }}
      />
      <div className="vj-seg">
        {(
          [
            ["highlights", "Highlights"],
            ["favourites", "Favourites"],
            ["all", "All"],
          ] as [Filter, string][]
        ).map(([f, l]) => (
          <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
            {l}
          </button>
        ))}
      </div>
      <div
        className="vj-list"
        ref={listRef}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            step(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") {
            e.preventDefault();
            take();
          }
        }}
      >
        {names.map((n) => (
          <div
            key={n}
            data-name={n}
            className={`vj-row${n === cue ? " cue" : ""}${n === live ? " live" : ""}`}
            onClick={() => setCue(n)}
            onDoubleClick={() => take(n)}
            title="Click to preview · double-click to take"
          >
            <span className="vj-row__name">{n}</span>
            {n === live && <span className="vj-row__live">LIVE</span>}
            <button
              className={`vj-row__fav${favs.includes(n) ? " on" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleFav(n);
              }}
            >
              {favs.includes(n) ? "★" : "☆"}
            </button>
          </div>
        ))}
        {presets && !names.length && <div className="vj-empty">Nothing here</div>}
      </div>
    </aside>
  );
}
