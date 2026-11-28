import { useEffect, useMemo, useRef, useState } from "react";
import { nativeEngine, type PeqBand, type PeqKind } from "../audio/nativeEngine";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSettingsStore, type EqRange } from "../store/useSettingsStore";
import { bandResponse, hasGain, totalResponse } from "../audio/peqMath";
import { useCanvasLoop, hzLabel } from "./meters/canvas";
import { useContextMenu, type MenuItem } from "./ContextMenu";

/**
 * Advanced EQ: an 8-band parametric editor in the style of a modern plugin EQ.
 *
 * Graph: log 20 Hz–20 kHz, selectable ±6/12/18/30 dB range, the live post-EQ spectrum behind
 * the curve, each band's contribution tinted, and the combined response on top. The curve uses the same formulas the engine runs (`peqMath.ts`).
 *
 *  • Click ON the curve (a ghost node shows where) or double-click anywhere: add a band. The
 *    position decides the type — cut at the very edges, shelf just inside, bell elsewhere.
 *  • Drag a node: frequency / gain (⇧ for fine).   • Scroll on a node: Q (the page won't move).
 *  • Double-click a node: reset gain.   • ⌥-click or ⌫: delete.   • Right-click: type / slope.
 */

const LO = 20;
const HI = 20000;
const MAX_BANDS = 8;
const COLORS = [
  "255, 99, 99",
  "255, 166, 77",
  "240, 220, 80",
  "110, 220, 120",
  "80, 200, 230",
  "100, 140, 255",
  "180, 120, 255",
  "255, 110, 200",
];
const KINDS: [PeqKind, string][] = [
  ["bell", "Bell"],
  ["lowShelf", "Low Shelf"],
  ["highShelf", "High Shelf"],
  ["lowCut", "Low Cut"],
  ["highCut", "High Cut"],
  ["notch", "Notch"],
];
const RANGES: EqRange[] = [6, 12, 18, 30];
const N_POINTS = 320;
const FREQS = Array.from({ length: N_POINTS }, (_, i) => LO * (HI / LO) ** (i / (N_POINTS - 1)));
/** Zones across the width that decide what a new band is: cut at the very edges, shelf
 *  just inside them, bell everywhere else (most of the graph). */
const CUT_ZONE = 0.035;
const SHELF_ZONE = 0.11;
/** How close (px) to the curve the pointer must be to place a band on it. */
const CURVE_PICK = 9;

