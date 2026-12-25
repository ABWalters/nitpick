// What the scrolling and clipping areas around an element let show. Boxes are in viewport (client)
// pixels. An area cuts an element only when the element is inside it: an absolutely positioned or
// fixed element escapes the overflow of the ancestors that are not its containing blocks. Each axis
// is cut on its own, so `overflow-x: clip` leaves the height alone.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function boxOf(element: Element): Box {
  const r = element.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

// Whether an element's style makes it the containing block of fixed descendants.
function holdsFixed(style: CSSStyleDeclaration): boolean {
  return (
    style.transform !== "none" ||
    style.perspective !== "none" ||
    style.filter !== "none" ||
    style.backdropFilter !== "none" ||
    /paint|layout|strict|content/.test(style.contain)
  );
}

// The area the element may show, per axis. Infinite where nothing cuts it.
export function clipBounds(element: Element): Bounds {
  const bounds: Bounds = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  // The containing blocks decide which ancestors hold the element. In flow, all of them do. An
  // absolute element is held by its positioned (or transformed) ancestors, and so on up its chain.
  const own = getComputedStyle(element).position;
  let mode: "flow" | "absolute" | "fixed" = own === "absolute" || own === "fixed" ? own : "flow";
  for (let el = element.parentElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    const holds =
      mode === "flow" ||
      (mode === "absolute" ? style.position !== "static" || holdsFixed(style) : holdsFixed(style));
    if (!holds) continue;
    const r = el.getBoundingClientRect();
    if (style.overflowX !== "visible") {
      bounds.left = Math.max(bounds.left, r.left);
      bounds.right = Math.min(bounds.right, r.right);
    }
    if (style.overflowY !== "visible") {
      bounds.top = Math.max(bounds.top, r.top);
      bounds.bottom = Math.min(bounds.bottom, r.bottom);
    }
    // The next ancestors that hold this one are those that hold its own containing block.
    mode = style.position === "absolute" || style.position === "fixed" ? style.position : "flow";
  }
  return bounds;
}

// The part of `box` (a box of `element`) that the areas around it let show, or null when none of it
// does.
export function clipToScrollers(box: Box, element: Element): Box | null {
  const bounds = clipBounds(element);
  const left = Math.max(box.x, bounds.left);
  const top = Math.max(box.y, bounds.top);
  const right = Math.min(box.x + box.w, bounds.right);
  const bottom = Math.min(box.y + box.h, bounds.bottom);
  if (right < left || bottom < top) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}
