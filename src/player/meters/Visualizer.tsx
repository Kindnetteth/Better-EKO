import { useSettingsStore, type VisualizerMode } from "../../store/useSettingsStore";
import { SpectrumAnalyzer } from "./SpectrumAnalyzer";
import { Spectrogram } from "./Spectrogram";
import { BandWaveform } from "./BandWaveform";
import { LoudnessMeter } from "./LoudnessMeter";
import { StereoMeter } from "./StereoMeter";

const MODES: [VisualizerMode, string][] = [
  ["spectrum", "Spectrum"],
  ["spectrogram", "Spectrogram"],
  ["waveform", "3-Band"],
  ["loudness", "Loudness"],
  ["stereo", "Stereo"],
];

/**
 * The Now Playing meter panel. One view at a time (only the visible one polls the engine),
 * chosen with the tabs; the choice is remembered. Every view measures what the output
 * plays — after EQ and ReplayGain, before the volume slider.
 */
export function Visualizer() {
  const mode = useSettingsStore((s) => s.visualizer);
  const set = useSettingsStore((s) => s.set);
  const colors = useSettingsStore((s) => s.spectrumColors);
  const style = useSettingsStore((s) => s.spectrumStyle);
  const lines = useSettingsStore((s) => s.waveformLines);
  const stereo = useSettingsStore((s) => s.stereoStyle);

  return (
    <div className="deck-spec analyzer vis">
      <div className="vis-bar">
        <div className="vis-tabs" role="tablist" aria-label="Meter view">
          {MODES.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              className={mode === id ? "on" : ""}
              onClick={() => set("visualizer", id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="vis-opts">
          {mode === "spectrum" && (
            <>
              <button
                className={style === "line" ? "on" : ""}
                onClick={() => set("spectrumStyle", style === "line" ? "bars" : "line")}
                title="Bars or line"
              >
                {style === "line" ? "Line" : "Bars"}
              </button>
              {(["mono", "split", "gradient"] as const).map((c) => (
                <button
                  key={c}
                  className={colors === c ? "on" : ""}
                  onClick={() => set("spectrumColors", c)}
                  title={
                    c === "split"
                      ? "Lows / mids / highs in red / green / blue"
                      : c === "gradient"
                        ? "Colour by frequency"
                        : "Single colour"
                  }
                >
                  {c === "mono" ? "Mono" : c === "split" ? "RGB" : "Gradient"}
                </button>
              ))}
            </>
          )}
          {mode === "stereo" && (
            <>
              {(["polar", "lissajous"] as const).map((st) => (
                <button
                  key={st}
                  className={stereo === st ? "on" : ""}
                  onClick={() => set("stereoStyle", st)}
                >
                  {st === "polar" ? "Polar" : "Lissajous"}
                </button>
              ))}
            </>
          )}
          {mode === "waveform" && (
            <button
              className={lines ? "on" : ""}
              onClick={() => set("waveformLines", !lines)}
              title="Show the low / mid / high level lines"
            >
              Lines
            </button>
          )}
        </div>
      </div>
      <div className="vis-body">
        {mode === "spectrum" && <SpectrumAnalyzer />}
        {mode === "spectrogram" && <Spectrogram />}
        {mode === "waveform" && <BandWaveform />}
        {mode === "loudness" && <LoudnessMeter />}
        {mode === "stereo" && <StereoMeter />}
      </div>
    </div>
  );
}
