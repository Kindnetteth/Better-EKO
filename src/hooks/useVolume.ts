import type React from "react";
import { usePlayerStore } from "../store/usePlayerStore";

/**
 * Headless volume control. Owns the pointer-lock drag (relative `movementY` so a bottom-docked
 * knob never runs out of travel at the screen edge) and wheel interaction; the store already
 * throttles the IPC. A theme binds `onPointerDown`/`onWheel` to whatever anatomy it draws
 * (dial, fader, slider) and positions from `value`/`deg`.
 */
export function useVolume() {
  const value = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    let v = usePlayerStore.getState().volume;
    try {
      el.requestPointerLock();
    } catch {
      /* unsupported → plain window drag below */
    }
    const mv = (ev: PointerEvent) => {
      v = Math.min(1, Math.max(0, v - ev.movementY / 130));
      usePlayerStore.getState().setVolume(v);
    };
    const up = () => {
      try {
        document.exitPointerLock();
      } catch {
        /* noop */
      }
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };

  const onWheel = (e: React.WheelEvent) => {
    const s = usePlayerStore.getState();
    // Trackpads report both axes; use whichever moved more.
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? -e.deltaX : e.deltaY;
    if (d === 0) return;
    const base = s.muted ? 0 : s.volume;
    if (s.muted) s.setMuted(false);
    s.setVolume(Math.min(1, Math.max(0, base - Math.sign(d) * 0.03)));
  };

  return {
    value,
    /** Needle angle for a rotary dial (−135°…+135°). */
    deg: -135 + value * 270,
    onPointerDown,
    onWheel,
    muted,
    toggleMute: () => usePlayerStore.getState().toggleMute(),
    /** Set the level; moving the slider always unmutes. */
    set: (v: number) => {
      const s = usePlayerStore.getState();
      if (s.muted) s.setMuted(false);
      s.setVolume(Math.min(1, Math.max(0, v)));
    },
  };
}
