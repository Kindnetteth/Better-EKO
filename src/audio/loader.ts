import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import type { Track, TrackMetadata } from "../types";

/** Formats the native engine can decode. Keep in sync with `eko_core::metadata::AUDIO_EXTS`
 *  and the `fileAssociations` in tauri.conf.json. */
export const AUDIO_EXTENSIONS = [
  "flac",
  "mp3",
  "m4a",
  "m4b",
  "aac",
  "wav",
  "wave",
  "aiff",
  "aif",
  "aifc",
  "ogg",
  "oga",
  "caf",
];

const MIME_BY_EXT: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  wave: "audio/wav",
  aifc: "audio/aiff",
  oga: "audio/ogg",
  caf: "audio/x-caf",
  aac: "audio/aac",
  wav: "audio/wav",
  aiff: "audio/aiff",
  aif: "audio/aiff",
  flac: "audio/flac",
  ogg: "audio/ogg",
};

export function mimeForPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "audio/mpeg";
}

/** Show the native open dialog; returns selected absolute paths (possibly empty). */
export async function pickAudioFiles(): Promise<string[]> {
  const selection = await open({
    multiple: true,
    directory: false,
    filters: [{ name: "Audio", extensions: AUDIO_EXTENSIONS }],
  });
  if (!selection) return [];
  return Array.isArray(selection) ? selection : [selection];
}

/** Read tags/stream info from Rust and wrap into a playlist Track with a stable id. */
export async function toTrack(path: string): Promise<Track> {
  const meta = await invoke<TrackMetadata>("read_metadata", { path });
  return {
    ...meta,
    // The path, like the local library's ids: the same file is the same track everywhere
    // (library highlight, history). Queue slots are told apart by `qid`, not `id`.
    id: path,
    mime: mimeForPath(path),
    channels: meta.channels ?? 2,
  };
}
