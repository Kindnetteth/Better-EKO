import { useLayoutEffect, useRef, useState } from "react";
import type { MenuItem } from "./ContextMenu";
import { clampToWindow } from "../lib/clampToWindow";

export function MenuList({
  items,
  close,
  className,
  style,
  listRef,
}: {
  items: MenuItem[];
  close: () => void;
  className: string;
  style?: React.CSSProperties;
  listRef?: React.Ref<HTMLDivElement>;
}) {
  const [sub, setSub] = useState<number | null>(null);
  // Where the open submenu goes: beside this menu (`right`), or flipped to its left side
  // (`left`) when there's no room on the right.
  const [subPos, setSubPos] = useState<{ right: number; left: number; y: number } | null>(null);
  const subRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (sub == null || !subPos || !subRef.current) return;
    const el = subRef.current;
    const w = el.getBoundingClientRect().width;
    const x = subPos.right + w + 8 > window.innerWidth ? subPos.left - w + 2 : subPos.right - 2;
    clampToWindow(el, x, subPos.y);
  }, [sub, subPos]);

  const openSub = (i: number, btn: HTMLElement) => {
    const r = btn.getBoundingClientRect();
    const menu = btn.closest(".ctxmenu")?.getBoundingClientRect() ?? r;
    setSub(i);
    setSubPos({ right: menu.right, left: menu.left, y: r.top - 6 });
  };

  return (
    <div
      ref={listRef}
      className={className}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) =>
        "separator" in item ? (
          <div key={i} className="ctx-sep" />
        ) : "submenu" in item ? (
          <button
            key={i}
            className={`ctx-item ctx-item--sub${sub === i ? " open" : ""}`}
            disabled={item.disabled || item.submenu.length === 0}
            onPointerEnter={(e) => openSub(i, e.currentTarget)}
            onClick={(e) => openSub(i, e.currentTarget)}
          >
            <span>{item.label}</span>
            <span className="ctx-caret" aria-hidden="true">
              ›
            </span>
          </button>
        ) : (
          <button
            key={i}
            className={`ctx-item${item.danger ? " danger" : ""}`}
            disabled={item.disabled}
            onPointerEnter={() => setSub(null)}
            onClick={() => {
              close();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ),
      )}
      {sub != null && subPos && "submenu" in items[sub] && (
        <MenuList
          listRef={subRef}
          items={(items[sub] as { submenu: MenuItem[] }).submenu}
          close={close}
          className="ctxmenu ctxmenu--sub"
          style={{ left: subPos.right, top: subPos.y }}
        />
      )}
    </div>
  );
}
