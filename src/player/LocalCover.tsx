import { useEffect, useRef, useState } from "react";
import { cache, readCover } from "../lib/coverCache";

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
