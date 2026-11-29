import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { baseName, fileManager, isMac } from "../lib/platform";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useSettingsStore, type SettingsTab } from "../store/useSettingsStore";
import { useVisualizerStore } from "../player/visualizer/useVisualizerStore";
import { useUiStore, ACCENTS } from "../store/useUiStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useHistoryStore } from "../store/useHistoryStore";
import { useLocal } from "../local/useLocal";
import { useSubsonic } from "../subsonic/useSubsonic";
import { useSignalPath } from "../hooks/useSignalPath";
import { UpdatePanel } from "../player/UpdatePanel";
import { UPDATER_ENABLED } from "../store/useUpdaterStore";
import { useDrive } from "../gdrive/useDrive";
import { useImport } from "../import/useImport";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "audio", label: "Audio" },
  { id: "meters", label: "Meters" },
  { id: "visualizer", label: "Visualizer" },
  { id: "library", label: "Library" },
  { id: "playback", label: "Playback" },
  { id: "server", label: "Server" },
  { id: "drive", label: "Google Drive" },
  { id: "about", label: "About" },
];

// ── small building blocks ───────────────────────────────────────────────────────────────

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row__text">
        <div className="set-row__label">{label}</div>
        {hint && <div className="set-row__hint">{hint}</div>}
      </div>
      <div className="set-row__ctl">{children}</div>
    </div>
  );
}

function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      className={`pro-toggle${on ? " pro-toggle--on" : ""}`}
      onClick={() => onChange(!on)}
      role="switch"
      aria-checked={on}
      aria-label={label}
    >
      <span className="pro-toggle__thumb" />
    </button>
  );
}

function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="set-seg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button
          key={v}
          role="radio"
          aria-checked={value === v}
          className={`seg-btn${value === v ? " on" : ""}`}
          onClick={() => onChange(v)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="set-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

// ── tabs ───────────────────────────────────────────────────────────────────────────────

function GeneralTab() {
  const theme = useUiStore((s) => s.theme);
  const accent = useUiStore((s) => s.accent);
  const source = useUiStore((s) => s.source);
  const openBehavior = useSettingsStore((s) => s.openBehavior);
  const set = useSettingsStore((s) => s.set);
  return (
    <>
      <Section title="Appearance">
        <Row label="Theme">
          <Seg
            label="Theme"
            value={theme}
            options={[
              ["light", "Light"],
              ["dark", "Dark"],
            ]}
            onChange={(v) => v !== theme && useUiStore.getState().toggleTheme()}
          />
        </Row>
        <Row label="Accent color">
          <div className="set-swatches" role="radiogroup" aria-label="Accent color">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                role="radio"
                aria-checked={accent === a.id}
                aria-label={a.label}
                title={a.label}
                className={`set-swatch${accent === a.id ? " on" : ""}`}
                style={{ background: a.swatch }}
                onClick={() => useUiStore.getState().setAccent(a.id)}
              />
            ))}
          </div>
        </Row>
      </Section>
      <Section title="Music source">
        <Row label="Browse" hint="EKO remembers this choice between launches.">
          <Seg
            label="Music source"
            value={source}
            options={[
              ["local", "Local files"],
              ["server", "Server"],
            ]}
            onChange={(v) => useUiStore.getState().setSource(v)}
          />
        </Row>
        <Row
          label={`Opening files from ${fileManager}`}
          hint="Double-click, Open With, or dragging files onto EKO. Play now replaces Up Next with what you opened."
        >
          <Seg
            label="Opening files"
            value={openBehavior}
            options={[
              ["play", "Play now"],
              ["queue", "Add to Up Next"],
            ]}
            onChange={(v) => set("openBehavior", v)}
          />
        </Row>
      </Section>
    </>
  );
}

