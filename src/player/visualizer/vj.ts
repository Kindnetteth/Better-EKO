/**
 * The VJ board: live controls over the running visualizer, from its own window or a MIDI
 * controller.
 *
 * - **Faders** bend the running preset's per-frame variables (zoom, spin, warp, trails,
 *   waveform, how hard it reacts to the music, how fast it moves) and colour the picture
 *   (hue, colour, brightness).
 * - **Pads** fire effects: beat strobe, beat-kick zoom, invert, mirror, freeze, blackout,
 *   flash, hold the preset, next / previous / random.
 *
 * Every window holds the same live values (`vj-set` events; the main window answers a
 * newcomer's `vj-ask`), and the effects are computed from the frame's own audio, so all
 * screens stay frame-identical. MIDI arrives from Rust (`midi` events) and is mapped in the
 * main window only, so a pad press toggles once, not once per window.
 */
import { create } from "zustand";
import { emit, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSettingsStore } from "../../store/useSettingsStore";

export interface Fader {
  id: string;
  group: (typeof FADER_GROUPS)[number];
  label: string;
  min: number;
  max: number;
  def: number;
  /** How the value reads on the board. */
  fmt: (v: number) => string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number) =>
  Math.abs(v) < 0.005 ? "0" : `${v > 0 ? "+" : "−"}${pct(Math.abs(v))}`;

export const FADERS: Fader[] = [
  { id: "react", group: "Feel", label: "React", min: 0, max: 3, def: 1, fmt: pct },
  {
    id: "speed",
    group: "Feel",
    label: "Speed",
    min: 0,
    max: 3,
    def: 1,
    fmt: (v) => `${v.toFixed(2)}×`,
  },
  { id: "trails", group: "Feel", label: "Trails", min: 0, max: 1, def: 0, fmt: pct },
  { id: "wave", group: "Feel", label: "Wave", min: 0, max: 3, def: 1, fmt: pct },
  { id: "zoom", group: "Motion", label: "Zoom", min: -1, max: 1, def: 0, fmt: signed },
  { id: "spin", group: "Motion", label: "Spin", min: -1, max: 1, def: 0, fmt: signed },
  { id: "warp", group: "Motion", label: "Warp", min: 0, max: 4, def: 1, fmt: pct },
  {
    id: "rate",
    group: "Light",
    label: "Strobe",
    min: 2,
    max: 20,
    def: 10,
    fmt: (v) => `${v.toFixed(1)} Hz`,
  },
  { id: "amount", group: "Light", label: "Amount", min: 0, max: 1, def: 1, fmt: pct },
  {
    id: "hue",
    group: "Light",
    label: "Hue",
    min: 0,
    max: 360,
    def: 0,
    fmt: (v) => `${Math.round(v)}°`,
  },
  { id: "sat", group: "Light", label: "Colour", min: 0, max: 2.5, def: 1, fmt: pct },
  { id: "bright", group: "Light", label: "Bright", min: 0, max: 2, def: 1, fmt: pct },
];

export const FADER_GROUPS = ["Feel", "Motion", "Light"] as const;

export type PadKind = "toggle" | "hold" | "cycle" | "fire";
export interface Pad {
  id: string;
  label: string;
  kind: PadKind;
  /** Computer-keyboard key on the board. */
  key: string;
  /** For "cycle": how many states (0 = off). */
  states?: number;
  hint: string;
}

/** The 4 × 4 grid, in this order (keys match the keyboard's rows), then Reset (in the
 *  board's header). */
