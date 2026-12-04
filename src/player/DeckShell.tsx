import { useArtColor } from "../hooks/useArtColor";
import { baseName, dirName } from "../lib/platform";
import { Slot } from "./Slot";
import { LocalCover } from "./LocalCover";
import { Marquee } from "./Marquee";
import { SignalPath } from "./SignalPath";
import { ParametricEqPanel } from "@pro";
import { useNowPlaying } from "../hooks/useNowPlaying";
import { useTransport } from "../hooks/useTransport";
import { usePlayerStore } from "../store/usePlayerStore";
import { isFileTrack, type Track } from "../types";
import { formatTime } from "../lib/format";
import { useScrub } from "../hooks/useScrub";
import { SoundEditor } from "../fx/SoundEditor";
import { SoundPicker } from "../fx/SoundPicker";
import { useSettingsStore } from "../store/useSettingsStore";
import { useSignalPath } from "../hooks/useSignalPath";
import { useContextMenu } from "./ContextMenu";
import { songMenuItems } from "../lib/songMenu";

/**
 * Now Playing: artwork + track info + signal path, the spectrum analyzer, then the EQ. The
 * spectrum and EQ are SLOTS resolved to the active preset's variant; the rest is shared chrome.
 */
function container(t: Track | null): string | null {
  if (!t) return null;
  const ext = (t.path.split(".").pop() ?? "").toLowerCase();
  const m = t.mime ?? "";
  if (m.includes("flac") || ext === "flac") return "FLAC";
  if (m.includes("mpeg") || ext === "mp3") return "MP3";
  if (ext === "m4a" || ext === "m4b" || m.includes("mp4")) return "M4A";
  if (m.includes("aac") || ext === "aac") return "AAC";
  if (m.includes("wav")) return "WAV";
  if (m.includes("aiff")) return "AIFF";
  if (m.includes("ogg")) return "OGG";
  if (ext === "caf") return "CAF";
  return ext ? ext.toUpperCase() : null;
}

const LOSSY = new Set(["MP3", "AAC", "OGG"]);

