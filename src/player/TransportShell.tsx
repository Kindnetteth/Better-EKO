import { useEffect, useState } from "react";
import { useUiStore } from "../store/useUiStore";
import { Slot } from "./Slot";
import { LocalCover } from "./LocalCover";
import { Marquee } from "./Marquee";
import { SleepTimerControl } from "./SleepTimerControl";
import { useNowPlaying } from "../hooks/useNowPlaying";
import { usePlayerStore } from "../store/usePlayerStore";
import { useContextMenu } from "./ContextMenu";
import { songMenuItems } from "../lib/songMenu";

/**
 * Generic transport footer — same layout/chrome as TransportBar, but the controls, seek, meter
 * and volume are SLOTS resolved to the active preset's variant. Now-playing, lyrics/sleep/queue
 * are shared chrome, token-skinned by palette.
 */
export function TransportShell() {
  const np = useNowPlaying();
  const toggleQueue = useUiStore((s) => s.toggleQueue);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const toggleLyrics = useUiStore((s) => s.toggleLyrics);
  const playError = usePlayerStore((s) => s.playError);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  // A skipped (unplayable) track is announced for a few seconds even while playback goes on.
  const [recentError, setRecentError] = useState(false);
  useEffect(() => {
    if (!playError) return;
    setRecentError(true);
    const t = setTimeout(() => setRecentError(false), 6000);
    return () => clearTimeout(t);
  }, [playError]);
  const showError = !!playError && (!isPlaying || recentError);
  const { open: openMenu, menu } = useContextMenu();
  const onMenu = (e: React.MouseEvent) => {
    const s = usePlayerStore.getState();
    const t = s.currentIndex != null ? s.tracks[s.currentIndex] : undefined;
    if (t) openMenu(songMenuItems(t, s.currentIndex ?? undefined))(e);
  };

  return (
    <footer className="bar">
      {menu}
      <div
        className="np"
        onClick={np.openDeck}
        onContextMenu={onMenu}
        title="Now Playing"
        role="button"
        tabIndex={0}
        aria-label="Now Playing — open deck view"
        onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? np.openDeck() : undefined)}
      >
        <div className="art" aria-hidden="true">
          {np.coverUrl(120) ? (
            <img src={np.coverUrl(120) ?? ""} alt="" />
          ) : np.coverPath ? (
            <LocalCover path={np.coverPath} />
          ) : null}
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="tt">
            <Marquee text={np.title} />
          </div>
          <div className="ar" role={showError ? "alert" : undefined}>
            {showError ? (
              <span className="set-warn">{playError}</span>
            ) : np.hasTrack ? (
              (np.artist ?? "")
            ) : (
              "Pick an album to play"
            )}
          </div>
        </div>
      </div>

      <div className="center">
        <Slot slot="transport" />
        <Slot slot="seek" />
      </div>

      <div className="right">
        <div
          className={`icon-btn${lyricsOpen ? " on" : ""}`}
          title="Lyrics"
          onClick={toggleLyrics}
          role="button"
          tabIndex={0}
          aria-label="Lyrics"
          aria-pressed={lyricsOpen}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? toggleLyrics() : undefined)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        </div>
        <SleepTimerControl />
        <div
          className="icon-btn"
          title="Up Next"
          onClick={toggleQueue}
          role="button"
          tabIndex={0}
          aria-label="Up Next queue"
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? toggleQueue() : undefined)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M4 7h11M4 12h11M4 17h7" />
            <path d="M16 13.5v7l5-3.5z" fill="currentColor" stroke="none" />
          </svg>
        </div>
        <Slot slot="meter" />
        <Slot slot="volume" />
      </div>
    </footer>
  );
}
