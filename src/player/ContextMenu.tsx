import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MenuList } from "./MenuList";
import { clampToWindow } from "../lib/clampToWindow";

/**
 * One entry in a context menu: a divider, an action, or a submenu (opens to the side on
 * hover or click — used for "Add to Playlist").
 */
export type MenuItem =
  | { separator: true }
  | { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean }
  | { label: string; submenu: MenuItem[]; disabled?: boolean };

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

/**
 * Right-click context menu, shared across the library and queue. Returns `open` — a
 * factory that builds an `onContextMenu` handler for a given item list — `openAt` for
 * buttons ("⋯"), and `menu`, the floating element to drop once into the rendering view.
 * The menu closes on outside click, Escape, scroll, blur, or resize, and stays on-screen.
 */
export function useContextMenu() {
  const [state, setState] = useState<MenuState | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const open = (items: MenuItem[]) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setState({ x: e.clientX, y: e.clientY, items });
  };
  /** Open at a point (for menus built asynchronously). */
  const openXY = (items: MenuItem[], x: number, y: number) => setState({ x, y, items });
  /** Open below an element (a "⋯" button). */
  const openAt = (items: MenuItem[]) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setState({ x: r.left, y: r.bottom + 6, items });
  };

  useEffect(() => {
    if (!state) return;
    const close = () => setState(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [state]);

  useLayoutEffect(() => {
    if (!state || !ref.current) return;
    clampToWindow(ref.current, state.x, state.y);
  }, [state]);

  const menu = state ? (
    <MenuList
      listRef={ref}
      items={state.items}
      close={() => setState(null)}
      className="ctxmenu"
      style={{ left: state.x, top: state.y }}
    />
  ) : null;

  return { open, openAt, openXY, menu };
}