export const PADS: Pad[] = [
  {
    id: "strobe",
    label: "Strobe",
    kind: "toggle",
    key: "1",
    hint: "Fast, steady white flashes (speed: the Strobe fader)",
  },
  {
    id: "beatflash",
    label: "Beat Flash",
    kind: "toggle",
    key: "2",
    hint: "A white flash on every beat",
  },
  {
    id: "kick",
    label: "Kick",
    kind: "toggle",
    key: "3",
    hint: "The picture punches on every beat",
  },
  { id: "flash", label: "Flash", kind: "hold", key: "4", hint: "White while held (also Space)" },
  { id: "blackout", label: "Blackout", kind: "toggle", key: "q", hint: "Fade to black" },
  { id: "invert", label: "Invert", kind: "toggle", key: "w", hint: "Negative colours" },
  {
    id: "mirror",
    label: "Mirror",
    kind: "cycle",
    states: 4,
    key: "e",
    hint: "Off → left/right → top/bottom → four ways",
  },
  { id: "rainbow", label: "Rainbow", kind: "toggle", key: "r", hint: "Colours cycle round" },
  { id: "freeze", label: "Freeze", kind: "toggle", key: "a", hint: "Hold the picture still" },
  { id: "tunnel", label: "Tunnel", kind: "hold", key: "s", hint: "Fly in while held" },
  { id: "twist", label: "Twist", kind: "hold", key: "d", hint: "Spin while held" },
  { id: "shake", label: "Shake", kind: "hold", key: "f", hint: "Shake the screen while held" },
  {
    id: "hold",
    label: "Hold Preset",
    kind: "toggle",
    key: "z",
    hint: "Stop the presets changing on their own",
  },
  { id: "prev", label: "‹ Prev", kind: "fire", key: "x", hint: "Previous preset" },
  { id: "random", label: "Random", kind: "fire", key: "c", hint: "A random preset" },
  { id: "next", label: "Next ›", kind: "fire", key: "v", hint: "Next preset" },
  {
    id: "reset",
    label: "Reset",
    kind: "fire",
    key: "0",
    hint: "Every fader and pad back to normal",
  },
];

export const MIRROR_NAMES = ["", "⇋", "⇵", "✣"];

export type VjValues = Record<string, number>;

export function defaults(): VjValues {
  const v: VjValues = {};
  for (const f of FADERS) v[f.id] = f.def;
  for (const p of PADS) if (p.kind !== "fire") v[p.id] = 0;
  return v;
}

/** The live values, readable from render loops without React. */
export let vj: VjValues = defaults();

interface VjStore {
  v: VjValues;
  /** The control waiting for a MIDI message to map to it ("" = learning, none picked). */
  learn: string | null;
}

export const useVj = create<VjStore>(() => ({ v: vj, learn: null }));

const LABEL = getCurrentWindow().label;

function apply(patch: VjValues) {
  vj = { ...vj, ...patch };
  useVj.setState({ v: vj });
}

/** Change live values here and in every window. */
export function setVj(patch: VjValues) {
  apply(patch);
  void emit("vj-set", { from: LABEL, patch }).catch(() => {});
}

export function setLearn(learn: string | null) {
  useVj.setState({ learn });
  void emit("vj-learn", { from: LABEL, learn }).catch(() => {});
}

const COMMANDS: Record<string, string> = { prev: "ArrowLeft", next: "ArrowRight", random: "r" };

/** A pad pressed (`down`) or let go, from the board, the keyboard or MIDI. */
export function pad(id: string, down: boolean) {
  const p = PADS.find((x) => x.id === id);
  if (!p) return;
  if (p.kind === "hold") return setVj({ [id]: down ? 1 : 0 });
  if (!down) return;
  if (p.kind === "toggle") return setVj({ [id]: vj[id] ? 0 : 1 });
  if (p.kind === "cycle") return setVj({ [id]: ((vj[id] ?? 0) + 1) % (p.states ?? 2) });
  if (id === "reset") return setVj(defaults());
  const cmd = COMMANDS[id];
  if (cmd) void emit("viz-command", cmd).catch(() => {});
}

let synced = false;
/** Keep this window's live values in step with the others. Call once per window. */
export function startVjSync() {
  if (synced) return;
  synced = true;
  void listen<{ from: string; patch: VjValues }>("vj-set", (e) => {
    if (e.payload.from !== LABEL) apply(e.payload.patch);
  });
  void listen<{ from: string; learn: string | null }>("vj-learn", (e) => {
    if (e.payload.from !== LABEL) useVj.setState({ learn: e.payload.learn });
  });
  if (LABEL === "main") {
    // The main window is always there: it answers newcomers and maps MIDI.
    void listen<string>("vj-ask", () => {
      void emit("vj-set", { from: LABEL, patch: vj }).catch(() => {});
      void emit("vj-learn", { from: LABEL, learn: useVj.getState().learn }).catch(() => {});
    });
    void listen<[number, number, number]>("midi", (e) => onMidi(...e.payload));
  } else {
    void emit("vj-ask", LABEL).catch(() => {});
  }
}

// ---- MIDI ----------------------------------------------------------------------------

/** "cc:<ch>:<num>" | "note:<ch>:<num>", channel 1–16. */
export function midiLabel(key: string): string {
  const [t, ch, n] = key.split(":");
  return `${t === "cc" ? "CC" : "Note"} ${n} · ch ${ch}`;
}

