import { useSubsonic } from "./useSubsonic";
import { getServerList } from "./serverList";
import { useSettingsStore } from "../store/useSettingsStore";

/**
 * Automatic reconnection to the saved server.
 *
 * When the active server can't be reached (offline, server asleep, VPN down) the store ends
 * in `status: "error"`. Instead of nagging with a popup, this retries quietly with backoff,
 * and immediately when the network comes back or the window regains focus. It never retries
 * errors a retry can't fix (no stored password, server removed) and stops as soon as the user
 * disables "Reconnect automatically" in Settings ▸ Server.
 */
const BACKOFF_SEC = [5, 15, 30, 60, 120, 300];
const PERMANENT = ["No password stored", "Server not found"];

export function startAutoReconnect(): () => void {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const canRetry = () => {
    const s = useSubsonic.getState();
    if (!useSettingsStore.getState().autoReconnect) return false;
    if (s.connected || s.status === "connecting") return false;
    if (!getServerList().activeId) return false;
    if (s.error && PERMANENT.some((p) => s.error!.startsWith(p))) return false;
    return s.status === "error";
  };

  const tryNow = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!canRetry()) return;
    const id = getServerList().activeId;
    if (id) void useSubsonic.getState().connectById(id);
  };

  const schedule = () => {
    if (timer || !canRetry()) return;
    const delay = BACKOFF_SEC[Math.min(attempt, BACKOFF_SEC.length - 1)] * 1000;
    attempt++;
    timer = setTimeout(() => {
      timer = null;
      tryNow();
    }, delay);
  };

  const unsub = useSubsonic.subscribe((s, prev) => {
    if (s.connected && !prev.connected) {
      attempt = 0;
      if (timer) clearTimeout(timer);
      timer = null;
    } else if (s.status === "error" && prev.status !== "error") {
      schedule();
    }
  });

  const onOnline = () => {
    attempt = 0;
    tryNow();
  };
  const onFocus = () => {
    // Focus is frequent; only short-circuit the wait once the first backoff step passed.
    if (attempt > 1) tryNow();
  };
  window.addEventListener("online", onOnline);
  window.addEventListener("focus", onFocus);

  // The initial autoConnect may already have failed before this subscribed.
  schedule();

  return () => {
    unsub();
    if (timer) clearTimeout(timer);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("focus", onFocus);
  };
}
