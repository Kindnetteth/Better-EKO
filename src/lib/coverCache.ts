import { invoke } from "@tauri-apps/api/core";

// Embedded covers, read once per file and cached by path.
export const cache = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

// A long Tracks list would otherwise ask for hundreds of covers at once; read a few at a
// time, newest requests first (they're what the user is looking at).
const MAX_PARALLEL = 4;
let active = 0;
const queue: (() => void)[] = [];
function schedule<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      active++;
      job()
        .then(resolve, reject)
        .finally(() => {
          active--;
          queue.pop()?.();
        });
    };
    if (active < MAX_PARALLEL) run();
    else queue.push(run);
  });
}

export function readCover(path: string): Promise<string | null> {
  if (cache.has(path)) return Promise.resolve(cache.get(path) ?? null);
  let p = pending.get(path);
  if (!p) {
    // A hung read (offline network share, cloud placeholder) counts as "no cover" after
    // a few seconds, so it can't hold up the queue.
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
    p = schedule(() => Promise.race([invoke<string | null>("read_cover", { path }), timeout]))
      .then((d) => d ?? null)
      .catch(() => null)
      .then((d) => {
        cache.set(path, d);
        pending.delete(path);
        return d;
      });
    pending.set(path, p);
  }
  return p;
}

/** Whether a local file has embedded cover art (reads and caches it). */
export async function hasCover(path: string): Promise<boolean> {
  return (await readCover(path)) != null;
}