/** The MIDI keys mapped to a control. */
export function mappingsOf(id: string): string[] {
  const m = useSettingsStore.getState().vjMidi;
  return Object.keys(m).filter((k) => m[k] === id);
}

export function forget(id: string) {
  const s = useSettingsStore.getState();
  const m = { ...s.vjMidi };
  for (const k of Object.keys(m)) if (m[k] === id) delete m[k];
  s.set("vjMidi", m);
}

const ccHigh = new Map<string, boolean>();

function onMidi(status: number, d1: number, d2: number) {
  const type = status & 0xf0;
  const ch = (status & 0x0f) + 1;
  let key: string;
  let value: number;
  let down: boolean;
  if (type === 0xb0) {
    key = `cc:${ch}:${d1}`;
    value = d2 / 127;
    down = d2 >= 64;
  } else if (type === 0x90 || type === 0x80) {
    key = `note:${ch}:${d1}`;
    down = type === 0x90 && d2 > 0;
    value = down ? d2 / 127 : 0;
  } else return;

  const learn = useVj.getState().learn;
  if (learn && (type === 0xb0 || down)) {
    // Learning: this message now drives the picked control (and nothing else).
    const s = useSettingsStore.getState();
    s.set("vjMidi", { ...s.vjMidi, [key]: learn });
    setLearn("");
    return;
  }
  const id = useSettingsStore.getState().vjMidi[key];
  if (!id) return;
  const f = FADERS.find((x) => x.id === id);
  if (f) {
    // Notes only press: a note-off doesn't drop the fader back.
    if (type === 0xb0 || down) {
      const x = f.min + value * (f.max - f.min);
      setVj({ [id]: x });
    }
    return;
  }
  if (type === 0xb0) {
    // A button sending CC: act on its edges (127 pressed, 0 released).
    const was = ccHigh.get(key) ?? false;
    ccHigh.set(key, down);
    if (was === down) return;
  }
  pad(id, down);
}

/** Open every MIDI input (and pick up new ones); their names. */
export function scanMidi(): Promise<string[]> {
  return invoke<string[]>("midi_scan").catch(() => []);
}

// ---- Rendering -------------------------------------------------------------------------

type Vars = Record<string, number>;
interface Runner {
  preset: {
    frame_eqs: (a: Vars) => Vars;
    pixel_eqs: ((a: Vars) => Vars) | "";
    __vj?: true;
  };
}

const now = () => performance.now() / 1000;

/**
 * The board's values as the picture uses them: glided towards each frame, so a knob turn
 * or a held pad sweeps smoothly instead of stepping (switches change at once).
 */
export const live: VjValues = defaults();
const GLIDE: Record<string, number> = {
  tunnel: 0.12,
  twist: 0.12,
  shake: 0.25,
  hue: 0.3,
  blackout: 0.08,
};
const SWITCHES = new Set([
  "strobe",
  "beatflash",
  "kick",
  "invert",
  "mirror",
  "rainbow",
  "freeze",
  "hold",
]);

/** Move the live values one frame towards the board's. */
export function stepLive() {
  for (const k of Object.keys(vj)) {
    if (SWITCHES.has(k)) live[k] = vj[k];
    else live[k] += (vj[k] - live[k]) * (GLIDE[k] ?? 0.25);
  }
}

// ---- Beats and tempo ----

/**
 * Beats, from the bass level of each rendered frame. The bass is measured against its own
 * long average (1 = average); a beat is a jump well over the recent level, with a short
 * lockout so one kick counts once.
 */
export const beat = { at: -10, bpm: 0, count: 0 };
const det = { slow: 1, prev: 1, onsets: [] as number[], cand: 0, candN: 0 };

/** Feed one frame's bass (at time `t`, seconds); true on a new beat. */
export function detectBeat(bass: number, t = now()): boolean {
  const rising = bass > det.prev;
  det.prev = bass;
  det.slow += (bass - det.slow) * 0.06;
  const hit = rising && bass > 1.12 && bass > det.slow * 1.22 && t - beat.at > 0.22;
  if (!hit) return false;
  beat.at = t;
  beat.count++;
  det.onsets.push(t);
  while (det.onsets.length && t - det.onsets[0] > 10) det.onsets.shift();
  updateTempo();
  return true;
}

/**
 * Tempo from every pair of beats in the last 10 s (not just neighbours, so a missed or
 * extra beat barely matters): each candidate from 80 to 175 BPM scores how many gaps are a
 * whole number of its beats. The shown tempo only moves to a new value once that value has
 * won several times in a row; near the current one it glides.
 */
