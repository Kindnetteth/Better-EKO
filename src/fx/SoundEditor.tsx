import { useState } from "react";
import { usePlayerStore } from "../store/usePlayerStore";
import { AdvancedEq } from "../player/AdvancedEq";
import { useContextMenu, type MenuItem } from "../player/ContextMenu";
import { useSound } from "./useSound";
import { useExport } from "./useExport";
import { groupProfiles } from "./profiles";
import { DEFAULT_FX, fxAudible, type FxModuleKey, type FxSettings } from "./types";
import {
  FX_MODULES,
  SLOWED_DEFAULT,
  SPEED_MAX,
  SPEED_MIN,
  fmtDb,
  fmtSpeed,
  moduleOf,
  type FxControl,
} from "./modules";

/**
 * Advanced Sound: the active profile's whole chain, in processing order. Each effect is a
 * card with a switch, two or three main controls and the rest behind "More". Double-click any
 * control to reset it. Edits play immediately; Save / Revert act on the active profile.
 */

function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      className={`pro-toggle${on ? " pro-toggle--on" : ""}`}
      onClick={() => onChange(!on)}
      role="switch"
      aria-checked={on}
      aria-label={label}
    >
      <span className="pro-toggle__thumb" />
    </button>
  );
}

/** A labelled slider: linear or log, value readout, double-click to reset. */
function Slider({
  label,
  value,
  min,
  max,
  log,
  fmt,
  def,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  log?: boolean;
  fmt: (v: number) => string;
  def: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const toPos = (v: number) =>
    log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
  const fromPos = (p: number) => (log ? min * Math.pow(max / min, p) : min + p * (max - min));
  return (
    <label className={`fxs${disabled ? " off" : ""}`} onDoubleClick={() => onChange(def)}>
      <span className="fxs-l">{label}</span>
      <input
        type="range"
        min={0}
        max={1000}
        value={Math.round(Math.min(1, Math.max(0, toPos(value))) * 1000)}
        onChange={(e) => onChange(fromPos(Number(e.target.value) / 1000))}
        aria-label={label}
        title="Double-click to reset"
      />
      <span className="fxs-v">{fmt(value)}</span>
    </label>
  );
}

function Card({
  title,
  blurb,
  on,
  onToggle,
  children,
  more,
  wide,
}: {
  title: string;
  blurb: string;
  on: boolean;
  onToggle?: (v: boolean) => void;
  children: React.ReactNode;
  more?: React.ReactNode;
  wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`snd-card${on ? " on" : ""}${wide ? " wide" : ""}`}>
      <div className="snd-card__head">
        <div className="snd-card__title">
          <b>{title}</b>
          <span>{blurb}</span>
        </div>
        {onToggle && <Toggle on={on} onChange={onToggle} label={`${title} on or off`} />}
      </div>
      <div className="snd-card__body">{children}</div>
      {more && (
        <>
          {open && <div className="snd-card__more">{more}</div>}
          <button className="snd-card__morebtn" onClick={() => setOpen(!open)}>
            {open ? "Less" : "More"}
          </button>
        </>
      )}
    </div>
  );
}

