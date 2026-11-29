/** Keep `el` fully on-screen: flip / clamp it against the window edges. */
export function clampToWindow(el: HTMLElement, x: number, y: number) {
  const { width, height } = el.getBoundingClientRect();
  const pad = 8;
  if (x + width + pad > window.innerWidth) x = window.innerWidth - width - pad;
  if (y + height + pad > window.innerHeight) y = window.innerHeight - height - pad;
  el.style.left = `${Math.max(pad, x)}px`;
  el.style.top = `${Math.max(pad, y)}px`;
}