function updateTempo() {
  const o = det.onsets;
  if (o.length < 6) return;
  let best = 0;
  let bestScore = 0;
  for (let bpm = 80; bpm <= 175; bpm += 0.5) {
    const p = 60 / bpm;
    let score = 0;
    for (let i = 0; i < o.length; i++)
      for (let j = i + 1; j < o.length; j++) {
        const g = o[j] - o[i];
        if (g > 4) break;
        const k = Math.round(g / p);
        if (k < 1 || k > 8) continue;
        const err = (g - k * p) / 0.025;
        score += Math.exp(-err * err) / Math.sqrt(k);
      }
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }
  if (!best) return;
  if (beat.bpm && Math.abs(best - beat.bpm) < 3) {
    beat.bpm += (best - beat.bpm) * 0.3;
    det.candN = 0;
  } else if (Math.abs(best - det.cand) < 2) {
    if (++det.candN >= (beat.bpm ? 4 : 2)) {
      beat.bpm = best;
      det.candN = 0;
    }
  } else {
    det.cand = best;
    det.candN = 1;
  }
}

/** Forget the tempo (a new song). */
export function resetTempo() {
  det.onsets = [];
  det.candN = 0;
  beat.bpm = 0;
}

/** 1 right on a beat, falling to 0 over `len` seconds. */
export function beatEnv(len: number, t = now()): number {
  const since = t - beat.at;
  return since >= 0 && since < len ? (1 - since / len) ** 2 : 0;
}

// ---- One frame's effects ----

/**
 * Everything the board does to one frame. The leading window works it out and sends it
 * with the frame; the other windows use it as is, so every screen draws exactly the same.
 */
export interface FrameFx {
  /** Reactivity: bass / mid / treble scale. */
  r: number;
  /** Zoom multiplier, added rotation, warp scale, trails (0–1), wave scale. */
  z: number;
  s: number;
  w: number;
  t: number;
  v: number;
  /** CSS filter and transform of the picture; white overlay; black overlay (0–1). */
  f: string;
  k: string;
  l: number;
  b: number;
  /** Mirror mode; 1 = frozen. */
  m: number;
  fr: number;
}

export const NO_FX: FrameFx = {
  r: 1,
  z: 1,
  s: 0,
  w: 1,
  t: 0,
  v: 1,
  f: "",
  k: "",
  l: 0,
  b: 0,
  m: 0,
  fr: 0,
};

/** The effects in use for the frame being drawn. */
export let fx: FrameFx = NO_FX;
export function setFx(f: FrameFx) {
  fx = f;
}

const flashTail = { level: 0 };
const strobeClock = { phase: 0, last: 0, on: false };

/** The leading window: this frame's effects from the board, the beats and the tempo. */
export function frameFx(t = now()): FrameFx {
  stepLive();
  const v = live;
  const kick = v.kick ? beatEnv(0.28, t) : 0;
  // Light: Flash snaps on and lets go with a short tail; Beat Flash hits on each beat and
  // dies fast; Strobe is a real strobe — a short full flash every sixteenth note.
  if (vj.flash) flashTail.level = 1;
  else flashTail.level = flashTail.level * 0.8 < 0.01 ? 0 : flashTail.level * 0.8;
  const since = t - beat.at;
  const beatFlash =
    v.beatflash && since >= 0 && since < 0.16
      ? since < 0.035
        ? 1
        : 1 - (since - 0.035) / 0.125
      : 0;
  // Strobe: its own steady rate (flashes a second, the Strobe fader), not the tempo — a
  // short full flash each cycle, the first one the moment it's switched on.
  let strobe = 0;
  const dt = Math.min(0.1, Math.max(0, t - strobeClock.last));
  strobeClock.last = t;
  if (v.strobe) {
    if (!strobeClock.on) strobeClock.phase = 0;
    else strobeClock.phase = (strobeClock.phase + dt * v.rate) % 1;
    strobe = strobeClock.phase < Math.min(0.45, 0.028 * v.rate) ? v.amount : 0;
  }
  strobeClock.on = !!v.strobe;
  // The picture's own motion (Shake: the whole screen, so it works on every preset).
  const parts: string[] = [];
  let scale = 1 + 0.07 * kick;
  if (v.shake > 0.003) {
    const a = v.shake;
    scale += 0.05 * a;
    parts.push(
      `translate(${(2.2 * a * Math.sin(t * 61.7) * Math.cos(t * 23.3)).toFixed(2)}%, ${(
        2.2 *
        a *
        Math.sin(t * 53.9 + 1.3) *
        Math.cos(t * 17.1)
      ).toFixed(2)}%)`,
    );
  }
  if (scale > 1.0005) parts.push(`scale(${scale.toFixed(4)})`);
  return {
    r: v.react,
    z: 1 + 0.1 * v.zoom + 0.12 * v.tunnel + 0.04 * kick,
    s: 0.1 * v.spin + 0.12 * v.twist,
    w: v.warp,
    t: v.trails,
    v: v.wave,
    f: cssFilter(v, t),
    k: parts.join(" "),
    l: Math.max(flashTail.level, beatFlash * 0.95, strobe),
    b: Math.min(1, Math.max(0, v.blackout)),
    m: v.mirror,
    fr: v.freeze ? 1 : 0,
  };
}

