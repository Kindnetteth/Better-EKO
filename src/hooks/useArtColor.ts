import { useEffect, useState } from "react";
import { readCover } from "../lib/coverCache";

const memo = new Map<string, string | null>();

/** The artwork's main colour as "r, g, b": the average of its vivid pixels, kept in a
 * range that reads as a tint on a dark background. Null without art (or unreadable art). */
function sample(src: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 24;
        const x = c.getContext("2d", { willReadFrequently: true })!;
        x.drawImage(img, 0, 0, 24, 24);
        const d = x.getImageData(0, 0, 24, 24).data;
        let r = 0,
          g = 0,
          b = 0,
          w = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const mn = Math.min(d[i], d[i + 1], d[i + 2]);
          // Weight by saturation and brightness: the colour you notice, not grey or black.
          const k = ((mx - mn) / 255 + 0.08) * (mx / 255);
          r += d[i] * k;
          g += d[i + 1] * k;
          b += d[i + 2] * k;
          w += k;
        }
        if (w <= 0) return resolve(null);
        let rgb = [r / w, g / w, b / w];
        // Lift dark colours so the tint shows; tame very bright ones.
        const peak = Math.max(...rgb, 1);
        const target = Math.min(220, Math.max(150, peak));
        rgb = rgb.map((v) => Math.round((v / peak) * target));
        resolve(rgb.join(", "));
      } catch {
        resolve(null); // a cross-origin cover without CORS
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function useArtColor(url: string | null | undefined, path?: string | null) {
  const key = url || (path ? `path:${path}` : "");
  const [color, setColor] = useState<string | null>(() => memo.get(key) ?? null);
  useEffect(() => {
    if (!key) return setColor(null);
    if (memo.has(key)) return setColor(memo.get(key) ?? null);
    let live = true;
    void (async () => {
      const src = url || (path ? await readCover(path) : null);
      const c = src ? await sample(src) : null;
      memo.set(key, c);
      if (live) setColor(c);
    })();
    return () => {
      live = false;
    };
  }, [key, url, path]);
  return color;
}
