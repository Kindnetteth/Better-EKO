/** Butterchurn and its preset packs, loaded once per window on first use. */

export type Butterchurn = {
  createVisualizer: (
    ctx: BaseAudioContext,
    canvas: HTMLCanvasElement,
    opts: { width: number; height: number; pixelRatio?: number; textureRatio?: number },
  ) => {
    loadPreset: (preset: object, blendTime: number) => void;
    setRendererSize: (w: number, h: number) => void;
    render: (opts: {
      audioLevels: {
        timeByteArray: Uint8Array;
        timeByteArrayL: Uint8Array;
        timeByteArrayR: Uint8Array;
      };
      elapsedTime?: number;
    }) => void;
  };
};

export type PresetMap = Record<string, object>;
/** Samples per audio frame (engine_waveform: mono, left, right). */
export const N = 1024;

/** Load Butterchurn + the preset packs once, on first open. */
let libPromise: Promise<{ bc: Butterchurn; presets: PresetMap }> | null = null;
export function loadLib() {
  libPromise ??= (async () => {
    const unwrap = <T>(m: unknown): T => ((m as { default?: T }).default ?? (m as T)) as T;
    const [bcMod, base, extra, extra2, md1] = await Promise.all([
      import("butterchurn"),
      import("butterchurn-presets"),
      import("butterchurn-presets/lib/butterchurnPresetsExtra.min.js"),
      import("butterchurn-presets/lib/butterchurnPresetsExtra2.min.js"),
      import("butterchurn-presets/lib/butterchurnPresetsMD1.min.js"),
    ]);
    const presets: PresetMap = {};
    for (const pack of [base, extra, extra2, md1]) {
      const p = unwrap<{ getPresets: () => PresetMap }>(pack);
      Object.assign(presets, p.getPresets());
    }
    return { bc: unwrap<Butterchurn>(bcMod), presets };
  })();
  return libPromise;
}
