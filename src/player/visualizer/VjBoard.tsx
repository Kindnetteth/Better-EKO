import { useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { LogicalSize, getCurrentWindow } from "@tauri-apps/api/window";
import { useSettingsStore } from "../../store/useSettingsStore";
import {
  FADERS,
  FADER_GROUPS,
  MIRROR_NAMES,
  PADS,
  forget,
  midiLabel,
  pad,
  scanMidi,
  setLearn,
  setVj,
  startVjSync,
  useVj,
  type Fader,
  type Pad,
} from "./vj";
import { PresetBrowser } from "./PresetBrowser";
import "./vj.css";

/** Extra width for the preset browser. */
const BROWSER_W = 360;
/** Typing in a field isn't playing pads. */
const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
};

/** Space is a second Flash key. */
const padForKey = (k: string) =>
  k === " " ? PADS.find((p) => p.id === "flash") : PADS.find((p) => p.key === k.toLowerCase());

/** The VJ board window: faders and pads over the running visualizer, with MIDI learn. */
export function VjBoard() {
  const v = useVj((s) => s.v);
  const learn = useVj((s) => s.learn);
  const map = useSettingsStore((s) => s.vjMidi);
  const [ports, setPorts] = useState<string[] | null>(null);
  const [preset, setPreset] = useState<string | null>(null);
  // Beats, from the leading visualizer: the light blinks, the BPM settles after a few.
  const [bpm, setBpm] = useState(0);
  const led = useRef<HTMLSpanElement>(null);
  const [beatN, setBeatN] = useState(0);
  // The preset browser opens to the right, widening the window by its width.
  const [browser, setBrowser] = useState(false);
  const toggleBrowser = async () => {
    const w = getCurrentWindow();
    const open = !browser;
    try {
      const f = await w.scaleFactor();
      const size = (await w.innerSize()).toLogical(f);
      await w.setSize(
        new LogicalSize(Math.max(760, size.width + (open ? BROWSER_W : -BROWSER_W)), size.height),
      );
    } catch {
      /* the window keeps its size; the layout still fits */
    }
    setBrowser(open);
  };

  useEffect(() => {
    startVjSync();
    void scanMidi().then(setPorts);
    const un = listen<{ name: string }>("viz-preset", (e) => setPreset(e.payload.name));
    const unName = listen<string>("viz-name", (e) => setPreset(e.payload));
    void emit("viz-name-ask").catch(() => {});
    const unBeat = listen<{ bpm: number; n: number }>("vj-beat", (e) => {
      setBpm(e.payload.bpm);
      setBeatN(e.payload.n);
      const l = led.current;
      if (l) {
        l.classList.remove("hit");
        void l.offsetWidth; // restart the blink
        l.classList.add("hit");
      }
    });
    return () => {
      void unBeat.then((f) => f());
      void un.then((f) => f());
      void unName.then((f) => f());
    };
  }, []);

  // Pads from the computer keyboard (Space = Flash while held).
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
      const p = padForKey(e.key);
      if (!p) return;
      e.preventDefault();
      if (!e.repeat) pad(p.id, true);
    };
    const up = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const p = padForKey(e.key);
      if (p) pad(p.id, false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const learning = learn !== null;
  const mapped = (id: string) => Object.keys(map).filter((k) => map[k] === id);
  /** In learn mode a click picks the control; right-click forgets its mapping. */
  const learnProps = (id: string) => ({
    "data-learn": learning ? (learn === id ? "picked" : "on") : undefined,
    // Picking a control in learn mode doesn't also move or press it.
    onPointerDownCapture: (e: React.PointerEvent) => {
      if (!learning || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      setLearn(learn === id ? "" : id);
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (!mapped(id).length) return;
      e.preventDefault();
      forget(id);
    },
  });
  const badge = (id: string) => {
    const m = mapped(id);
    return m.length ? (
      <span className="vj-midi" title="Right-click to forget">
        {midiLabel(m[0])}
        {m.length > 1 ? ` +${m.length - 1}` : ""}
      </span>
    ) : null;
  };

  return (
    <div className="vj" data-theme="dark">
      <header className="vj-top" data-tauri-drag-region>
        <span className="vj-title" data-tauri-drag-region>
          VJ Board
        </span>
        <span className="vj-preset" data-tauri-drag-region title={preset ?? ""}>
          {preset ?? "Open the visualizer, then play with it here"}
        </span>
        <span className="vj-beat" title="Beats heard in the music">
          <span ref={led} className="vj-led" />
          {bpm ? `${bpm} BPM` : "— BPM"}
        </span>
        <span className="vj-ports" title={ports?.join("\n") || "No MIDI controller found"}>
          <i className={ports?.length ? "on" : ""} />
          {ports === null
            ? "MIDI…"
            : ports.length
              ? ports.length === 1
                ? ports[0]
                : `${ports.length} MIDI inputs`
              : "No MIDI controller"}
        </span>
        <button
          className="vj-btn"
          title="Every fader and pad back to normal (0)"
          {...learnProps("reset")}
          onClick={() => pad("reset", true)}
        >
          Reset
          {badge("reset")}
        </button>
        <button
          className="vj-btn"
          title="Look for MIDI controllers again"
          onClick={() => void scanMidi().then(setPorts)}
        >
          Rescan
        </button>
        <button
          className={`vj-btn${learning ? " on" : ""}`}
          title="Click a fader or pad, then move a knob or hit a pad on your controller"
          onClick={() => setLearn(learning ? null : "")}
        >
          {learning ? "Done" : "MIDI Learn"}
        </button>
        <button
          className={`vj-btn${browser ? " on-soft" : ""}`}
          title="Browse presets: preview one with the music, then take it live"
          onClick={() => void toggleBrowser()}
        >
          Presets {browser ? "◂" : "▸"}
        </button>
      </header>
      {learning && (
        <div className="vj-hint">
          {learn
            ? `Now move a knob or hit a pad for ${
                FADERS.find((f) => f.id === learn)?.label ?? PADS.find((p) => p.id === learn)?.label
              }…`
            : "Click the fader or pad to map, then move a knob or hit a pad on your controller. Right-click a control to forget its mapping."}
        </div>
      )}
      <div className="vj-main">
        <div className="vj-body">
          <div className="vj-faders">
            {FADER_GROUPS.map((g) => (
              <section key={g} className="vj-group">
                <h3>{g}</h3>
                <div className="vj-group__row">
                  {FADERS.filter((f) => f.group === g).map((f) => (
                    <FaderView
                      key={f.id}
                      f={f}
                      value={v[f.id]}
                      learnProps={learnProps(f.id)}
                      badge={badge(f.id)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
          <div className="vj-pads">
            {PADS.filter((p) => p.id !== "reset").map((p) => (
              <PadView
                key={p.id}
                p={p}
                value={v[p.id] ?? 0}
                beat={beatN}
                learnProps={learnProps(p.id)}
                badge={badge(p.id)}
              />
            ))}
          </div>
        </div>
        {browser && <PresetBrowser live={preset} />}
      </div>
    </div>
  );
}

interface LearnProps {
  "data-learn": string | undefined;
  onPointerDownCapture: (e: React.PointerEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

function FaderView({
  f,
  value,
  learnProps,
  badge,
}: {
  f: Fader;
  value: number;
  learnProps: LearnProps;
  badge: React.ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const frac = (value - f.min) / (f.max - f.min);
  const defFrac = (f.def - f.min) / (f.max - f.min);
  const fromY = (y: number) => {
    const r = track.current!.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, 1 - (y - r.top) / r.height));
    // A soft detent at the default, so it's easy to land back on.
    const snapped = Math.abs(t - defFrac) < 0.025 ? defFrac : t;
    const x = f.min + snapped * (f.max - f.min);
    setVj({ [f.id]: x });
  };
  return (
    <div className="vj-fader" {...learnProps}>
      <span className="vj-fader__val">{f.fmt(value)}</span>
      <div
        ref={track}
        className="vj-fader__track"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          fromY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (dragging.current) fromY(e.clientY);
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
        onLostPointerCapture={() => (dragging.current = false)}
        onDoubleClick={() => setVj({ [f.id]: f.def })}
        onWheel={(e) => {
          const t = Math.min(1, Math.max(0, frac - e.deltaY * 0.0015));
          setVj({ [f.id]: f.min + t * (f.max - f.min) });
        }}
        title="Drag · scroll · double-click to reset"
      >
        <div className="vj-fader__def" style={{ bottom: `${defFrac * 100}%` }} />
        <div
          className="vj-fader__fill"
          style={{
            bottom: `${Math.min(frac, defFrac) * 100}%`,
            height: `${Math.abs(frac - defFrac) * 100}%`,
          }}
        />
        <div className="vj-fader__cap" style={{ bottom: `${frac * 100}%` }} />
      </div>
      <span className="vj-fader__label">{f.label}</span>
      {badge}
    </div>
  );
}

function PadView({
  p,
  value,
  beat,
  learnProps,
  badge,
}: {
  p: Pad;
  value: number;
  beat: number;
  learnProps: LearnProps;
  badge: React.ReactNode;
}) {
  const [hit, setHit] = useState(false);
  // Beat pads blink with the beats while on, so you can see them working.
  const ref = useRef<HTMLButtonElement>(null);
  const onBeat = (p.id === "strobe" || p.id === "kick") && value > 0;
  useEffect(() => {
    const b = ref.current;
    if (!onBeat || !b || !beat) return;
    b.classList.remove("pulse");
    void b.offsetWidth;
    b.classList.add("pulse");
  }, [beat, onBeat]);
  useEffect(() => {
    if (!hit) return;
    const t = setTimeout(() => setHit(false), 140);
    return () => clearTimeout(t);
  }, [hit]);
  const lit = p.kind === "fire" ? hit : value > 0;
  return (
    <button
      ref={ref}
      className={`vj-pad vj-pad--${p.kind}${lit ? " on" : ""}`}
      title={`${p.hint} (${p.key.toUpperCase()})`}
      {...learnProps}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (p.kind === "fire") setHit(true);
        pad(p.id, true);
      }}
      onPointerUp={() => pad(p.id, false)}
      onPointerLeave={() => p.kind === "hold" && value > 0 && pad(p.id, false)}
    >
      <span className="vj-pad__label">
        {p.label}
        {p.kind === "cycle" && value > 0 ? ` ${MIRROR_NAMES[value]}` : ""}
      </span>
      <span className="vj-pad__key">{p.key.toUpperCase()}</span>
      {badge}
    </button>
  );
}
