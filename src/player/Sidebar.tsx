import { usePlayerStore } from "../store/usePlayerStore";
import { type ReactNode } from "react";
import { useUiStore, type LibSection } from "../store/useUiStore";
import { useIsPro, OfflinePanel } from "@pro";
import { useSignalPath } from "../hooks/useSignalPath";

const khz = (n: number) => (n ? `${(n / 1000).toFixed(n % 1000 ? 1 : 0)} kHz` : "—");

const ICON: Record<string, ReactNode> = {
  albums: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  artists: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
    </>
  ),
  tracks: <path d="M4 6h16M4 12h16M4 18h10" />,
  folders: <path d="M3 7l2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7z" />,
  playlists: <path d="M4 6h16M4 12h16M4 18h16" />,
  "smart-playlists": (
    <>
      <path d="M4 6h16M4 12h10M4 18h6" />
      <circle cx="19" cy="17" r="3" />
      <path d="M19 15v2l1 1" />
    </>
  ),
  offline: (
    <>
      <path d="M5 12.5l4.5 4.5L19 7" />
    </>
  ),
  drive: (
    <>
      <path d="M8.5 3h7l6 10.5-3.5 6h-12L2.5 13.5z" />
      <path d="M8.5 3l6 10.5M15.5 3l-6 10.5M2.5 13.5h19" />
    </>
  ),
  history: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  deck: (
    <>
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </>
  ),
};

function Item({
  id,
  label,
  onClick,
  active,
}: {
  id: string;
  label: string;
  onClick: () => void;
  active: boolean;
}) {
  return (
    <div
      className={`nav-item${active ? " active" : ""}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      aria-current={active ? "page" : undefined}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? onClick() : undefined)}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        {ICON[id]}
      </svg>
      {label}
    </div>
  );
}

export function Sidebar() {
  const { playerView, libSection, setPlayerView, setLibSection } = useUiStore();
  const isPro = useIsPro();
  const sp = useSignalPath();

  const go = (s: LibSection) => {
    setLibSection(s);
    setPlayerView("library");
  };
  const isLib = (s: LibSection) => playerView === "library" && libSection === s;

  const library: [LibSection, string][] = [
    ["albums", "Albums"],
    ["artists", "Artists"],
    ["tracks", "Tracks"],
    ["folders", "Folders"],
  ];

  // Read-only output status: the REAL CoreAudio device and the honest seal while playing,
  // otherwise the selected device. Changing it lives in Settings ▸ Audio.
  // During a re-check, keep naming the device that is playing rather than flashing "Idle".
  const held = usePlayerStore((s) => (s.engineActive ? s.lastSignalPath : null));
  const device =
    sp.active && sp.info?.device
      ? sp.info.device
      : held?.output
        ? held.output.split(" · ")[0]
        : (sp.outputDevice ?? "System default");

  return (
    <aside className="side">
      <nav className="nav-grp" aria-label="Library">
        <div className="h">LIBRARY</div>
        {library.map(([id, label]) => (
          <Item key={id} id={id} label={label} active={isLib(id)} onClick={() => go(id)} />
        ))}
      </nav>
      <nav className="nav-grp" aria-label="Your music">
        <div className="h">YOUR MUSIC</div>
        <Item
          id="playlists"
          label="Playlists"
          active={isLib("playlists")}
          onClick={() => go("playlists")}
        />
        {/* Smart Playlists + Offline are PRO features — gated strictly on `isPro` (hard-false
            in the free build via the @pro stub). */}
        {isPro && (
          <Item
            id="smart-playlists"
            label="Smart Playlists"
            active={isLib("smart-playlists")}
            onClick={() => go("smart-playlists")}
          />
        )}
        {isPro && (
          <Item
            id="offline"
            label="Offline"
            active={isLib("offline")}
            onClick={() => go("offline")}
          />
        )}
        <Item id="drive" label="Google Drive" active={isLib("drive")} onClick={() => go("drive")} />
        <Item
          id="history"
          label="History"
          active={isLib("history")}
          onClick={() => go("history")}
        />
        <Item
          id="deck"
          label="Now Playing"
          active={playerView === "deck"}
          onClick={() => setPlayerView("deck")}
        />
      </nav>
      <OfflinePanel />
      <div
        className="side-status"
        title={sp.active && sp.engineLabel ? sp.engineLabel : "Output device"}
      >
        <b>{device}</b>
        {sp.active && sp.info ? (
          <span className={sp.pure ? "ok" : ""}>
            {sp.sealLabel} · {khz(sp.info.rate)}
          </span>
        ) : (
          <span>{held ? "Checking…" : "Idle"}</span>
        )}
      </div>
    </aside>
  );
}
