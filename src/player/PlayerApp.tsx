import { useUiStore } from "../store/useUiStore";
import { useNativeMenu, useLicenseStore, VisualizerOverlay as ProVisualizerOverlay } from "@pro";
import { useSleepTimerMenu } from "../hooks/useSleepTimerMenu";
import { ThemeHost } from "./ThemeHost";
import { SettingsPanel } from "../windows/SettingsPanel";
import { ExportDialog, ExportToasts } from "../fx/ExportDialog";
import { ImportWizard } from "../import/ImportWizard";
import { MilkdropOverlay } from "./visualizer/MilkdropOverlay";
import "./neu.css";
import "./eko.css";

/**
 * PlayerApp — the themed shell wrapper.
 *
 * ONE app, themed. `data-theme` (light/dark, free), `data-accent` (free), and `data-skin`
 * (Pro-gated) are stamped on `.app`; the active skin's Shell is rendered by `ThemeHost`, which
 * resolves it from the theme registry (src/skin/registry.ts). Porcelain and Studio are both
 * registered themes — there is no per-skin switch here anymore.
 *
 * The GPU visualizer overlay is picked by RUNTIME license tier, not build flag: Galaxy is free
 * (MilkdropOverlay — Butterchurn), Cymatics + Murmuration are Pro-only additions
 * (ProVisualizerOverlay). Both read the same shared useVisualizerStore, so the free open/close
 * toggle in TopBar and the Pro native "Visualizer" menu stay in sync regardless of which overlay
 * is actually mounted.
 */
export function PlayerApp() {
  const theme = useUiStore((s) => s.theme);
  const accent = useUiStore((s) => s.accent);
  const skin = useUiStore((s) => s.skin);
  const isPro = useLicenseStore((s) => s.tier) === "pro";
  useNativeMenu(); // Pro: bridges the native "Skins" menu ↔ the UI store; no-op in free.
  useSleepTimerMenu(); // Free: bridges the native "Controls ▸ Sleep Timer" menu ↔ the player store.

  return (
    <div className="app" data-theme={theme} data-accent={accent} data-skin={skin}>
      <ThemeHost />
      <SettingsPanel />
      <ImportWizard />
      <ExportDialog />
      <ExportToasts />
      {isPro ? <ProVisualizerOverlay /> : <MilkdropOverlay />}
    </div>
  );
}
