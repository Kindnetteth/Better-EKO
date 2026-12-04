import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSettingsStore } from "../store/useSettingsStore";
import { useSound } from "./useSound";
import { groupProfiles } from "./profiles";
import { useExport } from "./useExport";
import { usePlayerStore } from "../store/usePlayerStore";

/**
 * The simple way to change the sound: a pill on Now Playing showing the profile, opening a
 * row of profiles. One click switches (the UI updates at once; the audio glides over). "Edit
 * sound" opens the full editor in the advanced view.
 */
export function SoundPicker() {
  const [open, setOpen] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Placed on screen, never cut off: below the pill if it fits, else above; clamped to
  // the window's sides; scrolls when even that is too tall.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const b = pill.current?.getBoundingClientRect();
      const el = pop.current;
      if (!b || !el) return;
      const pad = 10;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      el.style.maxHeight = "";
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const below = vh - b.bottom - pad - 8;
      const above = b.top - pad - 8;
      const down = h <= below || below >= above;
      el.style.maxHeight = `${Math.max(160, down ? below : above)}px`;
      const hh = Math.min(h, down ? below : above);
      el.style.top = `${down ? b.bottom + 8 : Math.max(pad, b.top - 8 - hh)}px`;
      el.style.left = `${Math.min(Math.max(pad, b.left), vw - w - pad)}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const activeId = useSound((s) => s.activeId);
  const edited = useSound((s) => s.edited());
  useSound((s) => s.custom);
  const st = useSound.getState;
  const active = st().active();
  const hasTrack = usePlayerStore((s) => s.currentIndex != null);
  const songKey = useSound((s) => s.songKey);
  const forSong = useSound((s) => (s.songKey ? !!s.perSong[s.songKey] : false));
  const songEdited = useSound((s) => s.songEdited());

  const edit = () => {
    setOpen(false);
    useSettingsStore.getState().set("npSimple", false);
    requestAnimationFrame(() =>
      document.getElementById("sound")?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };

  return (
    <div className="sndp">
      <button
        ref={pill}
        className={`sndp-pill${activeId !== "original" || edited ? " on" : ""}`}
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Sound profile (E to cycle)"
      >
        <svg viewBox="0 0 24 24" fill="none" strokeWidth="1.8" aria-hidden="true">
          <path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4" />
        </svg>
        {active.name}
        {edited && <span className="sndp-dot" title="Edited" />}
        {forSong && (
          <span className="sndp-pin" title="This song's own profile">
            ♪
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <>
            <div className="backdrop" onClick={() => setOpen(false)} />
            <div className="sndp-pop" role="menu" ref={pop}>
              {groupProfiles(st().profiles()).map(([title, list]) => (
                <div key={title ?? "top"} className="sndp-group">
                  {title && <div className="sndp-h">{title}</div>}
                  <div className="sndp-grid">
                    {list.map((p) => (
                      <button
                        key={p.id}
                        role="menuitemradio"
                        aria-checked={p.id === activeId}
                        className={`sndp-item${p.id === activeId ? " on" : ""}`}
                        onClick={() => st().apply(p.id)}
                      >
                        <b>{p.name}</b>
                        <span>{p.blurb ?? "Your profile"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <label
                className={`sndp-song${songKey ? "" : " off"}`}
                title="Save the sound playing now (with any changes) for this song. It plays with it every time; changing profiles later doesn't change it."
              >
                <input
                  type="checkbox"
                  checked={forSong}
                  disabled={!songKey}
                  onChange={(e) => st().setForSong(e.target.checked)}
                />
                Save this sound for this song
                {forSong && songEdited && (
                  <button
                    className="sndp-song__update"
                    onClick={(e) => {
                      e.preventDefault();
                      st().setForSong(true);
                    }}
                  >
                    Update
                  </button>
                )}
              </label>
              <div className="sndp-foot">
                <button className="sndp-edit" onClick={edit}>
                  Edit sound…
                </button>
                <button
                  className="sndp-edit"
                  disabled={!hasTrack}
                  onClick={() => {
                    setOpen(false);
                    useExport.getState().show();
                  }}
                >
                  Export song…
                </button>
              </div>
            </div>
          </>,
          document.querySelector(".app") ?? document.body,
        )}
    </div>
  );
}
