import { invoke } from "@tauri-apps/api/core";
import { usePlayerStore } from "../store/usePlayerStore";
import { player } from "../audio/nativeEngine";

/**
 * With "System Default" chosen, follow the system: when the default output changes (an
 * interface or headphones plugged in, or picked in system settings), move playback there at
 * the same position. Returns the stop function.
 */
export function startFollowingDefaultDevice(): () => void {
  let last: string | null | undefined;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const name = await invoke<string | null>("engine_default_device");
      const s = usePlayerStore.getState();
      if (last !== undefined && name !== last && s.outputDevice == null && s.engineActive)
        await player.restart();
      last = name;
    } catch {
      /* no device right now */
    } finally {
      busy = false;
    }
  };
  void tick();
  const t = setInterval(() => void tick(), 1500);
  return () => clearInterval(t);
}
