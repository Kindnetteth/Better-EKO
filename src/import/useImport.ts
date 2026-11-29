import { create } from "zustand";

/** Whether the Import playlists window is open. */
export const useImport = create<{ open: boolean; show: () => void; hide: () => void }>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));