function AudioTab() {
  const sp = useSignalPath();
  const eqEnabled = usePlayerStore((s) => s.eqEnabled);
  const normTarget = useSettingsStore((s) => s.normalizeTarget);
  const softClip = useSettingsStore((s) => s.softClip);
  const { loadDevices } = sp;
  useEffect(() => {
    void loadDevices();
    // Devices can be plugged in while Settings is open.
    const t = setInterval(() => void loadDevices(), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const known = sp.outputDevice && !sp.devices.includes(sp.outputDevice);

  return (
    <>
      <Section title="Output">
        <Row
          label="Output device"
          hint={
            isMac
              ? "EKO switches the device to each file's sample rate while playing and restores it on quit."
              : "Windows mixes all apps at the device's sample rate (set in Sound settings); other rates are resampled."
          }
        >
          <select
            className="set-select"
            value={sp.outputDevice ?? ""}
            onChange={(e) => sp.setOutputDevice(e.target.value || null)}
            aria-label="Output device"
          >
            <option value="">System default</option>
            {sp.devices.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
            {known && <option value={sp.outputDevice!}>{sp.outputDevice} (not connected)</option>}
          </select>
        </Row>
        <Row label="Signal path" hint={<SignalHint />}>
          <span className={`set-badge${sp.active && sp.pure ? " ok" : ""}`}>
            {sp.active ? sp.sealLabel || "—" : "Idle"}
          </span>
        </Row>
      </Section>
      <Section title="Volume normalization">
        <Row
          label="Normalize volume"
          hint="Like Spotify's and Apple Music's normalization: every song plays at the same perceived loudness. Each file is measured once (EBU R128) and only its overall level changes. Off plays files exactly as mastered."
        >
          <Seg<"off" | "on">
            label="Normalize"
            value={sp.replayGainMode === "off" ? "off" : "on"}
            options={[
              ["off", "Off"],
              ["on", "On"],
            ]}
            onChange={(v) => sp.setReplayGainMode(v === "on" ? "track" : "off")}
          />
        </Row>
        <Row
          label="Target loudness"
          hint="−14 LUFS is the streaming standard (Spotify, YouTube, Tidal), −16 is Apple Music, −18 leaves the most headroom. Boosts stop before peaks would pass −1 dBTP, so nothing clips."
        >
          <Seg
            label="Target loudness"
            value={String(normTarget) as "-14" | "-16" | "-18"}
            options={[
              ["-14", "−14"],
              ["-16", "−16"],
              ["-18", "−18"],
            ]}
            onChange={(v) =>
              useSettingsStore.getState().set("normalizeTarget", Number(v) as -14 | -16 | -18)
            }
          />
        </Row>
      </Section>
      <Section title="Processing">
        <Row
          label="Clip protection"
          hint="A gentle soft clipper that only acts on peaks above −0.45 dBFS (e.g. after an EQ boost), rounding them off instead of hard digital clipping. Never active on the bit-perfect path."
        >
          <Toggle
            label="Clip protection"
            on={softClip}
            onChange={(v) => useSettingsStore.getState().set("softClip", v)}
          />
        </Row>
        <Row
          label="Equalizer"
          hint="Adjust bands in Now Playing. A flat or disabled EQ is fully bypassed."
        >
          <Toggle
            label="Equalizer"
            on={eqEnabled}
            onChange={(v) => usePlayerStore.getState().setEqEnabled(v)}
          />
        </Row>
      </Section>
    </>
  );
}

function VisualizerTab() {
  const s = useSettingsStore();
  const set = s.set;
  const keys: [string, string][] = [
    ["V", "Open / close the visualizer"],
    ["← / →", "Previous / next preset"],
    ["R", "Random preset"],
    ["S", "Favourite the current preset"],
    ["X", "Hide the current preset for good"],
    ["N", "Show / hide the preset name"],
    ["F", "Full screen"],
    ["P", "Pop out into its own window"],
    ["B", "Background: behind all your windows, like a live wallpaper"],
    ["M", "Cycle: window → full screen → pop-out → background"],
    ["Esc or double-click", "Close"],
  ];
  return (
    <>
      <Section title="Visualizer">
        <Row
          label="MilkDrop visualizer"
          hint="Full-screen MilkDrop presets (Butterchurn) driven by what you hear. Loaded only while open."
        >
          <button className="btn" onClick={() => useVisualizerStore.getState().toggleAny()}>
            Open
          </button>
        </Row>
        <Row label="Change preset" hint="Moves to a new preset automatically, with a crossfade.">
          <Seg
            label="Auto-change"
            value={String(s.vizCycle) as "0" | "15" | "30" | "60" | "120"}
            options={[
              ["0", "Manual"],
              ["15", "15 s"],
              ["30", "30 s"],
              ["60", "1 min"],
              ["120", "2 min"],
            ]}
            onChange={(v) => set("vizCycle", Number(v) as 0 | 15 | 30 | 60 | 120)}
          />
        </Row>
        <Row label="Crossfade">
          <Seg
            label="Crossfade"
            value={String(s.vizBlend) as "0" | "1.5" | "2.7" | "5"}
            options={[
              ["0", "Cut"],
              ["1.5", "Short"],
              ["2.7", "Normal"],
              ["5", "Long"],
            ]}
            onChange={(v) => set("vizBlend", Number(v))}
          />
        </Row>
        <Row
          label="Quality"
          hint="Fraction of the screen's pixels rendered. Lower uses less GPU and battery."
        >
          <Seg
            label="Quality"
            value={String(s.vizQuality) as "0.5" | "0.75" | "1"}
            options={[
              ["0.5", "Low"],
              ["0.75", "Medium"],
              ["1", "High"],
            ]}
            onChange={(v) => set("vizQuality", Number(v) as 0.5 | 0.75 | 1)}
          />
        </Row>
        <Row label="Show preset name" hint="Briefly, whenever the preset changes.">
          <Toggle
            label="Show preset name"
            on={s.vizShowName}
            onChange={(v) => set("vizShowName", v)}
          />
        </Row>
      </Section>
      <Section title="Presets">
        <Row
          label="Favourites only"
          hint={`${s.vizFavorites.length} favourite${s.vizFavorites.length === 1 ? "" : "s"} — press F while a preset is showing.`}
        >
          <Toggle
            label="Favourites only"
            on={s.vizFavoritesOnly}
            onChange={(v) => set("vizFavoritesOnly", v)}
          />
        </Row>
        <Row
          label="Hidden presets"
          hint={`${s.vizHidden.length} hidden — press X to hide one you don't like.`}
        >
          <button
            className="btn ghost"
            disabled={s.vizHidden.length === 0}
            onClick={() => set("vizHidden", [])}
          >
            Restore all
          </button>
        </Row>
      </Section>
      <Section title="Keys">
        <div className="set-keys">
          {keys.map(([k, d]) => (
            <div key={k} className="set-keys__row">
              <kbd>{k}</kbd>
              <span>{d}</span>
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

function AnalyzerSection() {
  const colors = useSettingsStore((s) => s.spectrumColors);
  const slope = useSettingsStore((s) => s.spectrumSlope);
  const peaks = useSettingsStore((s) => s.spectrumPeaks);
  const style = useSettingsStore((s) => s.spectrumStyle);
  const target = useSettingsStore((s) => s.loudnessTarget);
  const set = useSettingsStore((s) => s.set);
  return (
    <Section title="Meters">
      <Row
        label="Colors"
        hint="Split colors lows (below 250 Hz) red, mids green and highs (above 4 kHz) blue."
      >
        <Seg
          label="Analyzer colors"
          value={colors}
          options={[
            ["mono", "Mono"],
            ["split", "Split bands"],
            ["gradient", "Gradient"],
          ]}
          onChange={(v) => set("spectrumColors", v)}
        />
      </Row>
      <Row
        label="Slope"
        hint="Display tilt around 1 kHz. 0 shows raw levels; 3 dB/oct makes pink noise look flat; 4.5 matches most mixing analyzers."
      >
        <Seg
          label="Analyzer slope"
          value={String(slope) as "0" | "3" | "4.5"}
          options={[
            ["0", "0"],
            ["3", "3 dB/oct"],
            ["4.5", "4.5 dB/oct"],
          ]}
          onChange={(v) => set("spectrumSlope", Number(v) as 0 | 3 | 4.5)}
        />
      </Row>
      <Row label="Style">
        <Seg
          label="Analyzer style"
          value={style}
          options={[
            ["bars", "Bars"],
            ["line", "Line"],
          ]}
          onChange={(v) => set("spectrumStyle", v)}
        />
      </Row>
      <Row
        label="Loudness target"
        hint="Marker on the Loudness view. −14 streaming, −16 Apple Music / podcasts, −23 EBU R128 broadcast, −9 loud masters."
      >
        <Seg
          label="Loudness target"
          value={String(target) as "-9" | "-14" | "-16" | "-23"}
          options={[
            ["-9", "−9"],
            ["-14", "−14"],
            ["-16", "−16"],
            ["-23", "−23"],
          ]}
          onChange={(v) => set("loudnessTarget", Number(v) as -9 | -14 | -16 | -23)}
        />
      </Row>
      <Row label="Peak hold" hint="Holds each band's peak for one second.">
        <Toggle label="Peak hold" on={peaks} onChange={(v) => set("spectrumPeaks", v)} />
      </Row>
    </Section>
  );
}

/** What the seal means — stated from what the engine actually does, nothing more. */
function SignalHint() {
  return (
    <>
      Bit-perfect is reported only when volume is at 100%, EQ is flat or off, normalization is off,
      and the device accepted the file's sample rate. Samples are decoded to 32-bit float, which is
      exact for 16- and 24-bit sources. Exclusive (hog) mode is not used, so other apps and macOS
      system sounds can still mix in.
    </>
  );
}

function LibraryTab() {
  const roots = useLocal((s) => s.roots);
  const files = useLocal((s) => s.files);
  const excluded = useLocal((s) => s.excluded);
  const unavailable = useLocal((s) => s.unavailableRoots);
  const missingFiles = useLocal((s) => s.missingFiles);
  const status = useLocal((s) => s.status);
  const albums = useLocal((s) => s.albums);
  const L = useLocal.getState;
  const trackCount = albums.reduce((n, a) => n + a.tracks.length, 0);

  return (
    <>
      <Section title="Import">
        <Row
          label="Playlists from another player"
          hint="Evermusic, Apple Music / iTunes, MusicBee, or .m3u / .pls / .xspf files. Songs are matched to files on this computer or in your Google Drive."
        >
          <button
            className="btn"
            onClick={() => {
              useSettingsStore.getState().closeSettings();
              useImport.getState().show();
            }}
          >
            Import…
          </button>
        </Row>
      </Section>
      <Section title="Music folders">
        {roots.length === 0 && (
          <div className="set-empty">No folders yet. Add the folders that hold your music.</div>
        )}
        <div className="set-list">
          {roots.map((r) => (
            <div key={r} className="set-list__item">
              <div className="set-list__main">
                <div className="set-list__title">{baseName(r)}</div>
                <div className="set-list__sub">
                  {r}
                  {unavailable.includes(r) && <span className="set-warn"> · not available</span>}
                </div>
              </div>
              <button className="set-link danger" onClick={() => void L().removeFolder(r)}>
                Remove
              </button>
            </div>
          ))}
        </div>
        <div className="set-actions">
          <button className="btn" onClick={() => void L().pickFolder()}>
            Add Folder…
          </button>
          <button className="btn ghost" onClick={() => void L().pickFiles()}>
            Add Files…
          </button>
          {(roots.length > 0 || files.length > 0) && (
            <button className="btn ghost" onClick={L().rescan} disabled={status === "scanning"}>
              {status === "scanning" ? "Scanning…" : "Rescan"}
            </button>
          )}
        </div>
        <div className="set-note">
          {trackCount} tracks in {albums.length} albums
          {files.length > 0 && ` · ${files.length} added individually`}
          {missingFiles.length > 0 && ` · ${missingFiles.length} missing`}
        </div>
      </Section>
      <Section title="Maintenance">
        <Row
          label="Removed tracks"
          hint="Tracks you removed from the library stay hidden on rescan. Files on disk are never deleted."
        >
          <button
            className="btn ghost"
            disabled={excluded.length === 0}
            onClick={() => void L().restoreRemoved()}
          >
            Restore {excluded.length || ""}
          </button>
        </Row>
        {missingFiles.length > 0 && (
          <Row label="Missing files" hint="Individually added files that were moved or deleted.">
            <button className="btn ghost" onClick={() => L().removeTracks(missingFiles)}>
              Forget {missingFiles.length}
            </button>
          </Row>
        )}
        <Row label="Reset library" hint="Forgets all folders and files. Nothing on disk changes.">
          <ConfirmButton label="Reset" confirm="Reset library?" onConfirm={() => L().reset()} />
        </Row>
      </Section>
    </>
  );
}

function ConfirmButton({
  label,
  confirm,
  onConfirm,
  disabled,
}: {
  label: string;
  confirm: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={`btn ghost${armed ? " danger" : ""}`}
      disabled={disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? confirm : label}
    </button>
  );
}

function PlaybackTab() {
  const resumeSession = useSettingsStore((s) => s.resumeSession);
  const recordHistory = useSettingsStore((s) => s.recordHistory);
  const set = useSettingsStore((s) => s.set);
  const historyCount = useHistoryStore((s) => s.entries.length);
  return (
    <>
      <Section title="Session">
        <Row
          label="Resume where I left off"
          hint="Restores the last local queue and position at launch (paused)."
        >
          <Toggle
            label="Resume session"
            on={resumeSession}
            onChange={(v) => set("resumeSession", v)}
          />
        </Row>
      </Section>
      <Section title="History">
        <Row label="Record listening history">
          <Toggle
            label="Record listening history"
            on={recordHistory}
            onChange={(v) => set("recordHistory", v)}
          />
        </Row>
        <Row label="Clear history" hint={`${historyCount} plays recorded.`}>
          <ConfirmButton
            label="Clear"
            confirm="Clear all history?"
            disabled={historyCount === 0}
            onConfirm={() => useHistoryStore.getState().clear()}
          />
        </Row>
      </Section>
    </>
  );
}

function ServerTab() {
  const serverList = useSubsonic((s) => s.serverList);
  const connected = useSubsonic((s) => s.connected);
  const status = useSubsonic((s) => s.status);
  const error = useSubsonic((s) => s.error);
  const autoReconnect = useSettingsStore((s) => s.autoReconnect);
  const scrobble = usePlayerStore((s) => s.scrobbleEnabled);
  const [adding, setAdding] = useState(serverList.servers.length === 0);
  const [renaming, setRenaming] = useState<{ id: string; v: string } | null>(null);
  const S = useSubsonic.getState;

  return (
    <>
      <Section title="Servers">
        {serverList.servers.length === 0 && !adding && (
          <div className="set-empty">No server configured. EKO works fine with local files.</div>
        )}
        <div className="set-list">
          {serverList.servers.map((srv) => {
            const active = srv.id === serverList.activeId;
            const state = !active
              ? null
              : connected
                ? "Connected"
                : status === "connecting"
                  ? "Connecting…"
                  : status === "error"
                    ? "Unavailable"
                    : "Not connected";
            return (
              <div key={srv.id} className="set-list__item">
                <div className="set-list__main">
                  {renaming?.id === srv.id ? (
                    <input
                      className="set-input"
                      autoFocus
                      value={renaming.v}
                      onChange={(e) => setRenaming({ id: srv.id, v: e.target.value })}
                      onBlur={() => {
                        S().renameServer(srv.id, renaming.v);
                        setRenaming(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                        if (e.key === "Escape") setRenaming(null);
                      }}
                    />
                  ) : (
                    <div className="set-list__title">
                      {srv.name}
                      {state && (
                        <span className={`set-dot${connected ? " ok" : ""}`}> · {state}</span>
                      )}
                    </div>
                  )}
                  <div className="set-list__sub">
                    {srv.username} @ {srv.baseUrl}
                  </div>
                </div>
                {(!active || !connected) && (
                  <button
                    className="set-link"
                    disabled={status === "connecting"}
                    onClick={() =>
                      void (active ? S().connectById(srv.id) : S().switchServer(srv.id))
                    }
                  >
                    {active ? "Reconnect" : "Use"}
                  </button>
                )}
                <button
                  className="set-link"
                  onClick={() => setRenaming({ id: srv.id, v: srv.name })}
                >
                  Rename
                </button>
                <button className="set-link danger" onClick={() => void S().removeServer(srv.id)}>
                  Remove
                </button>
              </div>
            );
          })}
        </div>
        {error && !connected && status === "error" && <div className="set-error">{error}</div>}
        {adding ? (
          <ServerForm onDone={() => setAdding(false)} canCancel={serverList.servers.length > 0} />
        ) : (
          <div className="set-actions">
            <button className="btn" onClick={() => setAdding(true)}>
              Add Server…
            </button>
          </div>
        )}
      </Section>
      <Section title="Connection">
        <Row
          label="Reconnect automatically"
          hint="Retries quietly in the background when the server can't be reached."
        >
          <Toggle
            label="Reconnect automatically"
            on={autoReconnect}
            onChange={(v) => useSettingsStore.getState().set("autoReconnect", v)}
          />
        </Row>
        <Row
          label="Scrobble plays"
          hint="Reports plays to your server (and Last.fm / ListenBrainz if linked there)."
        >
          <Toggle
            label="Scrobble plays"
            on={scrobble}
            onChange={(v) => usePlayerStore.getState().setScrobbleEnabled(v)}
          />
        </Row>
      </Section>
    </>
  );
}

function ServerForm({ onDone, canCancel }: { onDone: () => void; canCancel: boolean }) {
  const status = useSubsonic((s) => s.status);
  const error = useSubsonic((s) => s.error);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    const ok = await useSubsonic.getState().addAndConnect(name.trim() || undefined, {
      baseUrl: baseUrl.trim().replace(/\/+$/, ""),
      username: username.trim(),
      password,
    });
    if (ok) {
      useUiStore.getState().setSource("server");
      onDone();
    }
  };

  return (
    <form className="set-form" onSubmit={submit}>
      <label>
        Name
        <input
          className="set-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="My Navidrome (optional)"
        />
      </label>
      <label>
        Server URL
        <input
          className="set-input"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="http://192.168.1.10:4533"
          required
          autoFocus
        />
      </label>
      <label>
        Username
        <input
          className="set-input"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          required
        />
      </label>
      <label>
        Password
        <input
          className="set-input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      {tried && error && status === "error" && <div className="set-error">{error}</div>}
      <div className="set-actions">
        <button
          type="submit"
          className="btn"
          disabled={status === "connecting" || !baseUrl.trim() || !username.trim() || !password}
        >
          {status === "connecting" ? "Connecting…" : "Connect"}
        </button>
        {canCancel && (
          <button type="button" className="btn ghost" onClick={onDone}>
            Cancel
          </button>
        )}
      </div>
      <div className="set-note">
        The password is saved only on this computer, in EKO&apos;s private app data (a file only
        your user account can read) — never in the regular settings.
      </div>
    </form>
  );
}

function DriveTab() {
  const d = useDrive();
  const [id, setId] = useState(d.customId);
  const [secret, setSecret] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void useDrive.getState().refresh();
    void useDrive.getState().refreshCache();
  }, []);
  useEffect(() => setId(d.customId), [d.customId]);
  const mb = d.cacheBytes / 1e6;
  return (
    <>
      <Section title="Accounts">
        {d.accounts.length === 0 ? (
          <p className="set-note">
            No Google account connected. Connect one to play the music in your Drive.
          </p>
        ) : (
          d.accounts.map((a) => (
            <Row key={a.email} label={a.name || a.email} hint={a.name ? a.email : undefined}>
              <button className="btn ghost" onClick={() => void d.disconnect(a.email)}>
                Disconnect
              </button>
            </Row>
          ))
        )}
        <div className="set-actions">
          <button
            className="btn"
            disabled={!d.configured || d.connecting}
            onClick={() => void d.connect()}
          >
            {d.connecting
              ? "Waiting for Google…"
              : d.accounts.length
                ? "Connect another account"
                : "Connect Google Drive"}
          </button>
        </div>
        {d.connecting && (
          <p className="set-note">Finish signing in in your browser, then come back here.</p>
        )}
        {d.error && <p className="set-note drive-error">{d.error}</p>}
        {!d.configured && (
          <p className="set-note">
            This build has no Google key yet. Add your own below (free, about 5 minutes).
          </p>
        )}
      </Section>
      <Section title="Offline downloads">
        <Row
          label="Downloaded songs"
          hint="Songs you download from Google Drive play without internet. Removing them frees the space; your Drive is never changed."
        >
          <span className="set-value">
            {mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb.toFixed(0)} MB`}
          </span>
          <button
            className="btn ghost"
            disabled={d.cacheBytes === 0}
            onClick={() => void d.clearCache()}
          >
            Remove all
          </button>
        </Row>
      </Section>
      <Section title="Your own Google key (optional)">
        <p className="set-note">
          EKO signs in to Google with a shared key. If it ever stops working, or you'd like your
          own, create a free one: in the Google Cloud Console make a project, enable the Google
          Drive API, set up the OAuth consent screen, then create an OAuth client of type “Desktop
          app” and paste its ID and secret here.
        </p>
        {showKey || d.custom ? (
          <form
            className="set-form"
            onSubmit={(e) => {
              e.preventDefault();
              void d.setClient(id, secret).then(() => {
                setSecret("");
                setSaved(true);
                setTimeout(() => setSaved(false), 2000);
              });
            }}
          >
            <label>
              Client ID
              <input
                className="set-input"
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="1234-abc.apps.googleusercontent.com"
                spellCheck={false}
              />
            </label>
            <label>
              Client secret
              <input
                className="set-input"
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={d.custom ? "Saved (type to replace)" : "GOCSPX-…"}
                spellCheck={false}
              />
            </label>
            <div className="set-actions">
              <button className="btn" type="submit">
                {saved ? "Saved" : "Save key"}
              </button>
              {d.custom && (
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => void d.setClient("", "").then(() => setId(""))}
                >
                  Use the built-in key
                </button>
              )}
            </div>
          </form>
        ) : (
          <div className="set-actions">
            <button className="btn ghost" onClick={() => setShowKey(true)}>
              Use my own key
            </button>
          </div>
        )}
      </Section>
    </>
  );
}

function AboutTab() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  return (
    <>
      <div className="set-about">
        <div className="set-about__brand">EKO</div>
        <div className="set-about__ver">Version {version || "—"}</div>
        <p>
          A native music player for macOS and Windows, for local files and Navidrome / OpenSubsonic
          servers. Audio is decoded in Rust (Symphonia) and played through CoreAudio on macOS or
          WASAPI on Windows, at the file&apos;s own sample rate whenever the device supports it.
        </p>
        <p className="set-note">Plays FLAC, ALAC, AAC/M4A, MP3, WAV, AIFF, Ogg Vorbis and CAF.</p>
        <p className="set-note">
          © 2026 Kindnetteth. Based on EKO by Reactive Pixels, used under the MIT License.
        </p>
        <button
          className="set-link"
          onClick={() => void openUrl("https://github.com/Kindnetteth/Better-EKO").catch(() => {})}
        >
          Better EKO on GitHub
        </button>
      </div>
      {UPDATER_ENABLED && (
        <div className="set-update">
          <UpdatePanel />
        </div>
      )}
    </>
  );
}

// ── shell ──────────────────────────────────────────────────────────────────────────────

/** Settings sheet (⌘,). Rendered inside `.app`, so it follows theme, accent and skin. */
export function SettingsPanel() {
  const open = useSettingsStore((s) => s.open);
  const tab = useSettingsStore((s) => s.tab);
  const close = useSettingsStore((s) => s.closeSettings);
  const setTab = useSettingsStore((s) => s.setTab);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      // ⌘W closes the sheet before it would close the window.
      if (e.metaKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);

  if (!open) return null;

  return (
    <div className="set-overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="set-card" role="dialog" aria-modal="true" aria-label="Settings">
        <nav className="set-nav" aria-label="Settings sections">
          <div className="set-nav__title">Settings</div>
          {TABS.map((t) => (
            <button
              key={t.id}
              className={`set-nav__item${tab === t.id ? " on" : ""}`}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="set-body">
          <div className="set-head">
            <h2>{TABS.find((t) => t.id === tab)?.label}</h2>
            <button className="set-close" onClick={close} aria-label="Close settings">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <div className="set-scroll">
            {tab === "general" && <GeneralTab />}
            {tab === "audio" && <AudioTab />}
            {tab === "meters" && <AnalyzerSection />}
            {tab === "visualizer" && <VisualizerTab />}
            {tab === "library" && <LibraryTab />}
            {tab === "playback" && <PlaybackTab />}
            {tab === "server" && <ServerTab />}
            {tab === "drive" && <DriveTab />}
            {tab === "about" && <AboutTab />}
          </div>
        </div>
      </div>
    </div>
  );
}
