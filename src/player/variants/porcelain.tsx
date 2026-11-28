import type React from "react";
/**
 * Porcelain component variants — the free, default per-slot presentations, extracted verbatim
 * from DeckView/TransportBar so a Porcelain-preset render through the generic Shell is identical
 * to today. Each variant consumes its slot's headless hook and renders the existing neu.css
 * control classes (token-skinned by whatever palette is active). Components only — the
 * VariantDefinitions are assembled in src/skin/registerVariants.ts (keeps Fast-Refresh clean).
 */
import { formatTime } from "../../lib/format";
import { Visualizer } from "../meters/Visualizer";
import { useEq } from "../../hooks/useEq";
import { useVolume } from "../../hooks/useVolume";
import { useScrub } from "../../hooks/useScrub";
import { useTransport } from "../../hooks/useTransport";

/**
 * Compact horizontal volume: mute button + slider. Click or drag anywhere on the track,
 * scroll to nudge, arrow keys when focused. Muting keeps the slider position so unmute
 * returns to it; the level is persisted with the rest of the player state.
 */
export function PorcelainVolume() {
  const vol = useVolume();
  const level = vol.muted ? 0 : vol.value;
  const pct = Math.round(level * 100);

  const fromPointer = (el: HTMLElement, clientX: number) => {
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    vol.set(fromPointer(el, e.clientX));
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    vol.set(fromPointer(e.currentTarget, e.clientX));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") vol.set(level + step);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") vol.set(level - step);
    else if (e.key === "Home") vol.set(0);
    else if (e.key === "End") vol.set(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="vol" onWheel={vol.onWheel}>
      <button
        className="vol-mute"
        onClick={vol.toggleMute}
        aria-label={vol.muted || level === 0 ? "Unmute" : "Mute"}
        aria-pressed={vol.muted}
        title={vol.muted ? "Unmute (M)" : "Mute (M)"}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" stroke="none" />
          {level === 0 ? (
            <path d="M16 9.5l5 5M21 9.5l-5 5" strokeLinecap="round" />
          ) : (
            <>
              <path d="M15.5 9.2a4 4 0 0 1 0 5.6" strokeLinecap="round" />
              {level > 0.5 && <path d="M18.2 6.6a7.6 7.6 0 0 1 0 10.8" strokeLinecap="round" />}
            </>
          )}
        </svg>
      </button>
      <div
        className="vol-track"
        role="slider"
        tabIndex={0}
        aria-label="Volume"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={vol.muted ? "Muted" : `${pct}%`}
        title={vol.muted ? "Muted" : `Volume ${pct}%`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      >
        <div className="vol-fill" style={{ width: `${level * 100}%` }} />
        <div className="vol-thumb" style={{ left: `${level * 100}%` }} />
      </div>
    </div>
  );
}

export function PorcelainSeek() {
  const scrub = useScrub();
  const prog = scrub.progress;
  // Show the buffered fill only when it meaningfully trails the played position — i.e. a
  // server stream still downloading (local / fully-decoded tracks are buffered to 100%, so
  // the bar would just match the track and add no information).
  const showBuffered = scrub.bufferedProgress < 0.999 && scrub.bufferedProgress > prog;
  return (
    <div className="scrub" role="group" aria-label="Seek">
      <span className="t">{formatTime(scrub.currentTime)}</span>
      <div
        className="track"
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(prog * 100)}
        onPointerDown={scrub.onPointerDown}
        onPointerMove={scrub.onPointerMove}
        onPointerUp={scrub.onPointerUp}
        onPointerCancel={scrub.onPointerCancel}
      >
        {showBuffered && (
          <div
            className="buffered"
            aria-hidden="true"
            style={{ width: `${scrub.bufferedProgress * 100}%` }}
          />
        )}
        <div className="fill" style={{ width: `${prog * 100}%` }} />
        <div className="knob" aria-hidden="true" style={{ left: `${prog * 100}%` }} />
      </div>
      <span className="t r">-{formatTime(scrub.remaining)}</span>
    </div>
  );
}

