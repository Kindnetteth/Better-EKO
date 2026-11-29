import { useEffect, useMemo, useState } from "react";
import { useImport } from "./useImport";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useDrive } from "../gdrive/useDrive";
import { useLocalPlaylists } from "../local/useLocalPlaylists";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";
import {
  driveIdsIn,
  resolvePlaylists,
  type ImportPlaylist,
  type ImportSource,
  type Resolved,
} from "./resolve";

/**
 * Import playlists from another player: pick the player → tick playlists → done.
 * Nothing in the other player is changed; EKO only reads it.
 */

type Step = "pick" | "choose" | "working" | "done";

export function ImportWizard() {
  const open = useImport((s) => s.open);
  const hide = useImport((s) => s.hide);
  const accounts = useDrive((s) => s.accounts);
  const driveReady = useDrive((s) => s.configured);
  const connecting = useDrive((s) => s.connecting);
  const [step, setStep] = useState<Step>("pick");
  const [sources, setSources] = useState<ImportSource[]>([]);
  const [source, setSource] = useState<ImportSource | null>(null);
  const [lists, setLists] = useState<ImportPlaylist[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Resolved[]>([]);
  const [showMissing, setShowMissing] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep("pick");
    setError(null);
    setResults([]);
    void invoke<ImportSource[]>("import_sources")
      .then(setSources)
      .catch(() => setSources([]));
    void useDrive.getState().refresh();
  }, [open]);

  const driveIds = useMemo(
    () => driveIdsIn(lists.filter((_, i) => picked.has(i))),
    [lists, picked],
  );

  if (!open) return null;

  const read = async (src: ImportSource) => {
    setError(null);
    let paths: string[] = [];
    if (src.id === "files") {
      const sel = await openDialog({
        multiple: true,
        directory: false,
        filters: [{ name: "Playlists", extensions: ["m3u", "m3u8", "pls", "xspf"] }],
      });
      if (!sel) return;
      paths = Array.isArray(sel) ? sel : [sel];
    }
    setSource(src);
    setStep("working");
    setNote(`Reading ${src.name}…`);
    try {
      const got = await invoke<ImportPlaylist[]>("import_read", { source: src.id, paths });
      if (!got.length) {
        setError(`No playlists with songs were found in ${src.name}.`);
        setStep("pick");
        return;
      }
      setLists(got);
      setPicked(new Set(got.map((_, i) => i)));
      setStep("choose");
    } catch (e) {
      setError(String(e));
      setStep("pick");
    }
  };

  const run = async () => {
    setStep("working");
    setNote("Matching songs…");
    const chosen = lists.filter((_, i) => picked.has(i));
    const res = await resolvePlaylists(chosen, setNote);
    const lp = useLocalPlaylists.getState();
    for (const r of res) {
      if (!r.tracks.length) continue;
      // Importing the same playlist again updates it instead of making a copy.
      const same = lp.playlists.find((p) => p.name === r.name);
      if (same) lp.setTracks(same.id, r.tracks);
      else lp.create(r.name, r.tracks);
    }
    setResults(res);
    setStep("done");
  };

  const toggle = (i: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  return (
    <div className="set-overlay" onPointerDown={(e) => e.target === e.currentTarget && hide()}>
      <div className="imp-card" role="dialog" aria-modal="true" aria-label="Import playlists">
        <div className="set-head">
          <h2>Import playlists</h2>
          <button className="set-close" onClick={hide} aria-label="Close">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="imp-body">
          {step === "pick" && (
            <>
              <p className="set-note">
                Choose where your playlists are. EKO reads them without changing anything in the
                other player, then finds each song on this computer or in your Google Drive.
              </p>
              <div className="imp-sources">
                {sources.map((s) => (
                  <button
                    key={s.id}
                    className={`imp-source${s.found ? "" : " off"}`}
                    disabled={!s.found}
                    onClick={() => void read(s)}
                  >
                    <b>{s.name}</b>
                    <span>{s.detail}</span>
                  </button>
                ))}
              </div>
              {error && <p className="set-note drive-error">{error}</p>}
            </>
          )}

          {step === "choose" && (
            <>
              <div className="imp-listhead">
                <span>
                  {lists.length} playlist{lists.length === 1 ? "" : "s"} in {source?.name}
                </span>
                <button
                  className="btn ghost"
                  onClick={() =>
                    setPicked(
                      picked.size === lists.length ? new Set() : new Set(lists.map((_, i) => i)),
                    )
                  }
                >
                  {picked.size === lists.length ? "Select none" : "Select all"}
                </button>
              </div>
              <div className="imp-lists">
                {lists.map((p, i) => {
                  const drive = p.items.filter((it) => it.driveId).length;
                  return (
                    <label key={i} className="imp-list">
                      <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} />
                      <span className="imp-list__name">{p.name}</span>
                      <span className="imp-list__count">
                        {p.items.length} song{p.items.length === 1 ? "" : "s"}
                        {drive ? ` · ${drive} on Google Drive` : ""}
                      </span>
                    </label>
                  );
                })}
              </div>
              {driveIds.length > 0 && accounts.length === 0 && (
                <div className="imp-drive">
                  <span>
                    {driveIds.length} of these songs are on Google Drive. Connect it to include
                    them.
                  </span>
                  {driveReady ? (
                    <button
                      className="btn"
                      disabled={connecting}
                      onClick={() => void useDrive.getState().connect()}
                    >
                      {connecting ? "Waiting for Google…" : "Connect Google Drive"}
                    </button>
                  ) : (
                    <button
                      className="btn"
                      onClick={() => {
                        hide();
                        useSettingsStore.getState().openSettings("drive");
                      }}
                    >
                      Set up Google Drive
                    </button>
                  )}
                </div>
              )}
              <div className="set-actions imp-actions">
                <button className="btn ghost" onClick={() => setStep("pick")}>
                  Back
                </button>
                <button className="btn" disabled={picked.size === 0} onClick={() => void run()}>
                  Import {picked.size} playlist{picked.size === 1 ? "" : "s"}
                </button>
              </div>
            </>
          )}

          {step === "working" && <div className="imp-working">{note}</div>}

          {step === "done" && (
            <>
              <p className="set-note">
                {(() => {
                  const made = results.filter((r) => r.tracks.length).length;
                  const skipped = results.length - made;
                  return `${made ? `Imported ${made} playlist${made === 1 ? "" : "s"}` : "Nothing was imported"}${
                    skipped
                      ? `. ${skipped} had no songs EKO could find, so ${skipped === 1 ? "it was" : "they were"} skipped`
                      : ""
                  }. You'll find them under Playlists.`;
                })()}
              </p>
              <div className="imp-lists">
                {results.map((r, i) => (
                  <div key={i} className="imp-result">
                    <div className="imp-list">
                      <span className="imp-list__name">{r.name}</span>
                      <span className="imp-list__count">
                        {r.tracks.length
                          ? `${r.tracks.length} song${r.tracks.length === 1 ? "" : "s"}`
                          : "Not imported"}
                        {r.fromDrive ? ` · ${r.fromDrive} from Google Drive` : ""}
                        {r.waitingForDrive
                          ? ` · ${r.waitingForDrive} play once Google Drive is connected`
                          : ""}
                        {r.missing.length ? (
                          <button
                            className="imp-missing"
                            onClick={() => setShowMissing(showMissing === i ? null : i)}
                          >
                            · {r.missing.length} not found
                          </button>
                        ) : null}
                      </span>
                    </div>
                    {showMissing === i && (
                      <ul className="imp-missing-list">
                        {r.missing.map((m, k) => (
                          <li key={k}>
                            {m.title || m.path || "Unknown song"}
                            {m.artist ? ` — ${m.artist}` : ""}
                            {m.driveId && !accounts.length ? " (Google Drive not connected)" : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
              <div className="set-actions imp-actions">
                <button
                  className="btn"
                  onClick={() => {
                    hide();
                    useUiStore.getState().setSource("local");
                    useUiStore.getState().setPlayerView("library");
                    useUiStore.getState().setLibSection("playlists");
                  }}
                >
                  Show playlists
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
