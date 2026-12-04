import { useEffect, useMemo, useState } from "react";
import { isFileTrack } from "../types";
import { baseName } from "../lib/platform";
import { useHistoryStore, type HistoryEntry } from "../store/useHistoryStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSubsonic } from "../subsonic/useSubsonic";
import { useUiStore } from "../store/useUiStore";
import { useLocal } from "../local/useLocal";
import { coverAt } from "../subsonic/nativeSubsonic";
import { LocalCover } from "./LocalCover";
import { useContextMenu } from "./ContextMenu";
import { trackLabel } from "../lib/format";

const PAGE = 150;

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: diff < 7 ? "long" : undefined,
    day: "numeric",
    month: "long",
    year: d.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

const timeLabel = (ts: number) =>
  new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/**
 * Listening history — newest first, grouped by day. Clicking an entry plays it again (which
 * records a new event). Local files that were moved or deleted are shown dimmed and are not
 * playable; server tracks are disabled while the server is unreachable or a different server
 * is active.
 */
export function HistoryView() {
  const entries = useHistoryStore((s) => s.entries);
  const missing = useHistoryStore((s) => s.missing);
  const connected = useSubsonic((s) => s.connected);
  const activeServer = useSubsonic((s) => s.serverList.activeId);
  const query = useUiStore((s) => s.query)
    .trim()
    .toLowerCase();
  const localAlbums = useLocal((s) => s.albums);
  const inLibrary = useMemo(
    () => new Set(localAlbums.flatMap((a) => a.tracks.map((t) => t.path))),
    [localAlbums],
  );
  const [limit, setLimit] = useState(PAGE);
  const [confirmClear, setConfirmClear] = useState(false);
  const { open: openMenu, menu } = useContextMenu();

  // Re-check file availability whenever the list is shown or grows.
  useEffect(() => {
    void useHistoryStore.getState().checkAvailability();
  }, [entries.length]);
  useEffect(() => {
    if (!confirmClear) return;
    const t = setTimeout(() => setConfirmClear(false), 3500);
    return () => clearTimeout(t);
  }, [confirmClear]);

  const unavailableReason = (e: HistoryEntry): string | null => {
    const t = e.track;
    if (t.subsonicId) {
      if (!connected) return "Server offline";
      if (t.server && activeServer && t.server !== activeServer) return "Other server";
      return null;
    }
    return missing.has(t.path) ? "File not found" : null;
  };

  const filtered = useMemo(
    () =>
      query
        ? entries.filter((e) =>
            `${trackLabel(e.track)} ${e.track.album ?? ""}`.toLowerCase().includes(query),
          )
        : entries,
    [entries, query],
  );
  const shown = filtered.slice(0, limit);
  const missingCount = entries.filter(
    (e) => isFileTrack(e.track) && missing.has(e.track.path),
  ).length;

  const play = (e: HistoryEntry) => {
    if (unavailableReason(e)) return;
    // A song from History stands alone: the queue becomes just that song (an album,
    // playlist or the Tracks list queue the rest of their list instead).
    usePlayerStore.getState().setQueue([e.track], true);
  };

  if (entries.length === 0)
    return <div className="empty">Nothing here yet — tracks you play will appear in History.</div>;

  return (
    <div className="view">
      <div className="hist-head">
        <h2 className="lib-title">History</h2>
        <span className="lib-count">{entries.reduce((n, e) => n + (e.plays ?? 1), 0)} plays</span>
        <div className="spacer" />
        {missingCount > 0 && (
          <button
            className="btn ghost"
            onClick={() => useHistoryStore.getState().removeMissing()}
            title="Remove entries whose file was moved or deleted (files are not touched)"
          >
            Remove {missingCount} unavailable
          </button>
        )}
        <button
          className={`btn ghost${confirmClear ? " danger" : ""}`}
          onClick={() => {
            if (confirmClear) {
              setConfirmClear(false);
              useHistoryStore.getState().clear();
            } else setConfirmClear(true);
          }}
        >
          {confirmClear ? "Clear all history?" : "Clear History"}
        </button>
      </div>
      {filtered.length === 0 ? (
        <div className="empty">No matches.</div>
      ) : (
        <div className="tracklist">
          {shown.map((e, i) => {
            const t = e.track;
            const day = dayLabel(e.playedAt);
            const header = i === 0 || dayLabel(shown[i - 1].playedAt) !== day ? day : null;
            const reason = unavailableReason(e);
            const cover = coverAt(t.coverUrl, 80);
            return (
              <div key={e.id}>
                {header && <div className="hist-day">{header}</div>}
                <div
                  className={`trow hist${reason ? " unavailable" : ""}`}
                  onClick={() => play(e)}
                  onContextMenu={openMenu([
                    { label: "Play", onSelect: () => play(e), disabled: !!reason },
                    {
                      label: "Play next",
                      disabled: !!reason,
                      onSelect: () => usePlayerStore.getState().playNext([t]),
                    },
                    {
                      label: "Add to queue",
                      disabled: !!reason,
                      onSelect: () => usePlayerStore.getState().addToQueue([t]),
                    },
                    ...(!isFileTrack(t)
                      ? []
                      : [
                          { separator: true as const },
                          inLibrary.has(t.path)
                            ? { label: "In Library", disabled: true, onSelect: () => {} }
                            : {
                                label: "Add to Library",
                                disabled: !!reason,
                                onSelect: () => void useLocal.getState().addFiles([t.path]),
                              },
                        ]),
                    { separator: true },
                    {
                      label: "Remove from History",
                      danger: true,
                      onSelect: () => useHistoryStore.getState().remove(e.id),
                    },
                  ])}
                  title={reason ?? undefined}
                  role="button"
                  tabIndex={reason ? -1 : 0}
                  aria-disabled={!!reason}
                  onKeyDown={(k) => (k.key === "Enter" ? play(e) : undefined)}
                >
                  <div className="hist-art" aria-hidden="true">
                    {cover ? (
                      <img src={cover} alt="" />
                    ) : isFileTrack(t) && !reason ? (
                      <LocalCover path={t.path} />
                    ) : null}
                  </div>
                  <div className="hist-meta">
                    <span className="tt">{t.title ?? baseName(t.path)}</span>
                    <span className="ar">
                      {[t.artist, t.album].filter(Boolean).join(" — ") || "Unknown artist"}
                    </span>
                  </div>
                  {(e.plays ?? 1) > 1 && (
                    <span className="tag" title={`Played ${e.plays} times in a row`}>
                      ×{e.plays}
                    </span>
                  )}
                  {reason && <span className="tag">{reason}</span>}
                  <span className="du">{timeLabel(e.playedAt)}</span>
                </div>
              </div>
            );
          })}
          {filtered.length > limit && (
            <div className="es-actions">
              <button className="btn ghost" onClick={() => setLimit(limit + PAGE)}>
                Show more
              </button>
            </div>
          )}
          {menu}
        </div>
      )}
    </div>
  );
}
