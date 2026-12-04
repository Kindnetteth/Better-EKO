import { useUiStore } from "../store/useUiStore";
import { isMac, shortcut } from "../lib/platform";
import { MoreMenu } from "./MoreMenu";
import { WindowControls } from "./WindowControls";
import { useSettingsStore } from "../store/useSettingsStore";
import { useSubsonic } from "../subsonic/useSubsonic";
import { useUpdaterStore } from "../store/useUpdaterStore";
import { useVisualizerStore } from "./visualizer/useVisualizerStore";
import { vizMenu } from "./visualizer/vizMenu";
import { useContextMenu } from "./ContextMenu";
// @pro → src/pro-stub in the free build (tier always "free" → no badge); the real
// license store in the Pro build drives the PRO badge.
import { useLicenseStore } from "@pro";

export function TopBar() {
  const source = useUiStore((s) => s.source);
  const setSource = useUiStore((s) => s.setSource);
  const query = useUiStore((s) => s.query);
  const setQuery = useUiStore((s) => s.setQuery);
  const toggleCompact = useUiStore((s) => s.toggleCompact);
  const proTier = useLicenseStore((s) => s.tier);
  const serverState = useSubsonic((s) =>
    s.connected ? "on" : s.status === "connecting" ? "wait" : s.status === "error" ? "err" : "off",
  );
  const openSettings = () => useSettingsStore.getState().openSettings();
  const upd = useUpdaterStore();
  const { openXY, menu } = useContextMenu();

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="brandzone" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <span className="bars">
            <i />
            <i />
            <i />
            <i />
          </span>
          <b>EKO</b>
          {proTier === "pro" && (
            <span className="pro-badge" title="EKO Pro">
              PRO
            </span>
          )}
        </div>
      </div>
      <div className="mainzone" data-tauri-drag-region>
        <div className="search">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.3-4.3" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search albums, artists, tracks…"
            spellCheck={false}
            aria-label="Search albums, artists, tracks"
          />
        </div>

        <div className="spacer" />

        <div className="srcseg" role="group" aria-label="Music source">
          <b
            className={source === "local" ? "on" : ""}
            onClick={() => setSource("local")}
            role="button"
            tabIndex={0}
            aria-pressed={source === "local"}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? setSource("local") : undefined)}
          >
            LOCAL
          </b>
          <b
            className={source === "server" ? "on" : ""}
            onClick={() => setSource("server")}
            role="button"
            tabIndex={0}
            aria-pressed={source === "server"}
            onKeyDown={(e) =>
              e.key === "Enter" || e.key === " " ? setSource("server") : undefined
            }
          >
            {source === "server" && serverState === "on" && (
              <span className="led" aria-hidden="true" />
            )}
            SERVER
          </b>
        </div>

        <div
          className="icon-btn"
          title="Visualizer (V) · right-click for its tools"
          onClick={() => useVisualizerStore.getState().toggleAny()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            void vizMenu().then((items) => openXY(items, r.left, r.bottom + 6));
          }}
          role="button"
          tabIndex={0}
          aria-label="Open the visualizer"
          onKeyDown={(e) =>
            e.key === "Enter" || e.key === " "
              ? useVisualizerStore.getState().toggleAny()
              : undefined
          }
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3l1.6 4.9L18.5 9l-4.9 1.6L12 15.5l-1.6-4.9L5.5 9l4.9-1.1z" />
            <path d="M19 15l.7 2.3L22 18l-2.3.7L19 21l-.7-2.3L16 18l2.3-.7z" />
          </svg>
        </div>

        <div
          className="icon-btn"
          title="Mini player"
          onClick={toggleCompact}
          role="button"
          tabIndex={0}
          aria-label="Switch to mini player"
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? toggleCompact() : undefined)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 8V5a1 1 0 0 1 1-1h3" />
            <path d="M16 4h3a1 1 0 0 1 1 1v3" />
            <path d="M20 16v3a1 1 0 0 1-1 1h-3" />
            <path d="M8 20H5a1 1 0 0 1-1-1v-3" />
          </svg>
        </div>

        {/* Only shown when a newer signed release exists on GitHub. */}
        {(upd.phase === "available" || upd.phase === "downloading" || upd.phase === "ready") && (
          <button
            className="update-pill"
            onClick={() => void upd.installAndRelaunch()}
            disabled={upd.phase !== "available"}
            title={upd.releaseNotes ?? `Install EKO ${upd.availableVersion} and relaunch`}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
            </svg>
            {upd.phase === "available"
              ? `Download update ${upd.availableVersion}`
              : upd.phase === "downloading"
                ? `Downloading${upd.progress != null ? ` ${upd.progress}%` : "…"}`
                : "Relaunching…"}
          </button>
        )}

        {/* Theme, accent and every other preference live in Settings (⌘,). */}
        {!isMac && <MoreMenu />}
        <div
          className="icon-btn"
          title={`Settings (${shortcut(",")})`}
          onClick={openSettings}
          role="button"
          tabIndex={0}
          aria-label="Settings"
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? openSettings() : undefined)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
            <circle cx="16" cy="7" r="2" />
            <circle cx="10" cy="17" r="2" />
          </svg>
        </div>
      </div>
      <WindowControls />
      {menu}
    </header>
  );
}