export function SoundEditor() {
  const fx = useSound((s) => s.fx);
  const activeId = useSound((s) => s.activeId);
  const custom = useSound((s) => s.custom);
  const edited = useSound((s) => s.edited());
  const st = useSound.getState;
  const active = st().active();
  const peqOn = usePlayerStore((s) => s.peq.enabled);
  const hasTrack = usePlayerStore((s) => s.currentIndex != null);
  const { openAt, menu } = useContextMenu();
  const [naming, setNaming] = useState<null | { mode: "saveAs" | "rename"; value: string }>(null);

  const setModule = (key: FxModuleKey, patch: Record<string, number | boolean>) =>
    st().setFx((f) => ({ ...f, [key]: { ...moduleOf(f, key), ...patch } }) as FxSettings);

  const profileMenu: MenuItem[] = (() => {
    const item = (p: ReturnType<typeof st>["custom"][number]) => ({
      label: `${p.id === activeId ? "✓" : "\u2003"}\u2002${p.name}`,
      onSelect: () => st().apply(p.id),
    });
    const out: MenuItem[] = [];
    for (const [title, list] of groupProfiles(st().profiles())) {
      if (title) out.push({ label: title, submenu: list.map(item) });
      else out.push(...list.map(item));
    }
    return out;
  })();
  const songKey = useSound((s) => s.songKey);
  const forSong = useSound((s) => (s.songKey ? !!s.perSong[s.songKey] : false));
  const songEdited = useSound((s) => s.songEdited());
  const moreMenu: MenuItem[] = [
    { label: "Save", disabled: !edited || !!active.builtIn, onSelect: () => st().save() },
    {
      label: "Save as New…",
      onSelect: () => setNaming({ mode: "saveAs", value: `${active.name} (mine)` }),
    },
    {
      label: "Rename…",
      disabled: !!active.builtIn,
      onSelect: () => setNaming({ mode: "rename", value: active.name }),
    },
    { label: "Duplicate", onSelect: () => st().apply(st().duplicate(activeId)) },
    { label: "Revert Changes", disabled: !edited, onSelect: () => st().revert() },
    { separator: true },
    forSong
      ? {
          label: "Save Changes to This Song's Sound",
          disabled: !songEdited,
          onSelect: () => st().setForSong(true),
        }
      : {
          label: "Save This Sound for This Song",
          disabled: !songKey,
          onSelect: () => st().setForSong(true),
        },
    ...(forSong
      ? [
          {
            label: "Stop Using This Song's Own Sound",
            onSelect: () => st().setForSong(false),
          },
        ]
      : []),
    {
      label: "Export Song with This Sound…",
      disabled: !hasTrack,
      onSelect: () => useExport.getState().show(),
    },
    { separator: true },
    {
      label: "Delete Profile",
      danger: true,
      disabled: !!active.builtIn,
      onSelect: () => st().remove(activeId),
    },
  ];
  const commitName = () => {
    if (!naming) return;
    if (naming.mode === "saveAs") st().saveAs(naming.value);
    else st().rename(activeId, naming.value);
    setNaming(null);
  };

  const control = (key: FxModuleKey, c: FxControl, on: boolean) => {
    const m = moduleOf(fx, key);
    const def = (DEFAULT_FX[key] as unknown as Record<string, number>)[c.key];
    return (
      <Slider
        key={c.key}
        label={c.label}
        value={m[c.key] as number}
        min={c.min}
        max={c.max}
        log={c.log}
        fmt={c.fmt}
        def={def}
        disabled={!on}
        onChange={(v) => setModule(key, { [c.key]: v })}
      />
    );
  };
  const slowed = Math.abs(fx.speed - 1) > 1e-4;

  return (
    <section className="snd" id="sound">
      <div className="snd-head">
        <span className="eq-title">SOUND</span>
        <button className="snd-profile" onClick={openAt(profileMenu)}>
          {active.name} <span aria-hidden="true">▾</span>
        </button>
        {edited && <span className="snd-edited">Edited</span>}
        <div className="spacer" />
        {edited && !active.builtIn && (
          <button className="btn ghost snd-sm" onClick={() => st().save()}>
            Save
          </button>
        )}
        {edited && active.builtIn && (
          <button
            className="btn ghost snd-sm"
            onClick={() => setNaming({ mode: "saveAs", value: `${active.name} (mine)` })}
          >
            Save as New
          </button>
        )}
        {edited && (
          <button className="btn ghost snd-sm" onClick={() => st().revert()}>
            Revert
          </button>
        )}
        <button
          className="btn ghost snd-sm snd-more"
          onClick={openAt(moreMenu)}
          aria-label="Profile options"
        >
          ⋯
        </button>
      </div>
      {naming && (
        <form
          className="snd-name"
          onSubmit={(e) => {
            e.preventDefault();
            commitName();
          }}
        >
          <input
            className="set-input"
            autoFocus
            value={naming.value}
            onChange={(e) => setNaming({ ...naming, value: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setNaming(null)}
            aria-label="Profile name"
          />
          <button className="btn" type="submit">
            {naming.mode === "saveAs" ? "Save" : "Rename"}
          </button>
          <button className="btn ghost" type="button" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </form>
      )}

      <div className="snd-grid">
        <Card
          title="Speed"
          blurb="Slower and lower, or faster and higher"
          on={slowed}
          onToggle={(v) => st().setFx((f) => ({ ...f, speed: v ? SLOWED_DEFAULT : 1 }))}
        >
          <Slider
            label="Speed"
            value={fx.speed}
            min={SPEED_MIN}
            max={SPEED_MAX}
            fmt={fmtSpeed}
            def={SLOWED_DEFAULT}
            disabled={!slowed}
            onChange={(v) => st().setFx((f) => ({ ...f, speed: Math.abs(v - 1) < 0.005 ? 1 : v }))}
          />
        </Card>

        <Card
          title="Equalizer"
          blurb="Shape the tone"
          on={peqOn}
          wide
          onToggle={(v) => {
            const p = usePlayerStore.getState().peq;
            usePlayerStore.getState().setPeq({ ...p, enabled: v });
          }}
        >
          <AdvancedEq />
        </Card>

        {FX_MODULES.map((m) => {
          const on = moduleOf(fx, m.key).enabled as boolean;
          const main = m.controls.filter((c) => !c.more);
          const extra = m.controls.filter((c) => c.more);
          return (
            <Card
              key={m.key}
              title={m.title}
              blurb={m.blurb}
              on={on}
              onToggle={(v) => setModule(m.key, { enabled: v })}
              more={extra.length ? extra.map((c) => control(m.key, c, on)) : undefined}
            >
              {main.map((c) => control(m.key, c, on))}
            </Card>
          );
        })}

        <Card
          title="Output"
          blurb="Level after the effects"
          on={fx.outputOn}
          onToggle={(v) => st().setFx((f) => ({ ...f, outputOn: v }))}
        >
          <div
            className="snd-row"
            title="While effects are on, gently matches the original loudness (it never adds more than 3 dB)"
          >
            <span>
              Keep loudness steady
              {!fxAudible(fx) && <em className="snd-row__note"> · works while effects are on</em>}
            </span>
            <Toggle
              on={fx.keepLoudness}
              onChange={(v) => st().setFx((f) => ({ ...f, keepLoudness: v }))}
              label="Keep loudness steady"
            />
          </div>
          <Slider
            label="Output"
            value={fx.outputDb}
            min={-12}
            max={6}
            fmt={fmtDb}
            def={0}
            disabled={!fx.outputOn}
            onChange={(v) => st().setFx((f) => ({ ...f, outputDb: Math.abs(v) < 0.15 ? 0 : v }))}
          />
        </Card>
      </div>
      {custom.length === 0 && !edited && activeId === "original" && (
        <p className="snd-hint">
          Pick a profile above, or switch effects on here and use “Save as New” to keep your own.
        </p>
      )}
      {menu}
    </section>
  );
}
