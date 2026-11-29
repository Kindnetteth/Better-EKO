import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// Embedded covers, read once per file and cached by path.
const cache = new Map<string, string | null>();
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

function readCover(path: string): Promise<string | null> {
  if (cache.has(path)) return Promise.resolve(cache.get(path) ?? null);
  let p = pending.get(path);
  if (!p) {
    p = schedule(() => invoke<string | null>("read_cover", { path }))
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

/**
 * The embedded cover art of a local file (or nothing if it has none). Loads only once it
 * scrolls near the viewport, so long lists stay fast.
 */
export function LocalCover({ path, className }: { path?: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(() =>
    path && cache.has(path) ? (cache.get(path) ?? null) : null,
  );
  const [visible, setVisible] = useState(() => !!path && cache.has(path));
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (visible || !ref.current) return;
    const el = ref.current;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!path) {
      setSrc(null);
      return;
    }
    if (cache.has(path)) {
      setSrc(cache.get(path) ?? null);
      return;
    }
    if (!visible) return;
    let alive = true;
    void readCover(path).then((d) => alive && setSrc(d));
    return () => {
      alive = false;
    };
  }, [path, visible]);

  if (src) return <img src={src} className={className} alt="" />;
  return <span ref={ref} className="lc-ph" aria-hidden="true" />;
}
