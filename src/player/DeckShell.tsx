import { useUiStore } from "../store/useUiStore";
import { baseName, dirName } from "../lib/platform";
import { Slot } from "./Slot";
import { LocalCover } from "./LocalCover";
import { Marquee } from "./Marquee";
import { SignalPath } from "./SignalPath";
import { ParametricEqPanel } from "@pro";
import { useNowPlaying } from "../hooks/useNowPlaying";
import { useEq } from "../hooks/useEq";
import { useTransport } from "../hooks/useTransport";
import { usePlayerStore } from "../store/usePlayerStore";
import { isFileTrack, type Track } from "../types";
import { formatTime } from "../lib/format";
import { useScrub } from "../hooks/useScrub";
import { AdvancedEq } from "./AdvancedEq";
import { useSettingsStore } from "../store/useSettingsStore";
import { useSignalPath } from "../hooks/useSignalPath";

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
  const presetsOpen = useUiStore((s) => s.presetsOpen);
  const setPresetsOpen = useUiStore((s) => s.setPresetsOpen);
  const np = useNowPlaying();
  const eq = useEq();
  const eqMode = usePlayerStore((s) => s.eqMode);
  const eqEnabled = usePlayerStore((s) => s.eqEnabled);
  const peqOn = usePlayerStore((s) => s.peq.enabled);
  const queueLen = usePlayerStore((s) => s.tracks.length);
  const index = usePlayerStore((s) => s.currentIndex);
  const { isPlaying } = useTransport();
  const cur = np.track;
  const kind = container(cur);
  // Artist / album line, with sensible fallbacks for untagged files.
  const folder = cur?.drive
    ? "Google Drive"
    : cur && isFileTrack(cur)
      ? baseName(dirName(cur.path))
      : undefined;
  const sub = cur
    ? [cur.artist, cur.album].filter(Boolean).join(" — ") || folder || "Unknown artist"
    : "Pick something to play";
  const simpleView = useSettingsStore((s) => s.npSimple);
  const tracks = usePlayerStore((s) => s.tracks);
  const engineInfo = usePlayerStore((s) => s.engineInfo);
  const seal = useSignalPath();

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

  if (simpleView) {
    const next = index != null ? tracks[index + 1] : undefined;
    const bigCover = np.coverUrl(800);
    return (
      <div key="np-simple" className="view deck np-simple np-anim">
        {/* Ambient backdrop: the artwork itself, blurred and dimmed. */}
        <div className="np-simple__bg" aria-hidden="true">
          {bigCover ? (
            <img src={bigCover} alt="" />
          ) : np.coverPath ? (
            <LocalCover path={np.coverPath} />
          ) : null}
        </div>
        <div className="np-simple__body">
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
      <section className="np-hero">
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
          </div>
          <SignalPath />
        </div>
      </section>

      {/* Spectrum slot — the free theme's variant is the calibrated SpectrumAnalyzer */}
      <Slot slot="spectrum" />

      {/* EQ — graphic/parametric mode bar (Pro) sits above the graphic faders. ParametricEqPanel
          renders null in the free build, and eqMode stays "graphic", so the free deck is unchanged;
          in Pro every theme gets the same graphic↔parametric EQ as Studio (feature parity). */}
      <ParametricEqPanel />
      <div className="eq-head">
        <span className="eq-title">EQUALIZER</span>
        <div className="set-seg" role="radiogroup" aria-label="EQ mode">
          {(
            [
              ["graphic", "Simple"],
              ["advanced", "Advanced"],
            ] as const
          ).map(([m, l]) => (
            <button
              key={m}
              role="radio"
              aria-checked={eqMode === m}
              className={`seg-btn${eqMode === m ? " on" : ""}`}
              onClick={() => usePlayerStore.getState().setEqMode(m)}
            >
              {l}
            </button>
          ))}
        </div>
        {eqMode === "advanced" && (
          <button
            className={`eq-power${peqOn ? " on" : ""}`}
            onClick={() => {
              const p = usePlayerStore.getState().peq;
              usePlayerStore.getState().setPeq({ ...p, enabled: !p.enabled });
            }}
          >
            EQ {peqOn ? "ON" : "OFF"}
          </button>
        )}
      </div>
      {eqMode === "advanced" && <AdvancedEq />}
      {eqMode === "graphic" && (
        <div className={`deck-eq${eqEnabled ? "" : " off"}`}>
          <div className="eq-scale" aria-hidden="true">
            <span>+12</span>
            <span>0</span>
            <span>−12</span>
          </div>
          {/* EQ slot — Porcelain faders / Studio knobs */}
          <Slot slot="eq" />
          <div className="eq-side" style={{ position: "relative" }}>
            <button
              className={`eq-power${eqEnabled ? " on" : ""}`}
              onClick={() => usePlayerStore.getState().setEqEnabled(!eqEnabled)}
              aria-pressed={eqEnabled}
              title={eqEnabled ? "EQ on — click to bypass" : "EQ bypassed — click to enable"}
            >
              EQ {eqEnabled ? "ON" : "OFF"}
            </button>
            <div
              className="pillbtn"
              onClick={() => setPresetsOpen(!presetsOpen)}
              role="button"
              tabIndex={0}
              aria-label={`EQ preset: ${eq.presetName ?? "Custom"}`}
              aria-expanded={presetsOpen}
              aria-haspopup="listbox"
              onKeyDown={(e) =>
                e.key === "Enter" || e.key === " " ? setPresetsOpen(!presetsOpen) : undefined
              }
            >
              {(eq.presetName ?? "CUSTOM").toUpperCase()} ▾
            </div>
            <div className="tag">
              PREAMP {eq.preamp > 0 ? "+" : ""}
              {eq.preamp.toFixed(0)} dB
            </div>
            {presetsOpen && (
              <>
                <div className="backdrop" onClick={() => setPresetsOpen(false)} />
                <div className="menu" style={{ right: 0, bottom: 44 }}>
                  {eq.presets.map((p) => (
                    <div
                      key={p.name}
                      className={`mi${p.name === eq.presetName ? " on" : ""}`}
                      onClick={() => {
                        eq.applyPreset(p);
                        setPresetsOpen(false);
                      }}
                    >
                      {p.name}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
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
