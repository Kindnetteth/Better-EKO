import { useEffect } from "react";
import { isMac } from "./lib/platform";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { PlayerApp } from "./player/PlayerApp";
import { useSubsonic } from "./subsonic/useSubsonic";
import { useLocal } from "./local/useLocal";
import { useUiStore } from "./store/useUiStore";
import { usePlayerStore, pauseMainPoll, resumeMainPoll } from "./store/usePlayerStore";
import { useLicenseStore, useOfflineStore, LicenseModal } from "@pro";
import { useUpdaterStore } from "./store/useUpdaterStore";
import { restoreState, saveState, startAutosave } from "./store/persist";
import { AUDIO_EXTENSIONS, pickAudioFiles } from "./audio/loader";
import { useSettingsStore } from "./store/useSettingsStore";
import { startAutoReconnect } from "./subsonic/reconnect";
import { useVisualizerStore } from "./player/visualizer/useVisualizerStore";
import { startNormalization } from "./audio/normalize";
import { useImport } from "./import/useImport";
import { startSound, useSound } from "./fx/useSound";
import { startExportEvents } from "./fx/useExport";
import { startFollowingDefaultDevice } from "./lib/followDefaultDevice";

const isAudioPath = (p: string) =>
  AUDIO_EXTENSIONS.includes(p.split(".").pop()?.toLowerCase() ?? "");

/** Files from Finder / the Open dialog / a drop: play now or queue, per Settings. */
/** Explorer's "Play next in EKO": queue right after the current track, don't change view. */
function playNextFiles(paths: string[]) {
  const audio = paths.filter(isAudioPath);
  if (audio.length) void usePlayerStore.getState().openFiles(audio, "next");
}

function openFiles(paths: string[]) {
  const audio = paths.filter(isAudioPath);
  if (audio.length === 0) return;
  const mode = useSettingsStore.getState().openBehavior;
  // Starting playback → show what's playing. Queueing behind something leaves the view alone.
  const willPlay = mode === "play" || usePlayerStore.getState().tracks.length === 0;
  if (willPlay) {
    useSettingsStore.getState().closeSettings();
    useUiStore.getState().setPlayerView("deck");
  }
  void usePlayerStore.getState().openFiles(audio, mode);
}
import "./App.css";