const AUDIO = ["bass", "mid", "treb", "bass_att", "mid_att", "treb_att"];

/** Motion on one set of variables (a frame's, or one point's of the picture). */
function move(o: Vars) {
  const f = fx;
  if (Math.abs(f.z - 1) > 1e-5) o.zoom *= f.z;
  if (Math.abs(f.s) > 1e-5) o.rot += f.s;
}

/** Bend a freshly loaded preset by the frame's effects. Call after every `loadPreset`. */
export function hookPreset(renderer: unknown) {
  const p = (renderer as { presetEquationRunner?: Runner }).presetEquationRunner?.preset;
  if (!p || p.__vj) return;
  p.__vj = true;
  const perPoint = typeof p.pixel_eqs === "function";
  const frame = p.frame_eqs;
  p.frame_eqs = (a: Vars) => {
    const f = fx;
    if (Math.abs(f.r - 1) > 0.002) for (const k of AUDIO) if (typeof a[k] === "number") a[k] *= f.r;
    const o = frame(a);
    // A preset with per-point equations sets its own zoom and spin for every point of the
    // picture, from scratch: the motion goes on after those instead (below).
    if (!perPoint) move(o);
    if (Math.abs(f.w - 1) > 1e-3) o.warp *= f.w;
    if (f.t > 1e-3) o.decay = Math.min(0.997, o.decay + (1 - o.decay) * f.t);
    if (Math.abs(f.v - 1) > 1e-3) {
      o.wave_a = Math.min(1, o.wave_a * f.v);
      o.wave_scale *= f.v;
    }
    return o;
  };
  if (perPoint) {
    const point = p.pixel_eqs as (a: Vars) => Vars;
    p.pixel_eqs = (a: Vars) => {
      const o = point(a);
      move(o);
      return o;
    };
  }
}

/** The CSS filter for the colour faders, Rainbow and Invert ("" when untouched). */
export function cssFilter(v: VjValues, t = now()): string {
  const f: string[] = [];
  const hue = (v.hue + (v.rainbow ? t * 60 : 0)) % 360;
  if (hue > 0.5) f.push(`hue-rotate(${hue.toFixed(0)}deg)`);
  if (Math.abs(v.sat - 1) > 0.005) f.push(`saturate(${v.sat.toFixed(2)})`);
  if (Math.abs(v.bright - 1) > 0.005) f.push(`brightness(${v.bright.toFixed(2)})`);
  if (v.invert) f.push("invert(1)");
  return f.join(" ");
}

/** Draw `src` mirrored into `dst` (mode 1 = left/right, 2 = top/bottom, 3 = four ways). */
export function drawMirror(src: HTMLCanvasElement, dst: HTMLCanvasElement, mode: number) {
  if (dst.width !== src.width || dst.height !== src.height) {
    dst.width = src.width;
    dst.height = src.height;
  }
  const c = dst.getContext("2d");
  if (!c) return;
  const w = src.width;
  const h = src.height;
  const hw = w / 2;
  const hh = h / 2;
  const sw = mode === 2 ? w : hw;
  const sh = mode === 1 ? h : hh;
  const quad = (fx: boolean, fy: boolean, x: number, y: number) => {
    c.setTransform(fx ? -1 : 1, 0, 0, fy ? -1 : 1, fx ? x + sw : x, fy ? y + sh : y);
    c.drawImage(src, 0, 0, sw, sh, 0, 0, sw, sh);
  };
  quad(false, false, 0, 0);
  if (mode !== 2) quad(true, false, hw, 0);
  if (mode !== 1) quad(false, true, 0, hh);
  if (mode === 3) quad(true, true, hw, hh);
  c.setTransform(1, 0, 0, 1, 0, 0);
}
