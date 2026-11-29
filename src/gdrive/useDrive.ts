import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Track } from "../types";

/**
 * Google Drive: connected accounts, folder listings, and offline downloads.
 *
 * Everything that touches Google lives in Rust (`src-tauri/crates/eko-tauri/src/gdrive.rs`):
 * sign-in, tokens, listing, streaming and downloads. This store only mirrors what the UI
 * needs and turns Drive files into `Track`s the player understands.
 */

export interface DriveAccount {
  email: string;
  name: string;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  isFolder: boolean;
  modified: string | null;
}

interface DriveStatus {
  configured: boolean;
  custom: boolean;
  customId: string;
  accounts: DriveAccount[];
}

interface DownloadEvent {
  id: string;
  state: "progress" | "done" | "error";
  received: number;
  total: number | null;
  error: string | null;
}

/** A Drive file as a playable track. */
export function driveTrack(f: DriveFile, account: string): Track {
  const dot = f.name.lastIndexOf(".");
  return {
    id: `gd:${f.id}`,
    path: `gdrive://${f.id}/${f.name}`,
    title: dot > 0 ? f.name.slice(0, dot) : f.name,
    artist: null,
    album: null,
    duration: 0,
    bitrate: null,
    sampleRate: null,
    channels: null,
    drive: { id: f.id, account },
  };
}

interface DriveState {
  loaded: boolean;
  configured: boolean;
  custom: boolean;
  customId: string;
  accounts: DriveAccount[];
  /** The account being browsed. */
  account: string | null;
  connecting: boolean;
  error: string | null;
  /** File ids with a complete downloaded copy. */
  downloaded: Set<string>;
  /** Download progress (0..1) for files downloading now. */
  progress: Record<string, number>;
  cacheBytes: number;

  refresh: () => Promise<void>;
  setAccount: (email: string) => void;
  connect: () => Promise<void>;
  disconnect: (email: string) => Promise<void>;
  setClient: (id: string, secret: string) => Promise<void>;
  list: (folder: string) => Promise<DriveFile[]>;
  walk: (folder: string) => Promise<DriveFile[]>;
  download: (items: { id: string; name: string; account: string }[]) => void;
  removeDownloads: (ids: string[]) => void;
  checkDownloaded: (ids: string[]) => Promise<void>;
  refreshCache: () => Promise<void>;
  clearCache: () => Promise<void>;
}

const msg = (e: unknown) =>
  typeof e === "string" ? e : e instanceof Error ? e.message : String(e);

export const useDrive = create<DriveState>((set, get) => ({
  loaded: false,
  configured: false,
  custom: false,
  customId: "",
  accounts: [],
  account: null,
  connecting: false,
  error: null,
  downloaded: new Set(),
  progress: {},
  cacheBytes: 0,

  refresh: async () => {
    try {
      const st = await invoke<DriveStatus>("gdrive_status");
      const cur = get().account;
      set({
        loaded: true,
        configured: st.configured,
        custom: st.custom,
        customId: st.customId,
        accounts: st.accounts,
        account:
          cur && st.accounts.some((a) => a.email === cur) ? cur : (st.accounts[0]?.email ?? null),
      });
    } catch {
      set({ loaded: true });
    }
  },

  setAccount: (email) => set({ account: email }),

  connect: async () => {
    set({ connecting: true, error: null });
    try {
      const a = await invoke<DriveAccount>("gdrive_add_account");
      await get().refresh();
      set({ account: a.email });
    } catch (e) {
      set({ error: msg(e) });
    } finally {
      set({ connecting: false });
    }
  },

  disconnect: async (email) => {
    await invoke("gdrive_remove_account", { email }).catch(() => {});
    await get().refresh();
  },

  setClient: async (id, secret) => {
    await invoke("gdrive_set_client", { id, secret });
    await get().refresh();
  },

  list: async (folder) => {
    const account = get().account;
    if (!account) return [];
    return invoke<DriveFile[]>("gdrive_list", { account, folder });
  },

  walk: async (folder) => {
    const account = get().account;
    if (!account) return [];
    return invoke<DriveFile[]>("gdrive_walk", { account, folder });
  },

  download: (items) => {
    const fresh = items.filter((i) => !get().downloaded.has(i.id) && !(i.id in get().progress));
    if (!fresh.length) return;
    set((s) => ({
      progress: { ...s.progress, ...Object.fromEntries(fresh.map((i) => [i.id, 0])) },
    }));
    void invoke("gdrive_download", { items: fresh });
  },

  removeDownloads: (ids) => {
    void invoke("gdrive_remove_downloads", { ids }).then(() => {
      set((s) => {
        const downloaded = new Set(s.downloaded);
        ids.forEach((id) => downloaded.delete(id));
        return { downloaded };
      });
      void get().refreshCache();
    });
  },

  checkDownloaded: async (ids) => {
    if (!ids.length) return;
    const have = await invoke<boolean[]>("gdrive_downloaded", { ids }).catch(() => []);
    set((s) => {
      const downloaded = new Set(s.downloaded);
      ids.forEach((id, i) => (have[i] ? downloaded.add(id) : downloaded.delete(id)));
      return { downloaded };
    });
  },

  refreshCache: async () => {
    const bytes = await invoke<number>("gdrive_cache_size").catch(() => 0);
    set({ cacheBytes: bytes });
  },

  clearCache: async () => {
    await invoke("gdrive_clear_cache").catch(() => {});
    set({ downloaded: new Set(), cacheBytes: 0 });
  },
}));

/** Follow download progress from Rust. Call once at startup; returns an unsubscribe. */
export function startDriveEvents(): () => void {
  void useDrive.getState().refresh();
  const un = listen<DownloadEvent>("gdrive-download", (e) => {
    const ev = e.payload;
    useDrive.setState((s) => {
      const progress = { ...s.progress };
      const downloaded = new Set(s.downloaded);
      if (ev.state === "progress") {
        progress[ev.id] = ev.total ? ev.received / ev.total : 0;
      } else {
        delete progress[ev.id];
        if (ev.state === "done") downloaded.add(ev.id);
      }
      return {
        progress,
        downloaded,
        error: ev.state === "error" && ev.error ? ev.error : s.error,
      };
    });
    if (ev.state === "done") void useDrive.getState().refreshCache();
  });
  return () => {
    void un.then((f) => f());
  };
}
