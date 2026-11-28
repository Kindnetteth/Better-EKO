import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isMac } from "../lib/platform";

/**
 * Windows / Linux window buttons (minimise, maximise/restore, close) for EKO's own title
 * bar — the main window is undecorated there so the dark top bar reaches the edge, like
 * native Windows 11 apps. macOS keeps its traffic lights and renders nothing here.
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (isMac) return;
    const win = getCurrentWindow();
    const sync = () =>
      void win
        .isMaximized()
        .then(setMaximized)
        .catch(() => {});
    sync();
    const un = win.onResized(sync);
    return () => {
      void un.then((f) => f());
    };
  }, []);

  if (isMac) return null;
  const win = getCurrentWindow();
  return (
    <div className="winctl" role="group" aria-label="Window">
      <button className="winctl__btn" onClick={() => void win.minimize()} aria-label="Minimise">
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button
        className="winctl__btn"
        onClick={() => void win.toggleMaximize()}
        aria-label={maximized ? "Restore" : "Maximise"}
      >
        {maximized ? (
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2.5 2.5V.5h7v7h-2" />
            <rect x=".5" y="2.5" width="7" height="7" rx="0.6" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <rect x=".5" y=".5" width="9" height="9" rx="0.8" />
          </svg>
        )}
      </button>
      <button
        className="winctl__btn winctl__close"
        onClick={() => void win.close()}
        aria-label="Close"
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M.5.5l9 9M9.5.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}