/** The band a click at width-fraction `frac` creates. */
function kindForZone(frac: number): PeqKind {
  if (frac < CUT_ZONE) return "lowCut";
  if (frac < SHELF_ZONE) return "lowShelf";
  if (frac > 1 - CUT_ZONE) return "highCut";
  if (frac > 1 - SHELF_ZONE) return "highShelf";
  return "bell";
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const fmtHz = (f: number) =>
  f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${f.toFixed(f < 100 ? 1 : 0)} Hz`;
const isCutKind = (k: PeqKind) => k === "lowCut" || k === "highCut";

interface Geo {
  padL: number;
  padT: number;
  pw: number;
  ph: number;
  range: number;
  xOf: (f: number) => number;
  fOf: (x: number) => number;
  yOf: (db: number) => number;
  dbOf: (y: number) => number;
}

function geometry(w: number, h: number, range: number): Geo {
  const padL = 8;
  const padR = 34;
  const padT = 10;
  const padB = 20;
  const pw = Math.max(1, w - padL - padR);
  const ph = Math.max(1, h - padT - padB);
  const span = Math.log(HI / LO);
  return {
    padL,
    padT,
    pw,
    ph,
    range,
    xOf: (f) => padL + (Math.log(clamp(f, LO, HI) / LO) / span) * pw,
    fOf: (x) => LO * Math.exp((clamp(x - padL, 0, pw) / pw) * span),
    yOf: (db) => padT + ((range - clamp(db, -range, range)) / (2 * range)) * ph,
    dbOf: (y) => range - ((y - padT) / ph) * 2 * range,
  };
}

export function AdvancedEq() {
  const peq = usePlayerStore((s) => s.peq);
  const rate = usePlayerStore((s) => s.engineInfo?.rate ?? 48000);
  const range = useSettingsStore((s) => s.eqRange);
  const [sel, setSel] = useState<number | null>(peq.bands.length ? 0 : null);
  const drag = useRef<{
    i: number;
    x0: number;
    y0: number;
    f0: number;
    g0: number;
    created: number;
  } | null>(null);
  const hover = useRef<number | null>(null);
  /** Where a click would place a new band (on the curve), or null. */
  const ghost = useRef<{ x: number; y: number; kind: PeqKind } | null>(null);
  /** When the last band was created by a click (so the dblclick that follows is ignored). */
  const lastCreated = useRef(0);
  const { open: openMenu, menu } = useContextMenu();

  useEffect(() => nativeEngine.useSpectrumFeed(), []);

  const setBands = (bands: PeqBand[]) => {
    const cur = usePlayerStore.getState().peq;
    usePlayerStore.getState().setPeq({ ...cur, bands });
  };
  const patch = (i: number, p: Partial<PeqBand>) =>
    setBands(usePlayerStore.getState().peq.bands.map((b, k) => (k === i ? { ...b, ...p } : b)));
  const remove = (i: number) => {
    const bands = usePlayerStore.getState().peq.bands;
    setBands(bands.filter((_, k) => k !== i));
    setSel(bands.length > 1 ? Math.max(0, i - 1) : null);
  };
  const add = (b: Partial<PeqBand>): number | null => {
    const bands = usePlayerStore.getState().peq.bands;
    if (bands.length >= MAX_BANDS) return null;
    const band: PeqBand = {
      enabled: true,
      kind: "bell",
      freq: 1000,
      gain: 0,
      q: 1,
      slope: 12,
      ...b,
    };
    setBands([...bands, band]);
    setSel(bands.length);
    return bands.length;
  };

  // Curves are recomputed only when the settings change, not per frame.
  const fs = Math.max(rate, 44100);
  const curves = useMemo(
    () => ({
      total: totalResponse(peq, FREQS, fs),
      bands: peq.bands.map((b) => bandResponse(b, FREQS, fs)),
    }),
    [peq, fs],
  );
  const live = useRef({ curves, peq, sel, range });
  useEffect(() => {
    live.current = { curves, peq, sel, range };
  });

  const nodePos = (b: PeqBand, g: Geo) => ({
    x: g.xOf(b.freq),
    y: g.yOf(hasGain(b.kind) ? b.gain : 0),
  });

  const ref = useCanvasLoop(({ ctx, w, h, ink }) => {
    const { curves: cv, peq: p, sel: selected, range: rg } = live.current;
    const g = geometry(w, h, rg);
    const bottom = g.padT + g.ph;
    ctx.clearRect(0, 0, w, h);

    // Live spectrum (post-EQ), mapped so 0 dBFS sits at the top of the graph.
    const spec = usePlayerStore.getState().engineActive ? nativeEngine.getSpectrum() : [];
    if (spec.length) {
      const slope = useSettingsStore.getState().spectrumSlope;
      const n = spec.length;
      const grad = ctx.createLinearGradient(0, g.padT, 0, bottom);
      grad.addColorStop(0, `rgba(${ink},0.16)`);
      grad.addColorStop(1, `rgba(${ink},0.02)`);
      ctx.beginPath();
      ctx.moveTo(g.padL, bottom);
      for (let b = 0; b < n; b++) {
        const fc = LO * (HI / LO) ** ((b + 0.5) / n);
        const db = spec[b] + slope * Math.log2(fc / 1000);
        ctx.lineTo(g.xOf(fc), g.padT + (clamp(-db, 0, 90) / 90) * g.ph);
      }
      ctx.lineTo(g.padL + g.pw, bottom);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Zone hints: cut at the very edges, shelf just inside.
    ctx.fillStyle = `rgba(${ink},0.035)`;
    ctx.fillRect(g.padL, g.padT, g.pw * CUT_ZONE, g.ph);
    ctx.fillRect(g.padL + g.pw * (1 - CUT_ZONE), g.padT, g.pw * CUT_ZONE, g.ph);
    ctx.fillStyle = `rgba(${ink},0.015)`;
    ctx.fillRect(g.padL + g.pw * CUT_ZONE, g.padT, g.pw * (SHELF_ZONE - CUT_ZONE), g.ph);
    ctx.fillRect(g.padL + g.pw * (1 - SHELF_ZONE), g.padT, g.pw * (SHELF_ZONE - CUT_ZONE), g.ph);

    // Grid
    const step = rg <= 6 ? 2 : rg <= 12 ? 3 : rg <= 18 ? 6 : 10;
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.lineWidth = 1;
    ctx.textBaseline = "middle";
    for (let db = -rg; db <= rg; db += step) {
      const y = Math.round(g.yOf(db)) + 0.5;
      ctx.strokeStyle = `rgba(${ink},${db === 0 ? 0.2 : 0.06})`;
      ctx.beginPath();
      ctx.moveTo(g.padL, y);
      ctx.lineTo(g.padL + g.pw, y);
      ctx.stroke();
      ctx.fillStyle = `rgba(${ink},0.4)`;
      ctx.textAlign = "left";
      ctx.fillText(`${db > 0 ? "+" : ""}${db}`, g.padL + g.pw + 6, y);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const f of [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(g.xOf(f)) + 0.5;
      ctx.strokeStyle = `rgba(${ink},0.06)`;
      ctx.beginPath();
      ctx.moveTo(x, g.padT);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.fillStyle = `rgba(${ink},0.4)`;
      ctx.fillText(hzLabel(f), x, bottom + 6);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(g.padL, g.padT, g.pw, g.ph);
    ctx.clip();

    // Per-band contributions
    const zero = g.yOf(0);
    p.bands.forEach((b, i) => {
      const r = cv.bands[i];
      if (!b.enabled || !r) return;
      ctx.beginPath();
      ctx.moveTo(g.padL, zero);
      for (let k = 0; k < N_POINTS; k++) ctx.lineTo(g.xOf(FREQS[k]), g.yOf(r[k]));
      ctx.lineTo(g.padL + g.pw, zero);
      ctx.closePath();
      ctx.fillStyle = `rgba(${COLORS[i]},${selected === i ? 0.26 : 0.12})`;
      ctx.fill();
      if (selected === i) {
        ctx.strokeStyle = `rgba(${COLORS[i]},0.7)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let k = 0; k < N_POINTS; k++) {
          const x = g.xOf(FREQS[k]);
          const y = g.yOf(r[k]);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    });

    // Combined curve
    ctx.beginPath();
    for (let k = 0; k < N_POINTS; k++) {
      const x = g.xOf(FREQS[k]);
      const y = g.yOf(cv.total[k]);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 4;
    ctx.strokeStyle = p.enabled ? "rgba(255,255,255,0.95)" : `rgba(${ink},0.35)`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Ghost node: where a click on the curve would place a band.
    const gh = ghost.current;
    if (gh && !drag.current) {
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(255,255,255,0.8)";
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.beginPath();
      ctx.arc(gh.x, gh.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.font = "700 11px ui-monospace, SF Mono, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("+", gh.x, gh.y + 0.5);
      ctx.font = "600 9.5px ui-monospace, SF Mono, Menlo, monospace";
      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.fillText(KINDS.find((k) => k[0] === gh.kind)?.[1] ?? "", gh.x, gh.y - 16);
    }
    ctx.restore();

    // Nodes (always inside the plot)
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 9.5px ui-monospace, SF Mono, Menlo, monospace";
    p.bands.forEach((b, i) => {
      const { x, y } = nodePos(b, g);
      const on = b.enabled && p.enabled;
      const isSel = selected === i;
      const r = isSel ? 9.5 : 8;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = on ? `rgba(${COLORS[i]},0.95)` : `rgba(${ink},0.25)`;
      ctx.shadowColor = "rgba(0,0,0,0.4)";
      ctx.shadowBlur = 5;
      ctx.fill();
      ctx.shadowBlur = 0;
      if (isSel || hover.current === i) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(0,0,0,0.78)";
      ctx.fillText(String(i + 1), x, y + 0.5);
    });

    // Readout
    const ri = drag.current?.i ?? hover.current ?? selected;
    const rb = ri != null ? p.bands[ri] : undefined;
    if (rb) {
      const label = `${KINDS.find((k) => k[0] === rb.kind)?.[1]}  ${fmtHz(rb.freq)}${
        hasGain(rb.kind) ? `  ${rb.gain > 0 ? "+" : ""}${rb.gain.toFixed(1)} dB` : ""
      }${isCutKind(rb.kind) ? `  ${rb.slope} dB/oct` : ""}  Q ${rb.q.toFixed(2)}`;
      ctx.font = "600 10.5px ui-monospace, SF Mono, Menlo, monospace";
      const tw = ctx.measureText(label).width + 14;
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.beginPath();
      ctx.roundRect(g.padL + 8, g.padT + 6, tw, 19, 6);
      ctx.fill();
      ctx.fillStyle = `rgba(${COLORS[ri!]},1)`;
      ctx.fillRect(g.padL + 8, g.padT + 6, 3, 19);
      ctx.fillStyle = "rgba(255,255,255,0.94)";
      ctx.textAlign = "left";
      ctx.fillText(label, g.padL + 16, g.padT + 16);
    }
  });

  // ── Pointer helpers ────────────────────────────────────────────────────────
  const local = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, g: geometry(r.width, r.height, range) };
  };
  const hitAt = (x: number, y: number, g: Geo): number | null => {
    let best: number | null = null;
    let bestD = 13;
    usePlayerStore.getState().peq.bands.forEach((b, i) => {
      const p = nodePos(b, g);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };

  /** The combined curve's value (dB) at x — to place new bands exactly on the line. */
  const curveDbAt = (x: number, g: Geo) => {
    const f = g.fOf(x);
    const t = (Math.log(f / LO) / Math.log(HI / LO)) * (N_POINTS - 1);
    const i = Math.max(0, Math.min(N_POINTS - 2, Math.floor(t)));
    const tot = live.current.curves.total;
    return tot[i] + (tot[i + 1] - tot[i]) * (t - i);
  };
  /** Add a band of the zone's type at x, at gain `gain` (cuts ignore it). */
  const addAt = (x: number, g: Geo, gain: number): number | null => {
    const kind = kindForZone((x - g.padL) / g.pw);
    const freq = g.fOf(x);
    const gn = Math.round(clamp(gain, -g.range, g.range) * 10) / 10;
    if (kind === "lowCut" || kind === "highCut")
      return add({ kind, freq: clamp(freq, 25, 18000), q: 0.71, slope: 24 });
    if (kind === "lowShelf" || kind === "highShelf") return add({ kind, freq, gain: gn, q: 0.71 });
    return add({ freq, gain: gn });
  };
  const onCurve = (x: number, y: number, g: Geo) =>
    Math.abs(g.yOf(curveDbAt(x, g)) - y) <= CURVE_PICK;

  // Native, non-passive wheel listener: over a node it adjusts Q and stops the page
  // scrolling; anywhere else the page scrolls normally.
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      const { x, y, g } = local(e);
      const i = drag.current?.i ?? hitAt(x, y, g);
      if (i == null) return;
      e.preventDefault();
      const b = usePlayerStore.getState().peq.bands[i];
      if (!b) return;
      const q = clamp(b.q * Math.exp(-e.deltaY * (e.shiftKey ? 0.0008 : 0.003)), 0.1, 30);
      setSel(i);
      patch(i, { q: Math.round(q * 100) / 100 });
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  const bandMenu = (i: number): MenuItem[] => {
    const b = peq.bands[i];
    const items: MenuItem[] = KINDS.map(([k, l]) => ({
      label: `${b.kind === k ? "✓ " : "   "}${l}`,
      onSelect: () => patch(i, { kind: k, q: isCutKind(k) ? 0.71 : b.q }),
    }));
    if (isCutKind(b.kind)) {
      items.push({ separator: true });
      for (const sl of [12, 24, 48] as const)
        items.push({
          label: `${b.slope === sl ? "✓ " : "   "}${sl} dB/oct`,
          onSelect: () => patch(i, { slope: sl }),
        });
    }
    items.push({ separator: true });
    items.push({
      label: b.enabled ? "Bypass Band" : "Enable Band",
      onSelect: () => patch(i, { enabled: !b.enabled }),
    });
    items.push({ label: "Delete Band", danger: true, onSelect: () => remove(i) });
    return items;
  };

  const b = sel != null ? peq.bands[sel] : undefined;

  return (
    <div className={`peq${peq.enabled ? "" : " off"}`}>
      <div className="peq-graph-wrap">
        <canvas
          ref={ref}
          className="peq-graph"
          tabIndex={0}
          role="application"
          aria-label="Advanced EQ graph. Click the curve to add a band; drag nodes to adjust."
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            const { x, y, g } = local(e);
            let i = hitAt(x, y, g);
            let created = 0;
            if (i != null && e.altKey) {
              remove(i);
              return;
            }
            if (i == null) {
              // Only a click ON the curve places a band (it can then be dragged straight
              // away). A click anywhere else just deselects.
              if (!onCurve(x, y, g)) {
                setSel(null);
                return;
              }
              i = addAt(x, g, curveDbAt(x, g));
              if (i == null) return;
              created = performance.now();
              lastCreated.current = created;
              ghost.current = null;
            }
            setSel(i);
            const bd = usePlayerStore.getState().peq.bands[i];
            drag.current = { i, x0: x, y0: y, f0: bd.freq, g0: bd.gain, created };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const { x, y, g } = local(e);
            const d = drag.current;
            if (d) {
              const bd = usePlayerStore.getState().peq.bands[d.i];
              if (!bd) return;
              const k = e.shiftKey ? 0.2 : 1;
              const span = Math.log(HI / LO);
              const freq = clamp(d.f0 * Math.exp(((x - d.x0) / g.pw) * span * k), LO, HI);
              const gain = clamp(d.g0 - ((y - d.y0) / g.ph) * 2 * g.range * k, -g.range, g.range);
              patch(
                d.i,
                hasGain(bd.kind)
                  ? { freq: Math.round(freq * 10) / 10, gain: Math.round(gain * 10) / 10 }
                  : { freq: Math.round(freq * 10) / 10 },
              );
            } else {
              hover.current = hitAt(x, y, g);
              const can =
                hover.current == null &&
                usePlayerStore.getState().peq.bands.length < MAX_BANDS &&
                onCurve(x, y, g);
              ghost.current = can
                ? { x, y: g.yOf(curveDbAt(x, g)), kind: kindForZone((x - g.padL) / g.pw) }
                : null;
              e.currentTarget.style.cursor =
                hover.current != null ? "grab" : can ? "copy" : "default";
            }
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerLeave={() => {
            hover.current = null;
            ghost.current = null;
          }}
          onDoubleClick={(e) => {
            const { x, y, g } = local(e);
            // The first click of a double-click on the curve already created the band.
            if (performance.now() - lastCreated.current < 450) return;
            const i = hitAt(x, y, g);
            if (i == null) {
              // Double-click anywhere adds a band there, at the pointer's gain.
              addAt(x, g, g.dbOf(y));
              return;
            }
            const bd = usePlayerStore.getState().peq.bands[i];
            if (hasGain(bd.kind)) patch(i, { gain: 0 });
          }}
          onContextMenu={(e) => {
            const { x, y, g } = local(e);
            const i = hitAt(x, y, g);
            if (i == null) {
              e.preventDefault();
              return;
            }
            setSel(i);
            openMenu(bandMenu(i))(e);
          }}
          onKeyDown={(e) => {
            if ((e.key === "Backspace" || e.key === "Delete") && sel != null) {
              e.preventDefault();
              e.stopPropagation();
              remove(sel);
            }
          }}
        />
        <div className="peq-range" role="radiogroup" aria-label="Graph range">
          {RANGES.map((r) => (
            <button
              key={r}
              role="radio"
              aria-checked={range === r}
              className={range === r ? "on" : ""}
              onClick={() => useSettingsStore.getState().set("eqRange", r)}
            >
              ±{r}
            </button>
          ))}
        </div>
      </div>
      <div className="peq-bar">
        <div className="peq-chips">
          {peq.bands.map((bd, i) => (
            <button
              key={i}
              className={`peq-chip${sel === i ? " on" : ""}${bd.enabled ? "" : " bypassed"}`}
              style={{ ["--c" as string]: COLORS[i] }}
              onClick={() => setSel(i)}
              onContextMenu={openMenu(bandMenu(i))}
              title={`Band ${i + 1}`}
            >
              {i + 1}
            </button>
          ))}
        </div>
        {b && sel != null ? (
          <div className="peq-inspect">
            <select
              className="set-select"
              value={b.kind}
              onChange={(e) => {
                const k = e.target.value as PeqKind;
                patch(sel, { kind: k, q: isCutKind(k) ? 0.71 : b.q });
              }}
              aria-label="Band type"
            >
              {KINDS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
            <Num
              label="Freq"
              value={b.freq}
              unit="Hz"
              min={LO}
              max={HI}
              digits={b.freq < 100 ? 1 : 0}
              onChange={(v) => patch(sel, { freq: v })}
            />
            {hasGain(b.kind) && (
              <Num
                label="Gain"
                value={b.gain}
                unit="dB"
                min={-30}
                max={30}
                digits={1}
                onChange={(v) => patch(sel, { gain: v })}
              />
            )}
            <Num
              label="Q"
              value={b.q}
              min={0.1}
              max={30}
              digits={2}
              onChange={(v) => patch(sel, { q: v })}
            />
            {isCutKind(b.kind) && (
              <select
                className="set-select"
                value={b.slope}
                onChange={(e) => patch(sel, { slope: Number(e.target.value) as 12 | 24 | 48 })}
                aria-label="Slope"
              >
                <option value={12}>12 dB/oct</option>
                <option value={24}>24 dB/oct</option>
                <option value={48}>48 dB/oct</option>
              </select>
            )}
            <button
              className={`eq-power${b.enabled ? " on" : ""}`}
              onClick={() => patch(sel, { enabled: !b.enabled })}
            >
              {b.enabled ? "ON" : "BYPASS"}
            </button>
            <button className="set-link danger" onClick={() => remove(sel)}>
              Delete
            </button>
          </div>
        ) : (
          <div className="peq-hint">
            Click the curve to add a band (edges: cuts, then shelves) · scroll a node for Q ·
            right-click for type
          </div>
        )}
        <div className="peq-out">
          <Num
            label="Output"
            value={peq.preamp}
            unit="dB"
            min={-24}
            max={12}
            digits={1}
            onChange={(v) => usePlayerStore.getState().setPeq({ ...peq, preamp: v })}
          />
          <button
            className="set-link"
            onClick={() => {
              usePlayerStore.getState().setPeq({ ...peq, bands: [], preamp: 0 });
              setSel(null);
            }}
            disabled={peq.bands.length === 0 && peq.preamp === 0}
          >
            Reset
          </button>
        </div>
      </div>
      {menu}
    </div>
  );
}

/** Compact numeric field: type a value (accepts "2.5k"), or scroll on it. */
function Num({
  label,
  value,
  unit,
  min,
  max,
  digits,
  onChange,
}: {
  label: string;
  value: number;
  unit?: string;
  min: number;
  max: number;
  digits: number;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const commit = (s: string) => {
    let v = parseFloat(s.replace(",", "."));
    if (/k/i.test(s)) v *= 1000;
    if (Number.isFinite(v)) onChange(clamp(v, min, max));
    setText(null);
  };
  const live = useRef({ value, onChange });
  useEffect(() => {
    live.current = { value, onChange };
  });
  // Non-passive so scrolling the field never scrolls the page.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = live.current.value;
      const step = label === "Freq" ? v * 0.02 : label === "Q" ? v * 0.05 : 0.5;
      live.current.onChange(clamp(v - Math.sign(e.deltaY) * step, min, max));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [label, min, max]);
  return (
    <label className="peq-num">
      <span>{label}</span>
      <input
        ref={ref}
        value={text ?? value.toFixed(digits)}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setText(null);
          e.stopPropagation();
        }}
        aria-label={label}
      />
      {unit && <em>{unit}</em>}
    </label>
  );
}