function App() {
  const compact = useUiStore((s) => s.compact);

  useEffect(() => {
    usePlayerStore.getState().init();
    let stopAutosave = () => {};
    let stopSound = () => {};
    const stopExport = startExportEvents();
    const stopFollow = startFollowingDefaultDevice();
    let unlistenOpen: (() => void) | null = null;
    let unlistenNext: (() => void) | null = null;
    let disposed = false;
    restoreState().finally(() => {
      usePlayerStore.getState().resyncEngine();
      stopAutosave = startAutosave();
      stopSound = startSound();
      // Only now take files opened from Finder: the restored session must not overwrite
      // them. Cold-launch opens are parked in Rust until this call; later ones arrive live.
      void listen<string[]>("open-files", (e) => openFiles(e.payload)).then((un) => {
        if (disposed) un();
        else unlistenOpen = un;
      });
      void listen<string[]>("play-next-files", (e) => playNextFiles(e.payload)).then((un) => {
        if (disposed) un();
        else unlistenNext = un;
      });
      void invoke<{ open: string[]; next: string[] }>("take_open_files")
        .then((b) => {
          openFiles(b.open);
          playNextFiles(b.next);
        })
        .catch(() => {});
    });

    // Load license status on boot (Pro if a valid key is present, else Free).
    void useLicenseStore.getState().loadStatus();

    // Silent background update check — fails gracefully if offline or no latest.json yet —
    // repeated every 6 hours for long-running sessions.
    void useUpdaterStore.getState().checkSilent();
    const updTimer = setInterval(
      () => void useUpdaterStore.getState().checkSilent(),
      6 * 60 * 60 * 1000,
    );
    // Also re-check when the window comes back to the front, at most every 30 minutes.
    let lastUpdCheck = Date.now();
    const onFocusCheck = () => {
      if (Date.now() - lastUpdCheck < 30 * 60 * 1000) return;
      lastUpdCheck = Date.now();
      void useUpdaterStore.getState().checkSilent();
    };
    window.addEventListener("focus", onFocusCheck);
    const onFocusLibrary = () => useLocal.getState().refreshIfStale();
    window.addEventListener("focus", onFocusLibrary);

    // Offline cache: load the entry list and subscribe to download-progress events.
    void useOfflineStore.getState().load();
    void useOfflineStore.getState().listenForProgress();

    void useSubsonic.getState().autoConnect();
    void useLocal.getState().autoRestore();
    const stopReconnect = startAutoReconnect();
    const stopNormalize = startNormalization();
    // Soft clipper preference → engine (and whenever it changes).
    usePlayerStore.getState().setSoftClip(useSettingsStore.getState().softClip);
    const unSoftClip = useSettingsStore.subscribe((s, p) => {
      if (s.softClip !== p.softClip) usePlayerStore.getState().setSoftClip(s.softClip);
    });

    const win = getCurrentWindow();
    const unlistenP = win.onDragDropEvent((event) => {
      if (event.payload.type === "drop") openFiles(event.payload.paths);
    });

    // Flush state synchronously right before the window actually closes. The autosave in
    // startAutosave() is debounced (2500ms) and its timer keeps getting reset by playback
    // ticking currentTime ~8x/sec, so it may never fire while a track is playing — quitting
    // mid-playback silently dropped whatever changed that session (e.g. volume). This
    // guarantees the final state is always saved, regardless of the pending debounce.
    // NOTE: registering this listener makes Tauri PREVENT the native close (see
    // tauri's manager/window.rs), so the window now only closes via the destroy() that
    // onCloseRequested issues after this handler resolves. Two consequences, both load-bearing:
    // the capability must permit `core:window:allow-destroy`, and this handler must never
    // throw — a rejection skips destroy and the red traffic light does nothing at all.
    //
    // Closing the main window HIDES it (macOS music-player behaviour): playback carries on,
    // and the Dock icon / Window ▸ EKO bring it straight back (RunEvent::Reopen in lib.rs).
    // Destroying it — the old behaviour — left a playing app with no window to reopen.
    // ⌘Q still quits.
    const unlistenClose = win.onCloseRequested((event) => {
      try {
        // macOS: hide, keep playing, the Dock brings it back. Windows/Linux have no Dock, so
        // closing quits (Rust exits when the main window is destroyed).
        if (isMac) {
          event.preventDefault();
          saveState();
          void win.hide();
        } else {
          saveState();
        }
      } catch {
        /* never block the close on a failed save */
      }
    });

    return () => {
      clearInterval(updTimer);
      window.removeEventListener("focus", onFocusCheck);
      window.removeEventListener("focus", onFocusLibrary);
      disposed = true;
      unlistenOpen?.();
      unlistenNext?.();
      stopReconnect();
      stopNormalize();
      stopSound();
      stopExport();
      stopFollow();
      unSoftClip();
      stopAutosave();
      void unlistenP.then((f) => f());
      void unlistenClose.then((f) => f());
    };
  }, []);

  // Keyboard shortcuts (main window). Ignored while typing in the search box.
  // A player, not a form: Space always plays/pauses (it must never "press" whichever
  // button was clicked last), Tab doesn't walk an orange highlight around the controls, and
  // clicking a button doesn't leave it focused. Text fields keep their normal behaviour.
  useEffect(() => {
    const typing = (el: Element | null) =>
      !!el &&
      (el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT" ||
        (el as HTMLElement).isContentEditable ||
        (el.tagName === "INPUT" &&
          !["button", "checkbox", "radio", "range", "submit"].includes(
            (el as HTMLInputElement).type,
          )));
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing(document.activeElement)) return;
      if (e.key === "Tab") {
        e.preventDefault();
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void usePlayerStore.getState().togglePlay();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || typing(t) || t.closest("[draggable='true']")) return;
      if (t.closest("button, [role='button'], [role='tab'], [role='switch'], a[href]"))
        e.preventDefault(); // click still fires; focus just doesn't stick
    };
    window.addEventListener("keydown", onKeyCapture, true);
    window.addEventListener("mousedown", onMouseDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyCapture, true);
      window.removeEventListener("mousedown", onMouseDown, true);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘, also works when the native menu is unavailable (e.g. focus in the mini window).
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (mod && e.key === ",") {
        e.preventDefault();
        useSettingsStore.getState().openSettings();
        return;
      }
      // Windows/Linux have no app menu: File ▸ Open / Add Folder are keyboard shortcuts.
      if (!isMac && mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (e.shiftKey) void useLocal.getState().pickFolder();
        else void pickAudioFiles().then(openFiles);
        return;
      }
      // Transport shortcuts are suspended while the Settings sheet is open.
      if (useSettingsStore.getState().open) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable))
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const p = usePlayerStore.getState();
      switch (e.key) {
        case "k":
        case "K":
          e.preventDefault();
          void p.togglePlay();
          break;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) void p.next();
          else p.seek(Math.min(p.duration, p.currentTime + 5));
          break;
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) void p.prev();
          else p.seek(Math.max(0, p.currentTime - 5));
          break;
        case "l":
        case "L":
          e.preventDefault();
          p.seek(Math.min(p.duration, p.currentTime + 10));
          break;
        case "j":
        case "J":
          e.preventDefault();
          p.seek(Math.max(0, p.currentTime - 10));
          break;
        case "ArrowUp":
          e.preventDefault();
          if (p.muted) p.setMuted(false);
          p.setVolume(Math.min(1, p.volume + 0.05));
          break;
        case "ArrowDown":
          e.preventDefault();
          if (p.muted) p.setMuted(false);
          p.setVolume(Math.max(0, p.volume - 0.05));
          break;
        case "n":
        case "N":
          e.preventDefault();
          void p.next();
          break;
        case "b":
        case "B":
          e.preventDefault();
          void p.prev();
          break;
        case "e":
        case "E":
          // Next sound profile (Shift+E: previous).
          e.preventDefault();
          useSound.getState().cycle(e.shiftKey ? -1 : 1);
          break;
        case "v":
        case "V":
          e.preventDefault();
          useVisualizerStore.getState().toggleAny();
          break;
        case "m":
        case "M":
          e.preventDefault();
          p.toggleMute();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // App-menu actions: Settings (⌘,), File ▸ Open (⌘O), File ▸ Add Folder (⇧⌘O).
  useEffect(() => {
    const un = listen<string>("menu-action", (e) => {
      const id = e.payload;
      if (useUiStore.getState().compact && (id.startsWith("settings:") || id.startsWith("file:")))
        useUiStore.getState().toggleCompact();
      if (id === "settings:open") useSettingsStore.getState().openSettings();
      else if (id === "settings:about") useSettingsStore.getState().openSettings("about");
      else if (id === "window:mini") useUiStore.getState().toggleCompact();
      else if (id === "file:import") useImport.getState().show();
      else if (id === "file:open") void pickAudioFiles().then(openFiles);
      else if (id === "file:add-folder")
        void useLocal
          .getState()
          .pickFolder()
          .then(() => {
            if (useLocal.getState().roots.length) useUiStore.getState().setSource("local");
          });
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // The mini player reads playback state straight from the Rust engine; the main window
  // only needs to handle the actions that require the playlist (next/prev/expand).
  useEffect(() => {
    const unCmd = listen<{ action: string; value?: number }>("eko:cmd", (e) => {
      const { action, value } = e.payload;
      const p = usePlayerStore.getState();
      if (action === "toggle") void p.togglePlay();
      // OS remote commands (media keys / Control Center) send explicit play & pause.
      else if (action === "play") {
        if (!p.isPlaying) void p.togglePlay();
      } else if (action === "pause") {
        if (p.isPlaying) void p.togglePlay();
      } else if (action === "stop") p.stop();
      else if (action === "prev") void p.prev();
      else if (action === "next") void p.next();
      else if (action === "seek" && typeof value === "number") p.seek(value);
      else if (action === "expand") useUiStore.getState().toggleCompact();
    });
    return () => {
      void unCmd.then((f) => f());
    };
  }, []);

  // Show the mini window / hide the main one (and back) when compact toggles.
  // Pause the main poll while in compact mode (the mini window reads engine state
  // directly from Rust); restart it when returning while a track is active.
  useEffect(() => {
    if (compact) {
      pauseMainPoll();
    } else {
      // The engine may have started, moved on or stopped while the mini player was up.
      resumeMainPoll();
    }
    void (async () => {
      try {
        const mini = await WebviewWindow.getByLabel("mini");
        const main = getCurrentWindow();
        if (compact) {
          await mini?.show();
          await mini?.setFocus();
          await main.hide();
        } else {
          await mini?.hide();
          await main.show();
        }
      } catch {
        /* ignore */
      }
    })();
  }, [compact]);

  return (
    <>
      <PlayerApp />
      <LicenseModal />
    </>
  );
}

export default App;