export function DeckShell() {
  const np = useNowPlaying();
  const queueLen = usePlayerStore((s) => s.tracks.length);
  const index = usePlayerStore((s) => s.currentIndex);
  const { isPlaying } = useTransport();
  const cur = np.track;
  const kind = container(cur);
  // Artist / album line, with sensible fallbacks for untagged files.
  const folder = cur && isFileTrack(cur) ? baseName(dirName(cur.path)) : undefined;
  const sub = cur
    ? [cur.artist, cur.album].filter(Boolean).join(" — ") || folder || "Unknown artist"
    : "Pick something to play";
  const simpleView = useSettingsStore((s) => s.npSimple);
  const tracks = usePlayerStore((s) => s.tracks);
  const engineInfo = usePlayerStore((s) => s.engineInfo);
  const seal = useSignalPath();
  const { open: openNpMenu, menu: npMenuEl } = useContextMenu();
  /** Right-click the playing song: queue, playlists, library, Finder, export. */
  const npMenu = (e: React.MouseEvent) => {
    if (!cur) return;
    openNpMenu(songMenuItems(cur, index ?? undefined))(e);
  };

  /** Artwork that toggles between the full deck and the simple view. */
  const artButton = (simple: boolean) => (
    <button
      className={simple ? "np-art np-art--big" : "np-art"}
      onClick={() => useSettingsStore.getState().set("npSimple", !simple)}
      title={simple ? "Show the full Now Playing" : "Show a simpler Now Playing"}
      aria-label={simple ? "Show the full Now Playing" : "Show a simpler Now Playing"}
    >
      {np.coverUrl(simple ? 800 : 400) ? (
        <img src={np.coverUrl(simple ? 800 : 400) ?? ""} alt="" />
      ) : np.coverPath ? (
        <LocalCover path={np.coverPath} />
      ) : null}
      {/* Shown behind the image; visible only when there is no artwork. */}
      <svg className="np-art__ph" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    </button>
  );

  // Before any early return: hooks run on every render.
  const artColor = useArtColor(
    simpleView ? np.coverUrl(800) : null,
    simpleView ? np.coverPath : null,
  );
  if (simpleView) {
    const next = index != null ? tracks[index + 1] : undefined;
    return (
      <div key="np-simple" className="view deck np-simple np-anim">
        {npMenuEl}
        {/* A wash of the artwork's colour rising from the bottom and gone before the top:
            no box edges, nothing smeared. Songs without art keep the plain background. */}
        {artColor && (
          <div
            className="np-simple__bg"
            aria-hidden="true"
            style={{ "--art": artColor } as React.CSSProperties}
          />
        )}
        <div className="np-simple__body" onContextMenu={npMenu}>
          {artButton(true)}
          <div className="np-simple__info">
            <div className="np-kicker">
              <span className={`eqglyph${isPlaying ? "" : " paused"}`} aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              {isPlaying ? "Now Playing" : cur ? "Paused" : "Nothing Playing"}
            </div>
            <h1 className="np-title">
              <Marquee text={cur?.title ?? "EKO"} />
            </h1>
            <div className="np-sub">{sub}</div>
            <SimpleProgress />
            <div className="np-meta">
              {kind && <span className="chip">{kind}</span>}
              {engineInfo?.srcRate ? (
                <span className="chip">
                  {(engineInfo.srcRate / 1000).toFixed(engineInfo.srcRate % 1000 ? 1 : 0)} kHz
                  {engineInfo.bits ? ` · ${engineInfo.bits}-bit` : ""}
                </span>
              ) : null}
              {seal.active && (
                <span className={`chip${seal.pure ? " chip--ok" : ""}`} title={seal.engineLabel}>
                  {seal.sealLabel}
                </span>
              )}
              <SoundPicker />
            </div>
            {next && (
              <div className="np-next">
                <span>Up next</span>
                {next.title ?? baseName(next.path)}
                {next.artist ? ` — ${next.artist}` : ""}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div key="np-full" className="view deck np-deck np-anim">
      {npMenuEl}
      <section className="np-hero" onContextMenu={npMenu}>
        {artButton(false)}
        <div className="np-info">
          <div className="np-kicker">
            <span className={`eqglyph${isPlaying ? "" : " paused"}`} aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            {isPlaying ? "Now Playing" : cur ? "Paused" : "Nothing Playing"}
            {cur && index != null && queueLen > 1 && (
              <span className="np-pos">
                {index + 1} of {queueLen}
              </span>
            )}
          </div>
          <h1 className="np-title">
            <Marquee text={cur?.title ?? "EKO"} />
          </h1>
          <div className="np-sub">{sub}</div>
          <div className="np-meta">
            {kind && <span className="chip">{kind}</span>}
            {kind && LOSSY.has(kind) && cur?.bitrate ? (
              <span className="chip">{cur.bitrate} kbps</span>
            ) : null}
            {cur && cur.duration > 0 && <span className="chip">{formatTime(cur.duration)}</span>}
            <SoundPicker />
          </div>
          <SignalPath />
        </div>
      </section>

      {/* Spectrum slot — the free theme's variant is the calibrated SpectrumAnalyzer */}
      <Slot slot="spectrum" />

      {/* Sound: the profile and its whole chain (EQ + effects). The Pro parametric EQ bar
          renders null in the free build. */}
      <ParametricEqPanel />
      <SoundEditor />
    </div>
  );
}

/** Thin seek bar with times for the simple view (same scrubbing as the transport). */
function SimpleProgress() {
  const scrub = useScrub();
  return (
    <div className="np-prog">
      <span>{formatTime(scrub.currentTime)}</span>
      <div
        className="np-prog__track"
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(scrub.progress * 100)}
        onPointerDown={scrub.onPointerDown}
        onPointerMove={scrub.onPointerMove}
        onPointerUp={scrub.onPointerUp}
        onPointerCancel={scrub.onPointerCancel}
      >
        <div className="np-prog__fill" style={{ width: `${scrub.progress * 100}%` }} />
      </div>
      <span>−{formatTime(Math.max(0, scrub.duration - scrub.currentTime))}</span>
    </div>
  );
}
