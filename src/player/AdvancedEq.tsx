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
 * the curve, each band's contribution tinted, the combined response on top, and the selected
 * bell's bandwidth marked. The curve uses the same formulas the engine runs (`peqMath.ts`).
 *
 *  • Click empty space and drag: create a band (near the left/right edge: a low/high cut).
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
/** Fraction of the width at each edge where a click creates a cut instead of a bell. */
const EDGE = 0.06;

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

    // Edge zones hint (where a click creates a cut).
    ctx.fillStyle = `rgba(${ink},0.025)`;
    ctx.fillRect(g.padL, g.padT, g.pw * EDGE, g.ph);
    ctx.fillRect(g.padL + g.pw * (1 - EDGE), g.padT, g.pw * EDGE, g.ph);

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

    // Bandwidth marker for the selected bell (−3 dB-ish edges from Q).
    const sb = selected != null ? p.bands[selected] : undefined;
    if (sb && (sb.kind === "bell" || sb.kind === "notch")) {
      const bw = (2 * Math.asinh(1 / (2 * sb.q))) / Math.LN2; // octaves
      const fl = sb.freq / 2 ** (bw / 2);
      const fh = sb.freq * 2 ** (bw / 2);
      const y = nodePos(sb, g).y;
      ctx.strokeStyle = `rgba(${COLORS[selected!]},0.8)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(g.xOf(fl), y);
      ctx.lineTo(g.xOf(fh), y);
      ctx.stroke();
      for (const f of [fl, fh]) {
        ctx.beginPath();
        ctx.arc(g.xOf(f), y, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${COLORS[selected!]},0.9)`;
        ctx.fill();
      }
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
          aria-label="Advanced EQ graph. Click and drag to add a band; drag nodes to adjust."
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
              // Create a band where the user clicked, then keep dragging it.
              const frac = (x - g.padL) / g.pw;
              const freq = g.fOf(x);
              const gain = Math.round(clamp(g.dbOf(y), -g.range, g.range) * 10) / 10;
              i =
                frac < EDGE
                  ? add({ kind: "lowCut", freq: Math.max(freq, 25), q: 0.71, slope: 24 })
                  : frac > 1 - EDGE
                    ? add({ kind: "highCut", freq: Math.min(freq, 18000), q: 0.71, slope: 24 })
                    : add({ freq, gain });
              if (i == null) return;
              created = performance.now();
              lastCreated.current = created;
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
              e.currentTarget.style.cursor = hover.current != null ? "grab" : "crosshair";
            }
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerLeave={() => {
            hover.current = null;
          }}
          onDoubleClick={(e) => {
            const { x, y, g } = local(e);
            const i = hitAt(x, y, g);
            // The first click of a double-click on empty space already created the band.
            if (i == null || performance.now() - lastCreated.current < 450) return;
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
            Click and drag on the graph to add a band · edges add low/high cuts · scroll a node for
            Q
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
