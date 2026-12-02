import { useEffect, useState } from "react";
import { isFileTrack } from "../types";
import { useSettingsStore } from "../store/useSettingsStore";
import { gainFor, measureTrack, useLoudness } from "../audio/normalize";
import { usePlayerStore } from "../store/usePlayerStore";
import { isMac } from "../lib/platform";
import { useSignalPath } from "../hooks/useSignalPath";

/**
 * Roon-style signal path: SOURCE → ENGINE → OUTPUT, with an honest seal that's only "pure"
 * when nothing alters the bits. Pure presentation over `useSignalPath()` (which reads the
 * seal Rust derived — see `eko_core::signal_path`); this file owns only the dropdown
 * open-state and formats NOTHING about the signal path itself.
 */
const fmtDb = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`;

export function SignalPath() {
  const live = useSignalPath();
  // While the engine re-checks the path (track change, settings change), keep showing the
  // last confirmed SOURCE / OUTPUT with the seal reading "checking" — never a stale claim.
  const held = usePlayerStore((s) => (s.engineActive ? s.lastSignalPath : null));
  const sp =
    live.active || !held
      ? live
      : { ...live, ...held, pure: false, sealLabel: "CHECKING…", engineLabel: "" };
  const [open, setOpen] = useState(false);
  const [rgOpen, setRgOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const volume = usePlayerStore((s) => (s.muted ? 0 : s.volume));
  const mode = usePlayerStore((s) => s.replayGainMode);
  const applied = usePlayerStore((s) => s.rgAppliedDb);
  const curPath = usePlayerStore((s) => {
    const t = s.currentIndex != null ? s.tracks[s.currentIndex] : undefined;
    return t && isFileTrack(t) ? t.path : null;
  });
  const target = useSettingsStore((s) => s.normalizeTarget);
  const loud = useLoudness((s) => (curPath ? s.byPath[curPath] : undefined));
  useEffect(() => {
    if (rgOpen && curPath) void measureTrack(curPath);
  }, [rgOpen, curPath]);
  const wouldBe = loud ? gainFor(loud, target) : null;
  const normLabel = mode === "off" ? "Off" : `${target} LUFS`;

  if (!sp.active) return null;

  const openPicker = async () => {
    await sp.loadDevices();
    setOpen(true);
  };
  const pick = (name: string | null) => {
    sp.setOutputDevice(name);
    setOpen(false);
  };
  // The menu stays open, so the readout below shows what the choice did.
  const pickRg = (m: "off" | "track") => sp.setReplayGainMode(m);

  return (
    <div
      className={`sigpath${sp.pure ? " pure" : ""}`}
      title={
        sp.pure
          ? "Untouched signal path — bit-for-bit to your DAC"
          : // A non-pure seal carrying no long-form label is one whose claim was
            // withdrawn while Rust re-derives it (`unconfirmSeal` in the store). There is
            // no processing to name yet, and "Processing: " with nothing after it would
            // read as a broken string. Say what is actually true instead.
            sp.engineLabel
            ? `Processing: ${sp.engineLabel}`
            : "Checking the signal path — nothing is claimed until it is verified"
      }
    >
      <div className="sp-node sp-source">
        <span className="sp-k">SOURCE</span>
        <span className="sp-v">{sp.src}</span>
      </div>
      <span className="sp-link" />
      <div
        className="sp-node sp-out"
        onClick={openPicker}
        title="Choose output device"
        role="button"
        tabIndex={0}
        aria-label="Choose output device"
        aria-expanded={open}
        aria-haspopup="listbox"
        onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? void openPicker() : undefined)}
      >
        <span className="sp-k">
          OUTPUT{" "}
          <span className="sp-caret" aria-hidden="true">
            ▾
          </span>
        </span>
        <span className="sp-v" title={sp.output}>
          {sp.outputDevice == null ? "System Default" : sp.output}
        </span>
        {open && (
          <>
            <div
              className="backdrop"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
              }}
            />
            <div className="menu sp-menu" onClick={(e) => e.stopPropagation()}>
              <div
                className={`mi${sp.outputDevice == null ? " on" : ""}`}
                onClick={() => pick(null)}
              >
                System Default
              </div>
              {sp.devices.map((d) => (
                <div
                  key={d}
                  className={`mi${sp.outputDevice === d ? " on" : ""}`}
                  onClick={() => pick(d)}
                >
                  {d}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <div
        className="sp-node sp-rg"
        onClick={() => setRgOpen((v) => !v)}
        title="Volume normalization (off keeps the bit-perfect path)"
        role="button"
        tabIndex={0}
        aria-label={`Normalization: ${sp.rgLabel}`}
        aria-expanded={rgOpen}
        aria-haspopup="listbox"
        onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? setRgOpen((v) => !v) : undefined)}
      >
        <span className="sp-k">
          NORM{" "}
          <span className="sp-caret" aria-hidden="true">
            ▾
          </span>
        </span>
        <span className="sp-v">{normLabel}</span>
        {rgOpen && (
          <>
            <div
              className="backdrop"
              onClick={(e) => {
                e.stopPropagation();
                setRgOpen(false);
              }}
            />
            <div className="menu sp-menu norm-menu" onClick={(e) => e.stopPropagation()}>
              <div className="norm-head">Volume normalization</div>
              <p className="norm-desc">
                Plays every song at the same perceived loudness, so nothing jumps out or disappears.
                Each file is measured once (EBU R128 loudness and true peak) and only its overall
                level is changed. Boosts stop before a peak would clip.
              </p>
              <div className="norm-switch">
                <button
                  className={`norm-target${mode === "off" ? " on" : ""}`}
                  onClick={() => pickRg("off")}
                >
                  <b>Off</b>
                  <span>As mastered</span>
                </button>
                <button
                  className={`norm-target${mode !== "off" ? " on" : ""}`}
                  onClick={() => pickRg("track")}
                >
                  <b>On</b>
                  <span>Even loudness</span>
                </button>
              </div>
              <div className="norm-sep" />
              <div className="norm-label">Target loudness</div>
              <div className="norm-targets">
                {(
                  [
                    [-14, "Loud", "Spotify, YouTube"],
                    [-16, "Balanced", "Apple Music"],
                    [-18, "Dynamic", "Most headroom"],
                  ] as const
                ).map(([v, name, hint]) => (
                  <button
                    key={v}
                    className={`norm-target${target === v ? " on" : ""}`}
                    title={hint}
                    onClick={() => useSettingsStore.getState().set("normalizeTarget", v)}
                  >
                    <b>{v} LUFS</b>
                    <span>{name}</span>
                  </button>
                ))}
              </div>
              <div className="norm-sep" />
              <div className="norm-label">This song</div>
              <div className="norm-readout">
                {!curPath ? (
                  "Server track: uses the server's loudness tags."
                ) : loud === undefined ? (
                  "Measuring…"
                ) : loud === null || loud.lufs == null ? (
                  "Could not be measured."
                ) : (
                  <>
                    <span>
                      {loud.lufs.toFixed(1)} LUFS · peak {fmtDb(loud.truePeakDb)} dBTP
                    </span>
                    <span className="norm-gain">
                      {mode === "off"
                        ? `Normalization would change it by ${fmtDb(wouldBe ?? 0)} dB`
                        : applied == null || Math.abs(applied) < 0.05
                          ? "Already at the target: not changed"
                          : `${applied < 0 ? "Turned down" : "Turned up"} ${Math.abs(applied).toFixed(1)} dB`}
                    </span>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      <div
        className="sp-seal"
        role="button"
        tabIndex={0}
        title="What does this mean?"
        aria-expanded={whyOpen}
        onClick={() => setWhyOpen((v) => !v)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? setWhyOpen((v) => !v) : undefined)}
      >
        <span className="sp-ring">
          {sp.pure ? (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12.5l4.5 4.5L19 7" />
            </svg>
          ) : (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v5M12 16.3v.4" />
            </svg>
          )}
        </span>
        <span className="sp-seal-lab">{sp.sealLabel}</span>
        {whyOpen && (
          <>
            <div
              className="backdrop"
              onClick={(e) => {
                e.stopPropagation();
                setWhyOpen(false);
              }}
            />
            <div className="sp-why" onClick={(e) => e.stopPropagation()}>
              {explainSeal(sp, volume)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const kHz = (n?: number) => (n ? `${(n / 1000).toFixed(n % 1000 ? 1 : 0)} kHz` : "?");

/** Plain-language explanation of the seal: what's touching the sound, and how to avoid it. */
function explainSeal(sp: ReturnType<typeof useSignalPath>, volume: number) {
  const dev = sp.info?.device ?? "your output";
  const items: { t: string; d: string }[] = [];
  if (sp.pure)
    items.push({
      t: "Bit-perfect",
      d: `Every sample reaches ${dev} exactly as it was decoded: volume at 100%, EQ off or flat, normalization off, and the device running at the file's own rate (${kHz(sp.info?.srcRate)}).`,
    });
  if (sp.resampled)
    items.push({
      t: "Resampled",
      d: isMac
        ? `The file is ${kHz(sp.info?.srcRate)} but ${dev} runs at ${kHz(sp.info?.rate)}, so EKO converts it. The device doesn't offer ${kHz(sp.info?.srcRate)} (Bluetooth and many built-in outputs are fixed at 48 kHz). A USB DAC usually supports every rate.`
        : `The file is ${kHz(sp.info?.srcRate)} but Windows mixes everything at ${kHz(sp.info?.rate)}. Set ${dev} to ${kHz(sp.info?.srcRate)} in Sound settings ▸ your device ▸ Properties ▸ Format to play it untouched.`,
    });
  if (sp.osResampled)
    items.push({
      t: "Resampled by the system",
      d: `EKO sends ${kHz(sp.info?.rate)}, but the device reports ${kHz(sp.info?.devRate)}, so the operating system converts it. Another app may be holding the device at that rate.`,
    });
  if (sp.eqActive)
    items.push({
      t: "EQ",
      d: "The equalizer is shaping the sound. Turn it off (or flatten it) for an untouched signal.",
    });
  if (sp.attenuated)
    items.push({
      t: "Volume",
      d: `EKO's volume is at ${Math.round(volume * 100)}%. Digital volume scales every sample; for bit-perfect playback keep EKO at 100% and set the level on your DAC, amp or system volume.`,
    });
  if (sp.rgActive)
    items.push({
      t: "Normalized",
      d: `${sp.rgLabel}. EKO is adjusting the level to your loudness target (Settings ▸ Audio). Turn normalization off for an untouched signal.`,
    });
  if (!items.length)
    items.push({ t: "Checking…", d: "EKO is confirming the signal path for this track." });
  return (
    <>
      {items.map((i) => (
        <div key={i.t} className="sp-why__item">
          <b>{i.t}</b>
          <span>{i.d}</span>
        </div>
      ))}
    </>
  );
}
