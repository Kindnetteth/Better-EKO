import { useState } from "react";
import { usePlayerStore } from "../store/usePlayerStore";
import { isMac } from "../lib/platform";
import { useSignalPath } from "../hooks/useSignalPath";

/**
 * Roon-style signal path: SOURCE → ENGINE → OUTPUT, with an honest seal that's only "pure"
 * when nothing alters the bits. Pure presentation over `useSignalPath()` (which reads the
 * seal Rust derived — see `eko_core::signal_path`); this file owns only the dropdown
 * open-state and formats NOTHING about the signal path itself.
 */
export function SignalPath() {
  const sp = useSignalPath();
  const [open, setOpen] = useState(false);
  const [rgOpen, setRgOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const volume = usePlayerStore((s) => (s.muted ? 0 : s.volume));

  if (!sp.active) return null;

  const openPicker = async () => {
    await sp.loadDevices();
    setOpen(true);
  };
  const pick = (name: string | null) => {
    sp.setOutputDevice(name);
    setOpen(false);
  };
  const pickRg = (mode: "off" | "track" | "album") => {
    sp.setReplayGainMode(mode);
    setRgOpen(false);
  };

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
        <span className="sp-v">{sp.output}</span>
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
        <span className="sp-v">{sp.rgLabel}</span>
        {rgOpen && (
          <>
            <div
              className="backdrop"
              onClick={(e) => {
                e.stopPropagation();
                setRgOpen(false);
              }}
            />
            <div className="menu sp-menu" onClick={(e) => e.stopPropagation()}>
              <div
                className={`mi${sp.replayGainMode === "off" ? " on" : ""}`}
                onClick={() => pickRg("off")}
              >
                Off
              </div>
              <div
                className={`mi${sp.replayGainMode === "track" ? " on" : ""}`}
                onClick={() => pickRg("track")}
              >
                Per song
              </div>
              <div
                className={`mi${sp.replayGainMode === "album" ? " on" : ""}`}
                onClick={() => pickRg("album")}
              >
                Per album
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
