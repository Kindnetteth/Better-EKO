import { useEffect } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useExport, soundName } from "./useExport";
import { useSound } from "./useSound";
import { fileManager } from "../lib/platform";

/** "Export song": tick MP3 and/or WAV, save to Downloads. */
export function ExportDialog() {
  const track = useExport((s) => s.track);
  const formats = useExport((s) => s.formats);
  const st = useExport.getState;
  useSound((s) => s.fx);

  useEffect(() => {
    if (!track) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") st().hide();
      if (e.key === "Enter") void st().start();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [track, st]);

  if (!track) return null;
  const sound = soundName() || "Original";
  const none = !formats.mp3 && !formats.wav;

  return (
    <div className="set-overlay" onPointerDown={(e) => e.target === e.currentTarget && st().hide()}>
      <div className="imp-card exp-card" role="dialog" aria-modal="true" aria-label="Export">
        <div className="set-head">
          <h2>Export</h2>
          <button className="set-close" onClick={st().hide} aria-label="Close">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="imp-body">
          <div className="exp-song">
            <b>{track.title ?? "Untitled"}</b>
            <span>
              {track.artist ? `${track.artist} · ` : ""}with the <em>{sound}</em> sound
            </span>
          </div>
          <div className="exp-formats">
            <label className="imp-list">
              <input
                type="checkbox"
                checked={formats.mp3}
                onChange={(e) => st().setFormats({ ...formats, mp3: e.target.checked })}
              />
              <span className="imp-list__name">MP3</span>
              <span className="imp-list__count">320 kbps · plays anywhere</span>
            </label>
            <label className="imp-list">
              <input
                type="checkbox"
                checked={formats.wav}
                onChange={(e) => st().setFormats({ ...formats, wav: e.target.checked })}
              />
              <span className="imp-list__name">WAV</span>
              <span className="imp-list__count">24-bit · lossless</span>
            </label>
          </div>
          <p className="exp-note">
            Saved to Downloads, with the song’s tags and artwork. Reverb and echo tails ring out in
            full. The music keeps playing while it exports.
          </p>
          <div className="set-row imp-actions">
            <button className="btn ghost" onClick={st().hide}>
              Cancel
            </button>
            <button className="btn" disabled={none} onClick={() => void st().start()}>
              Export
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Running and finished exports, bottom-right. */
export function ExportToasts() {
  const jobs = useExport((s) => s.jobs);
  const st = useExport.getState;
  if (!jobs.length) return null;
  return (
    <div className="exp-toasts" aria-live="polite">
      {jobs.map((j) => (
        <div key={j.id} className={`exp-toast${j.error ? " err" : ""}`}>
          <div className="exp-toast__text">
            <b>{j.name}</b>
            <span>
              {j.error
                ? `Export failed: ${j.error}`
                : j.cancelled
                  ? "Cancelled"
                  : j.done
                    ? "Saved to Downloads"
                    : `Exporting… ${Math.round(j.progress * 100)}%`}
            </span>
            {!j.done && (
              <div className="exp-bar">
                <i style={{ width: `${Math.round(j.progress * 100)}%` }} />
              </div>
            )}
          </div>
          {!j.done && (
            <button className="btn ghost snd-sm" onClick={() => st().cancel(j.id)}>
              Cancel
            </button>
          )}
          {j.done && !j.error && j.files[0] && (
            <button
              className="btn ghost snd-sm"
              onClick={() => void revealItemInDir(j.files[0]).catch(() => {})}
            >
              Show in {fileManager}
            </button>
          )}
          {j.done && (
            <button
              className="set-close exp-x"
              onClick={() => st().dismiss(j.id)}
              aria-label="Dismiss"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