export function PorcelainTransport() {
  const tr = useTransport();
  return (
    <div
      className={`controls${!tr.hasQueue ? " dim" : ""}`}
      role="group"
      aria-label="Playback controls"
    >
      <div
        className={`tbtn sm${tr.shuffle ? " on" : ""}`}
        title="Shuffle"
        onClick={tr.toggleShuffle}
        role="button"
        tabIndex={0}
        aria-label="Shuffle"
        aria-pressed={tr.shuffle}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7h4l9 10h5M16 7h5v5M3 17h4l3-3.4" />
        </svg>
      </div>
      <div
        className="tbtn"
        title="Previous"
        onClick={tr.prev}
        role="button"
        tabIndex={0}
        aria-label="Previous track"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 6h2v12H7zM19 6v12l-9-6z" />
        </svg>
      </div>
      <div
        className="tbtn play"
        title="Play / Pause"
        onClick={tr.togglePlay}
        role="button"
        tabIndex={0}
        aria-label={tr.isPlaying ? "Pause" : "Play"}
      >
        {tr.isPlaying ? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5v14l11-7z" />
          </svg>
        )}
      </div>
      <div
        className="tbtn"
        title="Next"
        onClick={tr.next}
        role="button"
        tabIndex={0}
        aria-label="Next track"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 6h2v12h-2zM5 6l9 6-9 6z" />
        </svg>
      </div>
      <div
        className={`tbtn sm${tr.repeat !== "off" ? " on" : ""}`}
        title={
          tr.repeat === "one" ? "Repeat one" : tr.repeat === "all" ? "Repeat all" : "Repeat off"
        }
        onClick={tr.cycleRepeat}
        role="button"
        tabIndex={0}
        aria-label={`Repeat: ${tr.repeat}`}
        aria-pressed={tr.repeat !== "off"}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9a4 4 0 0 1 4-4h9M17 5l-2-2M17 5l-2 2M20 15a4 4 0 0 1-4 4H7M7 19l2-2M7 19l2 2" />
        </svg>
        {tr.repeat === "one" && <span className="repeat-one">1</span>}
      </div>
    </div>
  );
}

export function PorcelainSpectrum() {
  return <Visualizer />;
}

export function PorcelainEq() {
  const eq = useEq();
  return (
    <div className="eqfaders">
      {eq.bands.map((b, i) => {
        const t = eq.norm(i);
        return (
          <div className="fader" key={b}>
            <div
              className="rail"
              {...eq.railHandlers(i)}
              onDoubleClick={() => eq.setBand(i, 0)}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 3 : 0.5;
                if (e.key === "ArrowUp") eq.setBand(i, eq.gains[i] + step);
                else if (e.key === "ArrowDown") eq.setBand(i, eq.gains[i] - step);
                else if (e.key === "0" || e.key === "Backspace") eq.setBand(i, 0);
                else return;
                e.preventDefault();
                e.stopPropagation();
              }}
              role="slider"
              tabIndex={0}
              title="Drag to adjust · double-click to reset"
              aria-label={`EQ ${b} Hz`}
              aria-valuemin={eq.gainMin}
              aria-valuemax={eq.gainMax}
              aria-valuenow={Math.round(eq.gains[i] * 10) / 10}
              aria-valuetext={`${eq.gains[i] > 0 ? "+" : ""}${eq.gains[i].toFixed(1)} dB`}
            >
              <div
                className="cap"
                aria-hidden="true"
                style={{ bottom: `calc(${t * 100}% - 6.5px)` }}
              />
            </div>
            <div className="fl" aria-hidden="true">
              {b}
            </div>
            <div className={`fv${Math.abs(eq.gains[i]) < 0.05 ? " zero" : ""}`} aria-hidden="true">
              {eq.gains[i] > 0 ? "+" : ""}
              {eq.gains[i].toFixed(1)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
