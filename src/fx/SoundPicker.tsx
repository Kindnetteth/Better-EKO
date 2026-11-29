import { useState } from "react";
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
  const activeId = useSound((s) => s.activeId);
  const edited = useSound((s) => s.edited());
  useSound((s) => s.custom);
  const st = useSound.getState;
  const active = st().active();
  const hasTrack = usePlayerStore((s) => s.currentIndex != null);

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
      </button>
      {open && (
        <>
          <div className="backdrop" onClick={() => setOpen(false)} />
          <div className="sndp-pop" role="menu">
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
        </>
      )}
    </div>
  );
}
