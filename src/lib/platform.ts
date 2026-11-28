/** Platform facts the UI needs (wording, shortcuts, window behaviour). */
export const isMac =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** "Finder" on macOS, "File Explorer" on Windows. */
export const fileManager = isMac ? "Finder" : "File Explorer";

/** Shortcut label, e.g. `shortcut(",")` → "⌘," on macOS, "Ctrl+," elsewhere. */
export const shortcut = (key: string) => (isMac ? `⌘${key}` : `Ctrl+${key}`);

/** Last path component for both `/` and `\` separated paths. */
export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** Parent directory for both separators ("" if none). */
export const dirName = (p: string) => {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(0, i) : "";
};
