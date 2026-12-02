import { useEffect, useRef, useState } from "react";
import { cache, readCover, hasCover } from "../lib/coverCache";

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

/**
 * The cover of the first of `paths` that has embedded (or folder) art — an album or artist
 * cover that doesn't depend on its first song happening to have artwork.
 */
export function FirstCover({ paths, className }: { paths: string[]; className?: string }) {
  const key = paths.join("|");
  const [pick, setPick] = useState<{ key: string; path: string | null } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (visible || !ref.current) return;
    const el = ref.current;
    const io = new IntersectionObserver(
      (e) => {
        if (e.some((x) => x.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, pick]);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void (async () => {
      for (const p of paths) {
        if (await hasCover(p)) {
          if (alive) setPick({ key, path: p });
          return;
        }
      }
      if (alive) setPick({ key, path: null });
    })();
    return () => {
      alive = false;
    };
    // `key` captures `paths`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visible]);
  const path = pick?.key === key ? pick.path : null;
  if (path) return <LocalCover path={path} className={className} />;
  return <span ref={ref} className="lc-ph" aria-hidden="true" />;
}
