import { useEffect, useMemo, useRef, useState } from "react";
import { nativeEngine, type PeqBand, type PeqKind } from "../audio/nativeEngine";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { bandResponse, hasGain, totalResponse } from "../audio/peqMath";
import { useCanvasLoop, hzLabel } from "./meters/canvas";
import { useContextMenu, type MenuItem } from "./ContextMenu";

/**
 * Advanced EQ: an 8-band parametric editor in the style of a modern plugin EQ.
 *
 * Graph: log 20 Hz–20 kHz, ±18 dB, the live post-EQ spectrum behind the curve, each band's
 * own contribution tinted, and the combined response on top. The curve is computed with
 * the same filter formulas the engine runs (`peqMath.ts` mirrors `eko_core::peq`).
 *
 *  • Double-click empty space: add a bell there.   • Drag a node: frequency / gain.
 *  • Scroll on a node: Q.   • Double-click a node: reset its gain.   • ⌥-click: delete.
 *  • Right-click a node: type, slope, bypass, delete.   • ⌫ deletes the selected band.
 */

const LO = 20;
const HI = 20000;
const RANGE = 18;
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
const N_POINTS = 280;
const FREQS = Array.from({ length: N_POINTS }, (_, i) => LO * (HI / LO) ** (i / (N_POINTS - 1)));

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const fmtHz = (f: number) =>
  f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${Math.round(f)} Hz`;

export function AdvancedEq() {
  const peq = usePlayerStore((s) => s.peq);
  const rate = usePlayerStore((s) => s.engineInfo?.rate ?? 48000);
  const [sel, setSel] = useState<number | null>(peq.bands.length ? 0 : null);
  const drag = useRef<{ i: number } | null>(null);
  const hover = useRef<number | null>(null);
  const { open: openMenu, menu } = useContextMenu();

  useEffect(() => nativeEngine.useSpectrumFeed(), []);

  const update = (bands: PeqBand[]) => usePlayerStore.getState().setPeq({ ...peq, bands });
  const patch = (i: number, p: Partial<PeqBand>) =>
    update(peq.bands.map((b, k) => (k === i ? { ...b, ...p } : b)));
  const remove = (i: number) => {
    update(peq.bands.filter((_, k) => k !== i));
    setSel(peq.bands.length > 1 ? Math.max(0, i - 1) : null);
  };
  const add = (b: Partial<PeqBand>) => {
    if (peq.bands.length >= MAX_BANDS) return;
    const band: PeqBand = {
      enabled: true,
      kind: "bell",
      freq: 1000,
      gain: 0,
      q: 1,
      slope: 12,
      ...b,
    };
    update([...peq.bands, band]);
    setSel(peq.bands.length);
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
  const curvesRef = useRef(curves);
  const peqRef = useRef(peq);
  const selRef = useRef(sel);
  useEffect(() => {
    curvesRef.current = curves;
    peqRef.current = peq;
    selRef.current = sel;
  });

  // Geometry shared by drawing and hit-testing.
  const geo = (w: number, h: number) => {
    const padL = 30;
    const padR = 30;
    const padT = 8;
    const padB = 18;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);
    const span = Math.log(HI / LO);
    return {
      padL,
      padT,
      pw,
      ph,
      xOf: (f: number) => padL + (Math.log(f / LO) / span) * pw,
      fOf: (x: number) => LO * Math.exp(((x - padL) / pw) * span),
      yOf: (db: number) => padT + ((RANGE - clamp(db, -RANGE - 6, RANGE + 6)) / (2 * RANGE)) * ph,
      dbOf: (y: number) => RANGE - ((y - padT) / ph) * 2 * RANGE,
    };
  };
  const nodePos = (b: PeqBand, g: ReturnType<typeof geo>) => ({
    x: g.xOf(clamp(b.freq, LO, HI)),
    y: g.yOf(hasGain(b.kind) ? b.gain : 0),
  });

  const ref = useCanvasLoop(({ ctx, w, h, ink }) => {
    const g = geo(w, h);
    const p = peqRef.current;
    const cv = curvesRef.current;
    const bottom = g.padT + g.ph;
    ctx.clearRect(0, 0, w, h);

    // Live spectrum (post-EQ), dim, mapped so 0 dBFS sits at the top of the graph.
    const spec = usePlayerStore.getState().engineActive ? nativeEngine.getSpectrum() : [];
    if (spec.length) {
      const slope = useSettingsStore.getState().spectrumSlope;
      const n = spec.length;
      ctx.beginPath();
      ctx.moveTo(g.padL, bottom);
      for (let b = 0; b < n; b++) {
        const fc = LO * (HI / LO) ** ((b + 0.5) / n);
        const db = spec[b] + slope * Math.log2(fc / 1000);
        const y = g.padT + (clamp(-db, 0, 90) / 90) * g.ph;
        ctx.lineTo(g.xOf(fc), y);
      }
      ctx.lineTo(g.padL + g.pw, bottom);
      ctx.closePath();
      ctx.fillStyle = `rgba(${ink},0.07)`;
      ctx.fill();
    }

    // Grid
    ctx.font = "9px ui-monospace, SF Mono, Menlo, monospace";
    ctx.lineWidth = 1;
    ctx.textBaseline = "middle";
    for (let db = -RANGE; db <= RANGE; db += 6) {
      const y = Math.round(g.yOf(db)) + 0.5;
      ctx.strokeStyle = `rgba(${ink},${db === 0 ? 0.18 : 0.06})`;
      ctx.beginPath();
      ctx.moveTo(g.padL, y);
      ctx.lineTo(g.padL + g.pw, y);
      ctx.stroke();
      ctx.fillStyle = `rgba(${ink},0.38)`;
      ctx.textAlign = "left";
      ctx.fillText(`${db > 0 ? "+" : ""}${db}`, g.padL + g.pw + 6, y);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(g.xOf(f)) + 0.5;
      ctx.strokeStyle = `rgba(${ink},0.06)`;
      ctx.beginPath();
      ctx.moveTo(x, g.padT);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.fillStyle = `rgba(${ink},0.38)`;
      ctx.fillText(hzLabel(f), x, bottom + 5);
    }

    // Per-band contributions
    const zero = g.yOf(0);
    p.bands.forEach((b, i) => {
      if (!b.enabled) return;
      const r = cv.bands[i];
      if (!r) return;
      ctx.beginPath();
      ctx.moveTo(g.padL, zero);
      for (let k = 0; k < N_POINTS; k++) ctx.lineTo(g.xOf(FREQS[k]), g.yOf(r[k]));
      ctx.lineTo(g.padL + g.pw, zero);
      ctx.closePath();
      ctx.fillStyle = `rgba(${COLORS[i]},${selRef.current === i ? 0.22 : 0.1})`;
      ctx.fill();
    });

    // Combined curve
    ctx.beginPath();
    for (let k = 0; k < N_POINTS; k++) {
      const x = g.xOf(FREQS[k]);
      const y = g.yOf(cv.total[k]);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = p.enabled ? "rgba(255,255,255,0.92)" : `rgba(${ink},0.35)`;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Nodes
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 9px ui-monospace, SF Mono, Menlo, monospace";
    p.bands.forEach((b, i) => {
      const { x, y } = nodePos(b, g);
      const on = b.enabled && p.enabled;
      const selected = selRef.current === i;
      ctx.beginPath();
      ctx.arc(x, y, selected ? 9 : 7.5, 0, Math.PI * 2);
      ctx.fillStyle = on ? `rgba(${COLORS[i]},0.95)` : `rgba(${ink},0.25)`;
      ctx.fill();
      if (selected || hover.current === i) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(0,0,0,0.75)";
      ctx.fillText(String(i + 1), x, y + 0.5);
    });

    // Readout for the selected/hovered band
    const ri = hover.current ?? selRef.current;
    const rb = ri != null ? p.bands[ri] : undefined;
    if (rb) {
      const label = `${ri! + 1} · ${fmtHz(rb.freq)}${hasGain(rb.kind) ? `  ${rb.gain > 0 ? "+" : ""}${rb.gain.toFixed(1)} dB` : ""}  Q ${rb.q.toFixed(2)}`;
      ctx.font = "600 10px ui-monospace, SF Mono, Menlo, monospace";
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      ctx.beginPath();
      ctx.roundRect(g.padL + 6, g.padT + 4, tw, 17, 5);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.textAlign = "left";
      ctx.fillText(label, g.padL + 12, g.padT + 13);
    }
  });

  const hit = (e: React.PointerEvent | React.MouseEvent | React.WheelEvent): number | null => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    const g = geo(r.width, r.height);
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let best: number | null = null;
    let bestD = 12;
    peq.bands.forEach((b, i) => {
      const p = nodePos(b, g);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };
  const toParams = (e: React.PointerEvent | React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const g = geo(r.width, r.height);
    return {
      freq: clamp(g.fOf(e.clientX - r.left), LO, HI),
      gain: clamp(g.dbOf(e.clientY - r.top), -24, 24),
    };
  };

  const bandMenu = (i: number): MenuItem[] => {
    const b = peq.bands[i];
    const items: MenuItem[] = KINDS.map(([k, l]) => ({
      label: `${b.kind === k ? "✓ " : "   "}${l}`,
      onSelect: () => patch(i, { kind: k, q: k === "lowCut" || k === "highCut" ? 0.71 : b.q }),
    }));
    if (b.kind === "lowCut" || b.kind === "highCut") {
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
  const isCut = b && (b.kind === "lowCut" || b.kind === "highCut");

  return (
    <div className={`peq${peq.enabled ? "" : " off"}`}>
      <canvas
        ref={ref}
        className="peq-graph"
        tabIndex={0}
        role="application"
        aria-label="Advanced EQ graph. Double-click to add a band; drag nodes to adjust."
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const i = hit(e);
          if (i == null) return;
          if (e.altKey) {
            remove(i);
            return;
          }
          setSel(i);
          drag.current = { i };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current) {
            const { freq, gain } = toParams(e);
            const bd = peq.bands[drag.current.i];
            patch(
              drag.current.i,
              hasGain(bd.kind) ? { freq, gain: Math.round(gain * 10) / 10 } : { freq },
            );
          } else {
            hover.current = hit(e);
          }
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerLeave={() => {
          hover.current = null;
        }}
        onDoubleClick={(e) => {
          const i = hit(e);
          if (i != null) {
            if (hasGain(peq.bands[i].kind)) patch(i, { gain: 0 });
            return;
          }
          const { freq, gain } = toParams(e);
          add({ freq, gain: Math.round(gain * 10) / 10 });
        }}
        onWheel={(e) => {
          const i = hit(e) ?? sel;
          if (i == null || !peq.bands[i]) return;
          const q = clamp(peq.bands[i].q * Math.exp(-e.deltaY * 0.003), 0.1, 30);
          patch(i, { q: Math.round(q * 100) / 100 });
        }}
        onContextMenu={(e) => {
          const i = hit(e);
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
          {peq.bands.length < MAX_BANDS && (
            <button
              className="peq-chip add"
              onClick={() =>
                add({ freq: [100, 1000, 5000, 300, 3000, 60, 10000, 600][peq.bands.length] })
              }
              title="Add band (or double-click the graph)"
            >
              +
            </button>
          )}
        </div>
        {b && sel != null ? (
          <div className="peq-inspect">
            <select
              className="set-select"
              value={b.kind}
              onChange={(e) => {
                const k = e.target.value as PeqKind;
                patch(sel, { kind: k, q: k === "lowCut" || k === "highCut" ? 0.71 : b.q });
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
                min={-24}
                max={24}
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
            {isCut && (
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
            Double-click the graph to add a band · scroll on a node for Q · right-click for type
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

/** Compact numeric field: type a value, or drag vertically / scroll to change it. */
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
  const commit = (s: string) => {
    let v = parseFloat(s.replace(",", "."));
    if (/k/i.test(s)) v *= 1000;
    if (Number.isFinite(v)) onChange(clamp(v, min, max));
    setText(null);
  };
  return (
    <label className="peq-num">
      <span>{label}</span>
      <input
        value={text ?? value.toFixed(digits)}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setText(null);
          e.stopPropagation();
        }}
        onWheel={(e) => {
          const step = label === "Freq" ? value * 0.02 : label === "Q" ? value * 0.05 : 0.5;
          onChange(clamp(value - Math.sign(e.deltaY) * step, min, max));
        }}
        aria-label={label}
      />
      {unit && <em>{unit}</em>}
    </label>
  );
}
