import { useRef, useState } from "react";

/**
 * Drag-to-reorder for a vertical list with the pointer (not HTML5 drag and drop, which the
 * app's webview intercepts for file drops). Press a row and move ~5 px to start; the drop
 * line follows the pointer; release to move. A drag never also counts as a click.
 *
 * Rows need `data-reorder-index={i}`; spread `rowProps(i)` on each and call
 * `consumeClick()` at the start of their onClick.
 */
export function usePointerReorder(onMove: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const start = useRef<{ i: number; y: number; id: number } | null>(null);
  const dragged = useRef(false);

  const indexAt = (x: number, y: number): number | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-reorder-index]");
    return el ? Number(el.dataset.reorderIndex) : null;
  };

  const rowProps = (i: number) => ({
    "data-reorder-index": i,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("[data-no-drag]")) return;
      start.current = { i, y: e.clientY, id: e.pointerId };
      dragged.current = false;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = start.current;
      if (!s) return;
      if (!dragged.current) {
        if (Math.abs(e.clientY - s.y) < 5) return;
        dragged.current = true;
        setDrag(s.i);
        (e.currentTarget as HTMLElement).setPointerCapture(s.id);
      }
      const at = indexAt(e.clientX, e.clientY);
      if (at != null) setOver(at);
    },
    onPointerUp: () => {
      const s = start.current;
      start.current = null;
      if (s && dragged.current && over != null && over !== s.i) onMove(s.i, over);
      setDrag(null);
      setOver(null);
    },
    onPointerCancel: () => {
      start.current = null;
      dragged.current = false;
      setDrag(null);
      setOver(null);
    },
  });

  /** True (and resets) when the click that just fired ended a drag. */
  const consumeClick = () => {
    const d = dragged.current;
    dragged.current = false;
    return d;
  };

  return { drag, over, rowProps, consumeClick };
}
